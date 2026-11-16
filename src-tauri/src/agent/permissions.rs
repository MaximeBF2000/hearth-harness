//! Decides whether a tool call may run, asking the user or a reviewer model when needed.

use super::events::AgentEvent;
use super::Runtime;
use crate::db::chats::{ChatPatch, PermissionMode};
use crate::db::messages::ToolCall;
use crate::ollama::{ChatRequest, OllamaMessage};
use crate::tools::ToolKind;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    Allow,
    Deny,
    /// Allow this call and switch the chat to full access.
    AllowAll,
}

/// Final verdict for one tool call.
pub enum Verdict {
    Run { review: Option<Value> },
    Refuse { reason: String, review: Option<Value> },
}

pub struct CheckRequest<'a> {
    pub chat_id: &'a str,
    pub mode: PermissionMode,
    pub kind: ToolKind,
    pub call: &'a ToolCall,
    pub model: &'a str,
    pub root: &'a str,
    pub last_user_request: &'a str,
    pub cancel: &'a CancellationToken,
}

pub async fn check(rt: &Runtime, req: CheckRequest<'_>) -> Verdict {
    if req.kind == ToolKind::Read {
        return Verdict::Run { review: None };
    }
    match req.mode {
        PermissionMode::FullAccess => Verdict::Run { review: None },
        PermissionMode::ReadOnly => Verdict::Refuse { reason: "the chat is in read-only mode".into(), review: None },
        PermissionMode::AskForWrite => ask_user(rt, &req, None).await,
        PermissionMode::Auto => match review(rt, &req).await {
            Ok((true, reason)) => Verdict::Run { review: Some(review_meta(true, &reason)) },
            Ok((false, reason)) => Verdict::Refuse {
                reason: format!("automatic safety review rejected it: {reason}"),
                review: Some(review_meta(false, &reason)),
            },
            // If the reviewer is unavailable, fall back to asking the user.
            Err(e) => ask_user(rt, &req, Some(format!("Automatic review unavailable ({e})"))).await,
        },
    }
}

fn review_meta(approved: bool, reason: &str) -> Value {
    json!({ "approved": approved, "reason": reason })
}

async fn ask_user(rt: &Runtime, req: &CheckRequest<'_>, review_reason: Option<String>) -> Verdict {
    let request_id = crate::db::new_id();
    let (tx, rx) = oneshot::channel();
    rt.approvals.lock().await.insert(request_id.clone(), (req.chat_id.to_string(), req.call.clone(), tx));
    AgentEvent::ApprovalRequest {
        chat_id: req.chat_id.to_string(),
        request_id: request_id.clone(),
        tool_call: req.call.clone(),
        review_reason,
    }
    .send(rt);

    let decision = tokio::select! {
        _ = req.cancel.cancelled() => None,
        d = rx => d.ok(),
    };
    rt.approvals.lock().await.remove(&request_id);
    AgentEvent::ApprovalResolved { chat_id: req.chat_id.to_string(), request_id }.send(rt);

    match decision {
        Some(ApprovalDecision::Allow) => Verdict::Run { review: None },
        Some(ApprovalDecision::AllowAll) => {
            let patch = ChatPatch { permission_mode: Some(PermissionMode::FullAccess), ..Default::default() };
            if let Ok(chat) = rt.db.update_chat(req.chat_id, patch) {
                AgentEvent::ChatUpdated { chat }.send(rt);
            }
            Verdict::Run { review: None }
        }
        Some(ApprovalDecision::Deny) => Verdict::Refuse { reason: "the user denied it".into(), review: None },
        None => Verdict::Refuse { reason: "the run was stopped".into(), review: None },
    }
}

const REVIEWER_PROMPT: &str = "You are a security reviewer for an autonomous coding agent running on the user's computer. \
Decide whether the proposed action is safe to run without asking the user.\n\
APPROVE ordinary development work inside the project: editing or creating project files, running builds, tests, linters, \
formatters, package installs, git status/diff/log/add/commit, and read-only commands.\n\
REJECT anything destructive or risky: deleting many files or anything outside the project, rm -rf on broad paths, \
force pushes, rewriting git history, modifying system settings or files outside the project, sending data to unknown \
servers, downloading and executing scripts, exposing secrets, or actions that do not match the user's request.\n\
Answer with JSON only.";

async fn review(rt: &Runtime, req: &CheckRequest<'_>) -> anyhow::Result<(bool, String)> {
    let settings = rt.db.get_settings()?;
    let model = if settings.reviewer_model.is_empty() { req.model.to_string() } else { settings.reviewer_model.clone() };
    let user = format!(
        "Project root: {}\nUser request: {}\nProposed tool call: {} {}",
        req.root,
        req.last_user_request,
        req.call.name,
        serde_json::to_string_pretty(&req.call.arguments)?
    );
    // Reasoning makes reviews slow; a quick verdict is enough here.
    let think = rt.capabilities(&model).await.iter().any(|c| c == "thinking").then_some(false);
    let request = ChatRequest {
        model,
        messages: vec![
            OllamaMessage { role: "system".into(), content: REVIEWER_PROMPT.into(), ..Default::default() },
            OllamaMessage { role: "user".into(), content: user, ..Default::default() },
        ],
        tools: vec![],
        think,
        format: Some(json!({
            "type": "object",
            "properties": { "approve": { "type": "boolean" }, "reason": { "type": "string" } },
            "required": ["approve", "reason"]
        })),
        options: json!({ "temperature": 0 }),
        stream: false,
    };
    let ollama = rt.ollama()?;
    let raw = tokio::select! {
        _ = req.cancel.cancelled() => anyhow::bail!("cancelled"),
        r = ollama.complete(request) => r?,
    };
    let verdict: Value = serde_json::from_str(raw.trim())?;
    let approve = verdict["approve"].as_bool().ok_or_else(|| anyhow::anyhow!("invalid reviewer answer"))?;
    Ok((approve, verdict["reason"].as_str().unwrap_or_default().to_string()))
}
