//! SQLite FTS5 index over the conversation text (user and assistant messages;
//! tool output is left out because it is mostly file dumps and command noise).
//! Triggers keep it in sync with the `messages` table, sharing its rowids.

use anyhow::Result;
use rusqlite::Connection;

const SCHEMA: &str = r#"
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    content,
    chat_id UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'
);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts_vocab USING fts5vocab(messages_fts, 'row');
CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages
WHEN new.role IN ('user', 'assistant') AND new.content != ''
BEGIN
    INSERT INTO messages_fts (rowid, content, chat_id) VALUES (new.rowid, new.content, new.chat_id);
END;
CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages
BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
END;
"#;

/// Creates the index if needed and fills it from existing messages the first time.
pub fn ensure(conn: &Connection) -> Result<()> {
    let existed: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts')",
        [],
        |row| row.get(0),
    )?;
    conn.execute_batch(SCHEMA)?;
    if !existed {
        conn.execute(
            "INSERT INTO messages_fts (rowid, content, chat_id)
             SELECT rowid, content, chat_id FROM messages WHERE role IN ('user', 'assistant') AND content != ''",
            [],
        )?;
    }
    Ok(())
}
