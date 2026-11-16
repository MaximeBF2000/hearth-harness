//! Builds what the model sees: the system prompt, the tool list and the message history.

use crate::db::chats::{Chat, PermissionMode};
use crate::db::messages::Message;
use crate::db::projects::Project;
use crate::db::settings::Settings;
use crate::ollama::{OllamaFunctionCall, OllamaMessage, OllamaToolCall};
use crate::tools::{self, SPAWN_SUBAGENT, ToolKind, WEB_TOOLS};
use serde_json::Value;
use std::path::Path;

/// Project instruction files picked up automatically from the root folder.
const INSTRUCTION_FILES: [&str; 2] = ["AGENTS.md", "CLAUDE.md"];
const MAX_INSTRUCTION_FILE_CHARS: usize = 20_000;

/// Which tools are offered to the model for this chat.
pub fn available_tools(chat: &Chat, settings: &Settings) -> Vec<Value> {
    tools::SPECS
        .iter()
        .filter(|spec| settings.tool_enabled(spec.name))
        .filter(|spec| chat.web_search || !WEB_TOOLS.contains(&spec.name))
        .filter(|spec| chat.permission_mode != PermissionMode::ReadOnly || spec.kind == ToolKind::Read)
        // Subagents cannot spawn further subagents, which keeps recursion bounded.
        .filter(|spec| spec.name != SPAWN_SUBAGENT || chat.parent_chat_id.is_none())
        .map(tools::ollama_definition)
        .collect()
}

fn with_attachment_paths(message: &Message, images_dir: Option<&Path>) -> String {
    let Some(dir) = images_dir.filter(|_| !message.images.is_empty()) else { return message.content.clone() };
    let paths: Vec<String> = tools::image::attachment_paths(dir, &message.id, &message.images)
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    format!("{}\n\n[Attached image files: {}]", message.content, paths.join(", "))
}

fn permission_note(mode: PermissionMode) -> &'static str {
    match mode {
        PermissionMode::ReadOnly => "Read-only mode: you can inspect files but cannot modify anything or run commands. Explain the changes you would make instead.",
        PermissionMode::AskForWrite => "Writes and shell commands require the user's approval; they are asked automatically when you call the tool.",
        PermissionMode::Auto => "Writes and shell commands are reviewed automatically for safety before running.",
        PermissionMode::FullAccess => "You have full access: writes and shell commands run without confirmation. Be careful with destructive operations.",
    }
}

fn read_instruction_file(root: &Path) -> Option<(String, String)> {
    INSTRUCTION_FILES.iter().find_map(|name| {
        let text = std::fs::read_to_string(root.join(name)).ok()?;
        Some((name.to_string(), text.chars().take(MAX_INSTRUCTION_FILE_CHARS).collect()))
    })
}

pub fn system_prompt(chat: &Chat, project: Option<&Project>, settings: &Settings, root: &Path, has_tools: bool) -> String {
    let mut sections = vec![format!(
        "You are Hearth, a capable AI assistant running locally on the user's computer.\n\
         Be concise and direct. Use Markdown for formatting and fenced code blocks with a language tag.\n\n\
         Environment:\n- Date: {}\n- OS: {}\n- Working directory: {}{}",
        chrono::Local::now().format("%A %Y-%m-%d %H:%M"),
        std::env::consts::OS,
        root.display(),
        project.map(|p| format!("\n- Project: {}", p.name)).unwrap_or_default(),
    )];

    if has_tools {
        sections.push(format!(
            "Tools:\nYou can use tools to read and search files, edit code, run shell commands{}. \
             Inspect before you change things, prefer small targeted edits (edit_file) over rewriting whole files, \
             and verify your work (e.g. run tests) when it makes sense. Relative paths resolve from the working directory. \
             When the task is done, reply with a short summary of what you did.\n{}",
            if chat.web_search { " and search the web" } else { "" },
            permission_note(chat.permission_mode),
        ));
    }
    if !chat.web_search {
        sections.push("Web access is disabled for this chat.".to_string());
    }
    if !settings.global_system_prompt.trim().is_empty() {
        sections.push(settings.global_system_prompt.trim().to_string());
    }
    if let Some(project) = project.filter(|p| !p.instructions.trim().is_empty()) {
        sections.push(format!("Project instructions:\n{}", project.instructions.trim()));
    }
    if project.is_some() {
        if let Some((name, text)) = read_instruction_file(root) {
            sections.push(format!("Contents of {name} in the project root:\n{text}"));
        }
    }
    if !chat.system_prompt.trim().is_empty() {
        sections.push(chat.system_prompt.trim().to_string());
    }
    sections.join("\n\n")
}

/// With `images_dir` set (image generation on), user messages also list the file
/// paths of their attached images so the model can use them as references.
pub fn to_ollama_messages(system: String, history: &[Message], images_dir: Option<&Path>) -> Vec<OllamaMessage> {
    let mut out = vec![OllamaMessage { role: "system".into(), content: system, ..Default::default() }];
    out.extend(history.iter().map(|m| OllamaMessage {
        role: m.role.clone(),
        content: with_attachment_paths(m, images_dir),
        images: m.images.clone(),
        tool_calls: m
            .tool_calls
            .iter()
            .map(|c| OllamaToolCall { function: OllamaFunctionCall { name: c.name.clone(), arguments: c.arguments.clone() } })
            .collect(),
        tool_name: m.tool_name.clone(),
        // Previous reasoning is intentionally not sent back: it wastes context.
        thinking: String::new(),
    }));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(mode: PermissionMode, web: bool) -> Chat {
        Chat {
            id: "c".into(),
            project_id: None,
            parent_chat_id: None,
            title: String::new(),
            system_prompt: "Be brief".into(),
            model: "m".into(),
            permission_mode: mode,
            web_search: web,
            created_at: 0,
            updated_at: 0,
        }
    }

    fn names(tools: &[Value]) -> Vec<String> {
        tools.iter().map(|t| t["function"]["name"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn read_only_hides_write_tools_and_web_toggle_hides_web_tools() {
        let settings = Settings::default();
        let tools = names(&available_tools(&chat(PermissionMode::ReadOnly, false), &settings));
        assert!(tools.contains(&"read_file".to_string()));
        assert!(!tools.contains(&"bash".to_string()));
        assert!(!tools.contains(&"web_search".to_string()));

        let tools = names(&available_tools(&chat(PermissionMode::FullAccess, true), &settings));
        assert!(tools.contains(&"bash".to_string()) && tools.contains(&"web_search".to_string()));
    }

    #[test]
    fn disabled_tools_are_not_offered() {
        let settings = Settings { enabled_tools: vec!["read_file".into()], ..Default::default() };
        assert_eq!(names(&available_tools(&chat(PermissionMode::FullAccess, true), &settings)), vec!["read_file"]);
    }

    #[test]
    fn image_tool_is_offered_only_when_an_image_model_is_set() {
        let chat = chat(PermissionMode::ReadOnly, false);
        let off = names(&available_tools(&chat, &Settings::default()));
        assert!(!off.contains(&tools::GENERATE_IMAGE.to_string()));

        let settings = Settings { image_model: "flux2-klein-4b".into(), ..Default::default() };
        assert!(names(&available_tools(&chat, &settings)).contains(&tools::GENERATE_IMAGE.to_string()));
    }

    #[test]
    fn system_prompt_layers_global_and_chat_prompts() {
        let settings = Settings { global_system_prompt: "GLOBAL".into(), ..Default::default() };
        let prompt = system_prompt(&chat(PermissionMode::AskForWrite, false), None, &settings, Path::new("/tmp"), true);
        let global = prompt.find("GLOBAL").unwrap();
        let chat_prompt = prompt.find("Be brief").unwrap();
        assert!(global < chat_prompt);
        assert!(prompt.contains("Web access is disabled"));
    }
}
