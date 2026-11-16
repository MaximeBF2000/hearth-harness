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
  webSearch: boolean;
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
  webSearch?: boolean;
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
  | { type: "tool_start"; chatId: string; toolCallId: string }
  | { type: "tool_result"; chatId: string; message: Message }
  | { type: "approval_request"; chatId: string; requestId: string; toolCall: ToolCall; reviewReason: string | null }
  | { type: "approval_resolved"; chatId: string; requestId: string }
  | { type: "chat_created"; chat: Chat }
  | { type: "chat_updated"; chat: Chat };
