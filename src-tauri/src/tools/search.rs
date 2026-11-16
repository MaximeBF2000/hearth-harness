use super::{ToolContext, ToolOutput, arg_bool, arg_str, paths};
use globset::{Glob, GlobMatcher};
use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const MAX_GLOB_RESULTS: usize = 300;
const MAX_GREP_MATCHES: usize = 200;
const MAX_MATCH_LINE_CHARS: usize = 300;
/// Files bigger than this are skipped by grep (likely generated or binary).
const MAX_GREP_FILE_BYTES: u64 = 2 * 1024 * 1024;

fn walk(root: &Path) -> impl Iterator<Item = PathBuf> {
    WalkBuilder::new(root)
        .hidden(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .map(|e| e.into_path())
}

fn matcher(pattern: &str) -> Result<GlobMatcher, ToolOutput> {
    Glob::new(pattern)
        .map(|g| g.compile_matcher())
        .map_err(|e| ToolOutput::error(format!("Invalid glob: {e}")))
}

pub async fn glob(args: &Value, ctx: &ToolContext) -> ToolOutput {
    let pattern = try_arg!(arg_str(args, "pattern")).to_string();
    let glob = try_arg!(matcher(&pattern));
    // A bare file pattern like `*.rs` should match at any depth.
    let deep = (!pattern.contains('/')).then(|| matcher(&format!("**/{pattern}")).ok()).flatten();
    let root = ctx.root.clone();

    let files = tokio::task::spawn_blocking(move || {
        walk(&root)
            .filter_map(|path| {
                let rel = path.strip_prefix(&root).ok()?.to_path_buf();
                let hit = glob.is_match(&rel) || deep.as_ref().is_some_and(|d| d.is_match(&rel));
                hit.then(|| rel.to_string_lossy().to_string())
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();

    let total = files.len();
    let mut out = files.into_iter().take(MAX_GLOB_RESULTS).collect::<Vec<_>>().join("\n");
    if total > MAX_GLOB_RESULTS {
        out.push_str(&format!("\n… [{} more files]", total - MAX_GLOB_RESULTS));
    }
    if total == 0 {
        out = "No files matched.".to_string();
    }
    ToolOutput::ok(out, json!({ "pattern": pattern, "count": total }))
}

pub async fn grep(args: &Value, ctx: &ToolContext) -> ToolOutput {
    let pattern = try_arg!(arg_str(args, "pattern")).to_string();
    let regex = match RegexBuilder::new(&pattern).case_insensitive(arg_bool(args, "case_insensitive")).build() {
        Ok(r) => r,
        Err(e) => return ToolOutput::error(format!("Invalid regex: {e}")),
    };
    let file_glob = match args.get("glob").and_then(Value::as_str) {
        Some(g) => Some(try_arg!(matcher(&format!("**/{}", g.trim_start_matches("**/"))))),
        None => None,
    };
    let search_root = paths::resolve(&ctx.root, args.get("path").and_then(Value::as_str).unwrap_or("."));
    let root = ctx.root.clone();

    let (matches, files_hit) = tokio::task::spawn_blocking(move || {
        let mut matches = Vec::new();
        let mut files_hit = 0;
        for path in walk(&search_root) {
            if matches.len() >= MAX_GREP_MATCHES {
                break;
            }
            if file_glob.as_ref().is_some_and(|g| !g.is_match(&path)) {
                continue;
            }
            if path.metadata().map(|m| m.len() > MAX_GREP_FILE_BYTES).unwrap_or(true) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let mut hit = false;
            for (i, line) in text.lines().enumerate() {
                if regex.is_match(line) {
                    hit = true;
                    let line: String = line.trim().chars().take(MAX_MATCH_LINE_CHARS).collect();
                    matches.push(format!("{}:{}: {line}", paths::display(&root, &path), i + 1));
                    if matches.len() >= MAX_GREP_MATCHES {
                        break;
                    }
                }
            }
            files_hit += hit as usize;
        }
        (matches, files_hit)
    })
    .await
    .unwrap_or_default();

    let count = matches.len();
    let mut out = matches.join("\n");
    if count >= MAX_GREP_MATCHES {
        out.push_str("\n… [more matches omitted, refine the pattern]");
    }
    if count == 0 {
        out = "No matches.".to_string();
    }
    ToolOutput::ok(out, json!({ "pattern": pattern, "matches": count, "files": files_hit }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_util::sync::CancellationToken;

    #[tokio::test]
    async fn glob_and_grep_find_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("src/nested")).unwrap();
        std::fs::write(dir.path().join("src/nested/a.rs"), "fn main() {}\n// TODO fix\n").unwrap();
        std::fs::write(dir.path().join("readme.md"), "todo list\n").unwrap();
        let ctx = ToolContext {
            root: dir.path().to_path_buf(),
            bash_timeout_secs: 5,
            search_provider: String::new(),
            searxng_url: String::new(),
            cancel: CancellationToken::new(),
        };

        let out = glob(&json!({ "pattern": "*.rs" }), &ctx).await;
        assert_eq!(out.content, "src/nested/a.rs");

        let out = grep(&json!({ "pattern": "todo", "case_insensitive": true }), &ctx).await;
        assert_eq!(out.meta["matches"], 2);

        let out = grep(&json!({ "pattern": "TODO", "glob": "*.rs" }), &ctx).await;
        assert_eq!(out.content, "src/nested/a.rs:2: // TODO fix");
    }
}
