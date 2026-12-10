use super::{Db, new_id, now_ms};
use crate::tools::GENERATE_IMAGE;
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

/// A message that owns image files on disk: a generated image and/or copies of
/// the images attached to it.
#[derive(Debug)]
pub struct ImageRef {
    pub message_id: String,
    pub generated_path: Option<String>,
}

/// Chats matching `roots` plus all their subagent chats, which are deleted with them.
fn chat_tree_sql(roots: &str) -> String {
    format!(
        "WITH RECURSIVE tree(id) AS (
            SELECT id FROM chats WHERE {roots}
            UNION SELECT c.id FROM chats c JOIN tree t ON c.parent_chat_id = t.id
        )
        SELECT m.id, json_extract(m.tool_meta, '$.path') FROM messages m
        WHERE m.chat_id IN tree AND (m.tool_name = ?2 OR m.images IS NOT NULL)"
    )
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

    /// Image files owned by a chat and its subagent chats.
    pub fn chat_image_refs(&self, chat_id: &str) -> Result<Vec<ImageRef>> {
        self.image_refs(&chat_tree_sql("id = ?1"), chat_id)
    }

    /// Image files owned by every chat of a project.
    pub fn project_image_refs(&self, project_id: &str) -> Result<Vec<ImageRef>> {
        self.image_refs(&chat_tree_sql("project_id = ?1"), project_id)
    }

    fn image_refs(&self, sql: &str, root_id: &str) -> Result<Vec<ImageRef>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![root_id, GENERATE_IMAGE], |row| {
            Ok(ImageRef { message_id: row.get(0)?, generated_path: row.get(1)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Number of messages per chat.
    pub fn message_counts(&self) -> Result<std::collections::HashMap<String, usize>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT chat_id, COUNT(*) FROM messages GROUP BY chat_id")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as usize)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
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
