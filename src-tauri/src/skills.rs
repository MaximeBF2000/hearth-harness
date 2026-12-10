//! Agent Skills (https://agentskills.io): folders holding a `SKILL.md` file with
//! YAML frontmatter (`name`, `description`, optional `license`, `compatibility`,
//! `metadata`, `allowed-tools`) followed by Markdown instructions.
//!
//! Skills are discovered in `<project>/.agents/skills/` and `~/.agents/skills/`
//! (project skills win on name collisions). Disclosure is progressive:
//! - the catalog (name + description + location) goes in the system prompt for
//!   skills that are discoverable (`metadata.discoverable`, default true);
//! - the body is loaded on activation, either by the model (`activate_skill`)
//!   or by the user mentioning `$skill-name` in a message;
//! - bundled resources (scripts/, references/, assets/) are only listed, and
//!   read with the regular file tools when the instructions need them.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const SKILLS_DIR: &str = ".agents/skills";
const SKILL_FILE: &str = "SKILL.md";
const MAX_NAME_CHARS: usize = 64;
const MAX_DESCRIPTION_CHARS: usize = 1024;
const MAX_RESOURCES_LISTED: usize = 50;
const MAX_RESOURCE_DEPTH: usize = 4;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub name: String,
    pub description: String,
    /// Absolute path of the SKILL.md file.
    pub location: String,
    /// "project" or "user".
    pub scope: String,
    /// Listed in the system prompt so the model can pick it by itself.
    /// Non-discoverable skills only run when the user mentions them (`$name`).
    pub discoverable: bool,
    pub license: Option<String>,
    pub compatibility: Option<String>,
    /// Problems found while loading (the skill still loads).
    pub warnings: Vec<String>,
}

impl Skill {
    pub fn dir(&self) -> PathBuf {
        Path::new(&self.location).parent().map(Path::to_path_buf).unwrap_or_default()
    }
}

#[derive(Deserialize)]
struct Frontmatter {
    name: Option<String>,
    description: Option<String>,
    license: Option<String>,
    compatibility: Option<String>,
    #[serde(default)]
    metadata: BTreeMap<String, serde_yaml::Value>,
}

/// Splits a SKILL.md into its frontmatter and body.
fn split_frontmatter(text: &str) -> Option<(&str, &str)> {
    let text = text.trim_start_matches('\u{feff}');
    let rest = text.strip_prefix("---")?;
    let rest = rest.strip_prefix("\r\n").or_else(|| rest.strip_prefix('\n'))?;
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            return Some((&rest[..offset], &rest[offset + line.len()..]));
        }
        offset += line.len();
    }
    None
}

/// Lenient YAML parsing: a common authoring mistake is an unquoted value
/// containing `: ` (e.g. `description: Use when: …`); retry with values quoted.
fn parse_frontmatter(yaml: &str) -> Result<Frontmatter, String> {
    match serde_yaml::from_str(yaml) {
        Ok(fm) => Ok(fm),
        Err(first) => {
            let quoted: String = yaml
                .lines()
                .map(|line| match line.split_once(": ") {
                    Some((key, value))
                        if !line.starts_with(' ') && !value.starts_with(['"', '\'', '|', '>']) && value.contains(": ") =>
                    {
                        format!("{key}: \"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
                    }
                    _ => line.to_string(),
                })
                .collect::<Vec<_>>()
                .join("\n");
            serde_yaml::from_str(&quoted).map_err(|_| first.to_string())
        }
    }
}

/// `metadata.discoverable` is a boolean; the spec maps metadata to strings, so "false" works too.
fn discoverable(metadata: &BTreeMap<String, serde_yaml::Value>) -> bool {
    match metadata.get("discoverable") {
        Some(serde_yaml::Value::Bool(b)) => *b,
        Some(serde_yaml::Value::String(s)) => !matches!(s.trim().to_ascii_lowercase().as_str(), "false" | "no" | "0"),
        _ => true,
    }
}

fn name_warnings(name: &str, dir_name: &str) -> Vec<String> {
    let mut warnings = Vec::new();
    let valid_chars = name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if name.chars().count() > MAX_NAME_CHARS
        || !valid_chars
        || name.starts_with('-')
        || name.ends_with('-')
        || name.contains("--")
    {
        warnings.push("name should be 1-64 lowercase letters, digits and single hyphens".into());
    }
    if name != dir_name {
        warnings.push(format!("name does not match its folder `{dir_name}`"));
    }
    warnings
}

/// Loads one skill folder. `Err` means the skill is skipped (with the reason).
pub fn load(dir: &Path, scope: &str) -> Result<Skill, String> {
    let file = dir.join(SKILL_FILE);
    let text = std::fs::read_to_string(&file).map_err(|e| e.to_string())?;
    let (yaml, _) = split_frontmatter(&text).ok_or("missing YAML frontmatter")?;
    let fm = parse_frontmatter(yaml)?;
    let dir_name = dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let description = fm.description.map(|d| d.trim().to_string()).filter(|d| !d.is_empty()).ok_or("missing description")?;
    let name = fm.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| dir_name.clone());

    let mut warnings = name_warnings(&name, &dir_name);
    if description.chars().count() > MAX_DESCRIPTION_CHARS {
        warnings.push("description is longer than 1024 characters".into());
    }
    Ok(Skill {
        discoverable: discoverable(&fm.metadata),
        name,
        description,
        location: file.to_string_lossy().to_string(),
        scope: scope.to_string(),
        license: fm.license,
        compatibility: fm.compatibility,
        warnings,
    })
}

fn scan(base: &Path, scope: &str, out: &mut Vec<Skill>) {
    let Ok(entries) = std::fs::read_dir(base) else { return };
    let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.join(SKILL_FILE).is_file()).collect();
    dirs.sort();
    for dir in dirs {
        if let Ok(skill) = load(&dir, scope) {
            if !out.iter().any(|s| s.name == skill.name) {
                out.push(skill);
            }
        }
    }
}

fn user_skills_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(SKILLS_DIR))
}

/// Skills available in a working directory: project skills first (they win on
/// name collisions), then the user's own skills. Sorted by name.
pub fn discover(project_root: Option<&Path>) -> Vec<Skill> {
    let mut skills = Vec::new();
    if let Some(root) = project_root {
        scan(&root.join(SKILLS_DIR), "project", &mut skills);
    }
    if let Some(dir) = user_skills_dir() {
        scan(&dir, "user", &mut skills);
    }
    skills.sort_by(|a, b| a.name.cmp(&b.name));
    skills
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// The system prompt section listing discoverable skills, or None when there are none.
pub fn catalog(skills: &[Skill]) -> Option<String> {
    let listed: Vec<&Skill> = skills.iter().filter(|s| s.discoverable).collect();
    if listed.is_empty() {
        return None;
    }
    let entries: String = listed
        .iter()
        .map(|s| {
            format!(
                "  <skill>\n    <name>{}</name>\n    <description>{}</description>\n    <location>{}</location>\n  </skill>\n",
                xml_escape(&s.name),
                xml_escape(&s.description),
                xml_escape(&s.location)
            )
        })
        .collect();
    Some(format!(
        "Skills:\nThe following skills provide specialized instructions for specific tasks. \
         When a task matches a skill's description, call the activate_skill tool with the skill's name to load its full instructions \
         before proceeding. When a skill references relative paths, resolve them against the skill's directory and use absolute paths in tool calls.\n\
         <available_skills>\n{entries}</available_skills>"
    ))
}

fn list_resources(dir: &Path) -> (Vec<String>, bool) {
    let mut files = Vec::new();
    let mut truncated = false;
    let walker = ignore::WalkBuilder::new(dir).max_depth(Some(MAX_RESOURCE_DEPTH)).hidden(true).build();
    for entry in walker.flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(dir) else { continue };
        if rel == Path::new(SKILL_FILE) {
            continue;
        }
        if files.len() >= MAX_RESOURCES_LISTED {
            truncated = true;
            break;
        }
        files.push(rel.to_string_lossy().to_string());
    }
    files.sort();
    (files, truncated)
}

/// The full instructions of a skill, wrapped for the model (body only, frontmatter stripped).
pub fn content(skill: &Skill) -> Result<String, String> {
    let text = std::fs::read_to_string(&skill.location).map_err(|e| e.to_string())?;
    let body = split_frontmatter(&text).map(|(_, body)| body).unwrap_or(&text).trim();
    let dir = skill.dir();
    let (resources, truncated) = list_resources(&dir);
    let mut out = format!("<skill_content name=\"{}\">\n{body}\n\nSkill directory: {}\nRelative paths in this skill are relative to the skill directory.", skill.name, dir.display());
    if !resources.is_empty() {
        out.push_str("\n<skill_resources>\n");
        for file in &resources {
            out.push_str(&format!("  <file>{}</file>\n", xml_escape(file)));
        }
        if truncated {
            out.push_str("  <!-- more files not listed -->\n");
        }
        out.push_str("</skill_resources>");
    }
    out.push_str("\n</skill_content>");
    Ok(out)
}

/// Skill names mentioned as `$name` in a user message, in order, without duplicates.
pub fn mentions<'a>(text: &str, skills: &'a [Skill]) -> Vec<&'a Skill> {
    let mut found: Vec<&Skill> = Vec::new();
    let mut rest = text;
    while let Some(pos) = rest.find('$') {
        let preceded_ok = pos == 0 || rest[..pos].ends_with(|c: char| c.is_whitespace() || "([{\"'".contains(c));
        let after = &rest[pos + 1..];
        let len = after.find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_')).unwrap_or(after.len());
        let word = after[..len].trim_end_matches('-');
        if preceded_ok {
            if let Some(skill) = skills.iter().find(|s| s.name == word) {
                if !found.iter().any(|s| s.name == skill.name) {
                    found.push(skill);
                }
            }
        }
        rest = &after[len..];
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, name: &str, frontmatter: &str) -> PathBuf {
        let skill_dir = dir.join(name);
        std::fs::create_dir_all(skill_dir.join("scripts")).unwrap();
        std::fs::write(skill_dir.join(SKILL_FILE), format!("---\n{frontmatter}\n---\n\n# Title\nDo the thing.\n")).unwrap();
        std::fs::write(skill_dir.join("scripts/run.sh"), "echo hi").unwrap();
        skill_dir
    }

    #[test]
    fn loads_skills_with_metadata_and_lenient_yaml() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join(SKILLS_DIR);
        write(&base, "pdf-tools", "name: pdf-tools\ndescription: Work with PDFs. Use when: the user mentions PDFs");
        write(&base, "secret", "name: secret\ndescription: Hidden one\nmetadata:\n  discoverable: false");
        write(&base, "quoted", "name: quoted\ndescription: Quoted\nmetadata:\n  discoverable: \"false\"");
        write(&base, "broken", "name: broken");

        let skills = discover(Some(tmp.path()));
        let project: Vec<&Skill> = skills.iter().filter(|s| s.scope == "project").collect();
        assert_eq!(project.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), vec!["pdf-tools", "quoted", "secret"]);
        assert!(project[0].discoverable && !project[1].discoverable && !project[2].discoverable);
        assert!(project[0].description.contains("Use when: the user"));

        let catalog = catalog(&project.into_iter().cloned().collect::<Vec<_>>()).unwrap();
        assert!(catalog.contains("<name>pdf-tools</name>") && !catalog.contains("secret"));
    }

    #[test]
    fn content_strips_frontmatter_and_lists_resources() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = write(tmp.path(), "demo", "name: demo\ndescription: Demo skill");
        let skill = load(&dir, "user").unwrap();
        let text = content(&skill).unwrap();
        assert!(text.starts_with("<skill_content name=\"demo\">\n# Title"));
        assert!(!text.contains("description: Demo"));
        assert!(text.contains("<file>scripts/run.sh</file>"));
    }

    #[test]
    fn finds_dollar_mentions() {
        let tmp = tempfile::tempdir().unwrap();
        let skills = vec![load(&write(tmp.path(), "pdf-tools", "name: pdf-tools\ndescription: d"), "user").unwrap()];
        let names = |text: &str| mentions(text, &skills).iter().map(|s| s.name.clone()).collect::<Vec<_>>();
        assert_eq!(names("use $pdf-tools please, $pdf-tools again"), vec!["pdf-tools"]);
        assert!(names("costs $5 and a$pdf-tools").is_empty());
        assert_eq!(names("($pdf-tools)"), vec!["pdf-tools"]);
    }
}
