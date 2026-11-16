import { invoke } from "@tauri-apps/api/core";
import type {
  Attachment,
  Chat,
  ChatPatch,
  Message,
  ModelInfo,
  PendingApproval,
  PermissionMode,
  Project,
  ProjectInput,
  SearchHit,
  Settings,
} from "./types";

export interface NewChatInput {
  projectId: string | null;
  parentChatId?: string | null;
  model: string;
  permissionMode: PermissionMode;
  webSearch: boolean;
  systemPrompt?: string;
}

export type ApprovalDecision = "allow" | "deny" | "allow_all";

/** Thin typed wrappers around the Rust commands. */
export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<Settings>("save_settings", { settings }),
  ollamaStatus: () => invoke<{ running: boolean; version: string }>("ollama_status"),
  listModels: () => invoke<ModelInfo[]>("list_models"),

  listProjects: () => invoke<Project[]>("list_projects"),
  createProject: (input: ProjectInput) => invoke<Project>("create_project", { input }),
  updateProject: (id: string, input: ProjectInput) => invoke<Project>("update_project", { id, input }),
  deleteProject: (id: string) => invoke<void>("delete_project", { id }),
  setProjectHidden: (id: string, hidden: boolean) => invoke<Project>("set_project_hidden", { id, hidden }),

  listChats: () => invoke<Chat[]>("list_chats"),
  createChat: (input: NewChatInput) => invoke<Chat>("create_chat", { input }),
  updateChat: (id: string, patch: ChatPatch) => invoke<Chat>("update_chat", { id, patch }),
  deleteChat: (id: string) => invoke<void>("delete_chat", { id }),
  searchChats: (query: string) => invoke<SearchHit[]>("search_chats", { query }),
  listMessages: (chatId: string) => invoke<Message[]>("list_messages", { chatId }),

  sendMessage: (input: { chatId: string; content: string; images?: string[]; replaceFrom?: string }) =>
    invoke<Message>("send_message", { input }),
  regenerate: (chatId: string) => invoke<void>("regenerate", { chatId }),
  stopRun: (chatId: string) => invoke<void>("stop_run", { chatId }),
  respondApproval: (requestId: string, decision: ApprovalDecision) =>
    invoke<void>("respond_approval", { requestId, decision }),
  runtimeState: () =>
    invoke<{ runningChats: string[]; pendingApprovals: PendingApproval[] }>("runtime_state"),

  exportChat: (chatId: string, format: "markdown" | "json", path: string) =>
    invoke<void>("export_chat", { chatId, format, path }),
  readAttachment: (path: string) => invoke<Attachment>("read_attachment", { path }),
  workspaceDir: () => invoke<string>("workspace_dir"),
};

export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}
