//! The Chrome extension ships inside the app and is written to a stable folder
//! (`<app data>/browser-extension`) at startup, which the user loads once with
//! "Load unpacked" in chrome://extensions.

use std::path::{Path, PathBuf};

macro_rules! files {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../browser-extension/", $name)) as &[u8])),*]
    };
}

static FILES: &[(&str, &[u8])] = files![
    "manifest.json",
    "background.js",
    "bridge.js",
    "cdp.js",
    "sessions.js",
    "actions.js",
    "page.js",
    "overlay.js",
    "popup.html",
    "popup.css",
    "popup.js",
    "PROTOCOL.md",
    "icons/icon-16.png",
    "icons/icon-32.png",
    "icons/icon-48.png",
    "icons/icon-128.png",
];

/// The extension version, read from its manifest.
pub fn version() -> String {
    let manifest = FILES.iter().find(|(n, _)| *n == "manifest.json").map(|(_, b)| *b).unwrap_or_default();
    serde_json::from_slice::<serde_json::Value>(manifest)
        .ok()
        .and_then(|v| v["version"].as_str().map(str::to_string))
        .unwrap_or_default()
}

/// Writes the extension's files into `dir` (only those that changed).
pub fn install(dir: &Path) -> std::io::Result<PathBuf> {
    for (name, bytes) in FILES {
        let path = dir.join(name);
        if std::fs::read(&path).is_ok_and(|current| current == *bytes) {
            continue;
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&path, bytes)?;
    }
    Ok(dir.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installs_every_file_and_reads_the_version() {
        let dir = tempfile::tempdir().unwrap();
        install(dir.path()).unwrap();
        assert!(dir.path().join("manifest.json").exists() && dir.path().join("icons/icon-128.png").exists());
        assert!(!version().is_empty());
        // Every module the service worker imports is shipped.
        for (name, bytes) in FILES.iter().filter(|(n, _)| n.ends_with(".js")) {
            let text = std::str::from_utf8(bytes).unwrap();
            for import in text.lines().filter_map(|l| l.split("from \"./").nth(1)).map(|r| r.trim_end_matches("\";")) {
                assert!(FILES.iter().any(|(n, _)| *n == import), "{name} imports {import}, which is not shipped");
            }
        }
    }
}
