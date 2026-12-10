use super::*;
use std::sync::Mutex as StdMutex;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

/// A free port for a test server.
fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

async fn connect(port: u16, origin: &str) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>, String> {
    let mut req = format!("ws://127.0.0.1:{port}/hearth").into_client_request().unwrap();
    req.headers_mut().insert("Origin", origin.parse().unwrap());
    tokio_tungstenite::connect_async(req).await.map(|(ws, _)| ws).map_err(|e| e.to_string())
}

fn recorder(bridge: &Bridge) -> Arc<StdMutex<Vec<BrowserEvent>>> {
    let events = Arc::new(StdMutex::new(Vec::new()));
    let sink = events.clone();
    bridge.set_sink(Arc::new(move |e| sink.lock().unwrap().push(e)));
    events
}

async fn until(mut f: impl FnMut() -> bool) {
    for _ in 0..100 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("condition not met in time");
}

#[tokio::test]
async fn only_the_extension_origin_may_connect() {
    let bridge = Bridge::new();
    let port = free_port();
    bridge.configure(true, port).await;
    assert!(bridge.status().listening);
    assert!(connect(port, "https://evil.example").await.is_err(), "web pages are refused");
    assert!(connect(port, "chrome-extension://someotherextensionid").await.is_err(), "other extensions are refused");
    assert!(connect(port, &format!("chrome-extension://{EXTENSION_ID}")).await.is_ok());
    bridge.configure(false, port).await;
}

#[tokio::test]
async fn requests_are_answered_and_events_forwarded() {
    let bridge = Bridge::new();
    let events = recorder(&bridge);
    let port = free_port();
    bridge.configure(true, port).await;

    assert!(bridge.call("tabs.list", json!({ "session": "c" })).await.unwrap_err().contains("not connected"));

    let mut ws = connect(port, &format!("chrome-extension://{EXTENSION_ID}")).await.unwrap();
    let welcome: Value = serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(welcome["type"], "welcome");
    ws.send(WsMessage::text(json!({ "event": "hello", "data": { "version": "1.0.0", "protocol": 1, "paused": false } }).to_string())).await.unwrap();
    until(|| bridge.is_connected()).await;
    assert_eq!(bridge.status().version.as_deref(), Some("1.0.0"));

    // A fake extension answering one request, then failing the next.
    let fake = tokio::spawn(async move {
        for answer in [json!({ "result": { "tabs": [] } }), json!({ "error": { "message": "boom" } })] {
            let req: Value = serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(req["params"]["session"], "c");
            let mut reply = answer;
            reply["id"] = req["id"].clone();
            ws.send(WsMessage::text(reply.to_string())).await.unwrap();
        }
        ws.send(WsMessage::text(json!({ "event": "session.stopped", "data": { "session": "c", "reason": "user" } }).to_string())).await.unwrap();
        ws.send(WsMessage::text(json!({ "event": "preview.frame", "data": { "session": "c", "tabId": 7, "data": "AAA" } }).to_string())).await.unwrap();
        ws
    });
    assert_eq!(bridge.call("tabs.list", json!({ "session": "c" })).await.unwrap(), json!({ "tabs": [] }));
    assert_eq!(bridge.call("page.snapshot", json!({ "session": "c" })).await.unwrap_err(), "boom");
    let ws = fake.await.unwrap();
    until(|| events.lock().unwrap().iter().any(|e| matches!(e, BrowserEvent::Frame { tab_id: 7, .. }))).await;
    assert!(events.lock().unwrap().iter().any(|e| matches!(e, BrowserEvent::Stopped { chat_id, .. } if chat_id == "c")));

    // Disconnecting fails what is pending and updates the status.
    drop(ws);
    until(|| !bridge.status().connected).await;
    assert!(events.lock().unwrap().iter().any(|e| matches!(e, BrowserEvent::Status { status } if !status.connected)));
    bridge.configure(false, port).await;
}

/// Drives real Chrome (Chrome for Testing, headless) with the extension loaded,
/// through the agent's browser tools. Needs Chrome for Testing: set
/// HEARTH_TEST_CHROME to its binary (puppeteer's cache is tried otherwise).
/// Run: cargo test browser::tests::live -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn live_extension_end_to_end() {
    use crate::tools::browser::execute;
    let site_port = serve_site(&[
        ("index.html", r#"<!doctype html><title>Shop</title>
        <h1>Shop</h1><a href="/two.html">Next page</a>
        <form onsubmit="event.preventDefault();document.getElementById('out').textContent='Thanks '+this.q.value">
        <label>Name <input name="q"></label><button>Send</button></form><p id="out"></p>"#),
        ("two.html", "<!doctype html><title>Two</title><h1>Second page</h1>"),
    ]);
    let bridge = Bridge::new();
    let events = recorder(&bridge);
    bridge.configure(true, DEFAULT_PORT).await;
    assert!(bridge.status().listening, "port {DEFAULT_PORT} busy: is Hearth running?");
    let chrome = TestChrome::launch();
    chrome.wait_connected(&bridge).await;

    let run = |name: &'static str, args: Value| {
        let bridge = bridge.clone();
        async move {
            let out = execute(&bridge, "chat-1", "Live test", name, &args).await;
            println!("── {name} {args}\n{}\n", out.content);
            assert_eq!(out.meta["status"], "ok", "{name} failed: {}", out.content);
            out
        }
    };
    let url = format!("http://127.0.0.1:{site_port}/index.html");
    let out = run("browser_navigate", json!({ "url": url })).await;
    assert!(out.content.contains("heading \"Shop\""));
    let field = out.content.lines().find(|l| l.contains("textbox \"Name\"")).expect("field listed").to_string();
    let field_ref = field.split("[ref=").nth(1).unwrap().split(']').next().unwrap().to_string();
    run("browser_type", json!({ "ref": field_ref, "text": "Ada", "submit": true })).await;
    let found = run("browser_wait", json!({ "text": "Thanks Ada" })).await;
    assert!(found.content.contains("is on the page"));
    let shot = run("browser_screenshot", json!({})).await;
    assert!(shot.images.len() == 1 && shot.images[0].len() > 1000);
    let link = run("browser_find", json!({ "query": "next page" })).await;
    let link_ref = link.content.split("[ref=").nth(1).unwrap().split(']').next().unwrap().to_string();
    let clicked = run("browser_click", json!({ "ref": link_ref })).await;
    assert!(clicked.content.contains("Second page"), "a navigating click returns the new outline");
    let value = run("browser_evaluate", json!({ "code": "document.title + '!'" })).await;
    assert_eq!(value.content, "Two!");
    let tabs = run("browser_tabs", json!({ "action": "list" })).await;
    assert!(tabs.content.contains("current tab of this chat"));
    run("browser_navigate", json!({ "url": "back" })).await;

    bridge.call("preview.start", json!({ "session": "chat-1" })).await.unwrap();
    until(|| events.lock().unwrap().iter().any(|e| matches!(e, BrowserEvent::Frame { .. }))).await;
    bridge.call("preview.stop", json!({ "session": "chat-1" })).await.unwrap();
    assert!(events.lock().unwrap().iter().any(|e| matches!(e, BrowserEvent::Tabs { chat_id, .. } if chat_id == "chat-1")));
    bridge.release("chat-1");
    tokio::time::sleep(Duration::from_millis(500)).await;
    drop(chrome);
    bridge.configure(false, DEFAULT_PORT).await;
}

/// Serves static pages on a free local port (for live tests).
pub(crate) fn serve_site(files: &[(&str, &str)]) -> u16 {
    let site = tempfile::tempdir().unwrap();
    for (name, body) in files {
        std::fs::write(site.path().join(name), body).unwrap();
    }
    let port = free_port();
    let root = site.keep();
    std::thread::spawn(move || {
        let server = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        for stream in server.incoming().flatten() {
            use std::io::{BufRead, BufReader, Write};
            let mut reader = BufReader::new(&stream);
            let mut line = String::new();
            let _ = reader.read_line(&mut line);
            let path = line.split_whitespace().nth(1).unwrap_or("/").trim_start_matches('/');
            let body = std::fs::read(root.join(if path.is_empty() { "index.html" } else { path })).unwrap_or_default();
            let mut s = &stream;
            let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = s.write_all(&body);
        }
    });
    port
}

/// Headless Chrome for Testing with the extension loaded, killed on drop.
/// Set HEARTH_TEST_CHROME to its binary (puppeteer's cache is tried otherwise).
pub(crate) struct TestChrome {
    child: std::process::Child,
    _profile: tempfile::TempDir,
    _ext: tempfile::TempDir,
}

impl TestChrome {
    pub(crate) fn launch() -> Self {
        let binary = std::env::var("HEARTH_TEST_CHROME").unwrap_or_else(|_| {
            let base = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".cache/puppeteer/chrome");
            let mut found = std::fs::read_dir(&base).ok().into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
            found.sort();
            found
                .iter()
                .rev()
                .map(|p| p.join("chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"))
                .find(|p| p.exists())
                .expect("Chrome for Testing not found: set HEARTH_TEST_CHROME")
                .to_string_lossy()
                .to_string()
        });
        let ext = tempfile::tempdir().unwrap();
        extension::install(ext.path()).unwrap();
        let profile = tempfile::tempdir().unwrap();
        let child = std::process::Command::new(binary)
            .args([
                "--headless=new",
                "--no-first-run",
                "--no-default-browser-check",
                "--use-mock-keychain",
                "--password-store=basic",
                "--window-size=1280,800",
                &format!("--user-data-dir={}", profile.path().display()),
                &format!("--disable-extensions-except={}", ext.path().display()),
                &format!("--load-extension={}", ext.path().display()),
                "about:blank",
            ])
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        Self { child, _profile: profile, _ext: ext }
    }

    pub(crate) async fn wait_connected(&self, bridge: &Bridge) {
        for _ in 0..150 {
            if bridge.is_connected() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("the extension did not connect");
    }
}

impl Drop for TestChrome {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
