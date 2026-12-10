//! The agent loop: stream a reply, run the requested tools, repeat until the model is done.

use super::context::{PromptInput, ToolEnv, available_tools, mentionable_skills, prompt_layers, to_ollama_messages, tool_names};
use super::events::AgentEvent;
use super::permissions::{self, CheckRequest, Verdict};
use super::{Runtime, history, subagent};
use crate::db::chats::Chat;
use crate::db::messages::{Message, ToolCall};
use crate::db::new_id;
use crate::db::settings::Settings;
use crate::ollama::{ChatRequest, Ollama};
use crate::tools::image::ImageRequest;
use crate::skills::{self, Skill};
use crate::tools::{self, ACTIVATE_SKILL, CHAT_HISTORY_TOOLS, GENERATE_IMAGE, SPAWN_SUBAGENT, ToolContext, ToolOutput, arg_str};
use anyhow::{Result, bail};
use serde_json::json;
use std::path::Path;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

/// Streamed tokens are batched to keep UI updates cheap.
const DELTA_FLUSH_INTERVAL: Duration = Duration::from_millis(30);

pub async fn run_loop(rt: &Runtime, chat_id: &str, cancel: &CancellationToken) -> Result<()> {
    let settings = rt.db.get_settings()?;
    let ollama = Ollama::new(&settings.ollama_url);

    for _ in 0..settings.max_tool_rounds {
        let stream_cancel = inject_steering(rt, chat_id)?;
        // Reloaded every round: the user may change the permission mode mid-run.
        let chat = rt.db.get_chat(chat_id)?;
        if chat.model.is_empty() {
            bail!("No model selected. Pick a model in the composer.");
        }
        let project = chat.project_id.as_deref().and_then(|id| rt.db.get_project(id).ok());
        let root = rt.root_for(project.as_ref());
        let capabilities = rt.capabilities(&chat.model).await;
        let has = |cap: &str| capabilities.iter().any(|c| c == cap);

        // Rescanned every round so skills added mid-chat are picked up.
        let skills = mentionable_skills(&chat, &settings, skills::discover(project.as_ref().map(|_| root.as_path())));
        let env = ToolEnv { browser: settings.browser_enabled && rt.browser.is_connected(), vision: has("vision") };
        let tools = if has("tools") { available_tools(&chat, &settings, &skills, env) } else { vec![] };
        let names = tool_names(&tools);
        let system = prompt_layers(PromptInput {
            chat: &chat,
            project: project.as_ref(),
            settings: &settings,
            root: &root,
            tools: &names,
            skills: &skills,
        })
        .join();
        let history = rt.db.list_messages(chat_id)?;
        let last_user_request = history.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()).unwrap_or_default();

        let request = ChatRequest {
            model: chat.model.clone(),
            messages: to_ollama_messages(
                system,
                &history,
                settings.tool_enabled(GENERATE_IMAGE).then_some(rt.images_dir.as_path()),
                &skills,
            ),
            tools,
            think: has("thinking").then_some(true),
            format: None,
            options: json!({ "num_ctx": settings.context_length }),
            stream: true,
        };
        let assistant = stream_assistant(rt, chat_id, &ollama, &request, &stream_cancel).await?;
        if cancel.is_cancelled() {
            return Ok(());
        }
        if assistant.tool_calls.is_empty() {
            // Done, unless the user steered: then answer the new message.
            if rt.has_steering(chat_id) {
                continue;
            }
            return Ok(());
        }

        for call in &assistant.tool_calls {
            if cancel.is_cancelled() {
                return Ok(());
            }
            // A steering message skips the rest of this round; every call still gets a result.
            let output = if rt.has_steering(chat_id) {
                AgentEvent::ToolStart { chat_id: chat_id.to_string(), tool_call_id: call.id.clone() }.send(rt);
                ToolOutput::error("Skipped: the user sent a new message before this ran. Read it and adjust.".to_string())
            } else {
                run_tool(rt, &chat, &settings, &root, &skills, call, &last_user_request, cancel).await
            };
            let mut msg = Message::new(chat_id, "tool");
            msg.content = output.content;
            msg.tool_call_id = Some(call.id.clone());
            msg.tool_name = Some(call.name.clone());
            msg.tool_meta = Some(output.meta);
            msg.images = output.images;
            rt.db.insert_message(&msg)?;
            AgentEvent::ToolResult { chat_id: chat_id.to_string(), message: msg }.send(rt);
        }
    }
    bail!("Stopped after {} tool rounds. Send a message to continue.", settings.max_tool_rounds)
}

/// Persists the steering messages sent since the last model call, in order, and
/// returns the token that interrupts the next streamed reply.
fn inject_steering(rt: &Runtime, chat_id: &str) -> Result<CancellationToken> {
    let (messages, stream_cancel) = rt.take_steering(chat_id);
    for mut msg in messages {
        // Dated now, so it sorts after the tool results it follows.
        msg.created_at = crate::db::now_ms();
        rt.db.insert_message(&msg)?;
        AgentEvent::UserMessage { chat_id: chat_id.to_string(), message: msg }.send(rt);
    }
    Ok(stream_cancel)
}

/// Streams one assistant reply, emitting deltas, then persists it.
async fn stream_assistant(
    rt: &Runtime,
    chat_id: &str,
    ollama: &Ollama,
    request: &ChatRequest,
    cancel: &CancellationToken,
) -> Result<Message> {
    let mut msg = Message::new(chat_id, "assistant");
    AgentEvent::AssistantStart { chat_id: chat_id.to_string(), message_id: msg.id.clone() }.send(rt);

    let mut thinking_started: Option<Instant> = None;
    let mut thinking_ms: Option<i64> = None;
    let (mut pending_content, mut pending_thinking) = (String::new(), String::new());
    let mut last_flush = Instant::now();
    let flush = |content: &mut String, thinking: &mut String| {
        if content.is_empty() && thinking.is_empty() {
            return;
        }
        AgentEvent::Delta {
            chat_id: chat_id.to_string(),
            message_id: msg.id.clone(),
            content: std::mem::take(content),
            thinking: std::mem::take(thinking),
        }
        .send(rt);
    };

    let result = ollama
        .chat_stream(request, cancel, |content, thinking| {
            if !thinking.is_empty() && thinking_started.is_none() {
                thinking_started = Some(Instant::now());
            }
            if !content.is_empty() && thinking_ms.is_none() {
                thinking_ms = thinking_started.map(|t| t.elapsed().as_millis() as i64);
            }
            pending_content.push_str(content);
            pending_thinking.push_str(thinking);
            if last_flush.elapsed() >= DELTA_FLUSH_INTERVAL {
                flush(&mut pending_content, &mut pending_thinking);
                last_flush = Instant::now();
            }
        })
        .await;
    flush(&mut pending_content, &mut pending_thinking);
    let result = result?;

    msg.content = result.content.trim().to_string();
    msg.thinking = result.thinking.trim().to_string();
    msg.thinking_ms = thinking_ms.or_else(|| thinking_started.map(|t| t.elapsed().as_millis() as i64)).unwrap_or(0);
    msg.tool_calls = result
        .tool_calls
        .into_iter()
        .map(|c| ToolCall { id: new_id(), name: c.function.name, arguments: c.function.arguments })
        .collect();

    let is_empty = msg.content.is_empty() && msg.thinking.is_empty() && msg.tool_calls.is_empty();
    if !is_empty {
        rt.db.insert_message(&msg)?;
    }
    AgentEvent::AssistantDone { chat_id: chat_id.to_string(), message: msg.clone() }.send(rt);
    if is_empty && !result.cancelled {
        bail!("The model returned an empty response.");
    }
    Ok(msg)
}

async fn run_tool(
    rt: &Runtime,
    chat: &Chat,
    settings: &Settings,
    root: &Path,
    skills: &[Skill],
    call: &ToolCall,
    last_user_request: &str,
    cancel: &CancellationToken,
) -> ToolOutput {
    AgentEvent::ToolStart { chat_id: chat.id.clone(), tool_call_id: call.id.clone() }.send(rt);

    let Some(spec) = tools::spec(&call.name) else {
        return ToolOutput::error(format!("Unknown tool `{}`", call.name));
    };
    if !settings.tool_enabled(spec.toggle) || !chat.tool_enabled(spec.toggle) {
        return ToolOutput::error(format!("The tool `{}` is disabled", call.name));
    }

    let root_str = root.to_string_lossy();
    let verdict = permissions::check(rt, CheckRequest {
        chat_id: &chat.id,
        mode: chat.permission_mode,
        kind: spec.kind,
        call,
        model: &chat.model,
        root: &root_str,
        last_user_request,
        cancel,
    })
    .await;

    let (mut output, review) = match verdict {
        Verdict::Refuse { reason, review } => (ToolOutput::denied(&reason), review),
        Verdict::Run { review } => {
            let output = if call.name == ACTIVATE_SKILL {
                activate_skill(skills, &call.arguments)
            } else if CHAT_HISTORY_TOOLS.contains(&call.name.as_str()) {
                history::execute(&rt.db, chat, &call.name, &call.arguments)
            } else if call.name == SPAWN_SUBAGENT {
                subagent::spawn(rt, chat, &call.arguments, cancel).await
            } else if tools::browser::is_browser_tool(&call.name) {
                tools::browser::execute(&rt.browser, &chat.id, &chat.title, &call.name, &call.arguments).await
            } else if call.name == GENERATE_IMAGE {
                let request = ImageRequest {
                    model: &settings.image_model,
                    server_url: &settings.image_server_url,
                    output_dir: &rt.images_dir,
                    root,
                    cancel,
                };
                tools::image::generate(&call.arguments, request).await
            } else {
                let ctx = ToolContext {
                    root: root.to_path_buf(),
                    bash_timeout_secs: settings.bash_timeout_secs,
                    search_provider: settings.search_provider.clone(),
                    searxng_url: settings.searxng_url.clone(),
                    cancel: cancel.clone(),
                };
                tools::execute(&call.name, &call.arguments, &ctx).await
            };
            (output, review)
        }
    };
    if let Some(review) = review {
        output.meta["review"] = review;
    }
    output
}

fn activate_skill(skills: &[Skill], args: &serde_json::Value) -> ToolOutput {
    let name = match arg_str(args, "name") {
        Ok(n) => n.trim().trim_start_matches('$'),
        Err(e) => return e,
    };
    let Some(skill) = skills.iter().find(|s| s.name == name) else {
        let known: Vec<&str> = skills.iter().filter(|s| s.discoverable).map(|s| s.name.as_str()).collect();
        return ToolOutput::error(format!("No skill named `{name}`. Available: {}", known.join(", ")));
    };
    match skills::content(skill) {
        Ok(text) => ToolOutput::ok(text, json!({ "name": skill.name, "location": skill.location, "scope": skill.scope })),
        Err(e) => ToolOutput::error(format!("Could not read {}: {e}", skill.location)),
    }
}
