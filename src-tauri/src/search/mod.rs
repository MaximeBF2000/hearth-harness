//! Chat search: blends a fuzzy, typo-tolerant title match (strongest signal)
//! with full-text relevance over the conversation (SQLite FTS5 + BM25) and a
//! light recency boost. Every query token must be found in the title or the
//! conversation, so adding words narrows results like users expect.

pub mod content;
pub mod text;

use crate::db::{Db, now_ms};
use anyhow::Result;
use serde::Serialize;

const TITLE_WEIGHT: f64 = 3.0;
const CONTENT_WEIGHT: f64 = 1.0;
const NEAR_BONUS: f64 = 0.4;
const RECENCY_WEIGHT: f64 = 0.25;
const RECENCY_HALF_LIFE_DAYS: f64 = 14.0;
const MS_PER_DAY: f64 = 86_400_000.0;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub chat_id: String,
    /// Code point ranges `[start, end)` of the title to highlight.
    pub title_ranges: Vec<[usize; 2]>,
    /// Matching excerpt of the conversation, highlights wrapped in
    /// `content::MARK_START` / `content::MARK_END`.
    pub snippet: Option<String>,
}

struct Ranked {
    chat_id: String,
    score: f64,
    updated_at: i64,
    title_ranges: Vec<[usize; 2]>,
    has_content: bool,
}

pub fn search_chats(db: &Db, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
    let tokens = text::tokenize(query);
    if tokens.is_empty() {
        return Ok(Vec::new());
    }
    let chats = db.list_chats()?;
    let conn = db.conn();

    let exprs = tokens
        .iter()
        .map(|t| if t.chars().count() >= content::MIN_TOKEN_LEN { content::token_expr(&conn, t) } else { Ok(None) })
        .collect::<Result<Vec<_>>>()?;
    let content_matches = content::match_chats(&conn, &exprs, &tokens)?;
    let now = now_ms();

    let mut ranked: Vec<Ranked> = chats
        .into_iter()
        .filter_map(|chat| {
            let title = text::match_title(query, &tokens, &chat.title);
            let found = content_matches.get(&chat.id);
            if title.is_none() && found.is_none() {
                return None;
            }
            // Short tokens are only looked up in titles, so they may stay unmatched.
            let all_found = tokens.iter().enumerate().all(|(i, token)| {
                token.chars().count() < content::MIN_TOKEN_LEN
                    || title.as_ref().is_some_and(|t| t.covered[i])
                    || found.is_some_and(|c| c.covered[i])
            });
            if !all_found {
                return None;
            }
            let age_days = (now - chat.updated_at).max(0) as f64 / MS_PER_DAY;
            let recency = 0.5_f64.powf(age_days / RECENCY_HALF_LIFE_DAYS);
            let score = TITLE_WEIGHT * title.as_ref().map_or(0.0, |t| t.score)
                + CONTENT_WEIGHT * found.map_or(0.0, |c| c.score)
                + if found.is_some_and(|c| c.near) { NEAR_BONUS } else { 0.0 }
                + RECENCY_WEIGHT * recency;
            Some(Ranked {
                chat_id: chat.id,
                score,
                updated_at: chat.updated_at,
                title_ranges: title.map(|t| t.ranges).unwrap_or_default(),
                has_content: found.is_some(),
            })
        })
        .collect();

    ranked.sort_by(|a, b| b.score.total_cmp(&a.score).then(b.updated_at.cmp(&a.updated_at)));
    ranked.truncate(limit);

    let any_token = exprs.iter().flatten().cloned().collect::<Vec<_>>().join(" OR ");
    ranked
        .into_iter()
        .map(|r| {
            let snippet = if r.has_content { content::snippet(&conn, &r.chat_id, &any_token)? } else { None };
            Ok(SearchHit { chat_id: r.chat_id, title_ranges: r.title_ranges, snippet })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::chats::{ChatPatch, NewChat};
    use crate::db::messages::Message;

    fn chat_with(db: &Db, title: &str, messages: &[&str]) -> String {
        let chat = db.create_chat(NewChat { model: "m".into(), ..Default::default() }).unwrap();
        db.update_chat(&chat.id, ChatPatch { title: Some(title.into()), ..Default::default() }).unwrap();
        for content in messages {
            let mut msg = Message::new(&chat.id, "user");
            msg.content = content.to_string();
            db.insert_message(&msg).unwrap();
        }
        chat.id
    }

    fn ids(db: &Db, query: &str) -> Vec<String> {
        search_chats(db, query, 20).unwrap().into_iter().map(|h| h.chat_id).collect()
    }

    #[test]
    fn title_beats_content_and_typos_still_match() {
        let db = Db::open_in_memory().unwrap();
        let in_content = chat_with(&db, "Misc questions", &["How does the kubernetes scheduler work?"]);
        let in_title = chat_with(&db, "Kubernetes deployment", &["help me ship this"]);
        assert_eq!(ids(&db, "kubernetes"), vec![in_title.clone(), in_content.clone()]);
        assert_eq!(ids(&db, "kubrenetes"), vec![in_title, in_content.clone()]);
        assert_eq!(ids(&db, "schedul"), vec![in_content]);
    }

    #[test]
    fn every_token_must_match_somewhere() {
        let db = Db::open_in_memory().unwrap();
        let both = chat_with(&db, "Rust errors", &["anyhow versus thiserror"]);
        chat_with(&db, "Rust traits", &["blanket impls"]);
        assert_eq!(ids(&db, "rust thiserror"), vec![both]);
    }

    #[test]
    fn snippet_highlights_match_and_deletes_unindex() {
        let db = Db::open_in_memory().unwrap();
        let id = chat_with(&db, "Notes", &["the quick brown fox"]);
        let hits = search_chats(&db, "brown", 5).unwrap();
        let snippet = hits[0].snippet.as_deref().unwrap();
        assert!(snippet.contains(&format!("{}brown{}", content::MARK_START, content::MARK_END)));
        db.delete_chat(&id).unwrap();
        assert!(ids(&db, "brown").is_empty());
    }
}
