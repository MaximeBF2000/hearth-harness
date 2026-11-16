use super::{ToolContext, ToolOutput, arg_bool, arg_str, arg_u64, paths};
use serde_json::{Value, json};

const DEFAULT_READ_LIMIT: usize = 2000;
const MAX_LINE_CHARS: usize = 2000;
const MAX_DIR_ENTRIES: usize = 500;
/// Size of the content preview kept for the UI after a write.
const WRITE_PREVIEW_CHARS: usize = 4000;

pub async fn read_file(args: &Value, ctx: &ToolContext) -> ToolOutput {
    let raw = try_arg!(arg_str(args, "path"));
    let path = paths::resolve(&ctx.root, raw);
    let bytes = match tokio::fs::read(&path).await {
        Ok(b) => b,
        Err(e) => return ToolOutput::error(format!("Cannot read {}: {e}", path.display())),
    };
    if bytes.contains(&0) {
        return ToolOutput::error(format!("{} looks like a binary file", path.display()));
    }
    let text = String::from_utf8_lossy(&bytes);
    let total_lines = text.lines().count();
    let offset = arg_u64(args, "offset").unwrap_or(1).max(1) as usize;
    let limit = arg_u64(args, "limit").map(|l| l as usize).unwrap_or(DEFAULT_READ_LIMIT);

    let mut out = String::new();
    for (i, line) in text.lines().enumerate().skip(offset - 1).take(limit) {
        let line: String = line.chars().take(MAX_LINE_CHARS).collect();
        out.push_str(&format!("{:>6}\t{line}\n", i + 1));
    }
    let shown_end = (offset - 1 + limit).min(total_lines);
    if shown_end < total_lines {
        out.push_str(&format!("… [{} more lines, use offset={} to continue]\n", total_lines - shown_end, shown_end + 1));
    }
    if out.is_empty() {
        out = "(empty file)".to_string();
    }
    ToolOutput::ok(out, json!({
        "path": paths::display(&ctx.root, &path),
        "bytes": bytes.len(),
        "lines": total_lines,
    }))
}

pub async fn write_file(args: &Value, ctx: &ToolContext) -> ToolOutput {
    let raw = try_arg!(arg_str(args, "path"));
    let content = try_arg!(arg_str(args, "content"));
    let path = paths::resolve(&ctx.root, raw);
    let existed = path.exists();
    if let Some(parent) = path.parent() {
        if let Err(e) = tokio::fs::create_dir_all(parent).await {
            return ToolOutput::error(format!("Cannot create {}: {e}", parent.display()));
        }
    }
    if let Err(e) = tokio::fs::write(&path, content).await {
        return ToolOutput::error(format!("Cannot write {}: {e}", path.display()));
    }
    let shown = paths::display(&ctx.root, &path);
    let lines = content.lines().count();
    let verb = if existed { "Updated" } else { "Created" };
    ToolOutput::ok(format!("{verb} {shown} ({lines} lines)"), json!({
        "path": shown,
        "bytes": content.len(),
        "lines": lines,
        "created": !existed,
        "preview": content.chars().take(WRITE_PREVIEW_CHARS).collect::<String>(),
    }))
}

pub async fn edit_file(args: &Value, ctx: &ToolContext) -> ToolOutput {
    let raw = try_arg!(arg_str(args, "path"));
    let old = try_arg!(arg_str(args, "old_string"));
    let new = try_arg!(arg_str(args, "new_string"));
    let replace_all = arg_bool(args, "replace_all");
    let path = paths::resolve(&ctx.root, raw);

    let text = match tokio::fs::read_to_string(&path).await {
        Ok(t) => t,
        Err(e) => return ToolOutput::error(format!("Cannot read {}: {e}", path.display())),
    };
    if old.is_empty() {
        return ToolOutput::error("old_string must not be empty (use write_file to create files)");
    }
    let count = text.matches(old).count();
    if count == 0 {
        return ToolOutput::error("old_string was not found in the file. Read the file again and copy the exact text.");
    }
    if count > 1 && !replace_all {
        return ToolOutput::error(format!("old_string matches {count} times. Add more context or set replace_all=true."));
    }
    let updated = if replace_all { text.replace(old, new) } else { text.replacen(old, new, 1) };
    if let Err(e) = tokio::fs::write(&path, &updated).await {
        return ToolOutput::error(format!("Cannot write {}: {e}", path.display()));
    }
    let shown = paths::display(&ctx.root, &path);
    ToolOutput::ok(format!("Edited {shown} ({count} replacement{})", if count > 1 { "s" } else { "" }), json!({
        "path": shown,
        "replacements": count,
        "oldString": old,
        "newString": new,
    }))
}

pub async fn list_dir(args: &Value, ctx: &ToolContext) -> ToolOutput {
    let raw = args.get("path").and_then(Value::as_str).unwrap_or(".");
    let path = paths::resolve(&ctx.root, raw);
    let mut reader = match tokio::fs::read_dir(&path).await {
        Ok(r) => r,
        Err(e) => return ToolOutput::error(format!("Cannot list {}: {e}", path.display())),
    };
    let mut entries = Vec::new();
    while let Ok(Some(entry)) = reader.next_entry().await {
        let is_dir = entry.file_type().await.map(|t| t.is_dir()).unwrap_or(false);
        let name = entry.file_name().to_string_lossy().to_string();
        entries.push(if is_dir { format!("{name}/") } else { name });
    }
    entries.sort_by_key(|e| (!e.ends_with('/'), e.to_lowercase()));
    let total = entries.len();
    entries.truncate(MAX_DIR_ENTRIES);
    let mut out = entries.join("\n");
    if total > MAX_DIR_ENTRIES {
        out.push_str(&format!("\n… [{} more entries]", total - MAX_DIR_ENTRIES));
    }
    if out.is_empty() {
        out = "(empty directory)".to_string();
    }
    ToolOutput::ok(out, json!({ "path": paths::display(&ctx.root, &path), "count": total }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_util::sync::CancellationToken;

    fn ctx(root: &std::path::Path) -> ToolContext {
        ToolContext {
            root: root.to_path_buf(),
            bash_timeout_secs: 5,
            search_provider: String::new(),
            searxng_url: String::new(),
            cancel: CancellationToken::new(),
        }
    }

    #[tokio::test]
    async fn write_read_edit_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = ctx(dir.path());
        let out = write_file(&json!({ "path": "a/b.txt", "content": "hello\nworld\n" }), &ctx).await;
        assert_eq!(out.meta["status"], "ok");
        assert_eq!(out.meta["created"], true);

        let out = read_file(&json!({ "path": "a/b.txt" }), &ctx).await;
        assert!(out.content.contains("     1\thello"));
        assert_eq!(out.meta["lines"], 2);

        let out = edit_file(&json!({ "path": "a/b.txt", "old_string": "world", "new_string": "there" }), &ctx).await;
        assert_eq!(out.meta["status"], "ok");
        assert_eq!(std::fs::read_to_string(dir.path().join("a/b.txt")).unwrap(), "hello\nthere\n");

        let out = edit_file(&json!({ "path": "a/b.txt", "old_string": "missing", "new_string": "x" }), &ctx).await;
        assert_eq!(out.meta["status"], "error");

        let out = list_dir(&json!({}), &ctx).await;
        assert_eq!(out.content, "a/");
    }

    #[tokio::test]
    async fn read_respects_offset_and_limit() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = ctx(dir.path());
        let content: String = (1..=10).map(|i| format!("line{i}\n")).collect();
        std::fs::write(dir.path().join("f.txt"), content).unwrap();
        let out = read_file(&json!({ "path": "f.txt", "offset": 3, "limit": 2 }), &ctx).await;
        assert!(out.content.contains("line3") && out.content.contains("line4"));
        assert!(!out.content.contains("line5\n") && out.content.contains("offset=5"));
    }
}
