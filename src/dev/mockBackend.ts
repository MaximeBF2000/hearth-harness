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
  enabledTools: ["read_file", "list_dir", "glob", "grep", "write_file", "edit_file", "bash", "web_search", "web_fetch", "spawn_subagent"],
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

async function agentRun(chat: Chat, prompt: string) {
  await send({ type: "run_started", chatId: chat.id });
  if (prompt.toLowerCase().includes("web") && chat.webSearch) {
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
  await send({ type: "run_finished", chatId: chat.id, error: null });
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
    case "regenerate": setTimeout(() => void agentRun(chats.find((c) => c.id === args.chatId)!, ""), 50); return null;
    case "respond_approval": approvals.get(args.requestId)?.(args.decision); return null;
    case "runtime_state": return { runningChats: [], pendingApprovals: [] };
    case "stop_run": case "export_chat": return null;
    case "workspace_dir": return "/tmp/hearth";
    // A small gradient so images (e.g. generated ones) have something to show.
    case "read_attachment": return { name: "image.png", kind: "image", data: MOCK_IMAGE_BASE64 };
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
