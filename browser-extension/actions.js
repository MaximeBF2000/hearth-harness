// The commands Hearth sends (see PROTOCOL.md): tab management, page reading,
// and input through CDP, with the overlay cursor animated before each action.

import * as cdp from "./cdp.js";
import * as page from "./page.js";
import * as sessions from "./sessions.js";
import { emit } from "./bridge.js";

const MAX_SCREENSHOT_WIDTH = 1280;
const MAX_READ_CHARS = 40_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Image pixels per CSS pixel of the last screenshot of each tab, to map x/y back. */
const screenshotScale = {};

async function inPage(tabId, fn, ...args) {
  let res;
  try {
    [res] = await chrome.scripting.executeScript({ target: { tabId }, func: fn, args });
  } catch (err) {
    const msg = String(err?.message ?? err);
    if (/cannot be scripted|cannot access|chrome:\/\/|extensions gallery|Cannot access contents/i.test(msg)) {
      throw new Error("This page is protected by Chrome (chrome://, the Web Store, a PDF viewer…) and cannot be read or controlled. Navigate to a regular web page.");
    }
    throw new Error(msg);
  }
  const result = res?.result;
  if (result && typeof result === "object" && result.error) throw new Error(result.error);
  return result;
}

async function pageInfo(tabId) {
  const t = await chrome.tabs.get(tabId);
  return { url: t.url || t.pendingUrl || "", title: t.title ?? "" };
}

function hostOf(url) {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------- cursor

/** Glides the overlay cursor to (x, y) and remembers where it is. */
async function moveCursor(tabId, x, y) {
  // The page animates; the wait happens here, as hidden tabs throttle their own timers.
  const duration = await sessions.overlay(tabId, "move", x, y);
  sessions.setCursor(tabId, { x, y });
  await sleep((typeof duration === "number" ? duration : 0) + 40);
}

/** A target as CSS viewport coordinates: a ref (scrolled into view) or screenshot x/y. */
async function locate(tabId, params) {
  if (params.ref) {
    const ref = String(params.ref).replace(/^\[?ref=|\]$/g, "");
    const r = await inPage(tabId, page.resolveRef, ref);
    if (r.covered && !params.force) {
      throw new Error(`${r.label} [ref=${ref}] is covered by ${r.covered} (a dialog, banner or overlay?). Close or handle it first, or pass force=true to click anyway.`);
    }
    return { x: r.x, y: r.y, label: r.label, editable: r.editable, ref };
  }
  if (params.x != null && params.y != null) {
    const scale = screenshotScale[tabId] ?? 1;
    const x = Number(params.x) / scale;
    const y = Number(params.y) / scale;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("x and y must be numbers");
    return { x, y, label: `point (${Math.round(params.x)}, ${Math.round(params.y)})` };
  }
  throw new Error("Pass a ref from browser_snapshot (preferred), or x and y coordinates from a screenshot.");
}

// ---------------------------------------------------------------- screenshot

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function screenshot(tabId) {
  const view = await inPage(tabId, page.scrollState);
  await sessions.overlay(tabId, "capture", true);
  let shot;
  try {
    shot = await Promise.race([
      cdp.send(tabId, "Page.captureScreenshot", { format: "jpeg", quality: 85, fromSurface: true }),
      sleep(15_000).then(() => {
        throw new Error("The tab did not render a screenshot in time (Chrome may have suspended it). Try again, or use browser_snapshot.");
      }),
    ]);
  } finally {
    await sessions.overlay(tabId, "capture", false);
  }
  // One image pixel per CSS pixel (capped in width), so x/y read off the image map back simply.
  const scale = Math.min(1, MAX_SCREENSHOT_WIDTH / view.viewportWidth);
  const width = Math.round(view.viewportWidth * scale);
  const height = Math.round(view.viewportHeight * scale);
  const blob = await (await fetch(`data:image/jpeg;base64,${shot.data}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const out = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
  screenshotScale[tabId] = scale;
  return { data: toBase64(await out.arrayBuffer()), mime: "image/jpeg", width, height, scale };
}

// ---------------------------------------------------------------- live preview

const previews = {}; // sessionId → { tabId, lastSent, timer }
const PREVIEW_MIN_INTERVAL_MS = 110;

cdp.onEvent((tabId, method, params) => {
  if (method !== "Page.screencastFrame") return;
  void cdp.send(tabId, "Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
  for (const [sessionId, p] of Object.entries(previews)) {
    if (p.tabId !== tabId) continue;
    const now = Date.now();
    if (now - p.lastSent < PREVIEW_MIN_INTERVAL_MS) continue;
    p.lastSent = now;
    p.gotFrame = true;
    emit("preview.frame", {
      session: sessionId,
      tabId,
      data: params.data,
      mime: "image/jpeg",
      width: params.metadata?.deviceWidth,
      height: params.metadata?.deviceHeight,
    });
  }
});

async function previewStart(s, tabId) {
  const existing = previews[s.id];
  if (existing && existing.tabId === tabId) return;
  await previewStop(s);
  const p = (previews[s.id] = { tabId, lastSent: 0, gotFrame: false, timer: null });
  // Attaching starts the screencast the preview is made of.
  await cdp.attach(tabId);
  // An immediate frame, then a slow refresh: screencasts only send frames when
  // something changes, and hidden tabs may not produce any.
  const still = async () => {
    if (previews[s.id] !== p) return;
    try {
      if (!cdp.isAttached(tabId)) await cdp.attach(tabId);
      if (Date.now() - p.lastSent > 900) {
        const shot = await Promise.race([
          cdp.send(tabId, "Page.captureScreenshot", { format: "jpeg", quality: 60, fromSurface: true }),
          sleep(5000).then(() => null),
        ]);
        if (!shot) throw new Error("timeout");
        p.lastSent = Date.now();
        emit("preview.frame", { session: s.id, tabId, data: shot.data, mime: "image/jpeg" });
      }
    } catch {}
    if (previews[s.id] === p) p.timer = setTimeout(still, 1000);
  };
  void still();
}

async function previewStop(s) {
  const p = previews[s.id];
  if (!p) return;
  delete previews[s.id];
  clearTimeout(p.timer);
}

/** Keeps a running preview on the session's current tab. */
export async function followCurrentTab(s) {
  const p = previews[s.id];
  if (p && s.current != null && p.tabId !== s.current) await previewStart(s, s.current).catch(() => {});
}

export function previewTab(sessionId) {
  return previews[sessionId]?.tabId;
}

// ---------------------------------------------------------------- commands

async function withTab(s, params, label, fn) {
  const tabId = await sessions.target(s, params.tabId);
  if (s.current !== tabId) sessions.setCurrent(s, tabId);
  await cdp.attach(tabId);
  await sessions.setWorking(s, true, label);
  try {
    return await fn(tabId);
  } finally {
    await followCurrentTab(s);
    await sessions.setWorking(s, true, "Working…");
  }
}

async function afterAction(tabId, before) {
  // Give the page a moment to react; wait for a navigation it may have started.
  await sleep(250);
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (t?.status === "loading" || (t && before && t.url !== before.url)) await cdp.waitForLoad(tabId, 10_000);
  return { ...(await pageInfo(tabId)), beforeUrl: before?.url };
}

function normalizeUrl(url) {
  url = String(url ?? "").trim();
  if (!url) throw new Error("Missing url");
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(url)) return `http://${url}`;
  if (/^[^\s/]+\.[^\s/]+/.test(url)) return `https://${url}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(url)}`;
}

export async function handle(method, params) {
  await sessions.load();
  const { paused = false } = await chrome.storage.local.get("paused");
  if (paused && !["tabs.list", "session.release", "session.tabs", "preview.stop"].includes(method)) {
    throw new Error("The user paused Hearth's browser control in the extension. Ask them to resume it.");
  }
  const s = sessions.ensure(params.session, params.sessionTitle);

  switch (method) {
    case "tabs.list": {
      const tabs = await chrome.tabs.query({ windowType: "normal" });
      return {
        tabs: tabs
          .filter((t) => !t.incognito)
          .map((t) => ({
            id: t.id,
            title: t.title ?? "",
            url: t.url || t.pendingUrl || "",
            active: t.active,
            windowId: t.windowId,
            owned: sessions.ownerOf(t.id) === s.id,
            current: s.current === t.id,
          })),
      };
    }

    case "tabs.new": {
      const url = params.url ? normalizeUrl(params.url) : "about:blank";
      await sessions.setWorking(s, true, `Opening ${hostOf(url)}`);
      const tab = await sessions.open(s, url, !!params.foreground);
      await cdp.attach(tab.id);
      if (params.url) await cdp.waitForLoad(tab.id);
      await followCurrentTab(s);
      await sessions.setWorking(s, true, "Working…");
      return { tab: await sessions.tabInfo(tab.id, s) };
    }

    case "tabs.select": {
      const tab = await sessions.claim(s, params.tabId);
      await cdp.attach(tab.id);
      await followCurrentTab(s);
      await sessions.setWorking(s, true, "Working…");
      return { tab: await sessions.tabInfo(tab.id, s) };
    }

    case "tabs.close": {
      await sessions.close(s, params.tabId);
      await followCurrentTab(s);
      return { current: s.current };
    }

    case "tabs.focus": {
      const tabId = await sessions.target(s, params.tabId, { create: false });
      const tab = await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return {};
    }

    case "session.tabs":
      return { tabs: await sessions.tabsOf(s), current: s.current };

    case "session.release": {
      await previewStop(s);
      await sessions.release(s);
      return {};
    }

    case "preview.start": {
      const tabId = await sessions.target(s, params.tabId, { create: false });
      await previewStart(s, tabId);
      return { tabId };
    }

    case "preview.stop":
      await previewStop(s);
      return {};

    case "page.navigate": {
      const action = params.action ?? (["back", "forward", "reload"].includes(params.url) ? params.url : null);
      const url = action ? null : normalizeUrl(params.url);
      const label = action ? { back: "Going back", forward: "Going forward", reload: "Reloading" }[action] : `Opening ${hostOf(url)}`;
      return withTab(s, params, label, async (tabId) => {
        if (action === "reload") {
          await cdp.send(tabId, "Page.reload", {});
        } else if (action) {
          const history = await cdp.send(tabId, "Page.getNavigationHistory");
          const entry = history.entries[history.currentIndex + (action === "back" ? -1 : 1)];
          if (!entry) throw new Error(`There is no page to go ${action} to.`);
          await cdp.send(tabId, "Page.navigateToHistoryEntry", { entryId: entry.id });
        } else {
          const res = await cdp.send(tabId, "Page.navigate", { url });
          if (res.errorText) throw new Error(`Could not open ${url}: ${res.errorText}`);
        }
        await cdp.waitForLoad(tabId);
        return pageInfo(tabId);
      });
    }

    case "page.snapshot":
      return withTab(s, params, "Reading the page", (tabId) => inPage(tabId, page.snapshotPage, { maxChars: params.maxChars ?? 12000 }));

    case "page.find":
      return withTab(s, params, `Looking for “${params.query}”`, (tabId) => inPage(tabId, page.snapshotPage, { query: String(params.query ?? "") }));

    case "page.read":
      return withTab(s, params, "Reading the page", (tabId) => inPage(tabId, page.readPage, params.maxChars ?? MAX_READ_CHARS));

    case "page.screenshot":
      return withTab(s, params, "Looking at the page", async (tabId) => ({ ...(await screenshot(tabId)), ...(await pageInfo(tabId)) }));

    case "page.evaluate":
      return withTab(s, params, "Running a script", async (tabId) => {
        const result = await cdp.evaluate(tabId, String(params.code ?? ""), { replMode: true });
        return { value: result.value === undefined ? (result.description ?? result.type) : result.value, type: result.type };
      });

    case "page.wait":
      return withTab(s, params, params.text ? `Waiting for “${params.text}”` : "Waiting", async (tabId) => {
        const timeout = Math.min(Number(params.seconds ?? (params.text ? 10 : 2)), 60) * 1000;
        if (!params.text) {
          await sleep(timeout);
          return { found: true };
        }
        const start = Date.now();
        while (Date.now() - start < timeout) {
          if (await inPage(tabId, page.pageHasText, params.text).catch(() => false)) return { found: true };
          await sleep(300);
        }
        return { found: false };
      });

    case "input.click":
      return withTab(s, params, "Clicking", async (tabId) => {
        const before = await pageInfo(tabId);
        const target = await locate(tabId, params);
        await sessions.setWorking(s, true, `Clicking ${target.label}`);
        await moveCursor(tabId, target.x, target.y);
        void sessions.overlay(tabId, "click", target.x, target.y);
        const button = ["left", "right", "middle"].includes(params.button) ? params.button : "left";
        await cdp.click(tabId, target.x, target.y, { button, clickCount: Number(params.clickCount) || 1 });
        return { target: target.label, ...(await afterAction(tabId, before)) };
      });

    case "input.hover":
      return withTab(s, params, "Hovering", async (tabId) => {
        const target = await locate(tabId, params);
        await sessions.setWorking(s, true, `Pointing at ${target.label}`);
        await moveCursor(tabId, target.x, target.y);
        await cdp.mouseMove(tabId, target.x, target.y);
        await sleep(300);
        return { target: target.label };
      });

    case "input.type":
      return withTab(s, params, "Typing", async (tabId) => {
        const before = await pageInfo(tabId);
        const text = String(params.text ?? "");
        let label = "the focused element";
        if (params.ref) {
          const target = await locate(tabId, params);
          label = target.label;
          await sessions.setWorking(s, true, `Typing in ${label}`);
          await moveCursor(tabId, target.x, target.y);
          void sessions.overlay(tabId, "click", target.x, target.y);
          await cdp.click(tabId, target.x, target.y);
          await sleep(60);
        } else {
          await sessions.setWorking(s, true, "Typing");
        }
        const prepared = await inPage(tabId, page.prepareTyping, params.ref ? String(params.ref).replace(/^\[?ref=|\]$/g, "") : null, params.clear !== false);
        if (!params.ref) label = prepared.label;
        if (text) await cdp.insertText(tabId, text);
        if (params.submit) {
          await sleep(80);
          await cdp.pressKeys(tabId, "Enter");
        }
        return { target: label, ...(await afterAction(tabId, before)) };
      });

    case "input.key":
      return withTab(s, params, `Pressing ${params.keys}`, async (tabId) => {
        const before = await pageInfo(tabId);
        const combos = String(params.keys ?? "").split(/\s+/).filter(Boolean);
        if (!combos.length) throw new Error("Missing keys");
        for (const combo of combos.slice(0, 20)) {
          await cdp.pressKeys(tabId, combo);
          await sleep(40);
        }
        return afterAction(tabId, before);
      });

    case "input.scroll":
      return withTab(s, params, "Scrolling", async (tabId) => {
        if (params.ref && !params.direction) {
          await inPage(tabId, page.scrollRefIntoView, String(params.ref).replace(/^\[?ref=|\]$/g, ""));
          await sleep(200);
          return inPage(tabId, page.scrollState);
        }
        const view = await inPage(tabId, page.scrollState);
        let { x, y } = params.ref ? await locate(tabId, { ref: params.ref, force: true }) : { x: view.viewportWidth / 2, y: view.viewportHeight / 2 };
        const pages = Math.min(Math.max(Number(params.amount ?? 0.8) || 0.8, 0.1), 10);
        const dir = String(params.direction ?? "down");
        const dy = dir === "up" ? -1 : dir === "down" ? 1 : 0;
        const dx = dir === "left" ? -1 : dir === "right" ? 1 : 0;
        if (!dx && !dy) throw new Error('direction must be "up", "down", "left" or "right"');
        await moveCursor(tabId, x, y);
        const total = (dy ? view.viewportHeight : view.viewportWidth) * pages;
        const steps = Math.max(1, Math.round(total / 400));
        for (let i = 0; i < steps; i++) {
          await cdp.wheel(tabId, x, y, (dx * total) / steps, (dy * total) / steps);
          await sleep(40);
        }
        await sleep(300);
        return inPage(tabId, page.scrollState);
      });

    case "input.select":
      return withTab(s, params, "Choosing an option", async (tabId) => {
        const target = await locate(tabId, { ref: params.ref, force: true });
        await sessions.setWorking(s, true, `Choosing in ${target.label}`);
        await moveCursor(tabId, target.x, target.y);
        void sessions.overlay(tabId, "click", target.x, target.y);
        const values = Array.isArray(params.values) ? params.values : [params.values ?? params.value];
        return inPage(tabId, page.selectOptions, target.ref, values.filter((v) => v != null));
      });

    default:
      throw new Error(`Unknown method ${method}`);
  }
}

/** Stops everything a session does (user pressed Stop, or closed the debugging bar). */
export async function stopSession(sessionId, reason) {
  const s = sessions.get(sessionId);
  if (!s) return;
  await previewStop(s);
  await sessions.release(s);
  emit("session.stopped", { session: sessionId, reason });
}

/** Hearth went away: nothing can be acting any more, so every session is released. */
export async function releaseAll() {
  for (const s of Object.values(sessions.all())) {
    await previewStop(s);
    if (s.working || s.tabs.some((t) => cdp.isAttached(t))) await sessions.release(s);
  }
}
