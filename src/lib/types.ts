export type PermissionMode = "read_only" | "ask_for_write" | "auto" | "full_access";
export type Theme = "light" | "dark";

export interface Project {
  id: string;
  name: string;
  rootPath: string;
  instructions: string;
  /** Hidden projects keep their chats but are tucked away in the sidebar. */
  hidden: boolean;
  createdAt: number;
}

export interface ProjectInput {
  name: string;
  rootPath: string;
  instructions: string;
}

export interface Chat {
  id: string;
  projectId: string | null;
  parentChatId: string | null;
  title: string;
  systemPrompt: string;
  model: string;
  permissionMode: PermissionMode;
  /** Tools turned off for this chat; every other globally enabled tool is offered. */
  disabledTools: string[];
  createdAt: number;
  updatedAt: number;
}

export interface SearchHit {
  chatId: string;
  /** Code point ranges [start, end) of the title to highlight. */
  titleRanges: [number, number][];
  /** Matching excerpt; highlights are wrapped in SEARCH_MARK_START / SEARCH_MARK_END. */
  snippet: string | null;
}

export const SEARCH_MARK_START = "\uE000";
export const SEARCH_MARK_END = "\uE001";

export interface ChatPatch {
  title?: string;
  systemPrompt?: string;
  model?: string;
  permissionMode?: PermissionMode;
  disabledTools?: string[];
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** Display details of a tool run. Extra fields depend on the tool. */
export interface ToolMeta {
  status: "ok" | "error" | "denied" | "failed";
  durationMs?: number;
  error?: string;
  review?: { approved: boolean; reason: string };
  [key: string]: unknown;
}

export interface Message {
  id: string;
  chatId: string;
  role: "user" | "assistant" | "tool";
  content: string;
  thinking: string;
  thinkingMs: number;
  toolCalls: ToolCall[];
  toolCallId: string | null;
  toolName: string | null;
  toolMeta: ToolMeta | null;
  images: string[];
  createdAt: number;
}

export interface ModelInfo {
  name: string;
  size: number;
  parameterSize: string;
  family: string;
  capabilities: string[];
}

/** How a message sent while the agent works is delivered. */
export type FollowUpMode = "steer" | "queue";

export interface Settings {
  ollamaUrl: string;
  defaultModel: string;
  reviewerModel: string;
  globalSystemPrompt: string;
  enabledTools: string[];
  defaultPermissionMode: PermissionMode;
  contextLength: number;
  bashTimeoutSecs: number;
  maxToolRounds: number;
  autoTitle: boolean;
  searchProvider: "duckduckgo" | "searxng";
  searxngUrl: string;
  theme: Theme;
  /** Image model id for the generate_image tool; empty disables image generation. */
  imageModel: string;
  imageServerUrl: string;
  /** Shortcut bindings overridden by the user: action id → binding like "Mod+J". */
  shortcuts: Record<string, string>;
  /** What Enter does while the agent works; ⌘/Ctrl+Enter does the other. */
  enterBehavior: FollowUpMode;
  /** Lets the Hearth Browser Control Chrome extension connect. */
  browserEnabled: boolean;
  browserPort: number;
  toolsVersion: number;
}

/** Connection to the Chrome extension (Settings → Browser, browser panel). */
export interface BrowserInfo {
  listening: boolean;
  port: number;
  connected: boolean;
  version: string | null;
  userAgent: string | null;
  paused: boolean;
  error: string | null;
  outdated: boolean;
  extensionDir: string;
  bundledVersion: string;
  extensionId: string;
}

export type BrowserStatus = Omit<BrowserInfo, "extensionDir" | "bundledVersion" | "extensionId">;

/** A Chrome tab controlled by a chat. */
export interface BrowserTab {
  id: number;
  title: string;
  url: string;
  favIconUrl: string;
  active: boolean;
  loading: boolean;
  current: boolean;
}

export type BrowserEvent =
  | { type: "status"; status: BrowserStatus }
  | { type: "tabs"; chatId: string; tabs: BrowserTab[]; current: number | null }
  | { type: "frame"; chatId: string; tabId: number; data: string }
  | { type: "activity"; chatId: string; working: boolean; label: string }
  | { type: "stopped"; chatId: string; reason: string };

/** An Agent Skill (https://agentskills.io) found in .agents/skills. */
export interface Skill {
  name: string;
  description: string;
  /** Absolute path of its SKILL.md. */
  location: string;
  scope: "project" | "user";
  /** Listed in the system prompt; otherwise only used when mentioned as $name. */
  discoverable: boolean;
  license: string | null;
  compatibility: string | null;
  warnings: string[];
}

export interface PromptPreview {
  /** Built by Hearth: environment, tools, permissions, AGENTS.md, skills. */
  app: string;
  /** Written by the user: global, project and chat prompts. */
  user: string;
  tools: string[];
  modelSupportsTools: boolean;
  skills: Skill[];
}

export interface PendingApproval {
  chatId: string;
  requestId: string;
  toolCall: ToolCall;
  reviewReason?: string | null;
}

export interface Attachment {
  name: string;
  kind: "image" | "text";
  data: string;
}

export type AgentEvent =
  | { type: "run_started"; chatId: string }
  | { type: "run_finished"; chatId: string; error: string | null }
  | { type: "assistant_start"; chatId: string; messageId: string }
  | { type: "delta"; chatId: string; messageId: string; content: string; thinking: string }
  | { type: "assistant_done"; chatId: string; message: Message }
  | { type: "user_message"; chatId: string; message: Message }
  | { type: "tool_start"; chatId: string; toolCallId: string }
  | { type: "tool_result"; chatId: string; message: Message }
  | { type: "approval_request"; chatId: string; requestId: string; toolCall: ToolCall; reviewReason: string | null }
  | { type: "approval_resolved"; chatId: string; requestId: string }
  | { type: "chat_created"; chat: Chat }
  | { type: "chat_updated"; chat: Chat };
