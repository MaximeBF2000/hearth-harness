import { create } from "zustand";
import { api, type NewChatInput } from "../lib/api";
import type { Chat, ChatPatch, ModelInfo, PermissionMode, Project, ProjectInput, Settings, Theme } from "../lib/types";

export type View =
  | { kind: "home" }
  | { kind: "new"; projectId: string | null }
  | { kind: "chat"; chatId: string }
  | { kind: "settings" };

/** Composer options for a chat that does not exist yet. */
export interface ChatDraft {
  model: string;
  permissionMode: PermissionMode;
  disabledTools: string[];
  systemPrompt: string;
}

const THEME_STORAGE_KEY = "hearth-theme";

interface AppState {
  ready: boolean;
  settings: Settings | null;
  projects: Project[];
  chats: Chat[];
  models: ModelInfo[];
  ollama: { running: boolean; version: string; checked: boolean };
  view: View;
  /** Project of the last chat viewed, used for "New chat" from other screens. */
  lastProjectId: string | null;
  expanded: Record<string, boolean>;
  draft: ChatDraft;
  projectModal: { open: boolean; project: Project | null };
  searchOpen: boolean;
  terminalOpen: boolean;
  /** The browser panel: live view of the tabs the current chat controls. */
  browserOpen: boolean;

  init: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  refreshModels: () => Promise<void>;
  saveSettings: (patch: Partial<Settings>) => Promise<void>;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setTerminalOpen: (open: boolean) => void;
  setBrowserOpen: (open: boolean) => void;
  setView: (view: View) => void;
  newChat: (projectId?: string | null) => void;
  setDraft: (patch: Partial<ChatDraft>) => void;
  createChatFromDraft: (projectId: string | null) => Promise<Chat>;
  upsertChat: (chat: Chat) => void;
  updateChat: (id: string, patch: ChatPatch) => Promise<void>;
  deleteChat: (id: string) => Promise<void>;
  toggleProject: (id: string, open?: boolean) => void;
  openProjectModal: (project?: Project | null) => void;
  closeProjectModal: () => void;
  saveProject: (input: ProjectInput, id?: string) => Promise<Project>;
  deleteProject: (id: string) => Promise<void>;
  setProjectHidden: (id: string, hidden: boolean) => Promise<void>;
  setSearchOpen: (open: boolean) => void;
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be unavailable; the theme still applies for this session.
  }
}

const firstVisibleProject = (projects: Project[]) => projects.find((p) => !p.hidden) ?? null;

/** The project a view belongs to, if any. */
function viewProjectId(view: View, chats: Chat[]): string | null {
  if (view.kind === "new") return view.projectId;
  if (view.kind === "chat") return chats.find((c) => c.id === view.chatId)?.projectId ?? null;
  return null;
}

/** Picks a sensible model when none is configured: the default, else the first tool-capable one. */
function pickModel(settings: Settings | null, models: ModelInfo[]): string {
  if (settings?.defaultModel && models.some((m) => m.name === settings.defaultModel)) return settings.defaultModel;
  return (models.find((m) => m.capabilities.includes("tools")) ?? models[0])?.name ?? settings?.defaultModel ?? "";
}

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  settings: null,
  projects: [],
  chats: [],
  models: [],
  ollama: { running: false, version: "", checked: false },
  view: { kind: "home" },
  lastProjectId: null,
  expanded: {},
  draft: { model: "", permissionMode: "ask_for_write", disabledTools: [], systemPrompt: "" },
  projectModal: { open: false, project: null },
  searchOpen: false,
  terminalOpen: false,
  browserOpen: false,

  init: async () => {
    const [settings, projects, chats] = await Promise.all([api.getSettings(), api.listProjects(), api.listChats()]);
    applyTheme(settings.theme);
    const firstProject = firstVisibleProject(projects);
    const expanded = firstProject ? { [firstProject.id]: true } : {};
    set({
      settings,
      projects,
      chats,
      expanded,
      ready: true,
      draft: { ...get().draft, permissionMode: settings.defaultPermissionMode },
      view: projects.length ? { kind: "new", projectId: firstProject?.id ?? null } : { kind: "home" },
    });
    await Promise.all([get().refreshStatus(), get().refreshModels()]);
  },

  refreshStatus: async () => {
    const status = await api.ollamaStatus().catch(() => ({ running: false, version: "" }));
    const wasRunning = get().ollama.running;
    set({ ollama: { ...status, checked: true } });
    if (status.running && !wasRunning && get().models.length === 0) await get().refreshModels();
  },

  refreshModels: async () => {
    const models = await api.listModels().catch(() => [] as ModelInfo[]);
    const draft = get().draft;
    const model = draft.model && models.some((m) => m.name === draft.model) ? draft.model : pickModel(get().settings, models);
    set({ models, draft: { ...draft, model } });
  },

  saveSettings: async (patch) => {
    const current = get().settings;
    if (!current) return;
    const settings = await api.saveSettings({ ...current, ...patch });
    set({ settings });
  },

  setTheme: (theme) => {
    applyTheme(theme);
    void get().saveSettings({ theme });
  },

  toggleTheme: () => get().setTheme(get().settings?.theme === "light" ? "dark" : "light"),

  // The terminal and the browser share the right side of the window.
  setTerminalOpen: (open) => set(open ? { terminalOpen: true, browserOpen: false } : { terminalOpen: false }),
  setBrowserOpen: (open) => set(open ? { browserOpen: true, terminalOpen: false } : { browserOpen: false }),

  setView: (view) => {
    const projectId =
      view.kind === "new" ? view.projectId
      : view.kind === "chat" ? get().chats.find((c) => c.id === view.chatId)?.projectId ?? null
      : get().lastProjectId;
    set({ view, lastProjectId: projectId });
  },

  newChat: (projectId) => {
    const view = get().view;
    const currentProject =
      view.kind === "chat" ? get().chats.find((c) => c.id === view.chatId)?.projectId ?? null
      : view.kind === "new" ? view.projectId
      : get().lastProjectId;
    // An explicit project is honored even when hidden; an implicit one must be visible.
    const requested = projectId === undefined ? currentProject : projectId;
    const project = get().projects.find((p) => p.id === requested);
    const target = project && (projectId !== undefined || !project.hidden) ? project.id : null;
    const settings = get().settings;
    set({
      view: { kind: "new", projectId: target },
      lastProjectId: target,
      draft: {
        ...get().draft,
        systemPrompt: "",
        disabledTools: [],
        permissionMode: settings?.defaultPermissionMode ?? "ask_for_write",
      },
    });
    if (target) get().toggleProject(target, true);
  },

  setDraft: (patch) => {
    set({ draft: { ...get().draft, ...patch } });
    // The last model picked becomes the default for new chats.
    if (patch.model) void get().saveSettings({ defaultModel: patch.model });
  },

  createChatFromDraft: async (projectId) => {
    const { draft } = get();
    const input: NewChatInput = { projectId, ...draft };
    const chat = await api.createChat(input);
    get().upsertChat(chat);
    set({ view: { kind: "chat", chatId: chat.id }, lastProjectId: chat.projectId });
    return chat;
  },

  upsertChat: (chat) => {
    const chats = get().chats;
    const exists = chats.some((c) => c.id === chat.id);
    set({ chats: exists ? chats.map((c) => (c.id === chat.id ? chat : c)) : [chat, ...chats] });
  },

  updateChat: async (id, patch) => {
    if (patch.model) void get().saveSettings({ defaultModel: patch.model });
    // Optimistic: the UI reflects the change instantly.
    set({ chats: get().chats.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
    get().upsertChat(await api.updateChat(id, patch));
  },

  deleteChat: async (id) => {
    await api.deleteChat(id);
    const removed = new Set([id, ...get().chats.filter((c) => c.parentChatId === id).map((c) => c.id)]);
    const view = get().view;
    const deletedChat = get().chats.find((c) => c.id === id);
    set({ chats: get().chats.filter((c) => !removed.has(c.id)) });
    if (view.kind === "chat" && removed.has(view.chatId)) {
      set({ view: { kind: "new", projectId: deletedChat?.projectId ?? null } });
    }
  },

  toggleProject: (id, open) => {
    const expanded = get().expanded;
    set({ expanded: { ...expanded, [id]: open ?? !expanded[id] } });
  },

  openProjectModal: (project = null) => set({ projectModal: { open: true, project } }),
  closeProjectModal: () => set({ projectModal: { open: false, project: null } }),

  saveProject: async (input, id) => {
    if (id) {
      const project = await api.updateProject(id, input);
      set({ projects: get().projects.map((p) => (p.id === id ? project : p)) });
      return project;
    }
    const project = await api.createProject(input);
    set({ projects: [...get().projects, project] });
    get().toggleProject(project.id, true);
    get().newChat(project.id);
    return project;
  },

  deleteProject: async (id) => {
    await api.deleteProject(id);
    const projects = get().projects.filter((p) => p.id !== id);
    set({ projects, chats: get().chats.filter((c) => c.projectId !== id) });
    const view = get().view;
    const viewingDeleted =
      (view.kind === "new" && view.projectId === id) ||
      (view.kind === "chat" && !get().chats.some((c) => c.id === view.chatId));
    if (viewingDeleted) {
      set({ view: projects.length ? { kind: "new", projectId: firstVisibleProject(projects)?.id ?? null } : { kind: "home" } });
    }
  },

  setProjectHidden: async (id, hidden) => {
    const project = await api.setProjectHidden(id, hidden);
    set({ projects: get().projects.map((p) => (p.id === id ? project : p)) });
    // Hiding the project in view moves on to the next visible one.
    if (hidden && viewProjectId(get().view, get().chats) === id) get().newChat(firstVisibleProject(get().projects)?.id ?? null);
  },

  setSearchOpen: (open) => set({ searchOpen: open }),
}));

/** The chat on screen, if any. */
export const selectCurrentChatId = (s: AppState): string | null => (s.view.kind === "chat" ? s.view.chatId : null);

export const selectChat = (id: string | null) => (s: AppState) => (id ? s.chats.find((c) => c.id === id) : undefined);

/** The project of the current view (for the terminal, skills and file mentions). */
export const selectCurrentProjectId = (s: AppState): string | null =>
  s.view.kind === "settings" || s.view.kind === "home" ? s.lastProjectId : viewProjectId(s.view, s.chats);
