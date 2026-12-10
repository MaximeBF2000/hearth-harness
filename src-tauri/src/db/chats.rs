use super::{Db, new_id, now_ms};
use anyhow::{Result, anyhow};
use rusqlite::{Row, params};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionMode {
    ReadOnly,
    AskForWrite,
    Auto,
    FullAccess,
}

impl PermissionMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ReadOnly => "read_only",
            Self::AskForWrite => "ask_for_write",
            Self::Auto => "auto",
            Self::FullAccess => "full_access",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "read_only" => Self::ReadOnly,
            "auto" => Self::Auto,
            "full_access" => Self::FullAccess,
            _ => Self::AskForWrite,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    pub project_id: Option<String>,
    pub parent_chat_id: Option<String>,
    pub title: String,
    pub system_prompt: String,
    pub model: String,
    pub permission_mode: PermissionMode,
    /// Tools turned off for this chat; every other globally enabled tool is offered.
    pub disabled_tools: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewChat {
    pub project_id: Option<String>,
    pub parent_chat_id: Option<String>,
    pub title: Option<String>,
    pub model: String,
    pub permission_mode: Option<PermissionMode>,
    pub disabled_tools: Option<Vec<String>>,
    pub system_prompt: Option<String>,
}

/// Partial update: only the provided fields are changed.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPatch {
    pub title: Option<String>,
    pub system_prompt: Option<String>,
    pub model: Option<String>,
    pub permission_mode: Option<PermissionMode>,
    pub disabled_tools: Option<Vec<String>>,
}

pub const DEFAULT_CHAT_TITLE: &str = "New chat";

impl Chat {
    pub fn tool_enabled(&self, name: &str) -> bool {
        !self.disabled_tools.iter().any(|t| t == name)
    }
}

fn tools_json(tools: &[String]) -> String {
    serde_json::to_string(tools).unwrap_or_else(|_| "[]".into())
}

fn from_row(row: &Row) -> rusqlite::Result<Chat> {
    let mode: String = row.get("permission_mode")?;
    Ok(Chat {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        parent_chat_id: row.get("parent_chat_id")?,
        title: row.get("title")?,
        system_prompt: row.get("system_prompt")?,
        model: row.get("model")?,
        permission_mode: PermissionMode::parse(&mode),
        disabled_tools: serde_json::from_str(&row.get::<_, String>("disabled_tools")?).unwrap_or_default(),
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

impl Db {
    pub fn list_chats(&self) -> Result<Vec<Chat>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT * FROM chats ORDER BY updated_at DESC")?;
        let rows = stmt.query_map([], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn get_chat(&self, id: &str) -> Result<Chat> {
        self.conn()
            .query_row("SELECT * FROM chats WHERE id = ?1", [id], from_row)
            .map_err(|_| anyhow!("Chat not found"))
    }

    pub fn create_chat(&self, input: NewChat) -> Result<Chat> {
        let now = now_ms();
        let chat = Chat {
            id: new_id(),
            project_id: input.project_id,
            parent_chat_id: input.parent_chat_id,
            title: input.title.unwrap_or_else(|| DEFAULT_CHAT_TITLE.to_string()),
            system_prompt: input.system_prompt.unwrap_or_default(),
            model: input.model,
            permission_mode: input.permission_mode.unwrap_or(PermissionMode::AskForWrite),
            disabled_tools: input.disabled_tools.unwrap_or_default(),
            created_at: now,
            updated_at: now,
        };
        self.conn().execute(
            "INSERT INTO chats (id, project_id, parent_chat_id, title, system_prompt, model, permission_mode, disabled_tools, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                chat.id, chat.project_id, chat.parent_chat_id, chat.title, chat.system_prompt,
                chat.model, chat.permission_mode.as_str(), tools_json(&chat.disabled_tools), chat.created_at, chat.updated_at
            ],
        )?;
        Ok(chat)
    }

    pub fn update_chat(&self, id: &str, patch: ChatPatch) -> Result<Chat> {
        let mut chat = self.get_chat(id)?;
        if let Some(title) = patch.title {
            chat.title = title;
        }
        if let Some(prompt) = patch.system_prompt {
            chat.system_prompt = prompt;
        }
        if let Some(model) = patch.model {
            chat.model = model;
        }
        if let Some(mode) = patch.permission_mode {
            chat.permission_mode = mode;
        }
        if let Some(tools) = patch.disabled_tools {
            chat.disabled_tools = tools;
        }
        self.conn().execute(
            "UPDATE chats SET title = ?2, system_prompt = ?3, model = ?4, permission_mode = ?5, disabled_tools = ?6 WHERE id = ?1",
            params![id, chat.title, chat.system_prompt, chat.model, chat.permission_mode.as_str(), tools_json(&chat.disabled_tools)],
        )?;
        Ok(chat)
    }

    pub fn touch_chat(&self, id: &str) -> Result<()> {
        self.conn()
            .execute("UPDATE chats SET updated_at = ?2 WHERE id = ?1", params![id, now_ms()])?;
        Ok(())
    }

    pub fn delete_chat(&self, id: &str) -> Result<()> {
        self.conn().execute("DELETE FROM chats WHERE id = ?1", [id])?;
        Ok(())
    }
}
