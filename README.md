# Hearth

A local-first AI harness: chat with local models through [Ollama](https://ollama.com) and let them work on your files with tools (shell, file edits, search, web, subagents), under a permission model you control. Nothing leaves your machine unless you turn on **Web** in a chat.

Built with Rust + Tauri 2, React 19, TypeScript and Tailwind 4.

## Features

- **Projects & chats** — a project links chats to a root folder. Chats without a project run in a private scratch folder.
- **System prompts** — global (Settings), per project (project instructions + an `AGENTS.md` / `CLAUDE.md` in the root folder), and per chat (“System prompt” button).
- **Thinking models** — reasoning streams live in a collapsible “Thinking” block with its duration.
- **Tool calls** — every call is shown as a card: Bash output with pass/fail, file reads grouped, edits as diffs, web results as links, subagent answers with a link to their thread.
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
  tools/       Built-in tools (fs, search, bash, web, image) + JSON schemas
  agent/       Runtime: agent loop, permissions & auto-review, subagents, titles, export
  commands.rs  Tauri commands
src
  store/       Zustand stores (app state, live chat state fed by agent events)
  components/  Sidebar, chat (messages, tool cards, composer), settings, modals
```

The Rust side streams `agent-event`s (deltas, tool start/result, approval requests…) to the UI; tokens are batched every 30 ms to keep rendering cheap. Data lives in `~/Library/Application Support/com.hearth.app/`.

## Not in v1

MCP servers, agent skills.
