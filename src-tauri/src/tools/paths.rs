use std::path::{Component, Path, PathBuf};

/// Resolves a path given by the model against the project root and normalizes
/// `.` / `..` segments lexically (the file may not exist yet).
pub fn resolve(root: &Path, raw: &str) -> PathBuf {
    let raw = raw.trim();
    let expanded = expand_home(raw);
    let joined = if expanded.is_absolute() { expanded } else { root.join(expanded) };
    normalize(&joined)
}

fn expand_home(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(raw)
}

fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Path shown to the user/model: relative to the root when inside it.
pub fn display(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| path.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_relative_paths_against_root() {
        let root = Path::new("/projects/app");
        assert_eq!(resolve(root, "src/main.rs"), PathBuf::from("/projects/app/src/main.rs"));
        assert_eq!(resolve(root, "./a/../b.txt"), PathBuf::from("/projects/app/b.txt"));
        assert_eq!(resolve(root, "/etc/hosts"), PathBuf::from("/etc/hosts"));
        assert_eq!(display(root, &resolve(root, "x/y")), "x/y");
    }
}
