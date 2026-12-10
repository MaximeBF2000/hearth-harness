//! Chat history tools: let the agent explore the user's past conversations.
//!
//! One switch ("Chat history") covers several small tools, because small local
//! models handle focused tools with simple arguments far better than one tool
//! with many modes: `list_projects`, then `list_chats` / `search_chats` (across
//! every project, or within one with the `project` filter), then `read_chat`.
//! The current chat and its subagent threads are never included.

use crate::db::chats::Chat;
use crate::db::messages::Message;
use crate::db::projects::Project;
use crate::db::{Db, now_ms};
use crate::search;
use crate::tools::{ToolOutput, arg_bool, arg_str, arg_u64};
use chrono::{Local, NaiveDate, TimeZone};
use serde_json::{Value, json};
use std::collections::HashMap;

const MS_PER_DAY: i64 = 86_400_000;
const DEFAULT_LIST_LIMIT: usize = 50;
const MAX_LIST_LIMIT: usize = 200;
const DEFAULT_SEARCH_LIMIT: usize = 20;
const DEFAULT_READ_LIMIT: usize = 40;
const MAX_MESSAGE_CHARS: usize = 4_000;
const MAX_TOOL_OUTPUT_CHARS: usize = 1_500;

pub fn execute(db: &Db, current: &Chat, name: &str, args: &Value) -> ToolOutput {
    let result = match name {
        "list_projects" => list_projects(db, current),
        "list_chats" => list(db, current, args),
        "search_chats" => search(db, current, args),
        "read_chat" => read(db, current, args),
        _ => return ToolOutput::error(format!("Unknown tool: {name}")),
    };
    result.unwrap_or_else(|e| e)
}

type ToolResult = Result<ToolOutput, ToolOutput>;

// ---------- Helpers ----------

/// Parses `YYYY-MM-DD` (local midnight) or a relative period (`30d`, `2w`, `6m`, `1y`) into epoch ms.
pub fn parse_date(raw: &str, now: i64) -> Option<i64> {
    let raw = raw.trim().to_ascii_lowercase();
    if let Ok(date) = NaiveDate::parse_from_str(&raw, "%Y-%m-%d") {
        return Local.from_local_datetime(&date.and_hms_opt(0, 0, 0)?).earliest().map(|d| d.timestamp_millis());
    }
    let unit_at = raw.find(|c: char| !c.is_ascii_digit())?;
    let amount: i64 = raw[..unit_at].parse().ok()?;
    let days = match raw[unit_at..].trim() {
        "d" | "day" | "days" => 1,
        "w" | "week" | "weeks" => 7,
        "m" | "month" | "months" => 30,
        "y" | "year" | "years" => 365,
        _ => return None,
    };
    Some(now - amount * days * MS_PER_DAY)
}

fn date_arg(args: &Value, key: &str) -> Result<Option<i64>, ToolOutput> {
    match args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(raw) => parse_date(raw, now_ms())
            .map(Some)
            .ok_or_else(|| ToolOutput::error(format!("`{key}` must be YYYY-MM-DD or a period like 30d, 6m, 1y (got `{raw}`)"))),
    }
}

fn day(ms: i64) -> String {
    Local.timestamp_millis_opt(ms).single().map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default()
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_string();
    }
    let cut: String = text.chars().take(max).collect();
    format!("{cut}…")
}

fn one_line(text: &str, max: usize) -> String {
    clip(&text.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

/// Strips text files inlined by the composer (`<file name=…>…</file>`) to their names.
fn without_inlined_files(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("<file name=\"") {
        out.push_str(&rest[..start]);
        let after = &rest[start..];
        let name_end = after[12..].find('"').map(|i| i + 12).unwrap_or(after.len());
        let name = &after[12..name_end.min(after.len())];
        match after.find("</file>") {
            Some(end) => {
                out.push_str(&format!("[attached file {name}]"));
                rest = &after[end + 7..];
            }
            None => {
                rest = after;
                break;
            }
        }
    }
    out.push_str(rest);
    out
}

struct Context {
    chats: Vec<Chat>,
    projects: Vec<Project>,
    counts: HashMap<String, usize>,
}

impl Context {
    fn load(db: &Db, current: &Chat) -> Result<Self, ToolOutput> {
        let fail = |e: anyhow::Error| ToolOutput::error(e.to_string());
        let chats = db
            .list_chats()
            .map_err(fail)?
            .into_iter()
            .filter(|c| c.id != current.id && c.parent_chat_id.as_deref() != Some(current.id.as_str()))
            .collect();
        let projects = db.list_projects().map_err(fail)?;
        let counts = db.message_counts().map_err(fail)?;
        Ok(Self { chats, projects, counts })
    }

    fn project_name(&self, chat: &Chat) -> &str {
        chat.project_id
            .as_ref()
            .and_then(|id| self.projects.iter().find(|p| &p.id == id))
            .map(|p| p.name.as_str())
            .unwrap_or("none")
    }

    fn header(&self, chat: &Chat) -> String {
        let mut line = format!(
            "[{}] \"{}\" — project: {} — {}",
            chat.id,
            chat.title,
            self.project_name(chat),
            day(chat.created_at)
        );
        if day(chat.updated_at) != day(chat.created_at) {
            line.push_str(&format!(" → {}", day(chat.updated_at)));
        }
        line.push_str(&format!(" — {} messages", self.counts.get(&chat.id).copied().unwrap_or(0)));
        if chat.parent_chat_id.is_some() {
            line.push_str(" — subagent thread");
        }
        line
    }

    /// Resolves the `project` argument: a project id or name (exact name first,
    /// then a unique partial match), or `none` for chats without a project.
    /// `Ok(None)` means no filter (all projects).
    fn project_filter(&self, args: &Value) -> Result<Option<Option<String>>, ToolOutput> {
        let Some(raw) = args.get("project").and_then(Value::as_str).map(str::trim).filter(|p| !p.is_empty()) else {
            return Ok(None);
        };
        let needle = raw.to_lowercase();
        if needle == "none" {
            return Ok(Some(None));
        }
        if let Some(p) = self.projects.iter().find(|p| p.id == raw || p.name.to_lowercase() == needle) {
            return Ok(Some(Some(p.id.clone())));
        }
        let partial: Vec<&Project> = self.projects.iter().filter(|p| p.name.to_lowercase().contains(&needle)).collect();
        match partial.as_slice() {
            [one] => Ok(Some(Some(one.id.clone()))),
            [] => Err(ToolOutput::error(format!("No project matches `{raw}`. Use list_projects to see them."))),
            many => Err(ToolOutput::error(format!(
                "`{raw}` matches several projects: {}. Pass the exact name or id.",
                many.iter().map(|p| format!("{} ({})", p.name, p.id)).collect::<Vec<_>>().join(", ")
            ))),
        }
    }

    /// Chats matching the date / project filters, most recent first.
    fn filtered(&self, args: &Value) -> Result<Vec<&Chat>, ToolOutput> {
        let since = date_arg(args, "since")?;
        let until = date_arg(args, "until")?;
        let project = self.project_filter(args)?;
        let subagents = arg_bool(args, "include_subagents");
        Ok(self
            .chats
            .iter()
            .filter(|c| subagents || c.parent_chat_id.is_none())
            .filter(|c| since.is_none_or(|s| c.updated_at >= s))
            .filter(|c| until.is_none_or(|u| c.created_at < u))
            .filter(|c| project.as_ref().is_none_or(|p| &c.project_id == p))
            .collect())
    }
}

fn page(args: &Value, default: usize, max: usize) -> (usize, usize) {
    let offset = arg_u64(args, "offset").unwrap_or(0) as usize;
    let limit = (arg_u64(args, "limit").unwrap_or(default as u64) as usize).clamp(1, max);
    (offset, limit)
}

// ---------- Tools ----------

fn list_projects(db: &Db, current: &Chat) -> ToolResult {
    let ctx = Context::load(db, current)?;
    let mut lines: Vec<String> = ctx
        .projects
        .iter()
        .map(|p| {
            let chats: Vec<&Chat> = ctx.chats.iter().filter(|c| c.parent_chat_id.is_none() && c.project_id.as_ref() == Some(&p.id)).collect();
            let last = chats.iter().map(|c| c.updated_at).max().map(|t| format!(", last active {}", day(t))).unwrap_or_default();
            let hidden = if p.hidden { " (hidden)" } else { "" };
            format!("[{}] \"{}\"{hidden} — {} — {} chats{last}", p.id, p.name, p.root_path, chats.len())
        })
        .collect();
    let loose = ctx.chats.iter().filter(|c| c.parent_chat_id.is_none() && c.project_id.is_none()).count();
    lines.push(format!("Chats without a project (project: \"none\"): {loose}"));
    Ok(ToolOutput::ok(lines.join("\n"), json!({ "count": ctx.projects.len() })))
}

fn list(db: &Db, current: &Chat, args: &Value) -> ToolResult {
    let ctx = Context::load(db, current)?;
    let chats = ctx.filtered(args)?;
    let (offset, limit) = page(args, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
    let shown: Vec<String> = chats.iter().skip(offset).take(limit).map(|c| ctx.header(c)).collect();
    if shown.is_empty() {
        return Ok(ToolOutput::ok("No conversations match.", json!({ "count": 0, "total": chats.len() })));
    }
    let mut text = format!("{} conversations match (showing {}-{}):\n", chats.len(), offset + 1, offset + shown.len());
    text.push_str(&shown.join("\n"));
    if offset + shown.len() < chats.len() {
        text.push_str(&format!("\nnext_offset: {}", offset + shown.len()));
    }
    Ok(ToolOutput::ok(text, json!({ "count": shown.len(), "total": chats.len() })))
}

fn search(db: &Db, current: &Chat, args: &Value) -> ToolResult {
    let query = arg_str(args, "query")?;
    let ctx = Context::load(db, current)?;
    let allowed: HashMap<&str, &Chat> = ctx.filtered(&json!({
        "since": args.get("since"), "until": args.get("until"), "project": args.get("project"), "include_subagents": true
    }))?
    .into_iter()
    .map(|c| (c.id.as_str(), c))
    .collect();
    let limit = (arg_u64(args, "limit").unwrap_or(DEFAULT_SEARCH_LIMIT as u64) as usize).clamp(1, MAX_LIST_LIMIT);
    let hits = search::search_chats(db, query, limit * 3).map_err(|e| ToolOutput::error(e.to_string()))?;
    let lines: Vec<String> = hits
        .iter()
        .filter_map(|hit| {
            let chat = allowed.get(hit.chat_id.as_str())?;
            let snippet = hit
                .snippet
                .as_deref()
                .map(|s| format!("\n    …{}…", one_line(&s.replace(['\u{E000}', '\u{E001}'], "**"), 300)))
                .unwrap_or_default();
            Some(format!("{}{snippet}", ctx.header(chat)))
        })
        .take(limit)
        .collect();
    if lines.is_empty() {
        return Ok(ToolOutput::ok(format!("No conversations match \"{query}\"."), json!({ "count": 0 })));
    }
    Ok(ToolOutput::ok(lines.join("\n"), json!({ "count": lines.len() })))
}

fn tool_call_summary(message: &Message) -> String {
    message
        .tool_calls
        .iter()
        .map(|c| {
            let args = c.arguments.as_object().map(|o| {
                o.iter().map(|(k, v)| format!("{k}={}", one_line(&v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()), 80))).collect::<Vec<_>>().join(", ")
            });
            format!("[called {}({})]", c.name, args.unwrap_or_default())
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn read(db: &Db, current: &Chat, args: &Value) -> ToolResult {
    let chat_id = arg_str(args, "chat_id")?.trim();
    let ctx = Context::load(db, current)?;
    let Some(chat) = ctx.chats.iter().find(|c| c.id == chat_id) else {
        return Err(ToolOutput::error(format!("No chat with id `{chat_id}` (the current chat cannot be read)")));
    };
    let with_tools = arg_bool(args, "include_tool_output");
    let messages = db.list_messages(chat_id).map_err(|e| ToolOutput::error(e.to_string()))?;
    let (offset, limit) = page(args, DEFAULT_READ_LIMIT, MAX_LIST_LIMIT);

    let mut out = vec![ctx.header(chat)];
    if !chat.system_prompt.trim().is_empty() {
        out.push(format!("Chat system prompt: {}", clip(&chat.system_prompt, 500)));
    }
    let mut shown = 0;
    for (i, m) in messages.iter().enumerate().skip(offset).take(limit) {
        shown += 1;
        let when = Local.timestamp_millis_opt(m.created_at).single().map(|d| d.format("%Y-%m-%d %H:%M").to_string()).unwrap_or_default();
        let body = match m.role.as_str() {
            "tool" if !with_tools => continue,
            "tool" => clip(&m.content, MAX_TOOL_OUTPUT_CHARS),
            "user" => clip(&without_inlined_files(&m.content), MAX_MESSAGE_CHARS),
            _ => {
                let calls = tool_call_summary(m);
                [clip(&m.content, MAX_MESSAGE_CHARS), calls].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n")
            }
        };
        let role = m.tool_name.as_ref().map(|t| format!("tool result ({t})")).unwrap_or_else(|| m.role.clone());
        let images = if m.images.is_empty() { String::new() } else { format!(" [{} image(s) attached]", m.images.len()) };
        out.push(format!("--- #{i} {role} · {when}{images}\n{body}"));
    }
    if offset + shown < messages.len() {
        out.push(format!("next_offset: {}", offset + shown));
    }
    Ok(ToolOutput::ok(out.join("\n\n"), json!({ "chatId": chat_id, "title": chat.title, "count": shown, "total": messages.len() })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::chats::NewChat;
    use crate::db::projects::ProjectInput;

    #[test]
    fn parses_absolute_and_relative_dates() {
        let now = 1_000 * MS_PER_DAY;
        assert_eq!(parse_date("30d", now), Some(970 * MS_PER_DAY));
        assert_eq!(parse_date("6m", now), Some(820 * MS_PER_DAY));
        assert_eq!(parse_date("1 year", now), Some(635 * MS_PER_DAY));
        assert!(parse_date("2026-01-15", now).is_some());
        assert!(parse_date("yesterday", now).is_none());
    }

    #[test]
    fn strips_inlined_files() {
        assert_eq!(without_inlined_files("<file name=\"a.rs\">\nfn main(){}\n</file>\n\nfix it"), "[attached file a.rs]\n\nfix it");
    }

    #[test]
    fn tools_explore_other_chats_but_not_the_current_one() {
        let db = Db::open_in_memory().unwrap();
        let project = db.create_project(ProjectInput { name: "Atlas".into(), root_path: "/tmp".into(), instructions: String::new() }).unwrap();
        let old = db.create_chat(NewChat { project_id: Some(project.id), title: Some("Fix login bug".into()), model: "qwen".into(), ..Default::default() }).unwrap();
        let current = db.create_chat(NewChat { title: Some("Analysis".into()), model: "qwen".into(), ..Default::default() }).unwrap();
        for (role, text) in [("user", "The login form crashes on submit"), ("assistant", "Fixed the null session check.")] {
            let mut m = Message::new(&old.id, role);
            m.content = text.into();
            db.insert_message(&m).unwrap();
        }

        let listed = execute(&db, &current, "list_chats", &json!({ "since": "30d" })).content;
        assert!(listed.contains("Fix login bug") && listed.contains("project: Atlas") && !listed.contains("Analysis"));

        let projects = execute(&db, &current, "list_projects", &json!({})).content;
        assert!(projects.contains("\"Atlas\"") && projects.contains("1 chats") && projects.contains("(project: \"none\"): 0"));

        assert_eq!(execute(&db, &current, "list_chats", &json!({ "project": "none" })).content, "No conversations match.");
        assert!(execute(&db, &current, "list_chats", &json!({ "project": "atl" })).content.contains("Fix login bug"));
        assert!(execute(&db, &current, "list_chats", &json!({ "project": "nope" })).content.starts_with("Error"));
        let found = execute(&db, &current, "search_chats", &json!({ "query": "login", "project": "Atlas" })).content;
        assert!(found.contains("Fix login bug"));

        let read = execute(&db, &current, "read_chat", &json!({ "chat_id": old.id })).content;
        assert!(read.contains("#0 user") && read.contains("#1 assistant"));
        assert!(execute(&db, &current, "read_chat", &json!({ "chat_id": current.id })).content.starts_with("Error"));

    }
}
