use super::{Db, new_id, now_ms};
use anyhow::Result;
use rusqlite::{Row, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub chat_id: String,
    /// "user" | "assistant" | "tool"
    pub role: String,
    pub content: String,
    pub thinking: String,
    pub thinking_ms: i64,
    pub tool_calls: Vec<ToolCall>,
    pub tool_call_id: Option<String>,
    pub tool_name: Option<String>,
    /// Display-only information about a tool run (status, duration, details).
    pub tool_meta: Option<Value>,
    /// Base64-encoded images attached to a user message.
    pub images: Vec<String>,
    pub created_at: i64,
}

impl Message {
    pub fn new(chat_id: &str, role: &str) -> Self {
        Self {
            id: new_id(),
            chat_id: chat_id.to_string(),
            role: role.to_string(),
            content: String::new(),
            thinking: String::new(),
            thinking_ms: 0,
            tool_calls: Vec::new(),
            tool_call_id: None,
            tool_name: None,
            tool_meta: None,
            images: Vec::new(),
            created_at: now_ms(),
        }
    }
}

fn parse_json_vec<T: serde::de::DeserializeOwned>(raw: Option<String>) -> Vec<T> {
    raw.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn from_row(row: &Row) -> rusqlite::Result<Message> {
    let tool_meta: Option<String> = row.get("tool_meta")?;
    Ok(Message {
        id: row.get("id")?,
        chat_id: row.get("chat_id")?,
        role: row.get("role")?,
        content: row.get("content")?,
        thinking: row.get("thinking")?,
        thinking_ms: row.get("thinking_ms")?,
        tool_calls: parse_json_vec(row.get("tool_calls")?),
        tool_call_id: row.get("tool_call_id")?,
        tool_name: row.get("tool_name")?,
        tool_meta: tool_meta.and_then(|s| serde_json::from_str(&s).ok()),
        images: parse_json_vec(row.get("images")?),
        created_at: row.get("created_at")?,
    })
}

impl Db {
    pub fn list_messages(&self, chat_id: &str) -> Result<Vec<Message>> {
        let conn = self.conn();
        let mut stmt =
            conn.prepare("SELECT * FROM messages WHERE chat_id = ?1 ORDER BY created_at ASC, rowid ASC")?;
        let rows = stmt.query_map([chat_id], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn insert_message(&self, msg: &Message) -> Result<()> {
        let tool_calls = (!msg.tool_calls.is_empty()).then(|| serde_json::to_string(&msg.tool_calls).unwrap_or_default());
        let images = (!msg.images.is_empty()).then(|| serde_json::to_string(&msg.images).unwrap_or_default());
        let tool_meta = msg.tool_meta.as_ref().map(|m| m.to_string());
        self.conn().execute(
            "INSERT INTO messages (id, chat_id, role, content, thinking, thinking_ms, tool_calls, tool_call_id, tool_name, tool_meta, images, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                msg.id, msg.chat_id, msg.role, msg.content, msg.thinking, msg.thinking_ms,
                tool_calls, msg.tool_call_id, msg.tool_name, tool_meta, images, msg.created_at
            ],
        )?;
        self.touch_chat(&msg.chat_id)?;
        Ok(())
    }

    /// Deletes a message and everything after it (used for "edit & resend" / "regenerate").
    pub fn truncate_from(&self, chat_id: &str, message_id: &str) -> Result<()> {
        self.conn().execute(
            "DELETE FROM messages WHERE chat_id = ?1 AND rowid >= (SELECT rowid FROM messages WHERE id = ?2)",
            params![chat_id, message_id],
        )?;
        Ok(())
    }
}
