import { create } from "zustand";
import { api, errorMessage, type ApprovalDecision } from "../lib/api";
import type { AgentEvent, Message, PendingApproval } from "../lib/types";
import { useApp } from "./app";

export interface StreamingMessage {
  messageId: string;
  content: string;
  thinking: string;
  startedAt: number;
  /** Set when the first answer token arrives after reasoning. */
  thinkingEndedAt: number | null;
}

interface ChatState {
  messages: Record<string, Message[]>;
  streaming: Record<string, StreamingMessage | null>;
  running: Record<string, boolean>;
  /** Tool calls currently executing, by tool call id. */
  activeTools: Record<string, boolean>;
  approvals: Record<string, PendingApproval>;
  errors: Record<string, string | null>;

  load: (chatId: string, force?: boolean) => Promise<void>;
  syncRuntime: () => Promise<void>;
  handleEvent: (event: AgentEvent) => void;
  send: (chatId: string, content: string, images?: string[], replaceFrom?: string) => Promise<void>;
  regenerate: (chatId: string) => Promise<void>;
  stop: (chatId: string) => Promise<void>;
  respond: (requestId: string, decision: ApprovalDecision) => Promise<void>;
  clearError: (chatId: string) => void;
}

/** Keeps messages chronological even if events and command results interleave. */
function chronological(list: Message[]): Message[] {
  return [...list].sort((a, b) => a.createdAt - b.createdAt);
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

export const useChats = create<ChatState>((set, get) => ({
  messages: {},
  streaming: {},
  running: {},
  activeTools: {},
  approvals: {},
  errors: {},

  load: async (chatId, force = false) => {
    if (get().messages[chatId] && !force) return;
    const messages = await api.listMessages(chatId);
    set({ messages: { ...get().messages, [chatId]: messages } });
  },

  syncRuntime: async () => {
    const state = await api.runtimeState();
    set({
      running: Object.fromEntries(state.runningChats.map((id) => [id, true])),
      approvals: Object.fromEntries(state.pendingApprovals.map((a) => [a.requestId, a])),
    });
  },

  handleEvent: (event) => {
    const s = get();
    const appendMessage = (chatId: string, message: Message) => {
      const list = s.messages[chatId];
      if (!list) return; // Not loaded yet: it will be fetched when opened.
      set({ messages: { ...s.messages, [chatId]: chronological([...list.filter((m) => m.id !== message.id), message]) } });
    };

    switch (event.type) {
      case "run_started":
        set({ running: { ...s.running, [event.chatId]: true }, errors: { ...s.errors, [event.chatId]: null } });
        break;
      case "run_finished":
        set({
          running: without(s.running, event.chatId),
          streaming: { ...s.streaming, [event.chatId]: null },
          errors: { ...s.errors, [event.chatId]: event.error },
        });
        break;
      case "assistant_start":
        set({
          streaming: {
            ...s.streaming,
            [event.chatId]: { messageId: event.messageId, content: "", thinking: "", startedAt: Date.now(), thinkingEndedAt: null },
          },
        });
        break;
      case "delta": {
        const current = s.streaming[event.chatId];
        if (!current || current.messageId !== event.messageId) break;
        const thinkingEndedAt =
          current.thinkingEndedAt ?? (event.content && current.thinking ? Date.now() : null);
        set({
          streaming: {
            ...s.streaming,
            [event.chatId]: {
              ...current,
              content: current.content + event.content,
              thinking: current.thinking + event.thinking,
              thinkingEndedAt,
            },
          },
        });
        break;
      }
      case "assistant_done": {
        const { message } = event;
        const isEmpty = !message.content && !message.thinking && message.toolCalls.length === 0;
        if (!isEmpty) appendMessage(event.chatId, message);
        set({ streaming: { ...get().streaming, [event.chatId]: null } });
        break;
      }
      case "tool_start":
        set({ activeTools: { ...s.activeTools, [event.toolCallId]: true } });
        break;
      case "tool_result":
        appendMessage(event.chatId, event.message);
        if (event.message.toolCallId) set({ activeTools: without(get().activeTools, event.message.toolCallId) });
        break;
      case "approval_request":
        set({ approvals: { ...s.approvals, [event.requestId]: { ...event } } });
        break;
      case "approval_resolved":
        set({ approvals: without(s.approvals, event.requestId) });
        break;
      case "chat_created":
      case "chat_updated":
        useApp.getState().upsertChat(event.chat);
        break;
    }
  },

  send: async (chatId, content, images = [], replaceFrom) => {
    set({ errors: { ...get().errors, [chatId]: null } });
    try {
      if (replaceFrom) {
        const list = get().messages[chatId] ?? [];
        const index = list.findIndex((m) => m.id === replaceFrom);
        if (index >= 0) set({ messages: { ...get().messages, [chatId]: list.slice(0, index) } });
      }
      // Mark as running right away so the UI responds before the first event.
      set({ running: { ...get().running, [chatId]: true } });
      const message = await api.sendMessage({ chatId, content, images, replaceFrom });
      const list = get().messages[chatId] ?? [];
      set({ messages: { ...get().messages, [chatId]: chronological([...list, message]) } });
    } catch (error) {
      set({ running: without(get().running, chatId), errors: { ...get().errors, [chatId]: errorMessage(error) } });
    }
  },

  regenerate: async (chatId) => {
    const list = get().messages[chatId] ?? [];
    const lastUser = list.map((m) => m.role).lastIndexOf("user");
    set({
      messages: { ...get().messages, [chatId]: list.slice(0, lastUser + 1) },
      running: { ...get().running, [chatId]: true },
      errors: { ...get().errors, [chatId]: null },
    });
    try {
      await api.regenerate(chatId);
    } catch (error) {
      set({ running: without(get().running, chatId), errors: { ...get().errors, [chatId]: errorMessage(error) } });
      await get().load(chatId, true);
    }
  },

  stop: async (chatId) => {
    await api.stopRun(chatId);
  },

  respond: async (requestId, decision) => {
    set({ approvals: without(get().approvals, requestId) });
    await api.respondApproval(requestId, decision).catch(() => undefined);
  },

  clearError: (chatId) => set({ errors: { ...get().errors, [chatId]: null } }),
}));
