// Which tabs each Hearth session (chat) controls, the tab groups that show it,
// and the working state shown on the tabs (group title, overlay, badge).
// Persisted in chrome.storage.session so a service worker restart keeps it.

import * as cdp from "./cdp.js";
import { emit } from "./bridge.js";

const GROUP_COLOR = "orange";
const state = { sessions: {}, owner: {}, cursors: {} };
const listeners = new Set();
let loaded = null;

/** fn(sessionId): the session's tabs changed (opened, closed, navigated, retitled, current). */
export function onChange(fn) {
  listeners.add(fn);
}

export function load() {
  loaded ??= chrome.storage.session.get("hearth").then(({ hearth }) => {
    if (hearth) Object.assign(state, hearth);
    // Working flags do not survive a restart: no command is running any more.
    for (const s of Object.values(state.sessions)) s.working = false;
  });
  return loaded;
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void chrome.storage.session.set({ hearth: state }), 100);
}

const changeTimers = {};
function changed(sessionId) {
  clearTimeout(changeTimers[sessionId]);
  changeTimers[sessionId] = setTimeout(() => {
    for (const fn of listeners) fn(sessionId);
  }, 120);
  save();
  void updateBadge();
}

export function all() {
  return state.sessions;
}

export function get(sessionId) {
  return state.sessions[sessionId];
}

export function ownerOf(tabId) {
  return state.owner[tabId];
}

export function ensure(sessionId, title) {
  if (!sessionId) throw new Error("Missing session");
  let s = state.sessions[sessionId];
  if (!s) {
    s = state.sessions[sessionId] = { id: sessionId, title: "", tabs: [], current: null, working: false, label: "", groups: {} };
  }
  if (title && title !== s.title) {
    s.title = title;
    void refreshGroups(s);
  }
  return s;
}

export function cursor(tabId) {
  return state.cursors[tabId];
}

export function setCursor(tabId, pos) {
  if (pos) state.cursors[tabId] = pos;
}

async function tabExists(tabId) {
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

/** The tab a command acts on: `tabId` (must be owned), else the current tab, else a new one. */
export async function target(s, tabId, { create = true } = {}) {
  if (tabId != null) {
    tabId = Number(tabId);
    if (!s.tabs.includes(tabId)) {
      throw new Error(`Tab ${tabId} is not controlled by this chat. Use browser_tabs with action "select" to take control of it first.`);
    }
    if (!(await tabExists(tabId))) {
      forget(tabId);
      throw new Error(`Tab ${tabId} was closed.`);
    }
    return tabId;
  }
  if (s.current != null && (await tabExists(s.current))) return s.current;
  if (s.current != null) forget(s.current);
  if (!create) throw new Error("This chat controls no tab yet. Open one with browser_navigate.");
  return (await open(s, "about:blank", false)).id;
}

async function windowFor(s) {
  if (s.current != null) {
    try {
      return (await chrome.tabs.get(s.current)).windowId;
    } catch {}
  }
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (win && !win.incognito) return win.id;
  } catch {}
  const wins = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const win = wins.find((w) => !w.incognito);
  if (win) return win.id;
  return (await chrome.windows.create({ focused: false, state: "normal" })).id;
}

export async function open(s, url, foreground) {
  const windowId = await windowFor(s);
  const tab = await chrome.tabs.create({ windowId, url: url || "about:blank", active: !!foreground });
  adopt(s, tab.id);
  await group(s, tab.id);
  return tab;
}

/** Makes an existing tab owned by (and current in) the session. */
export async function claim(s, tabId) {
  tabId = Number(tabId);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new Error(`No tab with id ${tabId}. Use browser_tabs to list them.`);
  if (tab.incognito) throw new Error("Incognito tabs cannot be controlled.");
  const previous = state.owner[tabId];
  if (previous && previous !== s.id) {
    const other = state.sessions[previous];
    if (other) {
      other.tabs = other.tabs.filter((t) => t !== tabId);
      if (other.current === tabId) other.current = other.tabs.at(-1) ?? null;
      changed(other.id);
    }
  }
  adopt(s, tabId);
  await group(s, tabId);
  return tab;
}

function adopt(s, tabId) {
  if (!s.tabs.includes(tabId)) s.tabs.push(tabId);
  s.current = tabId;
  state.owner[tabId] = s.id;
  changed(s.id);
}

export function setCurrent(s, tabId) {
  if (s.current !== tabId) {
    s.current = tabId;
    changed(s.id);
  }
}

/** Drops a tab from its session (closed, or handed back to the user). */
export function forget(tabId) {
  const sessionId = state.owner[tabId];
  delete state.owner[tabId];
  delete state.cursors[tabId];
  const s = state.sessions[sessionId];
  if (!s) return;
  s.tabs = s.tabs.filter((t) => t !== tabId);
  if (s.current === tabId) s.current = s.tabs.at(-1) ?? null;
  changed(s.id);
}

export async function close(s, tabId) {
  tabId = Number(tabId);
  if (!s.tabs.includes(tabId)) throw new Error(`Tab ${tabId} is not controlled by this chat; it was left open.`);
  forget(tabId);
  await cdp.detach(tabId);
  await chrome.tabs.remove(tabId).catch(() => {});
}

// ---------------------------------------------------------------- tab groups

function groupTitle(s) {
  const title = s.title.length > 22 ? `${s.title.slice(0, 21)}…` : s.title;
  return `${s.working ? "● " : ""}Hearth${title ? ` · ${title}` : ""}`;
}

async function group(s, tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    let groupId = s.groups[tab.windowId];
    if (groupId != null) {
      try {
        await chrome.tabGroups.get(groupId);
      } catch {
        groupId = null;
      }
    }
    if (tab.groupId !== -1 && tab.groupId === groupId) return;
    if (groupId != null) {
      await chrome.tabs.group({ groupId, tabIds: [tabId] });
    } else {
      groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId: tab.windowId } });
      s.groups[tab.windowId] = groupId;
      await chrome.tabGroups.update(groupId, { title: groupTitle(s), color: GROUP_COLOR, collapsed: false });
      save();
    }
  } catch {
    // Tab groups are cosmetic: a window type without groups is fine.
  }
}

async function refreshGroups(s) {
  for (const groupId of Object.values(s.groups)) {
    await chrome.tabGroups.update(groupId, { title: groupTitle(s) }).catch(() => {});
  }
}

// ---------------------------------------------------------------- working state & overlay

/** Runs a function of overlay.js in a tab, injecting the overlay first. Never throws. */
export async function overlay(tabId, op, ...args) {
  try {
    // Immediately: by default injection waits for the page to be idle, which
    // could apply an old update after newer ones.
    await chrome.scripting.executeScript({ target: { tabId }, files: ["overlay.js"], injectImmediately: true });
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      injectImmediately: true,
      func: (op, args) => window.__hearthOverlay?.[op]?.(...args),
      args: [op, args],
    });
    return res?.result ?? null;
  } catch {
    return null; // Protected page (chrome://, Web Store) or tab gone.
  }
}

// Increasing across service worker restarts, so the page can drop late, stale updates.
let lastSeq = 0;
const nextSeq = () => (lastSeq = Math.max(Date.now(), lastSeq + 1));

export async function showState(s, tabId) {
  if (tabId == null) return;
  await overlay(tabId, "state", { seq: nextSeq(), visible: true, working: s.working, label: s.label, cursor: state.cursors[tabId] });
}

export async function setWorking(s, working, label = "") {
  const changedWorking = s.working !== working;
  if (changedWorking || s.label !== label) emit("session.activity", { session: s.id, working, label });
  s.working = working;
  s.label = label;
  if (changedWorking) {
    void refreshGroups(s);
    void updateBadge();
  }
  await showState(s, s.current);
}

/** The agent is done for now: debugger detached, overlay removed, group title back to idle. */
export async function release(s) {
  s.working = false;
  s.label = "";
  emit("session.activity", { session: s.id, working: false, label: "" });
  void refreshGroups(s);
  for (const tabId of s.tabs) {
    await cdp.detach(tabId);
    await overlay(tabId, "remove", nextSeq());
  }
  save();
  void updateBadge();
}

async function updateBadge() {
  const working = Object.values(state.sessions).some((s) => s.working);
  const count = Object.keys(state.owner).length;
  await chrome.action.setBadgeBackgroundColor({ color: working ? "#f0b13c" : "#6d7382" }).catch(() => {});
  await chrome.action.setBadgeText({ text: working ? "●" : count ? String(count) : "" }).catch(() => {});
}

// ---------------------------------------------------------------- tab lifecycle

chrome.tabs.onRemoved.addListener((tabId) => {
  if (state.owner[tabId]) forget(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  const sessionId = state.owner[tabId];
  if (!sessionId) return;
  if (info.title !== undefined || info.url !== undefined || info.status === "complete" || info.favIconUrl !== undefined) {
    changed(sessionId);
  }
  // A new document lost the overlay: show it again while the session is active.
  const s = state.sessions[sessionId];
  if (info.status === "complete" && s && cdp.isAttached(tabId)) void showState(s, tabId);
});

chrome.tabs.onReplaced.addListener((added, removed) => {
  const sessionId = state.owner[removed];
  if (!sessionId) return;
  const s = state.sessions[sessionId];
  forget(removed);
  if (s) adopt(s, added);
});

export async function tabInfo(tabId, s) {
  const t = await chrome.tabs.get(tabId);
  return {
    id: t.id,
    title: t.title ?? "",
    url: t.url || t.pendingUrl || "",
    favIconUrl: t.favIconUrl ?? "",
    active: t.active,
    windowId: t.windowId,
    loading: t.status === "loading",
    current: s ? s.current === t.id : false,
  };
}

export async function tabsOf(s) {
  const out = [];
  for (const tabId of s.tabs) {
    try {
      out.push(await tabInfo(tabId, s));
    } catch {}
  }
  return out;
}
