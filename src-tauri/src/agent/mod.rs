//! The agent runtime: tracks running chats, pending approvals and model capabilities.

pub mod context;
pub mod events;
pub mod export;
pub mod permissions;
mod run;
mod subagent;
mod history;
mod title;

use crate::browser::Bridge;
use crate::db::Db;
use crate::db::messages::{Message, ToolCall};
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

/// A running chat: how to stop it, and the steering messages waiting to be injected.
struct RunHandle {
    cancel: CancellationToken,
    /// Cancels only the reply being streamed, so a steering message is read sooner.
    stream: CancellationToken,
    /// User messages sent mid-run, injected at the next step boundary.
    steering: Vec<Message>,
}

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
    /// Connection to the Chrome extension (browser_* tools).
    pub browser: Bridge,
    runs: Arc<Mutex<HashMap<String, RunHandle>>>,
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
            browser: Bridge::new(),
            runs: Default::default(),
            approvals: Default::default(),
            capabilities: Default::default(),
        }
    }

    /// Where the Chrome extension is installed for "Load unpacked" (next to the workspace).
    pub fn extension_dir(&self) -> PathBuf {
        self.workspace_dir.with_file_name("browser-extension")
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
        let cancel = CancellationToken::new();
        let stream = cancel.child_token();
        runs.insert(chat_id.to_string(), RunHandle { cancel: cancel.clone(), stream, steering: Vec::new() });
        Ok(cancel)
    }

    /// Runs the agent loop to completion. Boxed because subagents make it recursive.
    fn execute_run(self, chat_id: String, cancel: CancellationToken) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(async move {
            AgentEvent::RunStarted { chat_id: chat_id.clone() }.send(&self);
            let result = loop {
                let result = run::run_loop(&self, &chat_id, &cancel).await;
                // Steering that arrived after the loop's last check is answered in
                // the same run: ending it first would let the UI's queue jump ahead.
                let mut runs = self.runs.lock().unwrap_or_else(|e| e.into_inner());
                let steered = runs.get(&chat_id).is_some_and(|h| !h.steering.is_empty());
                if !steered || cancel.is_cancelled() {
                    runs.remove(&chat_id);
                    break result;
                }
            };
            // Tabs the run used are handed back: debugger detached, overlay removed.
            self.browser.release(&chat_id);
            let error = result.as_ref().err().map(|e| e.to_string());
            AgentEvent::RunFinished { chat_id: chat_id.clone(), error }.send(&self);
            if result.is_ok() && !cancel.is_cancelled() {
                title::maybe_generate(&self, &chat_id).await;
            }
        })
    }

    pub fn stop_run(&self, chat_id: &str) {
        if let Some(handle) = self.runs.lock().unwrap_or_else(|e| e.into_inner()).get(chat_id) {
            handle.cancel.cancel();
        }
    }

    /// Hands a user message to a running chat: the reply being streamed is cut
    /// short and the message is injected before the next model call. Returns the
    /// message back when the chat is not running, for the caller to send normally.
    pub fn steer(&self, chat_id: &str, msg: Message) -> Result<(), Message> {
        let mut runs = self.runs.lock().unwrap_or_else(|e| e.into_inner());
        let Some(handle) = runs.get_mut(chat_id) else { return Err(msg) };
        if handle.cancel.is_cancelled() {
            return Err(msg);
        }
        handle.steering.push(msg);
        handle.stream.cancel();
        Ok(())
    }

    /// Whether steering messages are waiting for this run.
    fn has_steering(&self, chat_id: &str) -> bool {
        self.runs.lock().unwrap_or_else(|e| e.into_inner()).get(chat_id).is_some_and(|h| !h.steering.is_empty())
    }

    /// Takes the waiting steering messages, and a fresh token for the next streamed reply.
    fn take_steering(&self, chat_id: &str) -> (Vec<Message>, CancellationToken) {
        let mut runs = self.runs.lock().unwrap_or_else(|e| e.into_inner());
        match runs.get_mut(chat_id) {
            Some(handle) => {
                if handle.stream.is_cancelled() {
                    handle.stream = handle.cancel.child_token();
                }
                (std::mem::take(&mut handle.steering), handle.stream.clone())
            }
            // Subagents run their loop without a registered handle.
            None => (Vec::new(), CancellationToken::new()),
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

#[cfg(test)]
mod steering_tests {
    use super::*;

    fn runtime() -> Runtime {
        Runtime::new(Arc::new(|_| {}), Db::open_in_memory().unwrap(), std::env::temp_dir().join("hearth-steer-test"))
    }

    #[test]
    fn steering_interrupts_the_stream_and_is_taken_in_order() {
        let rt = runtime();
        let cancel = rt.register_run("c").unwrap();
        let (_, stream) = rt.take_steering("c");
        assert!(rt.steer("c", Message::new("c", "user")).is_ok());
        assert!(rt.steer("c", Message::new("c", "user")).is_ok());
        assert!(stream.is_cancelled() && !cancel.is_cancelled(), "only the reply is cut short");
        assert!(rt.has_steering("c"));

        let (taken, next) = rt.take_steering("c");
        assert_eq!(taken.len(), 2);
        assert!(!next.is_cancelled(), "the next reply gets a fresh token");
        assert!(!rt.has_steering("c"));
    }

    #[test]
    fn idle_or_stopped_chats_hand_the_message_back() {
        let rt = runtime();
        assert!(rt.steer("idle", Message::new("idle", "user")).is_err());
        rt.register_run("c").unwrap();
        rt.stop_run("c");
        assert!(rt.steer("c", Message::new("c", "user")).is_err());
    }
}
