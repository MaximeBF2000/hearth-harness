//! `spawn_subagent`: runs a task in a separate chat thread, inline or in the background.

use super::Runtime;
use super::events::AgentEvent;
use crate::db::chats::{Chat, NewChat};
use crate::db::messages::Message;
use crate::tools::{ToolOutput, arg_bool, arg_str};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

const MAX_TITLE_CHARS: usize = 60;

pub async fn spawn(rt: &Runtime, parent: &Chat, args: &Value, cancel: &CancellationToken) -> ToolOutput {
    let task = match arg_str(args, "task") {
        Ok(t) => t.trim().to_string(),
        Err(e) => return e,
    };
    let title = args
        .get("title")
        .and_then(Value::as_str)
        .filter(|t| !t.trim().is_empty())
        .unwrap_or(&task)
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect::<String>();
    let background = arg_bool(args, "background");

    let child = match rt.db.create_chat(NewChat {
        project_id: parent.project_id.clone(),
        parent_chat_id: Some(parent.id.clone()),
        title: Some(title.clone()),
        model: parent.model.clone(),
        permission_mode: Some(parent.permission_mode),
        disabled_tools: Some(parent.disabled_tools.clone()),
        system_prompt: None,
    }) {
        Ok(c) => c,
        Err(e) => return ToolOutput::error(format!("Could not create the subagent thread: {e}")),
    };
    let mut first = Message::new(&child.id, "user");
    first.content = task;
    if let Err(e) = rt.db.insert_message(&first) {
        return ToolOutput::error(format!("Could not start the subagent: {e}"));
    }
    AgentEvent::ChatCreated { chat: child.clone() }.send(rt);
    let meta = json!({ "chatId": child.id, "title": title, "background": background });

    if background {
        return match rt.start_run(&child.id) {
            Ok(()) => ToolOutput::ok(format!("Started background thread \"{title}\". It runs independently; the user can follow it in the sidebar."), meta),
            Err(e) => ToolOutput::error(e.to_string()),
        };
    }

    let token = match rt.register_run(&child.id) {
        Ok(_) if cancel.is_cancelled() => return ToolOutput::error("Cancelled"),
        Ok(own) => {
            // Stopping the parent also stops the subagent.
            let parent_cancel = cancel.clone();
            let child_token = own.clone();
            tauri::async_runtime::spawn(async move {
                tokio::select! {
                    _ = parent_cancel.cancelled() => child_token.cancel(),
                    _ = child_token.cancelled() => {}
                }
            });
            own
        }
        Err(e) => return ToolOutput::error(e.to_string()),
    };
    rt.clone().execute_run(child.id.clone(), token).await;

    let answer = rt
        .db
        .list_messages(&child.id)
        .unwrap_or_default()
        .into_iter()
        .rev()
        .find(|m| m.role == "assistant" && !m.content.is_empty())
        .map(|m| m.content);
    match answer {
        Some(text) => ToolOutput::ok(text, meta),
        None => ToolOutput::error("The subagent finished without an answer"),
    }
}
