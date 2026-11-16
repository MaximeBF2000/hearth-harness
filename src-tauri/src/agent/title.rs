//! Generates a short chat title after the first exchange.

use super::Runtime;
use super::events::AgentEvent;
use crate::db::chats::ChatPatch;
use crate::ollama::{ChatRequest, OllamaMessage};
use serde_json::json;

const MAX_TITLE_CHARS: usize = 60;
const TITLE_MAX_TOKENS: u32 = 24;
const EXCERPT_CHARS: usize = 1500;

pub async fn maybe_generate(rt: &Runtime, chat_id: &str) {
    let Ok(settings) = rt.db.get_settings() else { return };
    let Ok(chat) = rt.db.get_chat(chat_id) else { return };
    if !settings.auto_title || chat.parent_chat_id.is_some() {
        return;
    }
    let messages = rt.db.list_messages(chat_id).unwrap_or_default();
    let user_turns: Vec<_> = messages.iter().filter(|m| m.role == "user").collect();
    if user_turns.len() != 1 {
        return; // Only title a chat after its first exchange.
    }
    let excerpt: String = user_turns[0].content.chars().take(EXCERPT_CHARS).collect();

    let caps = rt.capabilities(&chat.model).await;
    let request = ChatRequest {
        model: chat.model.clone(),
        messages: vec![
            OllamaMessage {
                role: "system".into(),
                content: "Write a short title (2 to 6 words) summarizing the user's request. Reply with the title only, no quotes, no punctuation at the end.".into(),
                ..Default::default()
            },
            OllamaMessage { role: "user".into(), content: excerpt, ..Default::default() },
        ],
        tools: vec![],
        think: caps.iter().any(|c| c == "thinking").then_some(false),
        format: None,
        options: json!({ "num_predict": TITLE_MAX_TOKENS, "temperature": 0.2 }),
        stream: false,
    };
    let Ok(ollama) = rt.ollama() else { return };
    let Ok(raw) = ollama.complete(request).await else { return };
    let title = clean_title(&raw);
    if title.is_empty() {
        return;
    }
    if let Ok(chat) = rt.db.update_chat(chat_id, ChatPatch { title: Some(title), ..Default::default() }) {
        AgentEvent::ChatUpdated { chat }.send(rt);
    }
}

fn clean_title(raw: &str) -> String {
    // Some models still leak reasoning tags; keep the last meaningful line.
    let without_think = raw.rsplit("</think>").next().unwrap_or(raw);
    let line = without_think.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or_default();
    line.trim_matches(|c: char| c == '"' || c == '\'' || c == '*' || c == '#' || c == '.' || c.is_whitespace())
        .trim_start_matches("Title:")
        .trim()
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::clean_title;

    #[test]
    fn cleans_model_output() {
        assert_eq!(clean_title("\"Refactor auth flow.\""), "Refactor auth flow");
        assert_eq!(clean_title("<think>hmm</think>\n\nFix login bug"), "Fix login bug");
    }
}
