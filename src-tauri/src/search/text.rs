//! Text helpers for search: normalization, tokenizing, typo distance and
//! fuzzy title matching. Everything works on `char`s so match ranges map
//! directly to code points on the frontend.

/// Lowercases and strips common Latin accents, one char in → one char out,
/// so positions in the folded text match positions in the original.
pub fn fold_char(c: char) -> char {
    let lower = c.to_lowercase().next().unwrap_or(c);
    match lower {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'ç' => 'c',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ñ' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ý' | 'ÿ' => 'y',
        other => other,
    }
}

pub fn fold(text: &str) -> Vec<char> {
    text.chars().map(fold_char).collect()
}

/// Splits text into folded alphanumeric words.
pub fn tokenize(text: &str) -> Vec<String> {
    let chars = fold(text);
    words(&chars).into_iter().map(|(start, end)| chars[start..end].iter().collect()).collect()
}

/// Char ranges `[start, end)` of the alphanumeric words in `chars`.
fn words(chars: &[char]) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut start = None;
    for (i, c) in chars.iter().enumerate() {
        match (c.is_alphanumeric(), start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                ranges.push((s, i));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        ranges.push((s, chars.len()));
    }
    ranges
}

/// How many typos a token of this length may contain and still match.
pub fn allowed_typos(token_len: usize) -> usize {
    const MIN_LEN_ONE_TYPO: usize = 4;
    const MIN_LEN_TWO_TYPOS: usize = 8;
    match token_len {
        n if n >= MIN_LEN_TWO_TYPOS => 2,
        n if n >= MIN_LEN_ONE_TYPO => 1,
        _ => 0,
    }
}

/// Damerau–Levenshtein (optimal string alignment) distance: insertions,
/// deletions, substitutions and swaps of two adjacent chars cost 1.
pub fn edit_distance(a: &[char], b: &[char]) -> usize {
    let (n, m) = (a.len(), b.len());
    let mut d = vec![vec![0usize; m + 1]; n + 1];
    for (i, row) in d.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in d[0].iter_mut().enumerate() {
        *cell = j;
    }
    for i in 1..=n {
        for j in 1..=m {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            d[i][j] = (d[i - 1][j] + 1).min(d[i][j - 1] + 1).min(d[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                d[i][j] = d[i][j].min(d[i - 2][j - 2] + 1);
            }
        }
    }
    d[n][m]
}

/// True when `token` is a misspelling of `word` or of the start of `word`
/// (so "agnet" matches "agentic" while the user is still typing).
pub fn is_typo_of(token: &[char], word: &[char]) -> bool {
    let budget = allowed_typos(token.len());
    if budget == 0 {
        return false;
    }
    let prefix = &word[..word.len().min(token.len())];
    edit_distance(token, word) <= budget || edit_distance(token, prefix) <= budget
}

// Title match quality, from best to weakest.
const SCORE_EXACT_TITLE: f64 = 1.0;
const SCORE_TITLE_PREFIX: f64 = 0.95;
const SCORE_PHRASE_AT_WORD: f64 = 0.85;
const SCORE_PHRASE_INSIDE: f64 = 0.7;
const TOKENS_SCORE_SCALE: f64 = 0.8;
const SCORE_WORD_EXACT: f64 = 1.0;
const SCORE_WORD_PREFIX: f64 = 0.85;
const SCORE_WORD_SUBSTRING: f64 = 0.6;
const SCORE_WORD_TYPO: f64 = 0.5;
const MIN_SUBSTRING_LEN: usize = 3;
const SUBSEQUENCE_SCALE: f64 = 0.2;
const MIN_SUBSEQUENCE_LEN: usize = 3;
/// A loose match spread wider than this many times its length is just noise.
const MAX_SUBSEQUENCE_SPREAD: usize = 3;

pub struct TitleMatch {
    /// 0..=1, higher is better.
    pub score: f64,
    /// Which query tokens the title accounts for.
    pub covered: Vec<bool>,
    /// Char ranges `[start, end)` to highlight in the title.
    pub ranges: Vec<[usize; 2]>,
}

/// Scores how well a chat title matches the query. Tries, in order: the whole
/// query as a phrase, each token against the title words (exact, prefix,
/// substring, typo), then a loose in-order character match ("agloop").
pub fn match_title(query: &str, tokens: &[String], title: &str) -> Option<TitleMatch> {
    let title_chars = fold(title);
    let phrase: Vec<char> = fold(query.trim());
    if let Some(found) = match_phrase(&phrase, &title_chars, tokens.len()) {
        return Some(found);
    }
    let by_tokens = match_tokens(tokens, &title_chars);
    let all_covered = by_tokens.as_ref().is_some_and(|m| m.covered.iter().all(|c| *c));
    if all_covered {
        return by_tokens;
    }
    match_subsequence(&phrase, &title_chars, tokens.len()).or(by_tokens)
}

fn match_phrase(phrase: &[char], title: &[char], token_count: usize) -> Option<TitleMatch> {
    if phrase.is_empty() || phrase.len() > title.len() {
        return None;
    }
    let start = title.windows(phrase.len()).position(|w| w == phrase)?;
    let at_word_start = start == 0 || !title[start - 1].is_alphanumeric();
    let score = if phrase.len() == title.len() {
        SCORE_EXACT_TITLE
    } else if start == 0 {
        SCORE_TITLE_PREFIX
    } else if at_word_start {
        SCORE_PHRASE_AT_WORD
    } else {
        SCORE_PHRASE_INSIDE
    };
    Some(TitleMatch { score, covered: vec![true; token_count], ranges: vec![[start, start + phrase.len()]] })
}

fn match_tokens(tokens: &[String], title: &[char]) -> Option<TitleMatch> {
    let title_words = words(title);
    let mut covered = vec![false; tokens.len()];
    let mut ranges = Vec::new();
    let mut total = 0.0;
    for (i, token) in tokens.iter().enumerate() {
        let token: Vec<char> = token.chars().collect();
        let best = title_words
            .iter()
            .filter_map(|&(start, end)| match_word(&token, &title[start..end]).map(|(score, len)| (score, start, start + len)))
            .max_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((score, start, end)) = best {
            covered[i] = true;
            total += score;
            ranges.push([start, end]);
        }
    }
    if ranges.is_empty() {
        return None;
    }
    let score = TOKENS_SCORE_SCALE * total / tokens.len() as f64;
    Some(TitleMatch { score, covered, ranges: merge_ranges(ranges) })
}

/// Scores one query token against one title word; returns (score, highlighted length).
fn match_word(token: &[char], word: &[char]) -> Option<(f64, usize)> {
    if token == word {
        return Some((SCORE_WORD_EXACT, word.len()));
    }
    if word.starts_with(token) {
        return Some((SCORE_WORD_PREFIX, token.len()));
    }
    if token.len() >= MIN_SUBSTRING_LEN && word.windows(token.len()).any(|w| w == token) {
        return Some((SCORE_WORD_SUBSTRING, word.len()));
    }
    is_typo_of(token, word).then_some((SCORE_WORD_TYPO, word.len()))
}

/// Matches the query's characters in order anywhere in the title, rewarding compact matches.
fn match_subsequence(phrase: &[char], title: &[char], token_count: usize) -> Option<TitleMatch> {
    let needle: Vec<char> = phrase.iter().copied().filter(|c| c.is_alphanumeric()).collect();
    if needle.len() < MIN_SUBSEQUENCE_LEN {
        return None;
    }
    let mut positions = Vec::with_capacity(needle.len());
    let mut next = needle.iter().peekable();
    for (i, c) in title.iter().enumerate() {
        if next.peek() == Some(&c) {
            positions.push(i);
            next.next();
        }
    }
    if positions.len() < needle.len() {
        return None;
    }
    let span = positions[positions.len() - 1] - positions[0] + 1;
    if span > needle.len() * MAX_SUBSEQUENCE_SPREAD {
        return None;
    }
    let score = SUBSEQUENCE_SCALE * needle.len() as f64 / span as f64;
    let ranges = merge_ranges(positions.iter().map(|&p| [p, p + 1]).collect());
    Some(TitleMatch { score, covered: vec![true; token_count], ranges })
}

/// Sorts ranges and merges the ones that overlap or touch.
fn merge_ranges(mut ranges: Vec<[usize; 2]>) -> Vec<[usize; 2]> {
    ranges.sort_unstable();
    let mut merged: Vec<[usize; 2]> = Vec::with_capacity(ranges.len());
    for range in ranges {
        match merged.last_mut() {
            Some(last) if range[0] <= last[1] => last[1] = last[1].max(range[1]),
            _ => merged.push(range),
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    fn score(query: &str, title: &str) -> f64 {
        match_title(query, &tokenize(query), title).map_or(0.0, |m| m.score)
    }

    #[test]
    fn tokenizes_and_folds_accents() {
        assert_eq!(tokenize("Café, déjà-vu!"), vec!["cafe", "deja", "vu"]);
    }

    #[test]
    fn typo_distance() {
        let chars = |s: &str| s.chars().collect::<Vec<_>>();
        assert_eq!(edit_distance(&chars("agnet"), &chars("agent")), 1);
        assert!(is_typo_of(&chars("agnet"), &chars("agentic")));
        assert!(!is_typo_of(&chars("cat"), &chars("cut")));
    }

    #[test]
    fn title_ranking_order() {
        let title = "Agentic Loop Explanation";
        let exact = score("agentic loop explanation", title);
        let prefix = score("agentic lo", title);
        let words = score("loop agentic", title);
        let typo = score("agnetic", title);
        let loose = score("agloex", title);
        assert!(exact > prefix && prefix > words && words > typo && typo > loose && loose > 0.0);
        assert_eq!(score("kubernetes", title), 0.0);
    }

    #[test]
    fn highlight_ranges() {
        let found = match_title("loop", &tokenize("loop"), "Agentic Loop").unwrap();
        assert_eq!(found.ranges, vec![[8, 12]]);
    }
}
