//! App settings are stored as a single JSON document so that adding a new
//! setting never requires a migration: missing fields fall back to defaults.

use super::Db;
use anyhow::Result;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const SETTINGS_KEY: &str = "app";

pub const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11434";
const DEFAULT_IMAGE_SERVER_URL: &str = "http://127.0.0.1:8000";
const DEFAULT_CONTEXT_LENGTH: u32 = 32_768;
const DEFAULT_BASH_TIMEOUT_SECS: u64 = 120;
const DEFAULT_MAX_TOOL_ROUNDS: u32 = 50;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub ollama_url: String,
    pub default_model: String,
    /// Model used in "auto" permission mode to approve or reject actions.
    /// Empty means "use the chat's own model".
    pub reviewer_model: String,
    pub global_system_prompt: String,
    /// Tools the agent is allowed to use, by name.
    pub enabled_tools: Vec<String>,
    pub default_permission_mode: String,
    pub context_length: u32,
    pub bash_timeout_secs: u64,
    pub max_tool_rounds: u32,
    pub auto_title: bool,
    /// "duckduckgo" or "searxng"
    pub search_provider: String,
    pub searxng_url: String,
    pub theme: String,
    /// Image model id for the `generate_image` tool. Empty disables image generation.
    pub image_model: String,
    pub image_server_url: String,
    /// Keyboard shortcuts overridden by the user: action id → binding (e.g. "Mod+J").
    pub shortcuts: BTreeMap<String, String>,
    /// What Enter does while the agent works: "steer" (interrupt it with the
    /// message) or "queue" (send it once the agent is done). ⌘/Ctrl+Enter does the other.
    pub enter_behavior: String,
    /// Lets the Hearth Browser Control extension connect (browser_* tools).
    pub browser_enabled: bool,
    /// Loopback port the extension connects to.
    pub browser_port: u16,
    /// How many batches of `tools::ADDED_TOOLS` these settings have seen. Missing
    /// in settings saved before tools were added, hence 0 there.
    #[serde(default)]
    pub tools_version: usize,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            ollama_url: DEFAULT_OLLAMA_URL.to_string(),
            default_model: String::new(),
            reviewer_model: String::new(),
            global_system_prompt: String::new(),
            enabled_tools: crate::tools::ALL_TOOL_NAMES.iter().map(|s| s.to_string()).collect(),
            default_permission_mode: "ask_for_write".to_string(),
            context_length: DEFAULT_CONTEXT_LENGTH,
            bash_timeout_secs: DEFAULT_BASH_TIMEOUT_SECS,
            max_tool_rounds: DEFAULT_MAX_TOOL_ROUNDS,
            auto_title: true,
            search_provider: "duckduckgo".to_string(),
            searxng_url: String::new(),
            theme: "dark".to_string(),
            image_model: String::new(),
            image_server_url: DEFAULT_IMAGE_SERVER_URL.to_string(),
            shortcuts: BTreeMap::new(),
            enter_behavior: "steer".to_string(),
            browser_enabled: true,
            browser_port: crate::browser::DEFAULT_PORT,
            tools_version: crate::tools::ADDED_TOOLS.len(),
        }
    }
}

impl Settings {
    pub fn tool_enabled(&self, name: &str) -> bool {
        if name == crate::tools::GENERATE_IMAGE {
            return !self.image_model.is_empty();
        }
        self.enabled_tools.iter().any(|t| t == name)
    }

    /// Switches on, once, the tools released after these settings were saved.
    fn upgrade(mut self) -> Self {
        for added in crate::tools::ADDED_TOOLS.iter().skip(self.tools_version) {
            for name in *added {
                if !self.enabled_tools.iter().any(|t| t == name) {
                    self.enabled_tools.push(name.to_string());
                }
            }
        }
        self.tools_version = crate::tools::ADDED_TOOLS.len();
        self
    }
}

impl Db {
    pub fn get_settings(&self) -> Result<Settings> {
        let raw: Option<String> = self
            .conn()
            .query_row("SELECT value FROM settings WHERE key = ?1", [SETTINGS_KEY], |r| r.get(0))
            .ok();
        Ok(raw.and_then(|s| serde_json::from_str::<Settings>(&s).ok()).map(Settings::upgrade).unwrap_or_default())
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<()> {
        self.conn().execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![SETTINGS_KEY, serde_json::to_string(settings)?],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_tools_are_switched_on_once_for_old_settings() {
        let old: Settings = serde_json::from_str(r#"{"enabledTools":["read_file"]}"#).unwrap();
        let upgraded = old.upgrade();
        assert!(upgraded.tool_enabled(crate::tools::CHAT_HISTORY) && upgraded.tool_enabled("read_file"));

        // Once seen, a tool the user turns off stays off.
        let mut off = upgraded.clone();
        off.enabled_tools.retain(|t| t != crate::tools::CHAT_HISTORY);
        let saved: Settings = serde_json::from_str(&serde_json::to_string(&off).unwrap()).unwrap();
        assert!(!saved.upgrade().tool_enabled(crate::tools::CHAT_HISTORY));
    }
}
