// Service worker: connects to Hearth, routes its commands, reports tab changes,
// and answers the popup and the in-page Stop button.

import * as bridge from "./bridge.js";
import * as cdp from "./cdp.js";
import * as sessions from "./sessions.js";
import { followCurrentTab, handle, previewTab, releaseAll, stopSession } from "./actions.js";

bridge.onRequest(handle);

sessions.onChange(async (sessionId) => {
  const s = sessions.get(sessionId);
  if (!s) return;
  await followCurrentTab(s);
  bridge.emit("session.tabs", { session: sessionId, tabs: await sessions.tabsOf(s), current: s.current, previewTab: previewTab(sessionId) ?? null });
});

cdp.onDetach((tabId, reason) => {
  const sessionId = sessions.ownerOf(tabId);
  // The user closed Chrome's "is debugging this browser" bar: they want control back.
  if (sessionId && reason === "canceled_by_user") void stopSession(sessionId, "debugger_detached");
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    await sessions.load();
    switch (msg?.type) {
      case "hearth-stop": {
        const sessionId = msg.session ?? (sender.tab ? sessions.ownerOf(sender.tab.id) : null);
        if (sessionId) await stopSession(sessionId, "user");
        return { ok: true };
      }
      case "status": {
        const { paused = false, port } = await chrome.storage.local.get(["paused", "port"]);
        const list = [];
        for (const s of Object.values(sessions.all())) {
          const tabs = await sessions.tabsOf(s);
          if (tabs.length) list.push({ id: s.id, title: s.title, working: s.working, label: s.label, tabs });
        }
        return { ...bridge.status(), paused, port: Number(port) || bridge.DEFAULT_PORT, sessions: list };
      }
      case "set-paused": {
        await chrome.storage.local.set({ paused: !!msg.paused });
        if (msg.paused) for (const id of Object.keys(sessions.all())) await stopSession(id, "user");
        bridge.emit("status", { paused: !!msg.paused });
        return { ok: true };
      }
      case "set-port": {
        await chrome.storage.local.set({ port: Number(msg.port) || bridge.DEFAULT_PORT });
        bridge.reconnect();
        return { ok: true };
      }
      case "reconnect":
        bridge.reconnect();
        return { ok: true };
      case "focus-tab": {
        const tab = await chrome.tabs.update(msg.tabId, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        return { ok: true };
      }
      default:
        return { ok: false };
    }
  })().then(reply, (err) => reply({ ok: false, error: String(err?.message ?? err) }));
  return true; // async reply
});

let wasConnected = false;
bridge.onStatus((status) => {
  if (wasConnected && status.state === "disconnected") void sessions.load().then(releaseAll);
  wasConnected = status.state === "connected";
  chrome.runtime.sendMessage({ type: "status-changed", status }).catch(() => {});
  chrome.action.setTitle({ title: status.state === "connected" ? "Hearth Browser Control · connected" : "Hearth Browser Control · waiting for Hearth" }).catch(() => {});
});

// The service worker sleeps when idle: an alarm wakes it to reconnect while
// Hearth is not running (an open WebSocket keeps it awake once connected).
chrome.alarms.create("hearth-reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "hearth-reconnect") void bridge.connect();
});
chrome.runtime.onStartup.addListener(() => void bridge.connect());
chrome.runtime.onInstalled.addListener(() => void bridge.connect());

void sessions.load().then(() => bridge.connect());
