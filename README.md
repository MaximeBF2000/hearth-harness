# Hearth

A local-first AI harness: chat with local models through [Ollama](https://ollama.com) and let them work on your files with tools (shell, file edits, search, web, subagents), under a permission model you control. Nothing leaves your machine unless you turn on **Web** in a chat.

Built with Rust + Tauri 2, React 19, TypeScript and Tailwind 4.

## Features

- **Projects & chats** — a project links chats to a root folder. Chats without a project run in a private scratch folder.
- **System prompts** — two layers, both visible from the gear in the chat header:
  - *App system prompt* (read-only): built by Hearth from the environment, the tools and permission mode, the `AGENTS.md` files and the skills catalog.
  - *User system prompt*: global (Settings), per project (project instructions) and per chat.
- **AGENTS.md** — follows the [agents.md](https://agents.md) convention as Codex implements it:
  - global `~/.agents/AGENTS.md` (or `~/.agents/AGENTS.override.md`, which replaces it) for every chat;
  - in a project, one file per folder from the repository root (the folder with `.git`) down to the project root: `AGENTS.override.md`, else `AGENTS.md`, else `CLAUDE.md`. Empty files are skipped;
  - concatenated from the most general to the most specific (later wins), capped at 32 KiB;
  - `AGENTS.md` files in subfolders are listed in the prompt so the agent reads the closest one before working there.
- **Agent skills** — folders with a `SKILL.md` ([agentskills.io](https://agentskills.io/specification)) in `<project>/.agents/skills/` or `~/.agents/skills/`. Discoverable skills are listed in the system prompt and loaded with the `activate_skill` tool; set `metadata.discoverable: false` to keep a skill out of the prompt. Type `$` in the composer to pick a skill and invoke it directly.
- **File mentions** — type `@` in the composer for a fuzzy file picker over the project (respects `.gitignore`).
- **Chat history** — one tool switch that lets the agent explore your past conversations: `list_projects`, `list_chats` and `search_chats` (across all projects, or one with the `project` filter) and `read_chat`.
- **Integrated terminal** — ⌘J opens a side terminal in the project root (one shell per project).
- **Shortcuts** — ⌘N new chat, ⌘K search, ⌘J terminal, ⌘L dark mode, ⌘, settings; rebind them in Settings → Shortcuts.
- **Thinking models** — reasoning streams live in a collapsible “Thinking” block with its duration.
- **Tool calls** — every call is shown as a card: Bash output with pass/fail, file reads grouped, edits as diffs, web results as links, subagent answers with a link to their thread.
- **Browser control** — the agent can use *your* Chrome (your tabs, your sign-ins) through the bundled **Hearth Browser Control** extension:
  - one-time setup: Settings → Browser shows the folder to load with *Load unpacked* in `chrome://extensions`; it then connects by itself whenever Hearth runs;
  - the agent works in background tabs grouped in an orange **“Hearth · <chat>”** tab group (a `●` marks the group while it acts), so you keep using your browser;
  - on the page: an animated amber cursor glides to each target, clicks ripple, a glowing frame and a status pill (“Hearth · Clicking “Sign in””) show what happens — **Stop** in the pill (or closing Chrome's debugging bar) stops the run and hands the tab back;
  - in Hearth: the **globe** button (⌘⇧B) opens a live preview of the chat's tab with the current action and a **Take over** button; it opens by itself the first time a chat uses the browser;
  - tools: `browser_navigate`, `browser_snapshot` (an accessibility-style outline with stable `[ref=eN]` element refs), `browser_find`, `browser_click`, `browser_type`, `browser_press_key`, `browser_select`, `browser_scroll`, `browser_hover`, `browser_read`, `browser_screenshot` (vision models only; the latest two stay in context), `browser_tabs`, `browser_wait`, `browser_evaluate`. They are offered only while Chrome is connected. Reading is a read action; clicking, typing and scripts follow the permission mode;
  - how it works: [`browser-extension/PROTOCOL.md`](browser-extension/PROTOCOL.md) — a loopback WebSocket that only the extension's origin may open, and the Chrome DevTools Protocol (`chrome.debugger`) for trusted input, screenshots and the screencast.
- **Tools** — `read_file`, `list_dir`, `glob`, `grep`, `write_file`, `edit_file`, `bash`, `web_search`, `web_fetch`, `spawn_subagent`. Each can be disabled in Settings.
- **Subagents** — `spawn_subagent` runs a task in its own chat thread (shown nested in the sidebar), either waiting for the answer or in the background.
- **Permissions** (per chat, default in Settings):
  - *Read only*: write tools are never offered to the model.
  - *Ask for write*: edits and commands wait for Allow / Deny / Allow all for this chat.
  - *Auto*: a reviewer model (configurable, defaults to the chat model) approves safe actions and rejects risky ones; if it is unavailable, you are asked.
  - *Full access*: everything runs without asking.
- **Model picker** — lists your Ollama models with their capabilities (tools, thinking, vision).
- **Web search toggle** per chat in the composer.
- **Attachments** — text files are inlined; images are sent to vision models (paste or drag & drop works too).
- **Image generation** — pick an image model in Settings → Image generation (FLUX.2 [klein] 4B or Qwen-Image 2.1 Turbo uncensored) and the agent gets a `generate_image` tool. To edit or vary an image, just ask ("same house but at night"): the agent passes the earlier image, generated or attached, as a reference. Images are shown in the chat and saved to `~/Library/Application Support/com.hearth.app/images/`. It calls a local image server (`POST /generate` returning a PNG, default `http://127.0.0.1:8000`), such as the inference server of Imagegen Studio.
- **Copy, edit & resend, regenerate**, **export** a chat as Markdown or JSON (chat options menu, top right), light/dark theme.
- Shortcuts: `⌘N` new chat, `⌘,` settings, `Enter` send, `Shift+Enter` newline, `Esc` stop, `⌘+` / `⌘-` / `⌘0` zoom in / out / reset (Ctrl on Windows/Linux).

## Web search: how it works (free)

DuckDuckGo has no free general search API (its “Instant Answer” API only returns encyclopedia-style answers, not web results). Hearth therefore uses:

1. **DuckDuckGo HTML endpoints (default)** — the same no-JavaScript pages DuckDuckGo serves to lightweight browsers (`html.duckduckgo.com`, with `lite.duckduckgo.com` as a fallback). Free, no key, no account. It can occasionally rate-limit heavy use.
2. **SearXNG (optional, fully private)** — point Settings → Web search at your own [SearXNG](https://docs.searxng.org) instance (e.g. `docker run -p 8080:8080 searxng/searxng`, with `json` enabled in `search.formats`).

`web_fetch` downloads a page and converts it to readable text. Both tools are only offered to the model when **Web** is on for that chat.

## Development

Requirements: Rust (stable), Node 20+, and Ollama running locally with at least one tool-capable model (e.g. `ollama pull qwen3.5:4b`).

```bash
npm install
npm run tauri dev
```

Running `npm run dev` and opening http://localhost:1420 in a regular browser starts the UI with a **mock backend** (`src/dev/mockBackend.ts`) that replays a scripted agent run — handy for UI work. It is never included in production builds.

### Tests

```bash
npm test                                   # frontend unit tests (vitest)
cd src-tauri && cargo test                 # backend unit tests
cd src-tauri && cargo test -- --ignored --test-threads=1   # live end-to-end tests (need Ollama + qwen3.5:4b + internet; the image test needs the image server)
```

The browser live tests (`browser::tests::live_extension_end_to_end`, `agent::live_tests::live_browser_task`) run headless Chrome for Testing with the extension loaded (`npx @puppeteer/browsers install chrome@stable`, or set `HEARTH_TEST_CHROME` to its binary) and need port 47823 free (quit Hearth first).

The live tests drive the real agent loop: file writes in full access, the approval round-trip, read-only enforcement, auto-review, subagents, web search + auto-titles and stopping a run.

### Build

```bash
npm run tauri build
```

## Architecture

```
src-tauri/src
  db/          SQLite (projects, chats, messages, settings as one JSON document)
  ollama.rs    Ollama client: model list/capabilities, streaming chat with tools
  tools/       Built-in tools (fs, search, bash, web, image, browser) + JSON schemas
  browser/     WebSocket bridge to the Chrome extension, extension files installer
  agent/       Runtime: agent loop, permissions & auto-review, subagents, titles, export
  commands.rs  Tauri commands
browser-extension/   Chrome extension (MV3): bridge, CDP driver, page outline, overlay, popup
src
  store/       Zustand stores (app state, live chat state fed by agent events)
  components/  Sidebar, chat (messages, tool cards, composer), settings, modals
```

The Rust side streams `agent-event`s (deltas, tool start/result, approval requests…) to the UI; tokens are batched every 30 ms to keep rendering cheap. Data lives in `~/Library/Application Support/com.hearth.app/`.

## Not in v1

MCP servers, agent skills.
