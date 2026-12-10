//! Tauri commands exposed to the frontend.

use crate::agent::Runtime;
use crate::agent::events::AgentEvent;
use crate::agent::context::{self, PromptLayers};
use crate::agent::export;
use crate::agent::permissions::ApprovalDecision;
use crate::db::chats::{Chat, ChatPatch, DEFAULT_CHAT_TITLE, NewChat, PermissionMode};
use crate::db::messages::Message;
use crate::db::projects::{Project, ProjectInput};
use crate::db::settings::Settings;
use crate::ollama::{ModelInfo, Ollama};
use crate::search::{self, SearchHit};
use crate::skills::{self, Skill};
use crate::terminal::Terminals;
use crate::tools::image;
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
    let before = rt.db.get_settings().map_err(err)?;
    rt.db.save_settings(&settings).map_err(err)?;
    if (before.browser_enabled, before.browser_port) != (settings.browser_enabled, settings.browser_port) {
        let bridge = rt.browser.clone();
        let (enabled, port) = (settings.browser_enabled, settings.browser_port);
        tauri::async_runtime::spawn(async move { bridge.configure(enabled, port).await });
    }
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
    let images = rt.db.project_image_refs(&id).map_err(err)?;
    rt.db.delete_project(&id).map_err(err)?;
    image::remove_image_files(&rt.images_dir, &images);
    Ok(())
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
    let images = rt.db.chat_image_refs(&id).map_err(err)?;
    rt.db.delete_chat(&id).map_err(err)?;
    image::remove_image_files(&rt.images_dir, &images);
    Ok(())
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteerResult {
    message: Message,
    /// True when the message waits to be injected into the running loop; false
    /// when the chat was idle and it was sent as a normal message.
    pending: bool,
}

/// Sends a message to a running chat without waiting for it to finish: the agent
/// is interrupted at the next step and reads it. An idle chat just gets it sent.
#[tauri::command]
pub fn steer_message(rt: State<Runtime>, input: SendInput) -> CmdResult<SteerResult> {
    let mut msg = Message::new(&input.chat_id, "user");
    msg.content = input.content.trim().to_string();
    msg.images = input.images.clone();
    match rt.steer(&input.chat_id, msg.clone()) {
        Ok(()) => Ok(SteerResult { message: msg, pending: true }),
        Err(_) => Ok(SteerResult { message: send_message(rt, input)?, pending: false }),
    }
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

// ---------- Prompt layers & skills ----------

/// What a chat (or a new chat's draft options) would send as system prompt.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptPreviewInput {
    chat_id: Option<String>,
    project_id: Option<String>,
    #[serde(default)]
    model: String,
    permission_mode: Option<PermissionMode>,
    #[serde(default)]
    disabled_tools: Vec<String>,
    #[serde(default)]
    system_prompt: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptPreview {
    #[serde(flatten)]
    layers: PromptLayers,
    /// Tools offered to the model (empty when the model cannot use tools).
    tools: Vec<String>,
    model_supports_tools: bool,
    skills: Vec<Skill>,
}

fn project_for(rt: &Runtime, project_id: Option<&str>) -> Option<Project> {
    project_id.and_then(|id| rt.db.get_project(id).ok())
}

#[tauri::command]
pub async fn preview_prompt(rt: State<'_, Runtime>, input: PromptPreviewInput) -> CmdResult<PromptPreview> {
    let settings = rt.db.get_settings().map_err(err)?;
    let chat = match &input.chat_id {
        Some(id) => rt.db.get_chat(id).map_err(err)?,
        None => Chat {
            id: String::new(),
            project_id: input.project_id.clone(),
            parent_chat_id: None,
            title: DEFAULT_CHAT_TITLE.into(),
            system_prompt: input.system_prompt,
            model: input.model,
            permission_mode: input.permission_mode.unwrap_or(PermissionMode::AskForWrite),
            disabled_tools: input.disabled_tools,
            created_at: 0,
            updated_at: 0,
        },
    };
    let project = project_for(&rt, chat.project_id.as_deref());
    let root = rt.root_for(project.as_ref());
    let all_skills = skills::discover(project.as_ref().map(|_| root.as_path()));
    let usable = context::mentionable_skills(&chat, &settings, all_skills.clone());
    // Without a model yet, show the prompt as a tool-capable model would get it.
    let model_supports_tools = chat.model.is_empty() || rt.capabilities(&chat.model).await.iter().any(|c| c == "tools");
    let caps = if chat.model.is_empty() { vec![] } else { rt.capabilities(&chat.model).await };
    let env = context::ToolEnv {
        browser: settings.browser_enabled && rt.browser.is_connected(),
        vision: caps.iter().any(|c| c == "vision"),
    };
    let tools = if model_supports_tools { context::tool_names(&context::available_tools(&chat, &settings, &usable, env)) } else { vec![] };
    let layers = context::prompt_layers(context::PromptInput {
        chat: &chat,
        project: project.as_ref(),
        settings: &settings,
        root: &root,
        tools: &tools,
        skills: &usable,
    });
    Ok(PromptPreview { layers, tools, model_supports_tools, skills: all_skills })
}

/// Skills of a project (and the user's own), for `$name` mentions.
#[tauri::command]
pub fn list_skills(rt: State<Runtime>, project_id: Option<String>) -> Vec<Skill> {
    let project = project_for(&rt, project_id.as_deref());
    skills::discover(project.as_ref().map(|p| Path::new(&p.root_path)))
}

const MAX_LISTED_FILES: usize = 20_000;
/// Folders (and junk files) never worth mentioning, even when no .gitignore lists them.
const SKIPPED_DIRS: [&str; 9] = [".git", "node_modules", ".venv", "venv", "__pycache__", "target", ".next", "dist", ".DS_Store"];

/// Files of a project's root folder (respecting .gitignore), for `@path` mentions.
#[tauri::command]
pub async fn list_project_files(rt: State<'_, Runtime>, project_id: Option<String>) -> CmdResult<Vec<String>> {
    let project = project_for(&rt, project_id.as_deref());
    let root = rt.root_for(project.as_ref());
    tauri::async_runtime::spawn_blocking(move || {
        let mut files = Vec::new();
        let walker = ignore::WalkBuilder::new(&root)
            .hidden(false)
            // Honor .gitignore files even outside a git repository.
            .require_git(false)
            .filter_entry(|e| !SKIPPED_DIRS.iter().any(|d| e.file_name() == *d))
            .build();
        for entry in walker.flatten() {
            if files.len() >= MAX_LISTED_FILES {
                break;
            }
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            if let Ok(rel) = entry.path().strip_prefix(&root) {
                files.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
        files
    })
    .await
    .map_err(err)
}

// ---------- Terminal ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    id: String,
    cwd: String,
}

#[tauri::command]
pub fn terminal_open(
    app: tauri::AppHandle,
    rt: State<Runtime>,
    terminals: State<Terminals>,
    project_id: Option<String>,
    cols: u16,
    rows: u16,
) -> CmdResult<TerminalInfo> {
    let project = project_for(&rt, project_id.as_deref());
    let cwd = rt.root_for(project.as_ref());
    let id = terminals.open(app, &cwd, cols, rows).map_err(err)?;
    Ok(TerminalInfo { id, cwd: cwd.to_string_lossy().to_string() })
}

#[tauri::command]
pub fn terminal_write(terminals: State<Terminals>, id: String, data: String) -> CmdResult<()> {
    terminals.write(&id, &data).map_err(err)
}

#[tauri::command]
pub fn terminal_resize(terminals: State<Terminals>, id: String, cols: u16, rows: u16) -> CmdResult<()> {
    terminals.resize(&id, cols, rows).map_err(err)
}

#[tauri::command]
pub fn terminal_close(terminals: State<Terminals>, id: String) {
    terminals.close(&id);
}

// ---------- Browser ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserInfo {
    #[serde(flatten)]
    status: crate::browser::BrowserStatus,
    /// Folder to load in chrome://extensions with "Load unpacked".
    extension_dir: String,
    /// Version of the extension shipped with this app.
    bundled_version: String,
    extension_id: &'static str,
}

#[tauri::command]
pub fn browser_status(rt: State<Runtime>) -> BrowserInfo {
    BrowserInfo {
        status: rt.browser.status(),
        extension_dir: rt.extension_dir().to_string_lossy().to_string(),
        bundled_version: crate::browser::extension::version(),
        extension_id: crate::browser::EXTENSION_ID,
    }
}

/// Starts or stops the live preview of a chat's current tab (frames arrive as browser events).
#[tauri::command]
pub async fn browser_preview(rt: State<'_, Runtime>, chat_id: String, on: bool) -> CmdResult<()> {
    let method = if on { "preview.start" } else { "preview.stop" };
    rt.browser.call(method, serde_json::json!({ "session": chat_id })).await.map(|_| ())
}

#[tauri::command]
pub async fn browser_session_tabs(rt: State<'_, Runtime>, chat_id: String) -> CmdResult<serde_json::Value> {
    rt.browser.call("session.tabs", serde_json::json!({ "session": chat_id })).await
}

/// Shows one of a chat's tabs in Chrome.
#[tauri::command]
pub async fn browser_focus_tab(rt: State<'_, Runtime>, chat_id: String, tab_id: Option<i64>) -> CmdResult<()> {
    rt.browser.call("tabs.focus", serde_json::json!({ "session": chat_id, "tabId": tab_id })).await.map(|_| ())
}

/// The user takes over: the run stops and the chat's tabs are released.
#[tauri::command]
pub async fn browser_take_over(rt: State<'_, Runtime>, chat_id: String) -> CmdResult<()> {
    rt.stop_run(&chat_id);
    rt.browser.call("session.release", serde_json::json!({ "session": chat_id })).await.map(|_| ())
}
