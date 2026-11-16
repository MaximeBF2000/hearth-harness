//! Conversation-text matching on top of the FTS5 index: prefix matching while
//! typing, spelling correction from the index vocabulary, BM25 relevance and
//! highlighted snippets.

use super::text::{allowed_typos, edit_distance};
use anyhow::Result;
use rusqlite::{Connection, params};
use std::collections::HashMap;

/// Shortest token searched in conversations; shorter ones only match titles.
pub const MIN_TOKEN_LEN: usize = 2;
/// Private-use chars wrapping highlighted words in snippets (never typed by users).
pub const MARK_START: char = '\u{E000}';
pub const MARK_END: char = '\u{E001}';

const MAX_TYPO_VARIANTS: usize = 6;
/// BM25 magnitude at which a token's relevance reaches 0.5.
const RANK_HALF_SCORE: f64 = 4.0;
/// Extra relevance per doubling of matching messages in a chat.
const HITS_BONUS: f64 = 0.1;
/// Max words between query tokens for the "used together" bonus.
const NEAR_DISTANCE: usize = 12;
const SNIPPET_TOKENS: usize = 20;
/// Sorts after every real term starting with the same prefix.
const MAX_CHAR: char = '\u{10FFFF}';

#[derive(Default)]
pub struct ContentMatch {
    /// 0..=1, higher is better.
    pub score: f64,
    pub covered: Vec<bool>,
    /// All tokens appear close together in one message.
    pub near: bool,
}

fn quote(term: &str) -> String {
    format!("\"{}\"", term.replace('"', "\"\""))
}

/// FTS expression for one token: a prefix match, or its closest spellings in
/// the index when nothing starts with it (a typo). `None` when hopeless.
pub fn token_expr(conn: &Connection, token: &str) -> Result<Option<String>> {
    let has_prefix: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM messages_fts_vocab WHERE term >= ?1 AND term < ?2)",
        params![token, format!("{token}{MAX_CHAR}")],
        |row| row.get(0),
    )?;
    if has_prefix {
        return Ok(Some(format!("{}*", quote(token))));
    }
    let variants = typo_variants(conn, token)?;
    if variants.is_empty() {
        return Ok(None);
    }
    let alternatives: Vec<String> = variants.iter().map(|v| quote(v)).collect();
    Ok(Some(format!("({})", alternatives.join(" OR "))))
}

/// Indexed words within the token's typo budget, closest and most common first.
/// Only words sharing the first letter are considered: it keeps the scan small
/// and typos rarely hit the first letter.
fn typo_variants(conn: &Connection, token: &str) -> Result<Vec<String>> {
    let budget = allowed_typos(token.chars().count());
    let Some(first) = token.chars().next() else { return Ok(Vec::new()) };
    if budget == 0 {
        return Ok(Vec::new());
    }
    let token_chars: Vec<char> = token.chars().collect();
    let mut stmt = conn.prepare("SELECT term, doc FROM messages_fts_vocab WHERE term >= ?1 AND term < ?2")?;
    let rows = stmt.query_map(params![first.to_string(), format!("{first}{MAX_CHAR}")], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    let mut candidates = Vec::new();
    for row in rows {
        let (term, docs) = row?;
        let term_chars: Vec<char> = term.chars().collect();
        let prefix = &term_chars[..term_chars.len().min(token_chars.len())];
        let distance = edit_distance(&token_chars, &term_chars).min(edit_distance(&token_chars, prefix));
        if distance <= budget {
            candidates.push((distance, -docs, term));
        }
    }
    candidates.sort();
    Ok(candidates.into_iter().take(MAX_TYPO_VARIANTS).map(|(_, _, term)| term).collect())
}

/// Per-chat relevance of the conversation text. `exprs[i]` is the expression
/// for query token `i`, or `None` when that token is not searched in content.
pub fn match_chats(conn: &Connection, exprs: &[Option<String>], tokens: &[String]) -> Result<HashMap<String, ContentMatch>> {
    let searched = exprs.iter().flatten().count();
    let mut matches: HashMap<String, ContentMatch> = HashMap::new();
    if searched == 0 {
        return Ok(matches);
    }
    let mut stmt = conn.prepare(
        "SELECT chat_id, MIN(rank), COUNT(*) FROM
            (SELECT chat_id, rank FROM messages_fts WHERE messages_fts MATCH ?1)
         GROUP BY chat_id",
    )?;
    for (i, expr) in exprs.iter().enumerate() {
        let Some(expr) = expr else { continue };
        let rows = stmt.query_map([expr], |row| Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?, row.get::<_, i64>(2)?)))?;
        for row in rows {
            let (chat_id, rank, hits) = row?;
            let entry = matches
                .entry(chat_id)
                .or_insert_with(|| ContentMatch { covered: vec![false; exprs.len()], ..Default::default() });
            entry.covered[i] = true;
            entry.score += relevance(rank, hits) / searched as f64;
        }
    }
    if searched > 1 {
        mark_near(conn, &mut matches, tokens)?;
    }
    Ok(matches)
}

/// Maps a BM25 rank (negative, lower is better) and a hit count to 0..=1.
fn relevance(rank: f64, hits: i64) -> f64 {
    let strength = rank.abs() / (rank.abs() + RANK_HALF_SCORE);
    let frequency = 1.0 + HITS_BONUS * (hits as f64).log2();
    (strength * frequency).min(1.0)
}

fn mark_near(conn: &Connection, matches: &mut HashMap<String, ContentMatch>, tokens: &[String]) -> Result<()> {
    let terms: Vec<String> = tokens
        .iter()
        .filter(|t| t.chars().count() >= MIN_TOKEN_LEN)
        .map(|t| format!("{}*", quote(t)))
        .collect();
    let expr = format!("NEAR({}, {NEAR_DISTANCE})", terms.join(" "));
    let mut stmt = conn.prepare("SELECT DISTINCT chat_id FROM messages_fts WHERE messages_fts MATCH ?1")?;
    let chat_ids = stmt.query_map([expr], |row| row.get::<_, String>(0))?;
    for chat_id in chat_ids {
        if let Some(found) = matches.get_mut(&chat_id?) {
            found.near = true;
        }
    }
    Ok(())
}

/// Excerpt of the chat's most relevant message, matches wrapped in MARK_START/MARK_END.
pub fn snippet(conn: &Connection, chat_id: &str, any_token_expr: &str) -> Result<Option<String>> {
    let sql = format!(
        "SELECT snippet(messages_fts, 0, '{MARK_START}', '{MARK_END}', '…', {SNIPPET_TOKENS})
         FROM messages_fts WHERE messages_fts MATCH ?1 AND chat_id = ?2 ORDER BY rank LIMIT 1"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query(params![any_token_expr, chat_id])?;
    Ok(match rows.next()? {
        Some(row) => Some(row.get(0)?),
        None => None,
    })
}
