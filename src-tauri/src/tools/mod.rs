//! Built-in agent tools. Each tool has a JSON-schema spec sent to the model and
//! a kind (read / write) used by the permission system.

/// Unwraps an argument result, returning the error `ToolOutput` early.
macro_rules! try_arg {
    ($e:expr) => {
        match $e {
            Ok(v) => v,
            Err(err) => return err,
        }
    };
}

mod bash;
pub mod browser;
mod fs;
pub mod image;
mod paths;
mod search;
pub mod web;

use serde::Serialize;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::Instant;
use tokio_util::sync::CancellationToken;

pub const SPAWN_SUBAGENT: &str = "spawn_subagent";
pub const ACTIVATE_SKILL: &str = "activate_skill";
/// Toggle covering every chat history tool (`list_chats`, `search_chats`, …).
pub const CHAT_HISTORY: &str = "chat_history";
pub const CHAT_HISTORY_TOOLS: [&str; 4] = ["list_projects", "list_chats", "search_chats", "read_chat"];
/// Offered only when an image model is picked in Settings (it is not in `ALL_TOOL_NAMES`).
pub const GENERATE_IMAGE: &str = "generate_image";
/// Switch covering both web tools. It keeps the id of the old `web_search`
/// switch, so saved settings and chats need no migration.
pub const WEB: &str = "web_search";

/// Every tool toggle (what Settings and the composer switch on and off). A
/// toggle is a tool name, or a group name covering several tools.
pub const ALL_TOOL_NAMES: [&str; 12] = [
    "read_file", "list_dir", "glob", "grep", "write_file", "edit_file", "bash",
    WEB, SPAWN_SUBAGENT, ACTIVATE_SKILL, CHAT_HISTORY, browser::BROWSER,
];
/// Toggles added after the first release, switched on once for existing settings
/// (see `Settings::upgrade`), in release order.
pub const ADDED_TOOLS: [&[&str]; 2] = [&[ACTIVATE_SKILL, CHAT_HISTORY], &[browser::BROWSER]];

/// Maximum characters of tool output handed back to the model.
pub const MAX_OUTPUT_CHARS: usize = 30_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    /// Never modifies anything: always allowed.
    Read,
    /// Modifies files or runs commands: subject to the permission mode.
    Write,
}

pub struct ToolSpec {
    pub name: &'static str,
    /// The switch that enables this tool: its own name, or its group's.
    pub toggle: &'static str,
    pub kind: ToolKind,
    pub description: &'static str,
    pub parameters: fn() -> Value,
}

pub struct ToolContext {
    pub root: PathBuf,
    pub bash_timeout_secs: u64,
    pub search_provider: String,
    pub searxng_url: String,
    pub cancel: CancellationToken,
}

#[derive(Debug, Clone)]
pub struct ToolOutput {
    /// What the model sees.
    pub content: String,
    /// Display details for the UI (status, duration, structured data).
    pub meta: Value,
    /// Base64 images the model sees with the result (browser screenshots).
    pub images: Vec<String>,
}

impl ToolOutput {
    pub fn ok(content: impl Into<String>, details: Value) -> Self {
        Self { content: truncate(content.into()), meta: with_status(details, "ok"), images: Vec::new() }
    }

    pub fn error(message: impl Into<String>) -> Self {
        let message = message.into();
        Self { content: format!("Error: {message}"), meta: json!({ "status": "error", "error": message }), images: Vec::new() }
    }

    pub fn denied(reason: &str) -> Self {
        Self {
            content: format!("The user did not allow this action. Reason: {reason}. Do not retry the same action; adapt or ask the user."),
            meta: json!({ "status": "denied", "error": reason }),
            images: Vec::new(),
        }
    }
}

fn with_status(mut details: Value, status: &str) -> Value {
    if !details.is_object() {
        details = json!({});
    }
    details["status"] = json!(status);
    details
}

pub fn truncate(mut text: String) -> String {
    if text.len() > MAX_OUTPUT_CHARS {
        let mut cut = MAX_OUTPUT_CHARS;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        let omitted = text.len() - cut;
        text.truncate(cut);
        text.push_str(&format!("\n… [output truncated, {omitted} more bytes]"));
    }
    text
}

pub fn spec(name: &str) -> Option<&'static ToolSpec> {
    all_specs().find(|s| s.name == name)
}

/// Every tool, built-in and browser.
pub fn all_specs() -> impl Iterator<Item = &'static ToolSpec> {
    SPECS.iter().chain(browser::SPECS.iter())
}

pub fn ollama_definition(spec: &ToolSpec) -> Value {
    json!({
        "type": "function",
        "function": { "name": spec.name, "description": spec.description, "parameters": (spec.parameters)() }
    })
}

/// Runs a tool (except `spawn_subagent`, which the agent handles itself).
pub async fn execute(name: &str, args: &Value, ctx: &ToolContext) -> ToolOutput {
    let started = Instant::now();
    let mut output = match name {
        "read_file" => fs::read_file(args, ctx).await,
        "write_file" => fs::write_file(args, ctx).await,
        "edit_file" => fs::edit_file(args, ctx).await,
        "list_dir" => fs::list_dir(args, ctx).await,
        "glob" => search::glob(args, ctx).await,
        "grep" => search::grep(args, ctx).await,
        "bash" => bash::run(args, ctx).await,
        "web_search" => web::search(args, ctx).await,
        "web_fetch" => web::fetch(args).await,
        _ => ToolOutput::error(format!("Unknown tool: {name}")),
    };
    output.meta["durationMs"] = json!(started.elapsed().as_millis() as u64);
    output
}

/// Reads a required string argument.
pub fn arg_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, ToolOutput> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| ToolOutput::error(format!("Missing required argument `{key}`")))
}

pub fn arg_u64(args: &Value, key: &str) -> Option<u64> {
    let value = args.get(key)?;
    // Small models sometimes send numbers as strings.
    value.as_u64().or_else(|| value.as_str()?.trim().parse().ok())
}

pub fn arg_bool(args: &Value, key: &str) -> bool {
    match args.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.eq_ignore_ascii_case("true"),
        _ => false,
    }
}

pub static SPECS: &[ToolSpec] = &[
    ToolSpec {
        name: "read_file",
        toggle: "read_file",
        kind: ToolKind::Read,
        description: "Read a text file. Returns numbered lines. Use offset/limit for large files.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "path": { "type": "string", "description": "File path, relative to the project root or absolute" },
                "offset": { "type": "integer", "description": "1-based line to start from (optional)" },
                "limit": { "type": "integer", "description": "Maximum number of lines to read (optional, default 2000)" }
            },
            "required": ["path"]
        }),
    },
    ToolSpec {
        name: "list_dir",
        toggle: "list_dir",
        kind: ToolKind::Read,
        description: "List the entries of a directory (directories end with /).",
        parameters: || json!({
            "type": "object",
            "properties": { "path": { "type": "string", "description": "Directory path (default: project root)" } }
        }),
    },
    ToolSpec {
        name: "glob",
        toggle: "glob",
        kind: ToolKind::Read,
        description: "Find files by glob pattern (e.g. `src/**/*.ts`). Respects .gitignore.",
        parameters: || json!({
            "type": "object",
            "properties": { "pattern": { "type": "string", "description": "Glob pattern relative to the project root" } },
            "required": ["pattern"]
        }),
    },
    ToolSpec {
        name: "grep",
        toggle: "grep",
        kind: ToolKind::Read,
        description: "Search file contents with a regular expression. Returns matching lines as path:line: text. Respects .gitignore.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "pattern": { "type": "string", "description": "Regular expression" },
                "path": { "type": "string", "description": "Directory or file to search (default: project root)" },
                "glob": { "type": "string", "description": "Only search files matching this glob, e.g. `*.rs` (optional)" },
                "case_insensitive": { "type": "boolean" }
            },
            "required": ["pattern"]
        }),
    },
    ToolSpec {
        name: "write_file",
        toggle: "write_file",
        kind: ToolKind::Write,
        description: "Create or overwrite a file with the given content. Parent directories are created.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "path": { "type": "string" },
                "content": { "type": "string", "description": "Full file content" }
            },
            "required": ["path", "content"]
        }),
    },
    ToolSpec {
        name: "edit_file",
        toggle: "edit_file",
        kind: ToolKind::Write,
        description: "Replace an exact string in a file. `old_string` must match exactly once unless replace_all is true. Read the file first.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "path": { "type": "string" },
                "old_string": { "type": "string", "description": "Exact text to replace (include enough context to be unique)" },
                "new_string": { "type": "string", "description": "Replacement text" },
                "replace_all": { "type": "boolean" }
            },
            "required": ["path", "old_string", "new_string"]
        }),
    },
    ToolSpec {
        name: "bash",
        toggle: "bash",
        kind: ToolKind::Write,
        description: "Run a shell command in the project root and return its output and exit code.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "command": { "type": "string" },
                "timeout_secs": { "type": "integer", "description": "Optional timeout in seconds" }
            },
            "required": ["command"]
        }),
    },
    ToolSpec {
        name: "web_search",
        toggle: WEB,
        kind: ToolKind::Read,
        description: "Search the web. Returns titles, URLs and snippets. Use web_fetch to read a result.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "query": { "type": "string" },
                "max_results": { "type": "integer", "description": "Default 8" }
            },
            "required": ["query"]
        }),
    },
    ToolSpec {
        name: "web_fetch",
        toggle: WEB,
        kind: ToolKind::Read,
        description: "Fetch a web page and return its readable text content.",
        parameters: || json!({
            "type": "object",
            "properties": { "url": { "type": "string" } },
            "required": ["url"]
        }),
    },
    ToolSpec {
        name: SPAWN_SUBAGENT,
        toggle: SPAWN_SUBAGENT,
        kind: ToolKind::Read,
        description: "Delegate a self-contained task to a subagent that runs in its own chat thread with the same tools. \
            By default waits and returns the subagent's final answer. Set background=true to start an independent thread and continue immediately.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "task": { "type": "string", "description": "Complete instructions for the subagent; it does not see this conversation" },
                "title": { "type": "string", "description": "Short title for the thread" },
                "background": { "type": "boolean" }
            },
            "required": ["task"]
        }),
    },
    ToolSpec {
        name: GENERATE_IMAGE,
        toggle: GENERATE_IMAGE,
        kind: ToolKind::Read,
        description: "Generate an image from a text prompt with a local image model. The image is shown to the user and saved; the result gives its file path. \
            To edit an image or make a variation of it (one generated earlier or attached by the user), pass its file path in reference_images \
            and describe the wanted result in the prompt.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "prompt": { "type": "string", "description": "Detailed description of the image: subject, style, composition, lighting" },
                "width": { "type": "integer", "description": "Width in pixels (default 1024)" },
                "height": { "type": "integer", "description": "Height in pixels (default 1024)" },
                "reference_images": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Optional file paths of up to 4 images to edit or draw inspiration from"
                }
            },
            "required": ["prompt"]
        }),
    },
    ToolSpec {
        name: ACTIVATE_SKILL,
        toggle: ACTIVATE_SKILL,
        kind: ToolKind::Read,
        description: "Load the full instructions of a skill listed in <available_skills> (or one the user named). \
            Call it as soon as a task matches a skill's description, then follow the instructions it returns.",
        parameters: || json!({
            "type": "object",
            "properties": { "name": { "type": "string", "description": "The skill's name" } },
            "required": ["name"]
        }),
    },
    ToolSpec {
        name: "list_projects",
        toggle: CHAT_HISTORY,
        kind: ToolKind::Read,
        description: "List the user's projects in Hearth (id, name, folder, number of chats, last activity). \
            Use a project's name or id as the `project` filter of list_chats and search_chats.",
        parameters: || json!({ "type": "object", "properties": {} }),
    },
    ToolSpec {
        name: "list_chats",
        toggle: CHAT_HISTORY,
        kind: ToolKind::Read,
        description: "List the user's past conversations in Hearth, most recent first: id, title, project, dates and message count. \
            Covers all projects unless `project` is given. Then use read_chat to see what was said.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "since": { "type": "string", "description": "Only chats active on or after this date: YYYY-MM-DD, or a relative period like `30d`, `6m`, `1y`" },
                "until": { "type": "string", "description": "Only chats active before this date (YYYY-MM-DD or relative)" },
                "project": { "type": "string", "description": "Only chats of this project (name or id from list_projects; `none` for chats without a project). Omit to cover all projects" },
                "limit": { "type": "integer", "description": "Default 50, max 200" },
                "offset": { "type": "integer", "description": "For paging, default 0" },
                "include_subagents": { "type": "boolean", "description": "Include subagent threads (default false)" }
            }
        }),
    },
    ToolSpec {
        name: "search_chats",
        toggle: CHAT_HISTORY,
        kind: ToolKind::Read,
        description: "Full-text search over the user's past conversations (titles and messages), across all projects or within one. Returns matching chats with an excerpt.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "Words to look for" },
                "project": { "type": "string", "description": "Only chats of this project (name or id from list_projects; `none` for chats without a project). Omit to cover all projects" },
                "since": { "type": "string", "description": "YYYY-MM-DD or relative (`30d`, `6m`)" },
                "until": { "type": "string" },
                "limit": { "type": "integer", "description": "Default 20" }
            },
            "required": ["query"]
        }),
    },
    ToolSpec {
        name: "read_chat",
        toggle: CHAT_HISTORY,
        kind: ToolKind::Read,
        description: "Read the messages of one past conversation (user and assistant text; tool calls are summarized). Use offset/limit for long chats.",
        parameters: || json!({
            "type": "object",
            "properties": {
                "chat_id": { "type": "string" },
                "offset": { "type": "integer", "description": "Index of the first message, default 0" },
                "limit": { "type": "integer", "description": "Maximum messages, default 40" },
                "include_tool_output": { "type": "boolean", "description": "Include tool results (default false)" }
            },
            "required": ["chat_id"]
        }),
    },
];
