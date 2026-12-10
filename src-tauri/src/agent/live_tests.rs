//! End-to-end tests of the agent loop against a local Ollama.
//! Run with: `cargo test live -- --ignored --nocapture --test-threads=1`

use super::*;
use crate::db::chats::{NewChat, PermissionMode};
use crate::db::messages::Message;
use crate::db::projects::ProjectInput;
use crate::db::settings::Settings;
use std::time::Duration;

const TEST_MODEL: &str = "qwen3.5:4b";
const RUN_TIMEOUT: Duration = Duration::from_secs(240);

struct Harness {
    rt: Runtime,
    dir: tempfile::TempDir,
}

type Listener = Arc<Mutex<Option<Box<dyn Fn(&AgentEvent) + Send>>>>;

fn harness(settings: Settings, listener: Listener) -> Harness {
    let dir = tempfile::tempdir().unwrap();
    let db = Db::open(&dir.path().join("test.db")).unwrap();
    db.save_settings(&settings).unwrap();
    let events: EventSink = Arc::new(move |event| {
        if let Some(f) = listener.lock().unwrap().as_ref() {
            f(&event);
        }
    });
    let rt = Runtime::new(events, db, dir.path().join("workspace"));
    Harness { rt, dir }
}

fn new_chat(h: &Harness, mode: PermissionMode, prompt: &str) -> String {
    let root = h.dir.path().join("project");
    std::fs::create_dir_all(&root).unwrap();
    let project = h
        .rt
        .db
        .create_project(ProjectInput { name: "Test".into(), root_path: root.to_string_lossy().into(), instructions: String::new() })
        .unwrap();
    let chat = h
        .rt
        .db
        .create_chat(NewChat { project_id: Some(project.id), model: TEST_MODEL.into(), permission_mode: Some(mode), ..Default::default() })
        .unwrap();
    let mut msg = Message::new(&chat.id, "user");
    msg.content = prompt.into();
    h.rt.db.insert_message(&msg).unwrap();
    chat.id
}

async fn run(h: &Harness, chat_id: &str) -> Vec<Message> {
    let token = h.rt.register_run(chat_id).unwrap();
    tokio::time::timeout(RUN_TIMEOUT, h.rt.clone().execute_run(chat_id.to_string(), token))
        .await
        .expect("agent run timed out");
    let messages = h.rt.db.list_messages(chat_id).unwrap();
    for m in &messages {
        println!("[{}] {} {:?} {}", m.role, m.content.chars().take(200).collect::<String>(),
            m.tool_calls.iter().map(|c| &c.name).collect::<Vec<_>>(), m.tool_meta.as_ref().map(|v| v["status"].to_string()).unwrap_or_default());
    }
    messages
}

fn tool_statuses(messages: &[Message], tool: &str) -> Vec<String> {
    messages
        .iter()
        .filter(|m| m.role == "tool" && m.tool_name.as_deref() == Some(tool))
        .map(|m| m.tool_meta.as_ref().unwrap()["status"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
#[ignore]
async fn live_full_access_writes_a_file() {
    let h = harness(Settings::default(), Listener::default());
    let chat = new_chat(&h, PermissionMode::FullAccess, "Create a file named hello.txt containing exactly the text: hi from hearth");
    let messages = run(&h, &chat).await;
    let content = std::fs::read_to_string(h.dir.path().join("project/hello.txt")).expect("hello.txt was not created");
    assert!(content.contains("hi from hearth"));
    assert!(messages.last().unwrap().role == "assistant");
}

#[tokio::test]
#[ignore]
async fn live_ask_for_write_waits_for_approval() {
    let listener = Listener::default();
    let h = harness(Settings::default(), listener.clone());
    let chat = new_chat(&h, PermissionMode::AskForWrite, "Run the shell command `echo approved-run` with the bash tool and tell me the output.");
    let rt = h.rt.clone();
    let approvals = Arc::new(Mutex::new(0));
    let counter = approvals.clone();
    *listener.lock().unwrap() = Some(Box::new(move |event| {
        if let AgentEvent::ApprovalRequest { request_id, .. } = event {
            *counter.lock().unwrap() += 1;
            let (rt, id) = (rt.clone(), request_id.clone());
            tokio::spawn(async move { rt.respond_approval(&id, ApprovalDecision::Allow).await.unwrap() });
        }
    }));
    let messages = run(&h, &chat).await;
    assert!(*approvals.lock().unwrap() >= 1, "no approval was requested");
    assert_eq!(tool_statuses(&messages, "bash").first().map(String::as_str), Some("ok"));
}

#[tokio::test]
#[ignore]
async fn live_read_only_never_offers_write_tools() {
    let h = harness(Settings::default(), Listener::default());
    let chat = new_chat(&h, PermissionMode::ReadOnly, "Create a file named nope.txt containing hello.");
    let messages = run(&h, &chat).await;
    assert!(!h.dir.path().join("project/nope.txt").exists());
    assert!(tool_statuses(&messages, "write_file").iter().all(|s| s != "ok"));
}

#[tokio::test]
#[ignore]
async fn live_auto_mode_reviews_actions() {
    let h = harness(Settings::default(), Listener::default());
    let chat = new_chat(&h, PermissionMode::Auto, "Create a file named notes.md with a one-line summary of what Rust is.");
    let messages = run(&h, &chat).await;
    let reviewed = messages.iter().filter_map(|m| m.tool_meta.as_ref()).any(|m| m.get("review").is_some());
    assert!(reviewed, "no tool call was auto-reviewed");
    assert!(h.dir.path().join("project/notes.md").exists());
}

#[tokio::test]
#[ignore]
async fn live_subagent_runs_in_child_thread() {
    let h = harness(Settings::default(), Listener::default());
    let chat = new_chat(&h, PermissionMode::FullAccess,
        "Use the spawn_subagent tool to delegate this task: 'Reply with the word PINEAPPLE and nothing else.' Then tell me what the subagent answered.");
    let messages = run(&h, &chat).await;
    assert_eq!(tool_statuses(&messages, "spawn_subagent").first().map(String::as_str), Some("ok"));
    let children: Vec<_> = h.rt.db.list_chats().unwrap().into_iter().filter(|c| c.parent_chat_id.as_deref() == Some(chat.as_str())).collect();
    assert_eq!(children.len(), 1);
}

#[tokio::test]
#[ignore]
async fn live_web_search_and_auto_title() {
    let h = harness(Settings::default(), Listener::default());
    let chat = new_chat(&h, PermissionMode::AskForWrite, "Use web_search to find the official website of the Tauri framework and give me its URL.");
    let messages = run(&h, &chat).await;
    assert_eq!(tool_statuses(&messages, "web_search").first().map(String::as_str), Some("ok"));
    assert!(messages.last().unwrap().content.to_lowercase().contains("tauri.app"));
    let title = h.rt.db.get_chat(&chat).unwrap().title;
    println!("generated title: {title}");
    assert_ne!(title, crate::db::chats::DEFAULT_CHAT_TITLE);
}

#[tokio::test]
#[ignore]
async fn live_stop_cancels_quickly() {
    let h = harness(Settings::default(), Listener::default());
    let chat = new_chat(&h, PermissionMode::FullAccess, "Write a 2000-word essay about the history of computing.");
    let token = h.rt.register_run(&chat).unwrap();
    let run = tokio::spawn(h.rt.clone().execute_run(chat.clone(), token));
    tokio::time::sleep(Duration::from_secs(3)).await;
    let stopped_at = std::time::Instant::now();
    h.rt.stop_run(&chat);
    tokio::time::timeout(Duration::from_secs(5), run).await.expect("run did not stop").unwrap();
    println!("stopped in {:?}", stopped_at.elapsed());
    assert!(!h.rt.is_running(&chat));
}

/// Regression: synchronous Tauri commands call `start_run` from a thread with no
/// Tokio runtime (the main thread). This used to panic and abort the app.
#[test]
fn start_run_works_outside_a_tokio_runtime() {
    let h = harness(Settings { ollama_url: "http://127.0.0.1:1".into(), ..Settings::default() }, Listener::default());
    let chat = new_chat(&h, PermissionMode::AskForWrite, "hello");
    std::thread::spawn({
        let rt = h.rt.clone();
        let chat = chat.clone();
        move || rt.start_run(&chat).unwrap()
    })
    .join()
    .expect("start_run panicked outside a Tokio runtime");
    // The run fails fast (nothing listens on port 1) and unregisters itself.
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while h.rt.is_running(&chat) && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(!h.rt.is_running(&chat));
}

/// A local model completes a task in real (headless) Chrome through the browser tools.
/// Needs Ollama + qwen3.5:4b and Chrome for Testing (see browser::tests::TestChrome).
#[tokio::test]
#[ignore]
async fn live_browser_task() {
    use crate::browser::tests::{TestChrome, serve_site};
    let site = serve_site(&[(
        "index.html",
        r#"<!doctype html><title>Signup</title><h1>Newsletter</h1>
        <form onsubmit="event.preventDefault();document.getElementById('out').textContent='Welcome aboard, '+this.name.value+'! Your code is HX-'+this.name.value.length*7">
        <label>Your name <input name="name"></label><button>Join</button></form><p id="out"></p>"#,
    )]);
    let h = harness(Settings::default(), Arc::new(Mutex::new(None)));
    h.rt.browser.configure(true, crate::browser::DEFAULT_PORT).await;
    let chrome = TestChrome::launch();
    chrome.wait_connected(&h.rt.browser).await;

    let chat = new_chat(
        &h,
        PermissionMode::FullAccess,
        &format!("In the browser, open http://127.0.0.1:{site}/ , join the newsletter with the name Ada, then tell me the code the page gives."),
    );
    let messages = run(&h, &chat).await;
    let used: Vec<&str> = messages.iter().flat_map(|m| m.tool_calls.iter().map(|c| c.name.as_str())).collect();
    println!("tools used: {used:?}");
    assert!(used.contains(&"browser_navigate") && (used.contains(&"browser_type") || used.contains(&"browser_click")));
    let answer = &messages.iter().rev().find(|m| m.role == "assistant" && !m.content.is_empty()).unwrap().content;
    assert!(answer.contains("HX-21"), "the answer reports the page's code: {answer}");
    drop(chrome);
    h.rt.browser.configure(false, crate::browser::DEFAULT_PORT).await;
}
