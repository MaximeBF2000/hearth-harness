//! The agent loop: stream a reply, run the requested tools, repeat until the model is done.

use super::context::{available_tools, system_prompt, to_ollama_messages};
use super::events::AgentEvent;
use super::permissions::{self, CheckRequest, Verdict};
use super::{Runtime, subagent};
use crate::db::chats::Chat;
use crate::db::messages::{Message, ToolCall};
use crate::db::new_id;
use crate::db::settings::Settings;
use crate::ollama::{ChatRequest, Ollama};
use crate::tools::image::ImageRequest;
use crate::tools::{self, GENERATE_IMAGE, SPAWN_SUBAGENT, ToolContext, ToolOutput};
use anyhow::{Result, bail};
use serde_json::json;
use std::path::Path;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

/// Streamed tokens are batched to keep UI updates cheap.
const DELTA_FLUSH_INTERVAL: Duration = Duration::from_millis(30);

pub async fn run_loop(rt: &Runtime, chat_id: &str, cancel: &CancellationToken) -> Result<()> {
    let settings = rt.db.get_settings()?;
    let ollama = Ollama::new(&settings.ollama_url);

    for _ in 0..settings.max_tool_rounds {
        // Reloaded every round: the user may change the permission mode mid-run.
        let chat = rt.db.get_chat(chat_id)?;
        if chat.model.is_empty() {
            bail!("No model selected. Pick a model in the composer.");
        }
        let project = chat.project_id.as_deref().and_then(|id| rt.db.get_project(id).ok());
        let root = rt.root_for(project.as_ref());
        let capabilities = rt.capabilities(&chat.model).await;
        let has = |cap: &str| capabilities.iter().any(|c| c == cap);

        let tools = if has("tools") { available_tools(&chat, &settings) } else { vec![] };
        let system = system_prompt(&chat, project.as_ref(), &settings, &root, !tools.is_empty());
        let history = rt.db.list_messages(chat_id)?;
        let last_user_request = history.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()).unwrap_or_default();

        let request = ChatRequest {
            model: chat.model.clone(),
            messages: to_ollama_messages(system, &history, settings.tool_enabled(GENERATE_IMAGE).then_some(rt.images_dir.as_path())),
            tools,
            think: has("thinking").then_some(true),
            format: None,
            options: json!({ "num_ctx": settings.context_length }),
            stream: true,
        };
        let assistant = stream_assistant(rt, chat_id, &ollama, &request, cancel).await?;
        if cancel.is_cancelled() || assistant.tool_calls.is_empty() {
            return Ok(());
        }

        for call in &assistant.tool_calls {
            if cancel.is_cancelled() {
                return Ok(());
            }
            let output = run_tool(rt, &chat, &settings, &root, call, &last_user_request, cancel).await;
            let mut msg = Message::new(chat_id, "tool");
            msg.content = output.content;
            msg.tool_call_id = Some(call.id.clone());
            msg.tool_name = Some(call.name.clone());
            msg.tool_meta = Some(output.meta);
            rt.db.insert_message(&msg)?;
            AgentEvent::ToolResult { chat_id: chat_id.to_string(), message: msg }.send(rt);
        }
    }
    bail!("Stopped after {} tool rounds. Send a message to continue.", settings.max_tool_rounds)
}

/// Streams one assistant reply, emitting deltas, then persists it.
async fn stream_assistant(
    rt: &Runtime,
    chat_id: &str,
    ollama: &Ollama,
    request: &ChatRequest,
    cancel: &CancellationToken,
) -> Result<Message> {
    let mut msg = Message::new(chat_id, "assistant");
    AgentEvent::AssistantStart { chat_id: chat_id.to_string(), message_id: msg.id.clone() }.send(rt);

    let mut thinking_started: Option<Instant> = None;
    let mut thinking_ms: Option<i64> = None;
    let (mut pending_content, mut pending_thinking) = (String::new(), String::new());
    let mut last_flush = Instant::now();
    let flush = |content: &mut String, thinking: &mut String| {
        if content.is_empty() && thinking.is_empty() {
            return;
        }
        AgentEvent::Delta {
            chat_id: chat_id.to_string(),
            message_id: msg.id.clone(),
            content: std::mem::take(content),
            thinking: std::mem::take(thinking),
        }
        .send(rt);
    };

    let result = ollama
        .chat_stream(request, cancel, |content, thinking| {
            if !thinking.is_empty() && thinking_started.is_none() {
                thinking_started = Some(Instant::now());
            }
            if !content.is_empty() && thinking_ms.is_none() {
                thinking_ms = thinking_started.map(|t| t.elapsed().as_millis() as i64);
            }
            pending_content.push_str(content);
            pending_thinking.push_str(thinking);
            if last_flush.elapsed() >= DELTA_FLUSH_INTERVAL {
                flush(&mut pending_content, &mut pending_thinking);
                last_flush = Instant::now();
            }
        })
        .await;
    flush(&mut pending_content, &mut pending_thinking);
    let result = result?;

    msg.content = result.content.trim().to_string();
    msg.thinking = result.thinking.trim().to_string();
    msg.thinking_ms = thinking_ms.or_else(|| thinking_started.map(|t| t.elapsed().as_millis() as i64)).unwrap_or(0);
    msg.tool_calls = result
        .tool_calls
        .into_iter()
        .map(|c| ToolCall { id: new_id(), name: c.function.name, arguments: c.function.arguments })
        .collect();

    let is_empty = msg.content.is_empty() && msg.thinking.is_empty() && msg.tool_calls.is_empty();
    if !is_empty {
        rt.db.insert_message(&msg)?;
    }
    AgentEvent::AssistantDone { chat_id: chat_id.to_string(), message: msg.clone() }.send(rt);
    if is_empty && !result.cancelled {
        bail!("The model returned an empty response.");
    }
    Ok(msg)
}

async fn run_tool(
    rt: &Runtime,
    chat: &Chat,
    settings: &Settings,
    root: &Path,
    call: &ToolCall,
    last_user_request: &str,
    cancel: &CancellationToken,
) -> ToolOutput {
    AgentEvent::ToolStart { chat_id: chat.id.clone(), tool_call_id: call.id.clone() }.send(rt);

    let Some(spec) = tools::spec(&call.name) else {
        return ToolOutput::error(format!("Unknown tool `{}`", call.name));
    };
    if !settings.tool_enabled(spec.name) {
        return ToolOutput::error(format!("The tool `{}` is disabled", call.name));
    }

    let root_str = root.to_string_lossy();
    let verdict = permissions::check(rt, CheckRequest {
        chat_id: &chat.id,
        mode: chat.permission_mode,
        kind: spec.kind,
        call,
        model: &chat.model,
        root: &root_str,
        last_user_request,
        cancel,
    })
    .await;

    let (mut output, review) = match verdict {
        Verdict::Refuse { reason, review } => (ToolOutput::denied(&reason), review),
        Verdict::Run { review } => {
            let output = if call.name == SPAWN_SUBAGENT {
                subagent::spawn(rt, chat, &call.arguments, cancel).await
            } else if call.name == GENERATE_IMAGE {
                let request = ImageRequest {
                    model: &settings.image_model,
                    server_url: &settings.image_server_url,
                    output_dir: &rt.images_dir,
                    root,
                    cancel,
                };
                tools::image::generate(&call.arguments, request).await
            } else {
                let ctx = ToolContext {
                    root: root.to_path_buf(),
                    bash_timeout_secs: settings.bash_timeout_secs,
                    search_provider: settings.search_provider.clone(),
                    searxng_url: settings.searxng_url.clone(),
                    cancel: cancel.clone(),
                };
                tools::execute(&call.name, &call.arguments, &ctx).await
            };
            (output, review)
        }
    };
    if let Some(review) = review {
        output.meta["review"] = review;
    }
    output
}
