//! Bridge to the Hearth Browser Control Chrome extension (see
//! `browser-extension/PROTOCOL.md`). Hearth runs a WebSocket server on the
//! loopback interface; the extension connects to it and executes the requests
//! the `browser_*` tools send, answering with results and streaming events
//! (tab changes, live preview frames, the user pressing Stop).

pub mod extension;

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_util::sync::CancellationToken;

pub const DEFAULT_PORT: u16 = 47823;
/// Fixed by the `key` in the extension's manifest.json.
pub const EXTENSION_ID: &str = "migieelcdkepcaicebeefmoikaflhncn";
pub const BROWSER_EVENT: &str = "browser-event";
const PROTOCOL_VERSION: u64 = 1;
/// Requests normally answer in well under this; navigation waits up to 15 s in the extension.
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(60);

/// What the browser panel of the UI shows.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserStatus {
    /// The server listens (Settings → Browser is on and the port was free).
    pub listening: bool,
    pub port: u16,
    pub connected: bool,
    /// Extension version, from its hello.
    pub version: Option<String>,
    pub user_agent: Option<String>,
    /// The user turned agent control off in the extension popup.
    pub paused: bool,
    /// Why the server is not listening.
    pub error: Option<String>,
    /// The extension's protocol differs from this app's: one of them needs updating.
    pub outdated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum BrowserEvent {
    Status { status: BrowserStatus },
    /// The tabs a chat controls changed.
    Tabs { chat_id: String, tabs: Value, current: Option<i64> },
    /// A live preview frame (base64 JPEG) of a chat's current tab.
    Frame { chat_id: String, tab_id: i64, data: String },
    /// What the agent is doing in the browser, e.g. `Clicking button "Sign in"`.
    Activity { chat_id: String, working: bool, label: String },
    /// The user took over (Stop in the page or popup, or closed Chrome's debugging bar).
    Stopped { chat_id: String, reason: String },
}

pub type BrowserSink = Arc<dyn Fn(BrowserEvent) + Send + Sync>;

struct Connection {
    id: u64,
    tx: mpsc::UnboundedSender<String>,
}

type Pending = HashMap<u64, (u64, oneshot::Sender<Result<Value, String>>)>;

#[derive(Default)]
struct Inner {
    conn: Mutex<Option<Connection>>,
    pending: Mutex<Pending>,
    next_id: AtomicU64,
    status: Mutex<BrowserStatus>,
    sink: OnceLock<BrowserSink>,
    server: Mutex<Option<CancellationToken>>,
    /// Chats that used the browser since their run started (released when it ends).
    active: Mutex<HashSet<String>>,
}

/// Cheap to clone; all clones share the same connection.
#[derive(Clone, Default)]
pub struct Bridge {
    inner: Arc<Inner>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Bridge {
    pub fn new() -> Self {
        Self::default()
    }

    /// Where events go (the window). Set once.
    pub fn set_sink(&self, sink: BrowserSink) {
        let _ = self.inner.sink.set(sink);
    }

    fn emit(&self, event: BrowserEvent) {
        if let Some(sink) = self.inner.sink.get() {
            sink(event);
        }
    }

    pub fn status(&self) -> BrowserStatus {
        lock(&self.inner.status).clone()
    }

    fn update_status(&self, f: impl FnOnce(&mut BrowserStatus)) {
        let status = {
            let mut status = lock(&self.inner.status);
            let before = status.clone();
            f(&mut status);
            if *status == before {
                return;
            }
            status.clone()
        };
        self.emit(BrowserEvent::Status { status });
    }

    pub fn is_connected(&self) -> bool {
        let status = self.status();
        status.connected && !status.paused
    }

    /// (Re)starts the server on `port`, or stops it when `enabled` is false.
    pub async fn configure(&self, enabled: bool, port: u16) {
        if let Some(token) = lock(&self.inner.server).take() {
            token.cancel();
        }
        self.drop_connection();
        if !enabled {
            self.update_status(|s| *s = BrowserStatus { port, ..Default::default() });
            return;
        }
        // A restarted server may need a moment for the old socket to close.
        let mut listener = None;
        let mut error = None;
        for _ in 0..10 {
            match TcpListener::bind(("127.0.0.1", port)).await {
                Ok(l) => {
                    listener = Some(l);
                    break;
                }
                Err(e) => {
                    error = Some(e);
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        }
        let Some(listener) = listener else {
            let message = format!("Port {port} is not available ({}). Pick another port in Settings → Browser and in the extension.", error.map(|e| e.to_string()).unwrap_or_default());
            self.update_status(|s| *s = BrowserStatus { port, error: Some(message), ..Default::default() });
            return;
        };
        let token = CancellationToken::new();
        *lock(&self.inner.server) = Some(token.clone());
        self.update_status(|s| *s = BrowserStatus { listening: true, port, ..Default::default() });
        let bridge = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = token.cancelled() => break,
                    accepted = listener.accept() => {
                        if let Ok((stream, _)) = accepted {
                            tokio::spawn(bridge.clone().serve(stream, token.clone()));
                        }
                    }
                }
            }
        });
    }

    fn drop_connection(&self) {
        lock(&self.inner.conn).take();
        for (_, (_, tx)) in lock(&self.inner.pending).drain() {
            let _ = tx.send(Err("The browser extension disconnected".into()));
        }
        self.update_status(|s| {
            s.connected = false;
            s.version = None;
            s.user_agent = None;
            s.paused = false;
            s.outdated = false;
        });
    }

    async fn serve(self, stream: TcpStream, token: CancellationToken) {
        // Only our extension may connect: web pages cannot forge the Origin header.
        let check = |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
            let origin = req.headers().get("origin").and_then(|v| v.to_str().ok()).unwrap_or("");
            if origin == format!("chrome-extension://{EXTENSION_ID}") && req.uri().path() == "/hearth" {
                Ok(resp)
            } else {
                let mut deny = ErrorResponse::new(Some("Forbidden".into()));
                *deny.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::FORBIDDEN;
                Err(deny)
            }
        };
        let Ok(ws) = tokio_tungstenite::accept_hdr_async(stream, check).await else { return };
        let (mut write, mut read) = ws.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        // The newest connection wins (e.g. the extension reloaded).
        if lock(&self.inner.conn).replace(Connection { id, tx: tx.clone() }).is_some() {
            for (_, (_, tx)) in lock(&self.inner.pending).drain() {
                let _ = tx.send(Err("The browser extension reconnected".into()));
            }
        }
        let _ = tx.send(json!({ "type": "welcome", "app": "Hearth", "version": env!("CARGO_PKG_VERSION"), "protocol": PROTOCOL_VERSION }).to_string());

        let writer = tokio::spawn(async move {
            while let Some(text) = rx.recv().await {
                if write.send(WsMessage::text(text)).await.is_err() {
                    break;
                }
            }
            let _ = write.close().await;
        });
        loop {
            let frame = tokio::select! {
                _ = token.cancelled() => break,
                frame = read.next() => frame,
            };
            match frame {
                Some(Ok(WsMessage::Text(text))) => self.receive(id, &tx, text.as_str()),
                Some(Ok(WsMessage::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            }
            // Replaced by a newer connection: stop reading this one.
            if lock(&self.inner.conn).as_ref().is_none_or(|c| c.id != id) {
                break;
            }
        }
        drop(tx);
        writer.abort();
        let current = lock(&self.inner.conn).as_ref().is_some_and(|c| c.id == id);
        if current {
            self.drop_connection();
        }
    }

    fn receive(&self, conn_id: u64, tx: &mpsc::UnboundedSender<String>, text: &str) {
        let Ok(msg) = serde_json::from_str::<Value>(text) else { return };
        if msg["type"] == "ping" {
            let _ = tx.send(json!({ "type": "pong" }).to_string());
            return;
        }
        if let Some(id) = msg["id"].as_u64() {
            let pending = lock(&self.inner.pending).remove(&id);
            if let Some((_, reply)) = pending {
                let result = match msg.get("error") {
                    Some(e) if !e.is_null() => Err(e["message"].as_str().unwrap_or("Unknown browser error").to_string()),
                    _ => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = reply.send(result);
            }
            return;
        }
        let data = &msg["data"];
        let chat_id = || data["session"].as_str().unwrap_or_default().to_string();
        match msg["event"].as_str().unwrap_or_default() {
            "hello" => {
                let _ = conn_id;
                self.update_status(|s| {
                    s.connected = true;
                    s.version = data["version"].as_str().map(str::to_string);
                    s.user_agent = data["userAgent"].as_str().map(str::to_string);
                    s.paused = data["paused"].as_bool().unwrap_or(false);
                    s.outdated = data["protocol"].as_u64() != Some(PROTOCOL_VERSION);
                });
            }
            "status" => self.update_status(|s| s.paused = data["paused"].as_bool().unwrap_or(false)),
            "session.tabs" => self.emit(BrowserEvent::Tabs { chat_id: chat_id(), tabs: data["tabs"].clone(), current: data["current"].as_i64() }),
            "preview.frame" => {
                if let Some(frame) = data["data"].as_str() {
                    self.emit(BrowserEvent::Frame { chat_id: chat_id(), tab_id: data["tabId"].as_i64().unwrap_or_default(), data: frame.to_string() });
                }
            }
            "session.activity" => self.emit(BrowserEvent::Activity {
                chat_id: chat_id(),
                working: data["working"].as_bool().unwrap_or(false),
                label: data["label"].as_str().unwrap_or_default().to_string(),
            }),
            "session.stopped" => {
                lock(&self.inner.active).remove(&chat_id());
                self.emit(BrowserEvent::Stopped { chat_id: chat_id(), reason: data["reason"].as_str().unwrap_or("user").to_string() });
            }
            _ => {}
        }
    }

    /// Sends a request to the extension and waits for its answer.
    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.call_with_timeout(method, params, DEFAULT_TIMEOUT).await
    }

    pub async fn call_with_timeout(&self, method: &str, mut params: Value, timeout: Duration) -> Result<Value, String> {
        let status = self.status();
        if !status.connected {
            return Err(if status.listening {
                "Chrome is not connected: the Hearth Browser Control extension is not running. Ask the user to open Chrome with the extension installed (Settings → Browser in Hearth).".into()
            } else {
                "Browser control is turned off in Hearth (Settings → Browser).".into()
            });
        }
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (reply, answer) = oneshot::channel();
        {
            let conn = lock(&self.inner.conn);
            let Some(conn) = conn.as_ref() else { return Err("The browser extension disconnected".into()) };
            if !params.is_object() {
                params = json!({});
            }
            lock(&self.inner.pending).insert(id, (conn.id, reply));
            let frame = json!({ "id": id, "method": method, "params": params }).to_string();
            if conn.tx.send(frame).is_err() {
                lock(&self.inner.pending).remove(&id);
                return Err("The browser extension disconnected".into());
            }
        }
        if let Some(session) = params["session"].as_str() {
            if !method.starts_with("preview.") && method != "session.release" && method != "session.tabs" {
                lock(&self.inner.active).insert(session.to_string());
            }
        }
        match tokio::time::timeout(timeout, answer).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("The browser extension disconnected".into()),
            Err(_) => {
                lock(&self.inner.pending).remove(&id);
                Err(format!("The browser did not answer within {} s", timeout.as_secs()))
            }
        }
    }

    /// A chat's run ended: give its tabs back (debugger detached, overlay removed).
    pub fn release(&self, chat_id: &str) {
        if !lock(&self.inner.active).remove(chat_id) {
            return;
        }
        let bridge = self.clone();
        let chat_id = chat_id.to_string();
        tauri::async_runtime::spawn(async move {
            let _ = bridge.call_with_timeout("session.release", json!({ "session": chat_id }), Duration::from_secs(10)).await;
        });
    }
}

#[cfg(test)]
pub(crate) mod tests;
