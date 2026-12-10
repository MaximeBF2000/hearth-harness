//! SQLite persistence. A single connection guarded by a mutex is plenty for a
//! desktop app: queries are tiny and SQLite in WAL mode is very fast.

pub mod chats;
pub mod messages;
pub mod projects;
pub mod search_index;
pub mod settings;

use anyhow::Result;
use rusqlite::Connection;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    root_path TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT '',
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    parent_chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    system_prompt TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    permission_mode TEXT NOT NULL DEFAULT 'ask_for_write',
    disabled_tools TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chats_project ON chats(project_id, updated_at);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    thinking TEXT NOT NULL DEFAULT '',
    thinking_ms INTEGER NOT NULL DEFAULT 0,
    tool_calls TEXT,
    tool_call_id TEXT,
    tool_name TEXT,
    tool_meta TEXT,
    images TEXT,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

#[derive(Clone)]
pub struct Db(Arc<Mutex<Connection>>);

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn)?;
        search_index::ensure(&conn)?;
        Ok(Self(Arc::new(Mutex::new(conn))))
    }

    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        // A poisoned lock only means another thread panicked mid-query;
        // the connection itself is still usable.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Brings databases created by older versions up to the current schema.
fn migrate(conn: &Connection) -> Result<()> {
    if !has_column(conn, "projects", "hidden")? {
        conn.execute_batch("ALTER TABLE projects ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;")?;
    }
    // The old per-chat web toggle became a list of disabled tools.
    if !has_column(conn, "chats", "disabled_tools")? {
        conn.execute_batch(
            r#"ALTER TABLE chats ADD COLUMN disabled_tools TEXT NOT NULL DEFAULT '[]';
               UPDATE chats SET disabled_tools = '["web_search","web_fetch"]' WHERE web_search = 0;"#,
        )?;
    }
    Ok(())
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = stmt.query_map([], |row| row.get::<_, String>("name"))?;
    for name in names {
        if name? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chats::{ChatPatch, NewChat, PermissionMode};
    use messages::Message;
    use projects::ProjectInput;

    #[test]
    fn chat_lifecycle_and_truncation() {
        let db = Db::open_in_memory().unwrap();
        let project = db
            .create_project(ProjectInput { name: " App ".into(), root_path: "/tmp".into(), instructions: String::new() })
            .unwrap();
        assert_eq!(project.name, "App");

        let chat = db
            .create_chat(NewChat { project_id: Some(project.id.clone()), model: "m".into(), ..Default::default() })
            .unwrap();
        let chat = db
            .update_chat(&chat.id, ChatPatch { permission_mode: Some(PermissionMode::Auto), disabled_tools: Some(vec!["bash".into()]), ..Default::default() })
            .unwrap();
        assert_eq!(chat.permission_mode, PermissionMode::Auto);
        assert!(!chat.tool_enabled("bash") && chat.tool_enabled("read_file"));
        assert_eq!(db.get_chat(&chat.id).unwrap().disabled_tools, vec!["bash".to_string()]);

        let ids: Vec<String> = (0..3)
            .map(|i| {
                let mut m = Message::new(&chat.id, if i % 2 == 0 { "user" } else { "assistant" });
                m.content = format!("msg {i}");
                db.insert_message(&m).unwrap();
                m.id
            })
            .collect();
        db.truncate_from(&chat.id, &ids[1]).unwrap();
        let remaining = db.list_messages(&chat.id).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].content, "msg 0");

        // Deleting the project cascades to its chats and messages.
        db.delete_project(&project.id).unwrap();
        assert!(db.list_chats().unwrap().is_empty());
        assert!(db.list_messages(&chat.id).unwrap().is_empty());
    }

    #[test]
    fn settings_default_and_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        let mut settings = db.get_settings().unwrap();
        assert!(settings.enabled_tools.contains(&"bash".to_string()));
        settings.global_system_prompt = "hello".into();
        db.save_settings(&settings).unwrap();
        assert_eq!(db.get_settings().unwrap().global_system_prompt, "hello");
    }
}
