// Connection to the Hearth desktop app: a WebSocket to 127.0.0.1 carrying
// JSON requests (app → extension), responses and events (extension → app).
// See PROTOCOL.md.

export const DEFAULT_PORT = 47823;
export const PROTOCOL_VERSION = 1;
const PING_INTERVAL_MS = 20_000;
const MAX_BACKOFF_MS = 10_000;

let socket = null;
let opening = false;
let state = "disconnected"; // disconnected | connecting | connected
let appInfo = null;
let backoff = 500;
let retryTimer = null;
let pingTimer = null;
let handler = async () => { throw new Error("No handler"); };
const listeners = new Set();

export function onRequest(fn) {
  handler = fn;
}

/** Called with the connection status whenever it changes (for the popup and badge). */
export function onStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function status() {
  return { state, app: appInfo };
}

function setState(next) {
  state = next;
  for (const fn of listeners) fn(status());
}

async function port() {
  const { port } = await chrome.storage.local.get("port");
  return Number(port) || DEFAULT_PORT;
}

export function send(frame) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
}

export function emit(event, data) {
  send({ event, data });
}

/** Connects unless already connected or connecting. Safe to call often. */
export async function connect() {
  if (opening || (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING))) return;
  opening = true;
  clearTimeout(retryTimer);
  retryTimer = null;
  if (state !== "connected") setState("connecting");
  let ws;
  try {
    ws = new WebSocket(`ws://127.0.0.1:${await port()}/hearth`);
  } catch {
    opening = false;
    scheduleRetry();
    return;
  }
  opening = false;
  socket = ws;
  ws.onopen = async () => {
    backoff = 500;
    const { paused = false } = await chrome.storage.local.get("paused");
    emit("hello", {
      extension: "hearth-browser",
      version: chrome.runtime.getManifest().version,
      protocol: PROTOCOL_VERSION,
      userAgent: navigator.userAgent,
      paused,
    });
    clearInterval(pingTimer);
    pingTimer = setInterval(() => send({ type: "ping" }), PING_INTERVAL_MS);
    setState("connected");
  };
  ws.onmessage = (e) => void receive(e.data);
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    appInfo = null;
    clearInterval(pingTimer);
    setState("disconnected");
    scheduleRetry();
  };
  ws.onerror = () => {}; // onclose follows
}

/** Drops the connection and reconnects (after a port change). */
export function reconnect() {
  const ws = socket;
  socket = null;
  try { ws?.close(); } catch {}
  backoff = 500;
  void connect();
}

function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void connect();
  }, backoff);
  backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
}

async function receive(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (msg.type === "welcome") {
    appInfo = { name: msg.app, version: msg.version };
    setState("connected");
    return;
  }
  if (msg.type === "pong" || msg.id == null || !msg.method) return;
  try {
    const result = await handler(msg.method, msg.params ?? {});
    send({ id: msg.id, result: result ?? {} });
  } catch (err) {
    send({ id: msg.id, error: { message: err?.message ?? String(err) } });
  }
}
