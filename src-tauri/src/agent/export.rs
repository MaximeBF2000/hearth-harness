//! Chat export to Markdown or JSON.

use crate::db::chats::Chat;
use crate::db::messages::Message;
use serde_json::json;

const MAX_EXPORTED_TOOL_OUTPUT: usize = 4000;

pub fn to_json(chat: &Chat, messages: &[Message]) -> String {
    serde_json::to_string_pretty(&json!({ "chat": chat, "messages": messages })).unwrap_or_default()
}

fn time(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_default()
}

fn clip(text: &str) -> String {
    if text.len() <= MAX_EXPORTED_TOOL_OUTPUT {
        return text.to_string();
    }
    let mut cut = MAX_EXPORTED_TOOL_OUTPUT;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}\n… [truncated]", &text[..cut])
}

pub fn to_markdown(chat: &Chat, messages: &[Message]) -> String {
    let mut out = format!("# {}\n\n_Model: {} · Exported {}_\n\n", chat.title, chat.model, time(chrono::Utc::now().timestamp_millis()));
    for msg in messages {
        match msg.role.as_str() {
            "user" => out.push_str(&format!("## 🧑 User · {}\n\n{}\n\n", time(msg.created_at), msg.content)),
            "assistant" => {
                out.push_str(&format!("## 🔥 Assistant · {}\n\n", time(msg.created_at)));
                if !msg.thinking.is_empty() {
                    out.push_str(&format!("<details><summary>Thinking</summary>\n\n{}\n\n</details>\n\n", msg.thinking));
                }
                if !msg.content.is_empty() {
                    out.push_str(&format!("{}\n\n", msg.content));
                }
                for call in &msg.tool_calls {
                    let args = serde_json::to_string_pretty(&call.arguments).unwrap_or_default();
                    out.push_str(&format!("**Tool call: `{}`**\n\n```json\n{args}\n```\n\n", call.name));
                }
            }
            "tool" => {
                let name = msg.tool_name.as_deref().unwrap_or("tool");
                out.push_str(&format!("<details><summary>Result of {name}</summary>\n\n```\n{}\n```\n\n</details>\n\n", clip(&msg.content)));
            }
            _ => {}
        }
    }
    out
}
