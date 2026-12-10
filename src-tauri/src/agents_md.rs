//! AGENTS.md (https://agents.md): Markdown instructions for coding agents, with
//! the discovery rules of the reference implementation (Codex):
//!
//! - **Global**: `~/.agents/AGENTS.override.md`, else `~/.agents/AGENTS.md`
//!   (the same `~/.agents` home as the user's skills). Applies to every chat.
//! - **Project**: every directory from the repository root (the closest folder
//!   holding `.git`, else the project root itself) down to the project root.
//!   Each directory contributes at most one file, the first non-empty of
//!   `AGENTS.override.md`, `AGENTS.md`, then `CLAUDE.md` as a fallback name.
//!   An override therefore replaces the `AGENTS.md` next to it.
//! - Files are concatenated from the most general (global) to the most
//!   specific, so later ones take precedence; the total is capped at 32 KiB.
//! - **Nested** files below the project root ("the closest AGENTS.md to the
//!   edited file wins") are listed by path, for the model to read before it
//!   works on files under them.

use std::path::{Path, PathBuf};

pub const AGENTS_HOME: &str = ".agents";
const OVERRIDE_FILE: &str = "AGENTS.override.md";
const AGENTS_FILE: &str = "AGENTS.md";
/// Per directory, in order of preference.
const PROJECT_FILES: [&str; 3] = [OVERRIDE_FILE, AGENTS_FILE, "CLAUDE.md"];
const GLOBAL_FILES: [&str; 2] = [OVERRIDE_FILE, AGENTS_FILE];
/// Combined size of all loaded files (Codex's `project_doc_max_bytes` default).
pub const MAX_TOTAL_BYTES: usize = 32 * 1024;
const MAX_NESTED_LISTED: usize = 50;
const MAX_NESTED_DEPTH: usize = 6;

#[derive(Debug, Clone, PartialEq)]
pub struct InstructionFile {
    pub path: PathBuf,
    pub text: String,
    /// Cut to fit the size budget.
    pub truncated: bool,
}

fn user_home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(AGENTS_HOME))
}

/// The first non-empty candidate file in `dir`.
fn first_in(dir: &Path, names: &[&str]) -> Option<(PathBuf, String)> {
    names.iter().find_map(|name| {
        let path = dir.join(name);
        let text = std::fs::read_to_string(&path).ok()?;
        (!text.trim().is_empty()).then_some((path, text))
    })
}

/// Directories from the repository root down to `root` (just `root` outside a repository).
fn chain(root: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for dir in root.ancestors() {
        dirs.push(dir.to_path_buf());
        if dir.join(".git").exists() {
            dirs.reverse();
            return dirs;
        }
    }
    vec![root.to_path_buf()]
}

fn truncate_bytes(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// Instruction files for a chat, from the most general to the most specific.
pub fn discover(project_root: Option<&Path>) -> Vec<InstructionFile> {
    discover_in(user_home().as_deref(), project_root)
}

fn discover_in(global_dir: Option<&Path>, project_root: Option<&Path>) -> Vec<InstructionFile> {
    let mut found = Vec::new();
    if let Some(found_global) = global_dir.and_then(|dir| first_in(dir, &GLOBAL_FILES)) {
        found.push(found_global);
    }
    if let Some(root) = project_root {
        found.extend(chain(root).iter().filter_map(|dir| first_in(dir, &PROJECT_FILES)));
    }

    let mut budget = MAX_TOTAL_BYTES;
    let mut out = Vec::new();
    for (path, text) in found {
        if budget == 0 {
            break;
        }
        let kept = truncate_bytes(&text, budget);
        budget -= kept.len();
        out.push(InstructionFile { truncated: kept.len() < text.len(), text: kept.to_string(), path });
    }
    out
}

/// AGENTS.md / AGENTS.override.md files in folders below `root` (respecting
/// .gitignore), one per folder with the override winning. Sorted by path.
pub fn nested(root: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = ignore::WalkBuilder::new(root)
        .max_depth(Some(MAX_NESTED_DEPTH))
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.depth() > 0 && e.file_type().is_some_and(|t| t.is_dir()))
        .filter_map(|e| first_in(e.path(), &GLOBAL_FILES).map(|(path, _)| path))
        .take(MAX_NESTED_LISTED)
        .collect();
    files.sort();
    files
}

fn display(path: &Path, root: Option<&Path>) -> String {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    if let Some(rel) = root.and_then(|r| path.strip_prefix(r).ok()) {
        return rel.display().to_string();
    }
    if let Some(rel) = home.as_deref().and_then(|h| path.strip_prefix(h).ok()) {
        return format!("~/{}", rel.display());
    }
    path.display().to_string()
}

/// The system prompt section, or None when no file applies.
pub fn prompt_section(files: &[InstructionFile], nested: &[PathBuf], root: Option<&Path>) -> Option<String> {
    if files.is_empty() && nested.is_empty() {
        return None;
    }
    let mut out = String::from(
        "AGENTS.md instructions:\nThe user's AGENTS.md files, from the most general to the most specific; \
         when they conflict, the more specific one wins. Explicit instructions from the user in this chat override them all.",
    );
    for file in files {
        out.push_str(&format!("\n\n<agents_md path=\"{}\">\n{}", display(&file.path, root), file.text.trim_end()));
        if file.truncated {
            out.push_str("\n[…truncated: the AGENTS.md size limit was reached. Read the file for the rest.]");
        }
        out.push_str("\n</agents_md>");
    }
    if !nested.is_empty() {
        let list: Vec<String> = nested.iter().map(|p| format!("- {}", display(p, root))).collect();
        out.push_str(&format!(
            "\n\nSubfolders have their own AGENTS.md. Before working on files under one of these folders, read its file: \
             the closest one to the file you change takes precedence.\n{}",
            list.join("\n")
        ));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write(dir: &Path, name: &str, text: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join(name), text).unwrap();
    }

    fn texts(files: &[InstructionFile]) -> Vec<&str> {
        files.iter().map(|f| f.text.as_str()).collect()
    }

    #[test]
    fn walks_from_repo_root_down_with_one_file_per_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        let project = repo.join("services/api");
        fs::create_dir_all(repo.join(".git")).unwrap();
        write(&repo, AGENTS_FILE, "repo");
        write(&repo.join("services"), AGENTS_FILE, "services");
        write(&repo.join("services"), OVERRIDE_FILE, "services override");
        write(&project, "CLAUDE.md", "api fallback");
        // Above the repository: ignored.
        write(tmp.path(), AGENTS_FILE, "outside");

        let files = discover_in(None, Some(&project));
        assert_eq!(texts(&files), vec!["repo", "services override", "api fallback"]);
    }

    #[test]
    fn global_override_replaces_global_file_and_comes_first() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        write(&home, AGENTS_FILE, "global");
        let project = tmp.path().join("p");
        write(&project, AGENTS_FILE, "project");
        assert_eq!(texts(&discover_in(Some(&home), Some(&project))), vec!["global", "project"]);

        write(&home, OVERRIDE_FILE, "global override");
        assert_eq!(texts(&discover_in(Some(&home), None)), vec!["global override"]);
    }

    #[test]
    fn empty_files_fall_through_and_size_is_capped() {
        let tmp = tempfile::tempdir().unwrap();
        write(tmp.path(), OVERRIDE_FILE, "  \n");
        write(tmp.path(), AGENTS_FILE, &"é".repeat(MAX_TOTAL_BYTES));
        let files = discover_in(None, Some(tmp.path()));
        assert_eq!(files.len(), 1);
        assert!(files[0].truncated && files[0].text.len() <= MAX_TOTAL_BYTES);
        assert!(files[0].path.ends_with(AGENTS_FILE));
    }

    #[test]
    fn nested_files_are_listed_with_override_winning() {
        let tmp = tempfile::tempdir().unwrap();
        write(tmp.path(), AGENTS_FILE, "root");
        write(&tmp.path().join("a"), AGENTS_FILE, "a");
        write(&tmp.path().join("b/c"), AGENTS_FILE, "c");
        write(&tmp.path().join("b/c"), OVERRIDE_FILE, "c override");
        let nested = nested(tmp.path());
        assert_eq!(nested, vec![tmp.path().join("a/AGENTS.md"), tmp.path().join("b/c/AGENTS.override.md")]);

        let section = prompt_section(&discover_in(None, Some(tmp.path())), &nested, Some(tmp.path())).unwrap();
        assert!(section.contains("<agents_md path=\"AGENTS.md\">\nroot\n</agents_md>"));
        assert!(section.contains("- a/AGENTS.md") && section.contains("- b/c/AGENTS.override.md"));
    }

    #[test]
    fn no_files_no_section() {
        assert!(prompt_section(&[], &[], None).is_none());
    }
}
