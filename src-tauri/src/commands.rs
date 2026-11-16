//! Tauri commands exposed to the frontend.

use crate::agent::Runtime;
use crate::agent::events::AgentEvent;
use crate::agent::export;
use crate::agent::permissions::ApprovalDecision;
use crate::db::chats::{Chat, ChatPatch, DEFAULT_CHAT_TITLE, NewChat};
use crate::db::messages::Message;
use crate::db::projects::{Project, ProjectInput};
use crate::db::settings::Settings;
use crate::ollama::{ModelInfo, Ollama};
use crate::search::{self, SearchHit};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::State;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_TEXT_ATTACHMENT_BYTES: u64 = 512 * 1024;
const PROVISIONAL_TITLE_CHARS: usize = 48;
const SEARCH_RESULT_LIMIT: usize = 30;
const IMAGE_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

// ---------- Settings & Ollama ----------

#[tauri::command]
pub fn get_settings(rt: State<Runtime>) -> CmdResult<Settings> {
    rt.db.get_settings().map_err(err)
}

#[tauri::command]
pub fn save_settings(rt: State<Runtime>, settings: Settings) -> CmdResult<Settings> {
    rt.db.save_settings(&settings).map_err(err)?;
    rt.clear_capabilities_cache();
    Ok(settings)
}

#[derive(Serialize)]
pub struct OllamaStatus {
    running: bool,
    version: String,
}

#[tauri::command]
pub async fn ollama_status(rt: State<'_, Runtime>) -> CmdResult<OllamaStatus> {
    let ollama = rt.ollama().map_err(err)?;
    Ok(match ollama.version().await {
        Ok(version) => OllamaStatus { running: true, version },
        Err(_) => OllamaStatus { running: false, version: String::new() },
    })
}

#[tauri::command]
pub async fn list_models(rt: State<'_, Runtime>) -> CmdResult<Vec<ModelInfo>> {
    let url = rt.db.get_settings().map_err(err)?.ollama_url;
    Ollama::new(&url).list_models().await.map_err(err)
}

// ---------- Projects ----------

#[tauri::command]
pub fn list_projects(rt: State<Runtime>) -> CmdResult<Vec<Project>> {
    rt.db.list_projects().map_err(err)
}

fn validate_project(input: &ProjectInput) -> CmdResult<()> {
    if input.name.trim().is_empty() {
        return Err("Project name is required".into());
    }
    if !Path::new(input.root_path.trim()).is_dir() {
        return Err("Root folder does not exist".into());
    }
    Ok(())
}

#[tauri::command]
pub fn create_project(rt: State<Runtime>, input: ProjectInput) -> CmdResult<Project> {
    validate_project(&input)?;
    rt.db.create_project(input).map_err(err)
}

#[tauri::command]
pub fn update_project(rt: State<Runtime>, id: String, input: ProjectInput) -> CmdResult<Project> {
    validate_project(&input)?;
    rt.db.update_project(&id, input).map_err(err)
}

#[tauri::command]
pub fn delete_project(rt: State<Runtime>, id: String) -> CmdResult<()> {
    rt.db.delete_project(&id).map_err(err)
}

#[tauri::command]
pub fn set_project_hidden(rt: State<Runtime>, id: String, hidden: bool) -> CmdResult<Project> {
    rt.db.set_project_hidden(&id, hidden).map_err(err)
}

// ---------- Chats ----------

#[tauri::command]
pub fn search_chats(rt: State<Runtime>, query: String) -> CmdResult<Vec<SearchHit>> {
    search::search_chats(&rt.db, &query, SEARCH_RESULT_LIMIT).map_err(err)
}

#[tauri::command]
pub fn list_chats(rt: State<Runtime>) -> CmdResult<Vec<Chat>> {
    rt.db.list_chats().map_err(err)
}

#[tauri::command]
pub fn create_chat(rt: State<Runtime>, input: NewChat) -> CmdResult<Chat> {
    rt.db.create_chat(input).map_err(err)
}

#[tauri::command]
pub fn update_chat(rt: State<Runtime>, id: String, patch: ChatPatch) -> CmdResult<Chat> {
    rt.db.update_chat(&id, patch).map_err(err)
}

#[tauri::command]
pub fn delete_chat(rt: State<Runtime>, id: String) -> CmdResult<()> {
    rt.stop_run(&id);
    rt.db.delete_chat(&id).map_err(err)
}

#[tauri::command]
pub fn list_messages(rt: State<Runtime>, chat_id: String) -> CmdResult<Vec<Message>> {
    rt.db.list_messages(&chat_id).map_err(err)
}

// ---------- Agent ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendInput {
    chat_id: String,
    content: String,
    #[serde(default)]
    images: Vec<String>,
    /// When editing a previous message: it and everything after it are replaced.
    replace_from: Option<String>,
}

#[tauri::command]
pub fn send_message(rt: State<Runtime>, input: SendInput) -> CmdResult<Message> {
    if rt.is_running(&input.chat_id) {
        return Err("The agent is still working on this chat".into());
    }
    if let Some(from) = &input.replace_from {
        rt.db.truncate_from(&input.chat_id, from).map_err(err)?;
    }
    let mut msg = Message::new(&input.chat_id, "user");
    msg.content = input.content.trim().to_string();
    msg.images = input.images;
    rt.db.insert_message(&msg).map_err(err)?;

    // Give a fresh chat an immediate title; a better one is generated after the reply.
    let chat = rt.db.get_chat(&input.chat_id).map_err(err)?;
    if chat.title == DEFAULT_CHAT_TITLE && !msg.content.is_empty() {
        let title: String = msg.content.lines().next().unwrap_or_default().chars().take(PROVISIONAL_TITLE_CHARS).collect();
        if let Ok(chat) = rt.db.update_chat(&chat.id, ChatPatch { title: Some(title), ..Default::default() }) {
            AgentEvent::ChatUpdated { chat }.send(&rt);
        }
    }
    rt.start_run(&input.chat_id).map_err(err)?;
    Ok(msg)
}

/// Drops the last reply (everything after the last user message) and runs again.
#[tauri::command]
pub fn regenerate(rt: State<Runtime>, chat_id: String) -> CmdResult<()> {
    if rt.is_running(&chat_id) {
        return Err("The agent is still working on this chat".into());
    }
    let messages = rt.db.list_messages(&chat_id).map_err(err)?;
    let last_user = messages.iter().rposition(|m| m.role == "user").ok_or("Nothing to regenerate")?;
    if let Some(first_reply) = messages.get(last_user + 1) {
        rt.db.truncate_from(&chat_id, &first_reply.id).map_err(err)?;
    }
    rt.start_run(&chat_id).map_err(err)
}

#[tauri::command]
pub fn stop_run(rt: State<Runtime>, chat_id: String) {
    rt.stop_run(&chat_id);
}

#[tauri::command]
pub async fn respond_approval(rt: State<'_, Runtime>, request_id: String, decision: ApprovalDecision) -> CmdResult<()> {
    rt.respond_approval(&request_id, decision).await.map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeState {
    running_chats: Vec<String>,
    pending_approvals: Vec<crate::agent::PendingApprovalInfo>,
}

#[tauri::command]
pub async fn runtime_state(rt: State<'_, Runtime>) -> CmdResult<RuntimeState> {
    Ok(RuntimeState { running_chats: rt.running_chats(), pending_approvals: rt.pending_approvals().await })
}

// ---------- Files ----------

#[tauri::command]
pub fn export_chat(rt: State<Runtime>, chat_id: String, format: String, path: String) -> CmdResult<()> {
    let chat = rt.db.get_chat(&chat_id).map_err(err)?;
    let messages = rt.db.list_messages(&chat_id).map_err(err)?;
    let body = if format == "json" { export::to_json(&chat, &messages) } else { export::to_markdown(&chat, &messages) };
    std::fs::write(path, body).map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    name: String,
    /// "image" (base64 in `data`) or "text" (content in `data`)
    kind: String,
    data: String,
}

#[tauri::command]
pub fn read_attachment(path: String) -> CmdResult<Attachment> {
    let path = Path::new(&path);
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let size = std::fs::metadata(path).map_err(err)?.len();
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();

    if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        if size > MAX_IMAGE_BYTES {
            return Err(format!("{name} is too large"));
        }
        let bytes = std::fs::read(path).map_err(err)?;
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        return Ok(Attachment { name, kind: "image".into(), data });
    }
    if size > MAX_TEXT_ATTACHMENT_BYTES {
        return Err(format!("{name} is too large to attach (max 512 KB)"));
    }
    let bytes = std::fs::read(path).map_err(err)?;
    if bytes.contains(&0) {
        return Err(format!("{name} is not a text file"));
    }
    Ok(Attachment { name, kind: "text".into(), data: String::from_utf8_lossy(&bytes).to_string() })
}

#[tauri::command]
pub fn workspace_dir(rt: State<Runtime>) -> String {
    rt.workspace_dir.to_string_lossy().to_string()
}
