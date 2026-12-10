//! Builds what the model sees: the system prompt, the tool list and the message history.

use crate::db::chats::{Chat, PermissionMode};
use crate::db::messages::Message;
use crate::db::projects::Project;
use crate::db::settings::Settings;
use crate::ollama::{OllamaFunctionCall, OllamaMessage, OllamaToolCall};
use crate::agents_md;
use crate::skills::{self, Skill};
use crate::tools::{self, ACTIVATE_SKILL, SPAWN_SUBAGENT, ToolKind, WEB, browser};
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

/// What the tool list depends on beyond settings: whether Chrome is connected,
/// and whether the model can see images (for browser screenshots).
#[derive(Debug, Clone, Copy, Default)]
pub struct ToolEnv {
    pub browser: bool,
    pub vision: bool,
}

/// Which tools are offered to the model for this chat.
pub fn available_tools(chat: &Chat, settings: &Settings, skills: &[Skill], env: ToolEnv) -> Vec<Value> {
    tools::all_specs()
        .filter(|spec| settings.tool_enabled(spec.toggle))
        // Browser tools only while the extension is connected; screenshots only for vision models.
        .filter(|spec| !browser::is_browser_tool(spec.name) || env.browser)
        .filter(|spec| spec.name != browser::SCREENSHOT || env.vision)
        .filter(|spec| chat.tool_enabled(spec.toggle))
        // Per the Agent Skills guide, no activation tool when there is nothing to activate.
        .filter(|spec| spec.name != ACTIVATE_SKILL || skills.iter().any(|s| s.discoverable))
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

/// Whether any web tool is both enabled in Settings and not turned off in this chat.
fn web_enabled(chat: &Chat, settings: &Settings) -> bool {
    toggle_on(chat, settings, WEB)
}

/// Whether a tool switch is on both in Settings and in this chat.
fn toggle_on(chat: &Chat, settings: &Settings, toggle: &str) -> bool {
    settings.tool_enabled(toggle) && chat.tool_enabled(toggle)
}

/// The system prompt in two layers. The app layer is built by Hearth from what
/// it knows and discovers (environment, tools, permissions, AGENTS.md, skills);
/// the user layer is what the user wrote (global, project and chat prompts).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptLayers {
    pub app: String,
    pub user: String,
}

impl PromptLayers {
    pub fn join(&self) -> String {
        [self.app.as_str(), self.user.as_str()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n")
    }
}

pub struct PromptInput<'a> {
    pub chat: &'a Chat,
    pub project: Option<&'a Project>,
    pub settings: &'a Settings,
    pub root: &'a Path,
    /// The names of the tools offered to the model.
    pub tools: &'a [String],
    pub skills: &'a [Skill],
}

pub fn tool_names(tools: &[Value]) -> Vec<String> {
    tools.iter().filter_map(|t| t["function"]["name"].as_str().map(str::to_string)).collect()
}

pub fn prompt_layers(input: PromptInput) -> PromptLayers {
    let PromptInput { chat, project, settings, root, tools, skills } = input;
    let has = |name: &str| tools.iter().any(|t| t == name);
    let web = web_enabled(chat, settings);
    let mut app = vec![format!(
        "You are Hearth, a capable AI assistant running locally on the user's computer.\n\
         Be concise and direct. Use Markdown for formatting and fenced code blocks with a language tag.\n\n\
         Environment:\n- Date: {}\n- OS: {}\n- Working directory: {}{}",
        chrono::Local::now().format("%A %Y-%m-%d %H:%M"),
        std::env::consts::OS,
        root.display(),
        project.map(|p| format!("\n- Project: {}", p.name)).unwrap_or_default(),
    )];

    if !tools.is_empty() {
        app.push(format!(
            "Tools:\nYou can use tools to read and search files, edit code, run shell commands{}. \
             Inspect before you change things, prefer small targeted edits (edit_file) over rewriting whole files, \
             and verify your work (e.g. run tests) when it makes sense. Relative paths resolve from the working directory. \
             When the user mentions a file as @path, it is a path relative to the working directory: read it when it matters. \
             When the task is done, reply with a short summary of what you did.\n{}",
            if web { " and search the web" } else { "" },
            permission_note(chat.permission_mode),
        ));
    }
    if !web {
        app.push("Web access is disabled for this chat.".to_string());
    }
    if tools::CHAT_HISTORY_TOOLS.iter().any(|t| has(t)) {
        app.push(
            "Chat history:\nYou can explore the user's past conversations in Hearth (not this one): list_projects shows the projects; \
             list_chats and search_chats find chats across all projects, or within one with their `project` filter; \
             read_chat reads a conversation (page with offset for long ones). Cite chats by title and date."
                .to_string(),
        );
    }
    // Global AGENTS.md applies everywhere; project files only to chats in a project.
    let project_root = project.map(|_| root);
    let nested = project_root.map(agents_md::nested).unwrap_or_default();
    if let Some(section) = agents_md::prompt_section(&agents_md::discover(project_root), &nested, project_root) {
        app.push(section);
    }
    if tools.iter().any(|t| browser::is_browser_tool(t)) {
        app.push(browser::prompt_section(has(browser::SCREENSHOT)));
    }
    if has(ACTIVATE_SKILL) {
        if let Some(catalog) = skills::catalog(skills) {
            app.push(catalog);
        }
    }

    let mut user = Vec::new();
    if !settings.global_system_prompt.trim().is_empty() {
        user.push(settings.global_system_prompt.trim().to_string());
    }
    if let Some(project) = project.filter(|p| !p.instructions.trim().is_empty()) {
        user.push(format!("Project instructions:\n{}", project.instructions.trim()));
    }
    if !chat.system_prompt.trim().is_empty() {
        user.push(chat.system_prompt.trim().to_string());
    }
    PromptLayers { app: app.join("\n\n"), user: user.join("\n\n") }
}

/// Skills the user can mention as `$name` in this chat (none when skills are off).
pub fn mentionable_skills(chat: &Chat, settings: &Settings, skills: Vec<Skill>) -> Vec<Skill> {
    if toggle_on(chat, settings, ACTIVATE_SKILL) { skills } else { Vec::new() }
}

/// A user message as the model sees it: `$skill` mentions bring in the skill's instructions.
fn user_content(message: &Message, images_dir: Option<&Path>, skills: &[Skill]) -> String {
    let mut content = with_attachment_paths(message, images_dir);
    for skill in skills::mentions(&message.content, skills) {
        if let Ok(text) = skills::content(skill) {
            content.push_str(&format!("\n\n[The user invoked the skill ${}. Follow its instructions:]\n{text}", skill.name));
        }
    }
    content
}

/// Tool results that carry images (browser screenshots) keep them for this many of the latest ones.
const MAX_SCREENSHOTS_IN_CONTEXT: usize = 2;

/// With `images_dir` set (image generation on), user messages also list the file
/// paths of their attached images so the model can use them as references.
pub fn to_ollama_messages(system: String, history: &[Message], images_dir: Option<&Path>, skills: &[Skill]) -> Vec<OllamaMessage> {
    // Screenshots are big: only the most recent ones are sent again.
    let mut screenshots_left = MAX_SCREENSHOTS_IN_CONTEXT;
    let keep_images: Vec<bool> = history
        .iter()
        .rev()
        .map(|m| {
            if m.role != "tool" || m.images.is_empty() {
                return true;
            }
            let keep = screenshots_left > 0;
            screenshots_left = screenshots_left.saturating_sub(1);
            keep
        })
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let mut out = vec![OllamaMessage { role: "system".into(), content: system, ..Default::default() }];
    out.extend(history.iter().zip(keep_images).map(|(m, keep)| OllamaMessage {
        role: m.role.clone(),
        content: match m.role.as_str() {
            "user" => user_content(m, images_dir, skills),
            "tool" if !keep => format!("{}\n[The image of this older screenshot was removed to save context.]", m.content),
            _ => m.content.clone(),
        },
        images: if keep { m.images.clone() } else { Vec::new() },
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
            disabled_tools: if web { vec![] } else { vec![WEB.to_string()] },
            created_at: 0,
            updated_at: 0,
        }
    }

    fn names(tools: &[Value]) -> Vec<String> {
        tools.iter().map(|t| t["function"]["name"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn read_only_hides_write_tools_and_chat_can_disable_tools() {
        let settings = Settings::default();
        let tools = names(&available_tools(&chat(PermissionMode::ReadOnly, false), &settings, &[], ToolEnv::default()));
        assert!(tools.contains(&"read_file".to_string()));
        assert!(!tools.contains(&"bash".to_string()));
        assert!(!tools.contains(&"web_search".to_string()) && !tools.contains(&"web_fetch".to_string()));

        let tools = names(&available_tools(&chat(PermissionMode::FullAccess, true), &settings, &[], ToolEnv::default()));
        assert!(tools.contains(&"bash".to_string()) && tools.contains(&"web_search".to_string()) && tools.contains(&"web_fetch".to_string()));
    }

    #[test]
    fn disabled_tools_are_not_offered() {
        let settings = Settings { enabled_tools: vec!["read_file".into()], ..Default::default() };
        assert_eq!(names(&available_tools(&chat(PermissionMode::FullAccess, true), &settings, &[], ToolEnv::default())), vec!["read_file"]);
    }

    #[test]
    fn image_tool_is_offered_only_when_an_image_model_is_set() {
        let chat = chat(PermissionMode::ReadOnly, false);
        let off = names(&available_tools(&chat, &Settings::default(), &[], ToolEnv::default()));
        assert!(!off.contains(&tools::GENERATE_IMAGE.to_string()));

        let settings = Settings { image_model: "flux2-klein-4b".into(), ..Default::default() };
        assert!(names(&available_tools(&chat, &settings, &[], ToolEnv::default())).contains(&tools::GENERATE_IMAGE.to_string()));
    }

    #[test]
    fn browser_tools_need_the_extension_and_screenshots_need_vision() {
        let settings = Settings::default();
        let chat = chat(PermissionMode::FullAccess, true);
        let offline = names(&available_tools(&chat, &settings, &[], ToolEnv { browser: false, vision: true }));
        assert!(!offline.iter().any(|t| t.starts_with("browser_")));
        let blind = names(&available_tools(&chat, &settings, &[], ToolEnv { browser: true, vision: false }));
        assert!(blind.contains(&"browser_click".to_string()) && !blind.contains(&"browser_screenshot".to_string()));
        let full = names(&available_tools(&chat, &settings, &[], ToolEnv { browser: true, vision: true }));
        assert!(full.contains(&"browser_screenshot".to_string()));
        let layers = prompt_layers(PromptInput { chat: &chat, project: None, settings: &settings, root: Path::new("/tmp"), tools: &full, skills: &[] });
        assert!(layers.app.contains("Browser:") && layers.app.contains("browser_screenshot"));

        // Read-only chats can look at pages but not act on them.
        let read_only = names(&available_tools(&chat_ro(), &settings, &[], ToolEnv { browser: true, vision: true }));
        assert!(read_only.contains(&"browser_snapshot".to_string()) && !read_only.contains(&"browser_click".to_string()));
    }

    fn chat_ro() -> Chat {
        chat(PermissionMode::ReadOnly, true)
    }

    #[test]
    fn only_the_latest_screenshots_are_sent_to_the_model() {
        let shot = |i: usize| {
            let mut m = Message::new("c", "tool");
            m.content = format!("shot {i}");
            m.images = vec![format!("img{i}")];
            m
        };
        let history: Vec<Message> = (0..4).map(shot).collect();
        let out = to_ollama_messages(String::new(), &history, None, &[]);
        let with_images: Vec<bool> = out[1..].iter().map(|m| !m.images.is_empty()).collect();
        assert_eq!(with_images, vec![false, false, true, true]);
        assert!(out[1].content.contains("removed to save context"));
    }

    #[test]
    fn system_prompt_layers_global_and_chat_prompts() {
        let settings = Settings { global_system_prompt: "GLOBAL".into(), ..Default::default() };
        let chat = chat(PermissionMode::AskForWrite, false);
        let tools = vec!["read_file".to_string()];
        let layers = prompt_layers(PromptInput { chat: &chat, project: None, settings: &settings, root: Path::new("/tmp"), tools: &tools, skills: &[] });
        assert!(layers.app.contains("Web access is disabled") && !layers.app.contains("GLOBAL"));
        let prompt = layers.join();
        let global = prompt.find("GLOBAL").unwrap();
        let chat_prompt = prompt.find("Be brief").unwrap();
        assert!(prompt.find("Web access").unwrap() < global && global < chat_prompt);
    }
}
