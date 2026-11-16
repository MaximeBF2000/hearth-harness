//! The agent runtime: tracks running chats, pending approvals and model capabilities.

mod context;
pub mod events;
pub mod export;
pub mod permissions;
mod run;
mod subagent;
mod title;

use crate::db::Db;
use crate::db::messages::ToolCall;
use crate::db::projects::Project;
use crate::ollama::Ollama;
use events::{AgentEvent, EventSink};
use permissions::ApprovalDecision;
use serde::Serialize;
use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

type PendingApproval = (String, ToolCall, oneshot::Sender<ApprovalDecision>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingApprovalInfo {
    pub chat_id: String,
    pub request_id: String,
    pub tool_call: ToolCall,
}

#[derive(Clone)]
pub struct Runtime {
    pub events: EventSink,
    pub db: Db,
    /// Folder used as working directory by chats without a project.
    pub workspace_dir: PathBuf,
    /// Folder where generated images are saved (next to the workspace).
    pub images_dir: PathBuf,
    runs: Arc<Mutex<HashMap<String, CancellationToken>>>,
    approvals: Arc<tokio::sync::Mutex<HashMap<String, PendingApproval>>>,
    capabilities: Arc<tokio::sync::Mutex<HashMap<String, Vec<String>>>>,
}

impl Runtime {
    pub fn new(events: EventSink, db: Db, workspace_dir: PathBuf) -> Self {
        let images_dir = workspace_dir.with_file_name("images");
        Self {
            events,
            db,
            workspace_dir,
            images_dir,
            runs: Default::default(),
            approvals: Default::default(),
            capabilities: Default::default(),
        }
    }

    pub fn ollama(&self) -> anyhow::Result<Ollama> {
        Ok(Ollama::new(&self.db.get_settings()?.ollama_url))
    }

    pub fn root_for(&self, project: Option<&Project>) -> PathBuf {
        match project {
            Some(p) => PathBuf::from(&p.root_path),
            None => {
                let _ = std::fs::create_dir_all(&self.workspace_dir);
                self.workspace_dir.clone()
            }
        }
    }

    /// Model capabilities (tools, thinking, vision…), cached per model.
    pub async fn capabilities(&self, model: &str) -> Vec<String> {
        if let Some(caps) = self.capabilities.lock().await.get(model) {
            return caps.clone();
        }
        let Ok(ollama) = self.ollama() else { return vec![] };
        match ollama.capabilities(model).await {
            Ok(caps) => {
                self.capabilities.lock().await.insert(model.to_string(), caps.clone());
                caps
            }
            Err(_) => vec![],
        }
    }

    pub fn clear_capabilities_cache(&self) {
        if let Ok(mut caps) = self.capabilities.try_lock() {
            caps.clear();
        }
    }

    pub fn running_chats(&self) -> Vec<String> {
        self.runs.lock().unwrap_or_else(|e| e.into_inner()).keys().cloned().collect()
    }

    pub fn is_running(&self, chat_id: &str) -> bool {
        self.runs.lock().unwrap_or_else(|e| e.into_inner()).contains_key(chat_id)
    }

    /// Starts the agent on a chat in the background.
    pub fn start_run(&self, chat_id: &str) -> anyhow::Result<()> {
        let token = self.register_run(chat_id)?;
        // Tauri's runtime handle works from any thread, including the main thread
        // where synchronous commands run (a bare `tokio::spawn` panics there).
        tauri::async_runtime::spawn(self.clone().execute_run(chat_id.to_string(), token));
        Ok(())
    }

    fn register_run(&self, chat_id: &str) -> anyhow::Result<CancellationToken> {
        let mut runs = self.runs.lock().unwrap_or_else(|e| e.into_inner());
        if runs.contains_key(chat_id) {
            anyhow::bail!("This chat is already running");
        }
        let token = CancellationToken::new();
        runs.insert(chat_id.to_string(), token.clone());
        Ok(token)
    }

    /// Runs the agent loop to completion. Boxed because subagents make it recursive.
    fn execute_run(self, chat_id: String, cancel: CancellationToken) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(async move {
            AgentEvent::RunStarted { chat_id: chat_id.clone() }.send(&self);
            let result = run::run_loop(&self, &chat_id, &cancel).await;
            self.runs.lock().unwrap_or_else(|e| e.into_inner()).remove(&chat_id);
            let error = result.as_ref().err().map(|e| e.to_string());
            AgentEvent::RunFinished { chat_id: chat_id.clone(), error }.send(&self);
            if result.is_ok() && !cancel.is_cancelled() {
                title::maybe_generate(&self, &chat_id).await;
            }
        })
    }

    pub fn stop_run(&self, chat_id: &str) {
        if let Some(token) = self.runs.lock().unwrap_or_else(|e| e.into_inner()).get(chat_id) {
            token.cancel();
        }
    }

    pub async fn respond_approval(&self, request_id: &str, decision: ApprovalDecision) -> anyhow::Result<()> {
        let pending = self.approvals.lock().await.remove(request_id);
        let Some((_, _, sender)) = pending else { anyhow::bail!("This approval request has expired") };
        let _ = sender.send(decision);
        Ok(())
    }

    pub async fn pending_approvals(&self) -> Vec<PendingApprovalInfo> {
        self.approvals
            .lock()
            .await
            .iter()
            .map(|(request_id, (chat_id, call, _))| PendingApprovalInfo {
                chat_id: chat_id.clone(),
                request_id: request_id.clone(),
                tool_call: call.clone(),
            })
            .collect()
    }
}

#[cfg(test)]
mod live_tests;
