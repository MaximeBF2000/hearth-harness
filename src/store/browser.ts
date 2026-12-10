import { create } from "zustand";
import { api } from "../lib/api";
import type { BrowserEvent, BrowserInfo, BrowserTab } from "../lib/types";
import { selectCurrentChatId, useApp } from "./app";

export interface SessionTabs {
  tabs: BrowserTab[];
  current: number | null;
}

export interface PreviewFrame {
  tabId: number;
  src: string;
  at: number;
}

interface BrowserState {
  info: BrowserInfo | null;
  /** Tabs each chat controls. */
  sessions: Record<string, SessionTabs>;
  /** Latest live preview frame of each chat's current tab. */
  frames: Record<string, PreviewFrame>;
  /** Chats whose tabs opened the panel once, so it is not forced open again. */
  autoOpened: Record<string, boolean>;
  /** What the agent is doing in each chat's tab (the label of the page's pill). */
  activity: Record<string, { working: boolean; label: string }>;
  /** Set when the user took over in Chrome (Stop), shown in the panel. */
  stopped: Record<string, string>;

  refresh: () => Promise<void>;
  loadTabs: (chatId: string) => Promise<void>;
  handleEvent: (event: BrowserEvent) => void;
}

export const useBrowser = create<BrowserState>((set, get) => ({
  info: null,
  sessions: {},
  frames: {},
  autoOpened: {},
  activity: {},
  stopped: {},

  refresh: async () => {
    const info = await api.browserStatus().catch(() => null);
    set({ info });
  },

  loadTabs: async (chatId) => {
    const res = await api.browserSessionTabs(chatId).catch(() => null);
    if (res) set({ sessions: { ...get().sessions, [chatId]: { tabs: res.tabs, current: res.current } } });
  },

  handleEvent: (event) => {
    switch (event.type) {
      case "status": {
        const info = get().info;
        if (info) set({ info: { ...info, ...event.status } });
        else void get().refresh();
        if (!event.status.connected) set({ sessions: {}, frames: {} });
        return;
      }
      case "tabs": {
        const had = (get().sessions[event.chatId]?.tabs.length ?? 0) > 0;
        set({
          sessions: { ...get().sessions, [event.chatId]: { tabs: event.tabs, current: event.current } },
          stopped: event.tabs.length && !had ? { ...get().stopped, [event.chatId]: "" } : get().stopped,
        });
        // The first time a chat on screen starts using the browser, show it.
        const app = useApp.getState();
        if (event.tabs.length && !had && !get().autoOpened[event.chatId] && selectCurrentChatId(app) === event.chatId) {
          set({ autoOpened: { ...get().autoOpened, [event.chatId]: true } });
          app.setBrowserOpen(true);
        }
        return;
      }
      case "frame":
        set({ frames: { ...get().frames, [event.chatId]: { tabId: event.tabId, src: `data:image/jpeg;base64,${event.data}`, at: Date.now() } } });
        return;
      case "activity":
        set({ activity: { ...get().activity, [event.chatId]: { working: event.working, label: event.label } } });
        return;
      case "stopped":
        set({ stopped: { ...get().stopped, [event.chatId]: event.reason } });
        return;
    }
  },
}));
