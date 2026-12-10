//! Image generation through a local image server (diffusers), which exposes
//! `POST /generate` and answers with PNG bytes.

use super::{ToolOutput, arg_str, arg_u64, paths};
use crate::db::messages::ImageRef;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

/// Loading a model the first time can take minutes; generation itself is usually seconds.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const DEFAULT_SIZE_PX: u64 = 1024;
const MIN_SIZE_PX: u64 = 256;
const MAX_SIZE_PX: u64 = 2048;
/// The image server accepts at most this many reference images.
const MAX_REFERENCE_IMAGES: usize = 4;

/// Image models the image server can run: (id, label).
pub const IMAGE_MODELS: [(&str, &str); 2] = [
    ("flux2-klein-4b", "FLUX.2 [klein] 4B"),
    ("qwen-image-2.1-turbo", "Qwen-Image 2.1 Turbo (uncensored)"),
];

pub struct ImageRequest<'a> {
    pub model: &'a str,
    pub server_url: &'a str,
    /// Folder where generated images are saved.
    pub output_dir: &'a Path,
    /// Relative reference image paths are resolved against this folder.
    pub root: &'a Path,
    pub cancel: &'a CancellationToken,
}

fn size_arg(args: &Value, key: &str) -> u64 {
    arg_u64(args, key).unwrap_or(DEFAULT_SIZE_PX).clamp(MIN_SIZE_PX, MAX_SIZE_PX)
}

fn model_label(model: &str) -> &str {
    IMAGE_MODELS.iter().find(|(id, _)| *id == model).map_or(model, |(_, label)| label)
}

pub async fn generate(args: &Value, req: ImageRequest<'_>) -> ToolOutput {
    let prompt = try_arg!(arg_str(args, "prompt")).trim().to_string();
    let (width, height) = (size_arg(args, "width"), size_arg(args, "height"));
    let reference_paths = reference_paths(args, req.root);
    if reference_paths.len() > MAX_REFERENCE_IMAGES {
        return ToolOutput::error(format!("At most {MAX_REFERENCE_IMAGES} reference images are supported"));
    }
    let mut references = Vec::new();
    for path in &reference_paths {
        match std::fs::read(path) {
            Ok(bytes) => references.push(BASE64.encode(bytes)),
            Err(e) => return ToolOutput::error(format!("Cannot read reference image {}: {e}", path.display())),
        }
    }
    let body = json!({
        "model": req.model,
        "prompt": prompt,
        "width": width,
        "height": height,
        "seed": rand_seed(),
        "references": references,
    });

    let started = Instant::now();
    let url = format!("{}/generate", req.server_url.trim_end_matches('/'));
    let client = reqwest::Client::builder().timeout(REQUEST_TIMEOUT).build().unwrap_or_default();
    let request = client.post(&url).json(&body).send();
    let response = tokio::select! {
        r = request => r,
        _ = req.cancel.cancelled() => return ToolOutput::error("Image generation was stopped"),
    };
    let bytes = match fetch_png(response).await {
        Ok(bytes) => bytes,
        Err(e) => return ToolOutput::error(format!("Image server at {} failed: {e}. Is the image server running?", req.server_url)),
    };

    let path = req.output_dir.join(format!("{}.png", uuid::Uuid::new_v4()));
    if let Err(e) = std::fs::create_dir_all(req.output_dir).and_then(|_| std::fs::write(&path, &bytes)) {
        return ToolOutput::error(format!("Could not save the image: {e}"));
    }
    let path = path.to_string_lossy().to_string();
    ToolOutput::ok(
        format!(
            "Generated a {width}x{height} image with {} and saved it to {path}. The user can see it. \
             To edit it or make a variation later, pass this path in reference_images.",
            model_label(req.model)
        ),
        json!({
            "path": path,
            "references": reference_paths.iter().map(|p| p.to_string_lossy()).collect::<Vec<_>>(),
            "model": model_label(req.model),
            "width": width,
            "height": height,
            "durationMs": started.elapsed().as_millis() as u64,
        }),
    )
}

fn reference_paths(args: &Value, root: &Path) -> Vec<PathBuf> {
    let Some(list) = args.get("reference_images").and_then(Value::as_array) else { return vec![] };
    list.iter().filter_map(Value::as_str).map(|raw| paths::resolve(root, raw)).collect()
}

/// File paths of the images attached to a user message, so the model can pass them
/// as references. The files are written on first use (attachments live in the database).
pub fn attachment_paths(dir: &Path, message_id: &str, images: &[String]) -> Vec<PathBuf> {
    images
        .iter()
        .enumerate()
        .filter_map(|(index, data)| {
            let path = dir.join(format!("attachment-{message_id}-{index}.{}", image_extension(data)));
            if !path.exists() {
                let bytes = BASE64.decode(data).ok()?;
                std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&path, bytes)).ok()?;
            }
            Some(path)
        })
        .collect()
}

/// Removes the image files of deleted messages: generated images and attachment
/// copies. Only files directly inside `dir` are touched; failures are ignored
/// since a leftover file is harmless.
pub fn remove_image_files(dir: &Path, refs: &[ImageRef]) {
    for path in refs.iter().filter_map(|r| r.generated_path.as_deref()).map(Path::new) {
        if path.parent() == Some(dir) {
            let _ = std::fs::remove_file(path);
        }
    }
    let attachment_prefixes: Vec<String> = refs.iter().map(|r| format!("attachment-{}-", r.message_id)).collect();
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if attachment_prefixes.iter().any(|prefix| name.starts_with(prefix)) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Guesses the file extension from the first bytes of a base64-encoded image.
fn image_extension(base64: &str) -> &'static str {
    match base64.get(..4) {
        Some("/9j/") => "jpg",
        Some("UklG") => "webp",
        Some("R0lG") => "gif",
        _ => "png",
    }
}

async fn fetch_png(response: reqwest::Result<reqwest::Response>) -> anyhow::Result<Vec<u8>> {
    let response = response?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        anyhow::bail!("HTTP {status}: {detail}");
    }
    Ok(response.bytes().await?.to_vec())
}

/// A different seed for every call, so asking again gives a new image.
fn rand_seed() -> u32 {
    uuid::Uuid::new_v4().as_u128() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs the local image server running on its default port.
    #[tokio::test]
    #[ignore]
    async fn live_generates_and_saves_a_png() {
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let request = ImageRequest { model: IMAGE_MODELS[0].0, server_url: "http://127.0.0.1:8000", output_dir: dir.path(), root: dir.path(), cancel: &cancel };
        let output = generate(&json!({ "prompt": "a red apple", "width": 512, "height": 512 }), request).await;
        assert_eq!(output.meta["status"], "ok", "{}", output.content);
        let first = output.meta["path"].as_str().unwrap().to_string();
        assert!(std::fs::read(&first).unwrap().starts_with(b"\x89PNG"));

        // Edit the first image: it is sent as a reference.
        let request = ImageRequest { model: IMAGE_MODELS[0].0, server_url: "http://127.0.0.1:8000", output_dir: dir.path(), root: dir.path(), cancel: &cancel };
        let args = json!({ "prompt": "the same apple, but green", "width": 512, "height": 512, "reference_images": [first] });
        let output = generate(&args, request).await;
        assert_eq!(output.meta["status"], "ok", "{}", output.content);
        assert_eq!(output.meta["references"][0], first.as_str());
    }

    #[tokio::test]
    async fn unreachable_server_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let request = ImageRequest { model: IMAGE_MODELS[0].0, server_url: "http://127.0.0.1:9", output_dir: dir.path(), root: dir.path(), cancel: &cancel };
        let output = generate(&json!({ "prompt": "x" }), request).await;
        assert_eq!(output.meta["status"], "error");
    }

    #[test]
    fn deleting_chats_removes_only_their_image_files() {
        use crate::db::Db;
        use crate::db::chats::NewChat;
        use crate::db::messages::Message;
        use crate::db::projects::ProjectInput;

        let dir = tempfile::tempdir().unwrap();
        let db = Db::open_in_memory().unwrap();
        let project = db.create_project(ProjectInput { name: "P".into(), root_path: "/tmp".into(), instructions: String::new() }).unwrap();
        let new_chat = |parent: Option<String>| {
            db.create_chat(NewChat { project_id: Some(project.id.clone()), parent_chat_id: parent, model: "m".into(), ..Default::default() }).unwrap()
        };
        // Adds a generated image (tool message) and an attachment (user message) to a chat.
        let add_images = |chat_id: &str, name: &str| {
            let path = dir.path().join(format!("{name}.png"));
            std::fs::write(&path, b"png").unwrap();
            let mut tool = Message::new(chat_id, "tool");
            tool.tool_name = Some(crate::tools::GENERATE_IMAGE.into());
            tool.tool_meta = Some(json!({ "path": path.to_string_lossy() }));
            db.insert_message(&tool).unwrap();
            let mut user = Message::new(chat_id, "user");
            user.images = vec![BASE64.encode(b"img")];
            db.insert_message(&user).unwrap();
            let attachment = attachment_paths(dir.path(), &user.id, &user.images).remove(0);
            (path, attachment)
        };

        let chat = new_chat(None);
        let subagent = new_chat(Some(chat.id.clone()));
        let other = new_chat(None);
        let (chat_image, chat_attachment) = add_images(&chat.id, "chat");
        let (subagent_image, _) = add_images(&subagent.id, "subagent");
        let (other_image, other_attachment) = add_images(&other.id, "other");
        let outside = tempfile::NamedTempFile::new().unwrap();
        let mut stray = Message::new(&chat.id, "tool");
        stray.tool_name = Some(crate::tools::GENERATE_IMAGE.into());
        stray.tool_meta = Some(json!({ "path": outside.path().to_string_lossy() }));
        db.insert_message(&stray).unwrap();

        let refs = db.chat_image_refs(&chat.id).unwrap();
        db.delete_chat(&chat.id).unwrap();
        remove_image_files(dir.path(), &refs);
        assert!(!chat_image.exists() && !chat_attachment.exists() && !subagent_image.exists());
        assert!(other_image.exists() && other_attachment.exists());
        assert!(outside.path().exists(), "files outside the images folder are never deleted");

        let refs = db.project_image_refs(&project.id).unwrap();
        db.delete_project(&project.id).unwrap();
        remove_image_files(dir.path(), &refs);
        assert!(!other_image.exists() && !other_attachment.exists());
    }

    #[test]
    fn attachments_are_written_once_with_their_extension() {
        let dir = tempfile::tempdir().unwrap();
        let jpeg = BASE64.encode([0xFF, 0xD8, 0xFF, 0xE0]);
        let paths = attachment_paths(dir.path(), "m1", &[jpeg]);
        assert_eq!(paths[0].file_name().unwrap(), "attachment-m1-0.jpg");
        assert_eq!(std::fs::read(&paths[0]).unwrap(), [0xFF, 0xD8, 0xFF, 0xE0]);
    }
}
