# Hearth ↔ Chrome extension protocol

The **Hearth Browser Control** extension lets the agent of the Hearth desktop app see
and operate tabs of the user's own Chrome (their profile, their sign-ins).

```
 Hearth (Rust)                                   Chrome
 ┌───────────────────────────┐   WebSocket   ┌──────────────────────────────────────┐
 │ agent loop ─ browser_* ───┼──────────────▶│ service worker (background.js)       │
 │   tools                   │ 127.0.0.1:    │   bridge.js    connection + RPC      │
 │ browser::Bridge (server)  │ 47823/hearth  │   sessions.js  tab ownership, groups │
 │ Browser panel (preview) ◀─┼───────────────│   cdp.js       chrome.debugger (CDP) │
 └───────────────────────────┘ events/frames │   actions.js   commands              │
                                             │ overlay.js (in page): cursor, glow,  │
                                             │   status pill with Stop              │
                                             └──────────────────────────────────────┘
```

## Transport and trust

* Hearth listens on `ws://127.0.0.1:47823/hearth` (loopback only).
* The extension connects to it, retrying with backoff, and wakes every 30 s with
  `chrome.alarms` while Hearth is not running.
* Hearth accepts a connection only if its `Origin` header is
  `chrome-extension://migieelcdkepcaicebeefmoikaflhncn` — the extension's fixed id, pinned
  by the `key` in `manifest.json`. Web pages cannot forge `Origin`, so a site open in
  the browser cannot connect and drive the agent's browser. One extension connection
  is kept at a time; a new one replaces the old.
* Messages are JSON text frames. The extension sends `{"type":"ping"}` every 20 s,
  which keeps its MV3 service worker alive while connected.

## Frames

| Direction | Shape | Meaning |
|---|---|---|
| app → ext | `{"id": n, "method": "...", "params": {...}}` | request |
| ext → app | `{"id": n, "result": ...}` / `{"id": n, "error": {"message": "..."}}` | response |
| ext → app | `{"event": "...", "data": {...}}` | event |

### Handshake

The extension's first frame is the `hello` event:

```json
{"event": "hello", "data": {"extension": "hearth-browser", "version": "1.0.0", "protocol": 1,
  "userAgent": "Mozilla/5.0 …", "paused": false}}
```

## Sessions

Every command names a **session**: the Hearth chat that issues it (`params.session`,
plus an optional `params.sessionTitle` used for the tab group). A session owns tabs:

* tabs it opens, and existing tabs it claims (`tabs.select`);
* its tabs are put in a Chrome tab group titled after the chat (orange, the indicator
  that Hearth controls them); the title gets a `●` while the agent is acting;
* one of them is the session's **current tab**: commands without `tabId` act on it.
  A command with no current tab opens a new background tab.

A session cannot act on tabs it does not own. `session.release` (sent when a run ends)
detaches the debugger and hides the overlay; tabs stay in the group and are re-attached on
the next command.

## Requests

All take `session` (string) and, where a page is involved, an optional `tabId`.
Element targets are `ref`s from the last `page.snapshot` / `page.find` (stable per
element for the life of the document), or viewport coordinates `x`,`y`
(in screenshot pixels: the extension scales them back to CSS pixels).

| Method | Params | Result |
|---|---|---|
| `tabs.list` | | `{tabs: [{id, title, url, active, windowId, owned, current}]}` — every normal tab |
| `tabs.new` | `url?`, `foreground?` | `{tab}`: opened in the background unless `foreground` |
| `tabs.select` | `tabId` | `{tab}`: claims the tab (if needed) and makes it current |
| `tabs.close` | `tabId` | owned tabs only |
| `tabs.focus` | `tabId?` | brings the tab and its window to the front (for the user) |
| `page.navigate` | `url` or `action: back\|forward\|reload` | `{url, title}` once loaded |
| `page.snapshot` | `maxChars?` | `{url, title, text}`: accessibility-like outline with `[ref=eN]` |
| `page.find` | `query` | `{url, title, text}`: snapshot lines matching the query |
| `page.read` | | `{url, title, text}`: visible text |
| `page.screenshot` | | `{data, mime, width, height}` (base64, viewport, overlay hidden) |
| `page.evaluate` | `code` | `{value}`: JS in the page (top-level `await` allowed) |
| `page.wait` | `text?`, `seconds?` | `{found}` |
| `input.click` | `ref` or `x,y`; `button?`, `clickCount?` | `{target, url, title}` |
| `input.hover` | `ref` or `x,y` | `{target}` |
| `input.type` | `ref?`, `text`, `clear?`, `submit?` | `{target, url, title}` |
| `input.key` | `keys` (e.g. `Enter`, `Control+A`, `Shift+Tab`) | `{}` |
| `input.scroll` | `direction`, `amount?`, `ref?` | `{scrollY, scrollHeight, viewportHeight}` |
| `input.select` | `ref`, `values` | `{selected}` |
| `preview.start` | `tabId?` | streams `preview.frame` events for the session's current tab |
| `preview.stop` | | |
| `session.release` | | detaches the debugger, hides the overlay |
| `session.tabs` | | `{tabs, current}` of the session |

## Events (ext → app)

| Event | Data |
|---|---|
| `hello` | see above |
| `preview.frame` | `{session, tabId, data, mime, width, height}` (JPEG, ≤ 10 fps) |
| `session.tabs` | `{session, tabs, current}` whenever the session's tabs change (navigation, title, close) |
| `session.activity` | `{session, working, label}`: what the agent is doing, as shown in the page's pill (e.g. `Clicking button "Sign in"`) |
| `session.stopped` | `{session, reason: "user" \| "debugger_detached"}`: the user pressed Stop in the page or popup, or closed Chrome's debugging bar. Hearth stops the chat's run. |
| `status` | `{paused}`: the user paused/resumed agent control in the popup |

## In-page overlay

`overlay.js` runs in the extension's isolated world (never visible to the page's
scripts) inside a closed shadow root with `pointer-events: none`:

* an animated cursor that glides to each target before the real (CDP, trusted)
  input event is dispatched, with a ripple on clicks and a caret pulse while typing;
* a glowing frame around the viewport while the agent is acting;
* a pill at the bottom: “Hearth · Clicking “Sign in”” with a **Stop** button.

It is hidden while a screenshot for the model is taken, and visible in the live preview.
