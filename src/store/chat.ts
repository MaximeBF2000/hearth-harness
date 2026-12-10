import { create } from "zustand";
import { api, errorMessage, type ApprovalDecision } from "../lib/api";
import type { AgentEvent, FollowUpMode, Message, PendingApproval } from "../lib/types";
import { useApp } from "./app";

export interface StreamingMessage {
  messageId: string;
  content: string;
  thinking: string;
  startedAt: number;
  /** Set when the first answer token arrives after reasoning. */
  thinkingEndedAt: number | null;
}

/** A message waiting for the agent to finish before it is sent. */
export interface QueuedMessage {
  id: string;
  content: string;
  images: string[];
}

interface ChatState {
  messages: Record<string, Message[]>;
  streaming: Record<string, StreamingMessage | null>;
  running: Record<string, boolean>;
  /** Tool calls currently executing, by tool call id. */
  activeTools: Record<string, boolean>;
  approvals: Record<string, PendingApproval>;
  errors: Record<string, string | null>;
  /** Follow-ups sent in order once the current run finishes. */
  queued: Record<string, QueuedMessage[]>;
  /** Steering messages handed to the running agent, not yet injected. */
  steering: Record<string, Message[]>;
  /** The queue doesn't auto-send after a stop or an error, until the next run. */
  onHold: Record<string, boolean>;
  /** Chats the user stopped, so their queue is held instead of sent. */
  stopping: Record<string, boolean>;

  load: (chatId: string, force?: boolean) => Promise<void>;
  syncRuntime: () => Promise<void>;
  handleEvent: (event: AgentEvent) => void;
  send: (chatId: string, content: string, images?: string[], replaceFrom?: string) => Promise<void>;
  /** Sends now when idle; while running, steers or queues depending on `mode`. */
  submit: (chatId: string, content: string, images: string[], mode: FollowUpMode) => Promise<void>;
  steer: (chatId: string, content: string, images: string[]) => Promise<void>;
  /** Sends a queued message right away: steers the running agent, or starts it. */
  sendQueuedNow: (chatId: string, id: string) => Promise<void>;
  removeQueued: (chatId: string, id: string) => void;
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
  queued: {},
  steering: {},
  onHold: {},
  stopping: {},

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
        set({
          running: { ...s.running, [event.chatId]: true },
          errors: { ...s.errors, [event.chatId]: null },
          onHold: without(s.onHold, event.chatId),
        });
        break;
      case "run_finished": {
        const chatId = event.chatId;
        const stopped = !!s.stopping[chatId];
        // Steering the run never read (it was stopped) goes back to the queue, first.
        const unread: QueuedMessage[] = (s.steering[chatId] ?? []).map((m) => ({ id: m.id, content: m.content, images: m.images }));
        const queue = [...unread, ...(s.queued[chatId] ?? [])];
        const hold = queue.length > 0 && (stopped || !!event.error);
        set({
          running: without(s.running, chatId),
          streaming: { ...s.streaming, [chatId]: null },
          errors: { ...s.errors, [chatId]: event.error },
          steering: without(s.steering, chatId),
          stopping: without(s.stopping, chatId),
          queued: { ...s.queued, [chatId]: queue },
          onHold: hold ? { ...s.onHold, [chatId]: true } : without(s.onHold, chatId),
        });
        if (!hold && queue.length > 0) void get().sendQueuedNow(chatId, queue[0].id);
        break;
      }
      case "user_message":
        set({ steering: { ...s.steering, [event.chatId]: (s.steering[event.chatId] ?? []).filter((m) => m.id !== event.message.id) } });
        appendMessage(event.chatId, event.message);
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

  submit: async (chatId, content, images, mode) => {
    if (!get().running[chatId]) return get().send(chatId, content, images);
    if (mode === "steer") return get().steer(chatId, content, images);
    const item: QueuedMessage = { id: crypto.randomUUID(), content, images };
    set({ queued: { ...get().queued, [chatId]: [...(get().queued[chatId] ?? []), item] } });
  },

  steer: async (chatId, content, images) => {
    try {
      const { message, pending } = await api.steerMessage({ chatId, content, images });
      if (pending) {
        set({ steering: { ...get().steering, [chatId]: [...(get().steering[chatId] ?? []), message] } });
      } else {
        // The run ended meanwhile: it was sent as a normal message.
        const list = get().messages[chatId] ?? [];
        set({ messages: { ...get().messages, [chatId]: chronological([...list, message]) }, running: { ...get().running, [chatId]: true } });
      }
    } catch (error) {
      set({ errors: { ...get().errors, [chatId]: errorMessage(error) } });
    }
  },

  sendQueuedNow: async (chatId, id) => {
    const item = (get().queued[chatId] ?? []).find((q) => q.id === id);
    if (!item) return;
    get().removeQueued(chatId, id);
    if (get().running[chatId]) await get().steer(chatId, item.content, item.images);
    else await get().send(chatId, item.content, item.images);
  },

  removeQueued: (chatId, id) => {
    const rest = (get().queued[chatId] ?? []).filter((q) => q.id !== id);
    set({ queued: { ...get().queued, [chatId]: rest }, ...(rest.length === 0 && { onHold: without(get().onHold, chatId) }) });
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
    if (get().running[chatId]) set({ stopping: { ...get().stopping, [chatId]: true } });
    await api.stopRun(chatId);
  },

  respond: async (requestId, decision) => {
    set({ approvals: without(get().approvals, requestId) });
    await api.respondApproval(requestId, decision).catch(() => undefined);
  },

  clearError: (chatId) => set({ errors: { ...get().errors, [chatId]: null } }),
}));
