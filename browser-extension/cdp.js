// Chrome DevTools Protocol through chrome.debugger: attaching to tabs, sending
// commands, and the trusted input events (mouse, keyboard) used by actions.

const attached = new Set();
const eventListeners = new Set();
const detachListeners = new Set();

export function onEvent(fn) {
  eventListeners.add(fn);
}

/** fn(tabId, reason): the debugger left a tab (closed, navigated to a protected page, or the user cancelled). */
export function onDetach(fn) {
  detachListeners.add(fn);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId == null) return;
  for (const fn of eventListeners) fn(source.tabId, method, params);
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId == null) return;
  attached.delete(source.tabId);
  for (const fn of detachListeners) fn(source.tabId, reason);
});

export function isAttached(tabId) {
  return attached.has(tabId);
}

export async function attach(tabId) {
  if (attached.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (err) {
    const message = String(err?.message ?? err);
    // After a service worker restart we may still be attached ourselves.
    if (/already attached/i.test(message)) {
      const targets = await chrome.debugger.getTargets();
      const mine = targets.find((t) => t.tabId === tabId && t.attached && t.extensionId === chrome.runtime.id);
      if (!mine) throw new Error("Another debugger (DevTools or another extension) is attached to this tab. Close it and retry.");
    } else if (/cannot access|cannot attach|chrome:\/\/|chrome-extension:\/\//i.test(message)) {
      throw new Error("This page is protected by Chrome (chrome://, the Web Store or another extension) and cannot be controlled. Navigate to a regular web page.");
    } else {
      throw new Error(message);
    }
  }
  attached.add(tabId);
  await send(tabId, "Page.enable").catch(() => {});
  // Background tabs behave as if focused: focus events, :focus styles and typing work.
  await send(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  // A hidden tab stops rendering: screenshots then hang and animations stall.
  // A running screencast makes Chrome keep rendering it (frames are only
  // produced when something changes); it also feeds the live preview.
  await send(tabId, "Page.setWebLifecycleState", { state: "active" }).catch(() => {});
  await send(tabId, "Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 1280, maxHeight: 900, everyNthFrame: 1 }).catch(() => {});
}

export async function detach(tabId) {
  if (!attached.has(tabId)) return;
  attached.delete(tabId);
  await chrome.debugger.detach({ tabId }).catch(() => {});
}

export function send(tabId, method, params = {}) {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- mouse

export async function mouseMove(tabId, x, y) {
  await send(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", pointerType: "mouse" });
}

export async function click(tabId, x, y, { button = "left", clickCount = 1, modifiers = 0 } = {}) {
  await mouseMove(tabId, x, y);
  for (let i = 1; i <= clickCount; i++) {
    await send(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: i, modifiers, pointerType: "mouse" });
    await sleep(20);
    await send(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: i, modifiers, pointerType: "mouse" });
  }
}

export async function wheel(tabId, x, y, deltaX, deltaY) {
  await send(tabId, "Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY, pointerType: "mouse" });
}

// ---------------------------------------------------------------- keyboard

const MODIFIERS = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Command: 4, Shift: 8 };

// key → [code, keyCode, text]
const KEYS = {
  Enter: ["Enter", 13, "\r"], Tab: ["Tab", 9], Escape: ["Escape", 27], Esc: ["Escape", 27],
  Backspace: ["Backspace", 8], Delete: ["Delete", 46], Space: ["Space", 32, " "], " ": ["Space", 32, " "],
  ArrowUp: ["ArrowUp", 38], ArrowDown: ["ArrowDown", 40], ArrowLeft: ["ArrowLeft", 37], ArrowRight: ["ArrowRight", 39],
  Up: ["ArrowUp", 38], Down: ["ArrowDown", 40], Left: ["ArrowLeft", 37], Right: ["ArrowRight", 39],
  Home: ["Home", 36], End: ["End", 35], PageUp: ["PageUp", 33], PageDown: ["PageDown", 34], Insert: ["Insert", 45],
};
for (let i = 1; i <= 12; i++) KEYS[`F${i}`] = [`F${i}`, 111 + i];

// Editing shortcuts need explicit editor commands on macOS.
const COMMANDS = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo", y: "redo" };

function describeKey(name) {
  if (KEYS[name]) {
    const [code, keyCode, text] = KEYS[name];
    return { key: code === "Space" ? " " : code, code, keyCode, text };
  }
  if (name.length === 1) {
    const upper = name.toUpperCase();
    const isLetter = /[a-z]/i.test(name);
    const isDigit = /[0-9]/.test(name);
    return {
      key: name,
      code: isLetter ? `Key${upper}` : isDigit ? `Digit${name}` : "",
      keyCode: isLetter || isDigit ? upper.charCodeAt(0) : 0,
      text: name,
    };
  }
  throw new Error(`Unknown key "${name}". Use names like Enter, Tab, Escape, ArrowDown, PageDown, Backspace, a, Control+A.`);
}

/** Presses a key combination such as "Enter", "Shift+Tab" or "Control+A". */
export async function pressKeys(tabId, combo) {
  const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
  if (combo.endsWith("++")) parts.push("+");
  const keyName = parts.pop();
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODIFIERS[m[0].toUpperCase() + m.slice(1).toLowerCase()] ?? MODIFIERS[m];
    if (!bit) throw new Error(`Unknown modifier "${m}" (use Control, Shift, Alt, Meta)`);
    modifiers |= bit;
  }
  const desc = describeKey(keyName);
  const withCommand = (modifiers & (2 | 4)) && COMMANDS[desc.key.toLowerCase()];
  // Text is only produced without Control/Meta/Alt.
  const text = modifiers & (1 | 2 | 4) ? undefined : desc.text && (modifiers & 8 ? desc.text.toUpperCase() : desc.text);
  const base = { key: desc.key, code: desc.code, windowsVirtualKeyCode: desc.keyCode, nativeVirtualKeyCode: desc.keyCode, modifiers };
  await send(tabId, "Input.dispatchKeyEvent", {
    ...base,
    type: text ? "keyDown" : "rawKeyDown",
    text,
    unmodifiedText: text,
    commands: withCommand ? [withCommand] : undefined,
  });
  await send(tabId, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
}

export async function insertText(tabId, text) {
  await send(tabId, "Input.insertText", { text });
}

// ---------------------------------------------------------------- page state

export async function evaluate(tabId, expression, { awaitPromise = true, replMode = false } = {}) {
  const res = await send(tabId, "Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: true,
    replMode,
    timeout: 30_000,
  });
  if (res.exceptionDetails) {
    const ex = res.exceptionDetails;
    throw new Error(ex.exception?.description?.split("\n")[0] ?? ex.text ?? "Script error");
  }
  return res.result;
}

/** Waits until the document finished loading (or the timeout), then a short settle delay. */
export async function waitForLoad(tabId, timeoutMs = 15_000) {
  const start = Date.now();
  await sleep(150);
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await evaluate(tabId, "document.readyState", { awaitPromise: false });
      if (r.value === "complete") break;
    } catch {
      // Mid-navigation: the context is being replaced.
    }
    await sleep(150);
  }
  await sleep(250);
}
