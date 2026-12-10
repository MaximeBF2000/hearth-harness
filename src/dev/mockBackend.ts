/**
 * Dev-only fake backend so the UI can be developed and tested in a plain browser
 * (`npm run dev`, open http://localhost:1420). It mimics the Rust commands and
 * replays a realistic agent run: thinking, tool calls, an approval and a reply.
 * Never bundled in production builds.
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { AgentEvent, Chat, Message, Project, Settings, ToolCall } from "../lib/types";

const STREAM_CHUNK_DELAY_MS = 25;
const TOOL_DELAY_MS = 500;

let counter = 0;
const id = () => `mock-${++counter}`;
const now = () => Date.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const MOCK_IMAGE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAMAAADz0U65AAAAGFBMVEXwsTzuqDjsnzPqli/ojCrmgybkeiHicR03CbXwAAAAIElEQVQI1zXBtwEAMAjAMBPa/x+zOBJ8IZ5IUaLFiNUBE/gA4bQHtnkAAAAASUVORK5CYII=";

const settings: Settings = {
  ollamaUrl: "http://127.0.0.1:11434",
  defaultModel: "",
  reviewerModel: "",
  globalSystemPrompt: "",
  enabledTools: ["read_file", "list_dir", "glob", "grep", "write_file", "edit_file", "bash", "web_search", "spawn_subagent", "activate_skill", "chat_history", "browser"],
  defaultPermissionMode: "ask_for_write",
  contextLength: 32768,
  bashTimeoutSecs: 120,
  maxToolRounds: 50,
  autoTitle: true,
  searchProvider: "duckduckgo",
  searxngUrl: "",
  theme: "dark",
  imageModel: "",
  imageServerUrl: "http://127.0.0.1:8000",
  shortcuts: {},
  enterBehavior: "steer",
  browserEnabled: true,
  browserPort: 47823,
  toolsVersion: 2,
};
const projects: Project[] = [];
const chats: Chat[] = [];
const messages: Message[] = [];
const approvals = new Map<string, (decision: string) => void>();
const models = [
  { name: "qwen3-coder:30b", size: 18_600_000_000, parameterSize: "30.5B", family: "qwen3moe", capabilities: ["completion", "tools"] },
  { name: "qwen3.5:4b", size: 3_389_983_735, parameterSize: "4B", family: "qwen35", capabilities: ["completion", "tools", "thinking", "vision"] },
  { name: "deepseek-r1:8b", size: 5_225_376_047, parameterSize: "8B", family: "qwen3", capabilities: ["completion", "thinking"] },
];

function message(chatId: string, role: Message["role"], patch: Partial<Message> = {}): Message {
  return { id: id(), chatId, role, content: "", thinking: "", thinkingMs: 0, toolCalls: [], toolCallId: null, toolName: null, toolMeta: null, images: [], createdAt: now(), ...patch };
}

const send = (event: AgentEvent) => emit("agent-event", event);

async function stream(chatId: string, thinking: string, content: string, toolCalls: ToolCall[] = []) {
  const msg = message(chatId, "assistant");
  await send({ type: "assistant_start", chatId, messageId: msg.id });
  const started = now();
  for (const word of thinking.split(/(?<= )/)) {
    await sleep(STREAM_CHUNK_DELAY_MS);
    await send({ type: "delta", chatId, messageId: msg.id, content: "", thinking: word });
  }
  const thinkingMs = now() - started;
  for (const word of content.split(/(?<= )/)) {
    await sleep(STREAM_CHUNK_DELAY_MS);
    await send({ type: "delta", chatId, messageId: msg.id, content: word, thinking: "" });
  }
  Object.assign(msg, { content, thinking, thinkingMs, toolCalls });
  messages.push(msg);
  await send({ type: "assistant_done", chatId, message: msg });
}

async function runTool(chat: Chat, call: ToolCall, meta: Record<string, unknown>, content: string) {
  await send({ type: "tool_start", chatId: chat.id, toolCallId: call.id });
  let status = "ok";
  if (["bash", "write_file", "edit_file"].includes(call.name) && chat.permissionMode !== "full_access") {
    if (chat.permissionMode === "read_only") status = "denied";
    else {
      const requestId = id();
      const decision = new Promise<string>((resolve) => approvals.set(requestId, resolve));
      await send({ type: "approval_request", chatId: chat.id, requestId, toolCall: call, reviewReason: null });
      const answer = await decision;
      await send({ type: "approval_resolved", chatId: chat.id, requestId });
      if (answer === "deny") status = "denied";
      if (answer === "allow_all") {
        chat.permissionMode = "full_access";
        await send({ type: "chat_updated", chat: { ...chat } });
      }
    }
  }
  await sleep(TOOL_DELAY_MS);
  const result = message(chat.id, "tool", {
    toolCallId: call.id,
    toolName: call.name,
    content,
    toolMeta: status === "denied" ? { status: "denied", error: "the user denied it" } : { status: "ok", durationMs: 2800, ...meta } as Message["toolMeta"],
  });
  messages.push(result);
  await send({ type: "tool_result", chatId: chat.id, message: result });
}

const runningChats = new Set<string>();
const steering = new Map<string, Message[]>();

/** Wraps a mock run: steering sent meanwhile is injected at the end and answered in the same run. */
async function agentRun(chat: Chat, prompt: string) {
  runningChats.add(chat.id);
  await agentRunInner(chat, prompt);
  for (;;) {
    const pending = steering.get(chat.id) ?? [];
    steering.delete(chat.id);
    if (pending.length === 0) break;
    for (const msg of pending) {
      msg.createdAt = Date.now();
      messages.push(msg);
      await send({ type: "user_message", chatId: chat.id, message: msg });
    }
    await stream(chat.id, "", `Got it — adjusting for: “${pending.map((m) => m.content).join(" / ")}”.`);
  }
  runningChats.delete(chat.id);
  await send({ type: "run_finished", chatId: chat.id, error: null });
}

// ---------------------------------------------------------------- browser (mock extension)

const browserInfo = {
  listening: true, port: 47823, connected: true, version: "1.0.0", paused: false, error: null, outdated: false,
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  extensionDir: "/Users/demo/Library/Application Support/com.hearth.app/browser-extension", bundledVersion: "1.0.0", extensionId: "migieelcdkepcaicebeefmoikaflhncn",
};
const browserTabs: Record<string, { id: number; title: string; url: string; favIconUrl: string; active: boolean; loading: boolean; current: boolean }[]> = {};
const sendBrowser = (event: unknown) => emit("browser-event", event);
let cursor = { x: 640, y: 360 };

/** Draws a fake web page with the agent's cursor, like the extension's screencast. */
function fakeFrame(title: string, typed: string, glow: boolean, label: string): string {
  const c = document.createElement("canvas");
  c.width = 1280; c.height = 760;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, 1280, 760);
  g.fillStyle = "#1a73e8"; g.fillRect(0, 0, 1280, 64);
  g.fillStyle = "#fff"; g.font = "bold 26px system-ui"; g.fillText("✈ SkyFares", 32, 42);
  g.fillStyle = "#202124"; g.font = "bold 40px system-ui"; g.fillText(title, 64, 150);
  g.font = "20px system-ui"; g.fillStyle = "#5f6368"; g.fillText("Compare prices from hundreds of airlines.", 64, 192);
  g.strokeStyle = "#dadce0"; g.lineWidth = 2; g.strokeRect(64, 230, 520, 56);
  g.fillStyle = typed ? "#202124" : "#9aa0a6"; g.font = "22px system-ui"; g.fillText(typed || "Where to?", 84, 266);
  g.fillStyle = "#1a73e8"; g.fillRect(604, 230, 160, 56);
  g.fillStyle = "#fff"; g.font = "bold 20px system-ui"; g.fillText("Search", 646, 265);
  for (let i = 0; i < 4; i++) {
    g.fillStyle = "#f1f3f4"; g.fillRect(64, 330 + i * 92, 700, 76);
    g.fillStyle = "#202124"; g.font = "20px system-ui"; g.fillText(`Paris → Lisbon · ${["TAP", "easyJet", "Ryanair", "Air France"][i]}`, 88, 375 + i * 92);
    g.fillStyle = "#188038"; g.font = "bold 22px system-ui"; g.fillText(`€${[89, 64, 41, 132][i]}`, 660, 375 + i * 92);
  }
  if (glow) {
    g.strokeStyle = "rgba(240,177,60,.95)"; g.lineWidth = 6; g.strokeRect(0, 0, 1280, 760);
    g.fillStyle = "rgba(17,19,26,.92)"; g.beginPath(); g.roundRect(440, 690, 400, 44, 22); g.fill();
    g.fillStyle = "#f0b13c"; g.font = "bold 17px system-ui"; g.fillText("Hearth", 478, 718);
    g.fillStyle = "#c9ccd6"; g.font = "16px system-ui"; g.fillText(label.slice(0, 30), 548, 718);
  }
  g.fillStyle = "#f0b13c"; g.strokeStyle = "#1d1606"; g.lineWidth = 2;
  g.beginPath(); g.moveTo(cursor.x, cursor.y); g.lineTo(cursor.x, cursor.y + 26); g.lineTo(cursor.x + 7, cursor.y + 20); g.lineTo(cursor.x + 15, cursor.y + 22); g.closePath(); g.fill(); g.stroke();
  return c.toDataURL("image/jpeg", 0.85).split(",")[1];
}

async function browserStep(chat: Chat, label: string, frame: { title: string; typed: string }, to?: { x: number; y: number }) {
  await sendBrowser({ type: "activity", chatId: chat.id, working: true, label });
  const from = { ...cursor };
  for (let i = 1; i <= 8; i++) {
    if (to) cursor = { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 };
    await sendBrowser({ type: "frame", chatId: chat.id, tabId: 1, data: fakeFrame(frame.title, frame.typed, true, label) });
    await sleep(60);
  }
}

async function browserRun(chat: Chat) {
  const tab = { id: 1, title: "SkyFares — Cheap flights", url: "https://www.skyfares.example/", favIconUrl: "", active: false, loading: false, current: true };
  const nav = { id: id(), name: "browser_navigate", arguments: { url: "skyfares.example" } };
  await stream(chat.id, "I'll open a flight comparison site in the browser.", "", [nav]);
  await send({ type: "tool_start", chatId: chat.id, toolCallId: nav.id });
  browserTabs[chat.id] = [tab];
  await sendBrowser({ type: "tabs", chatId: chat.id, tabs: browserTabs[chat.id], current: 1 });
  await browserStep(chat, "Opening www.skyfares.example", { title: "Find cheap flights", typed: "" });
  await runTool(chat, nav, { url: tab.url, title: tab.title }, "Opened SkyFares\n\n- textbox \"Where to?\" [ref=e4]\n- button \"Search\" [ref=e5]");
  const type = { id: id(), name: "browser_type", arguments: { ref: "e4", text: "Lisbon", submit: true } };
  await stream(chat.id, "", "", [type]);
  await send({ type: "tool_start", chatId: chat.id, toolCallId: type.id });
  await browserStep(chat, "Typing in textbox “Where to?”", { title: "Find cheap flights", typed: "" }, { x: 320, y: 258 });
  await browserStep(chat, "Typing in textbox “Where to?”", { title: "Find cheap flights", typed: "Lisbon" });
  await runTool(chat, type, { url: tab.url, title: tab.title }, "Typed into textbox \"Where to?\" and pressed Enter.");
  const click = { id: id(), name: "browser_click", arguments: { ref: "e9" } };
  await stream(chat.id, "", "", [click]);
  await send({ type: "tool_start", chatId: chat.id, toolCallId: click.id });
  await browserStep(chat, "Clicking button “Sort by price”", { title: "Flights to Lisbon", typed: "Lisbon" }, { x: 700, y: 470 });
  await runTool(chat, click, { url: tab.url, title: tab.title }, "Clicked button \"Sort by price\".");
  await sendBrowser({ type: "activity", chatId: chat.id, working: false, label: "" });
  await sendBrowser({ type: "frame", chatId: chat.id, tabId: 1, data: fakeFrame("Flights to Lisbon", "Lisbon", false, "") });
  await stream(chat.id, "", "The cheapest flight from Paris to Lisbon is **Ryanair at €41**, followed by easyJet (€64) and TAP (€89).");
}

async function agentRunInner(chat: Chat, prompt: string) {
  await send({ type: "run_started", chatId: chat.id });
  if (/browser|flight/i.test(prompt)) {
    await browserRun(chat);
    return;
  }
  if (prompt.toLowerCase().includes("think")) {
    // Long reasoning, to exercise scrolling inside the live Thinking block.
    const steps = Array.from({ length: 60 }, (_, i) => `Step ${i + 1}: weighing another consideration about the problem before answering.\n`).join("");
    await stream(chat.id, steps, "Done thinking. Here is the answer.");
    return;
  }
  if (prompt.toLowerCase().includes("web") && !chat.disabledTools.includes("web_search")) {
    const call = { id: id(), name: "web_search", arguments: { query: prompt } };
    await stream(chat.id, "The user wants recent information, so I'll search the web.", "", [call]);
    await runTool(chat, call, { results: [{ title: "Tauri 2.0 | Tauri", url: "https://tauri.app/", snippet: "Build smaller, faster, and more secure desktop applications with a web frontend." }] }, "1. Tauri 2.0");
    await stream(chat.id, "", "According to [tauri.app](https://tauri.app/), Tauri builds **small, fast** desktop apps with a web frontend.");
  } else {
    const reads = [
      { id: id(), name: "read_file", arguments: { path: "src/middleware/auth.ts" } },
      { id: id(), name: "read_file", arguments: { path: "tests/auth.test.ts" } },
    ];
    const bash = { id: id(), name: "bash", arguments: { command: "npm test" } };
    await stream(
      chat.id,
      "First I need to map how tokens are validated and locate the test harness.\nI'll preserve the existing middleware contract and isolate parsing from authorization checks.",
      "I'll inspect the middleware and current test coverage first.",
      [...reads, bash],
    );
    await runTool(chat, reads[0], { path: reads[0].arguments.path, bytes: 6240, lines: 204 }, "...");
    await runTool(chat, reads[1], { path: reads[1].arguments.path, bytes: 1950, lines: 72 }, "...");
    await runTool(chat, bash, { command: "npm test", exitCode: 0, output: "✓ middleware/auth.test.ts (12 tests)\n✓ auth integration (4 tests)\n\nTest Suites: 2 passed, 2 total\nTests:       16 passed, 16 total\nTime:        2.80 s" }, "ok");
    await stream(
      chat.id,
      "",
      "The middleware was a bit tangled and missing focused tests. I cleaned it up:\n\n- **Refactored middleware:** split validation, token parsing, and session lookup into small functions.\n- **Added tests:** no token, expired token, invalid signature, and role checks.\n- **Kept the existing API:** same exports and behavior.\n\n```ts\nexport function parseToken(header?: string): string | null {\n  return header?.startsWith(\"Bearer \") ? header.slice(7) : null;\n}\n```",
    );
  }
}

/** Naive stand-in for the Rust search: case-insensitive substring on titles, then messages. */
function searchChats(query: string) {
  const needle = query.toLowerCase();
  return chats.flatMap((chat) => {
    const at = chat.title.toLowerCase().indexOf(needle);
    const hit = messages.find((m) => m.chatId === chat.id && m.content.toLowerCase().includes(needle));
    if (at < 0 && !hit) return [];
    const snippet = hit
      ? hit.content.replace(new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"), "\uE000$1\uE001").slice(0, 160)
      : null;
    return [{ chatId: chat.id, titleRanges: at >= 0 ? [[at, at + needle.length]] : [], snippet, score: at >= 0 ? 2 : 1 }];
  }).sort((a, b) => b.score - a.score);
}

const skills = [
  { name: "pdf-tools", description: "Extract text and tables from PDFs, fill forms and merge files. Use when the user mentions PDFs.", location: "/Users/demo/Projects/atlas/.agents/skills/pdf-tools/SKILL.md", scope: "project", discoverable: true, license: null, compatibility: null, warnings: [] },
  { name: "release-notes", description: "Write release notes from the git log in the house style.", location: "/Users/demo/Projects/atlas/.agents/skills/release-notes/SKILL.md", scope: "project", discoverable: false, license: null, compatibility: null, warnings: [] },
  { name: "find-skills", description: "Helps users discover and install agent skills.", location: "/Users/demo/.agents/skills/find-skills/SKILL.md", scope: "user", discoverable: true, license: null, compatibility: null, warnings: [] },
];
const projectFiles = [
  "README.md", "package.json", "src/App.tsx", "src/main.tsx", "src/components/chat/Composer.tsx", "src/components/chat/ToolCallCard.tsx",
  "src/components/chat/MessageList.tsx", "src/lib/api.ts", "src/lib/cn.ts", "src/middleware/auth.ts", "tests/auth.test.ts", "docs/my notes.md",
];

let terminalCounter = 0;
const encode = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

function previewPrompt(input: Record<string, any>) {
  const chat = chats.find((c) => c.id === input.chatId);
  const disabled: string[] = chat?.disabledTools ?? input.disabledTools ?? [];
  const tools = settings.enabledTools.filter((t) => !disabled.includes(t));
  const listed = skills.filter((s) => s.discoverable);
  const app = [
    "You are Hearth, a capable AI assistant running locally on the user's computer.\nBe concise and direct.\n\nEnvironment:\n- Date: (now)\n- OS: macos\n- Working directory: /Users/demo/Projects/atlas",
    "Tools:\nYou can use tools to read and search files, edit code, run shell commands and search the web. …",
    tools.includes("activate_skill")
      ? `Skills:\n…\n<available_skills>\n${listed.map((s) => `  <skill>\n    <name>${s.name}</name>\n    <description>${s.description}</description>\n    <location>${s.location}</location>\n  </skill>`).join("\n")}\n</available_skills>`
      : "",
  ].filter(Boolean).join("\n\n");
  return { app, user: [settings.globalSystemPrompt, chat?.systemPrompt ?? input.systemPrompt].filter(Boolean).join("\n\n"), tools, modelSupportsTools: true, skills };
}

function handle(cmd: string, args: Record<string, any> = {}): unknown {
  switch (cmd) {
    case "get_settings": return settings;
    case "save_settings": Object.assign(settings, args.settings); return settings;
    case "ollama_status": return { running: true, version: "0.40.16" };
    case "list_models": return models;
    case "list_projects": return projects;
    case "create_project": case "update_project": {
      const existing = projects.find((p) => p.id === args.id);
      const project = { id: args.id ?? id(), createdAt: now(), hidden: existing?.hidden ?? false, ...args.input };
      const index = projects.findIndex((p) => p.id === project.id);
      if (index >= 0) projects[index] = project; else projects.push(project);
      return project;
    }
    case "delete_project": projects.splice(projects.findIndex((p) => p.id === args.id), 1); return null;
    case "set_project_hidden": { const project = projects.find((p) => p.id === args.id)!; project.hidden = args.hidden; return project; }
    case "search_chats": return searchChats(args.query);
    case "list_chats": return chats;
    case "create_chat": {
      const chat: Chat = { id: id(), parentChatId: null, title: "New chat", systemPrompt: "", createdAt: now(), updatedAt: now(), ...args.input };
      chats.unshift(chat);
      return chat;
    }
    case "update_chat": { const chat = chats.find((c) => c.id === args.id)!; Object.assign(chat, args.patch); return { ...chat }; }
    case "delete_chat": chats.splice(chats.findIndex((c) => c.id === args.id), 1); return null;
    case "list_messages": return messages.filter((m) => m.chatId === args.chatId);
    case "send_message": {
      const { chatId, content, images = [] } = args.input;
      const msg = message(chatId, "user", { content, images });
      messages.push(msg);
      const chat = chats.find((c) => c.id === chatId)!;
      if (chat.title === "New chat") {
        chat.title = content.slice(0, 48);
        void send({ type: "chat_updated", chat: { ...chat } });
      }
      setTimeout(() => void agentRun(chat, content), 50);
      return msg;
    }
    case "steer_message": {
      const { chatId, content, images = [] } = args.input;
      if (!runningChats.has(chatId)) return { message: handle("send_message", args), pending: false };
      const msg = message(chatId, "user", { content, images });
      steering.set(chatId, [...(steering.get(chatId) ?? []), msg]);
      return { message: msg, pending: true };
    }
    case "regenerate": setTimeout(() => void agentRun(chats.find((c) => c.id === args.chatId)!, ""), 50); return null;
    case "respond_approval": approvals.get(args.requestId)?.(args.decision); return null;
    case "runtime_state": return { runningChats: [], pendingApprovals: [] };
    case "stop_run": case "export_chat": return null;
    case "workspace_dir": return "/tmp/hearth";
    case "preview_prompt": return previewPrompt(args.input);
    case "list_skills": return skills;
    case "list_project_files": return projectFiles;
    case "terminal_open": {
      const termId = `term-${++terminalCounter}`;
      setTimeout(() => void emit("terminal-output", { id: termId, data: encode("\x1b[2mMock shell (browser preview)\x1b[0m\r\n\x1b[36m~/Projects/atlas\x1b[0m $ ") }), 50);
      return { id: termId, cwd: "/Users/demo/Projects/atlas" };
    }
    case "terminal_write": {
      const data = String(args.data).replace(/\r/g, "\r\n\x1b[36m~/Projects/atlas\x1b[0m $ ");
      void emit("terminal-output", { id: args.id, data: encode(data) });
      return null;
    }
    case "terminal_resize": case "terminal_close": return null;
    // A small gradient so images (e.g. generated ones) have something to show.
    case "read_attachment": return { name: "image.png", kind: "image", data: MOCK_IMAGE_BASE64 };
    case "browser_status": return browserInfo;
    case "browser_session_tabs": return { tabs: browserTabs[args.chatId] ?? [], current: browserTabs[args.chatId]?.[0]?.id ?? null };
    case "browser_preview": case "browser_focus_tab": case "browser_take_over": return null;
    case "plugin:dialog|open": return "/Users/demo/Projects/atlas";
    case "plugin:dialog|save": return "/Users/demo/chat.md";
    // `confirm` with custom labels resolves to the label of the clicked button.
    case "plugin:dialog|message": return args.buttons?.OkCancelCustom?.[0] ?? "Ok";
    default: return null;
  }
}

export function installMockBackend() {
  // Clone results like real IPC serialization would, so the UI never shares our arrays.
  // Window/webview APIs (zoom, drag & drop) need a current window to exist.
  mockWindows("main");
  mockIPC((cmd, args) => structuredClone(handle(cmd, args as Record<string, unknown>)), { shouldMockEvents: true });
  console.info("[hearth] Running with the mock backend");
}
