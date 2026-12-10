import { cn } from "../../lib/cn";
import { Moon, Plus, Search, Settings, Sun } from "lucide-react";
import { useMemo } from "react";
import type { Chat } from "../../lib/types";
import { formatBinding, resolveBindings } from "../../lib/shortcuts";
import { useApp } from "../../store/app";
import { EmptyBox } from "../onboarding/Illustrations";
import { Flame } from "../ui/Flame";
import { HiddenProjects } from "./HiddenProjects";
import { ChatList, ProjectItem } from "./ProjectTree";

function OllamaIndicator() {
  const ollama = useApp((s) => s.ollama);
  if (!ollama.checked) return <div className="h-5" />;
  return (
    <div className={cn("flex items-center gap-2 text-[12.5px]", ollama.running ? "text-success" : "text-danger")}>
      <span className={cn("h-2 w-2 rounded-full", ollama.running ? "bg-success" : "bg-danger")} />
      {ollama.running ? "Local · Ollama running" : "Ollama is not running"}
    </div>
  );
}

/** One switch: a click anywhere on it flips between light and dark. */
function ThemeToggle() {
  const theme = useApp((s) => s.settings?.theme ?? "dark");
  const setTheme = useApp((s) => s.setTheme);
  const next = theme === "light" ? "dark" : "light";
  const knob = (value: "light" | "dark", icon: React.ReactNode) => (
    <span
      className={cn(
        "flex h-7 w-7 items-center justify-center rounded-full transition-colors",
        theme === value ? "bg-accent text-accent-fg" : "text-faint group-hover:text-fg",
      )}
    >
      {icon}
    </span>
  );
  return (
    <button
      type="button"
      role="switch"
      aria-checked={theme === "dark"}
      aria-label="Dark theme"
      title={`Switch to ${next} theme (${formatBinding(resolveBindings(useApp.getState().settings?.shortcuts).toggleTheme)})`}
      onClick={() => setTheme(next)}
      className="group flex items-center gap-0.5 rounded-full border border-border bg-surface p-0.5"
    >
      {knob("light", <Sun size={15} />)}
      {knob("dark", <Moon size={15} />)}
    </button>
  );
}

export function Sidebar() {
  const projects = useApp((s) => s.projects);
  const chats = useApp((s) => s.chats);
  const view = useApp((s) => s.view);
  const { newChat, openProjectModal, setView, setSearchOpen } = useApp.getState();
  const shortcuts = useApp((s) => s.settings?.shortcuts);
  const bindings = useMemo(() => resolveBindings(shortcuts), [shortcuts]);
  const visibleProjects = useMemo(() => projects.filter((p) => !p.hidden), [projects]);
  const hiddenProjects = useMemo(() => projects.filter((p) => p.hidden), [projects]);

  const activeChatId = view.kind === "chat" ? view.chatId : null;
  const currentProjectId =
    view.kind === "new" ? view.projectId : chats.find((c) => c.id === activeChatId)?.projectId ?? null;

  const chatsByProject = useMemo(() => {
    const map = new Map<string | null, Chat[]>();
    for (const chat of chats) map.set(chat.projectId, [...(map.get(chat.projectId) ?? []), chat]);
    return map;
  }, [chats]);
  const looseChats = chatsByProject.get(null) ?? [];

  return (
    <aside className="flex h-full w-[264px] shrink-0 flex-col border-r border-border bg-sidebar">
      <div data-tauri-drag-region className="px-4 pb-3 pt-9">
        <div data-tauri-drag-region className="flex items-center gap-2">
          <Flame size={24} className="text-accent" strokeWidth={2.2} />
          <span data-tauri-drag-region className="text-[19px] font-bold tracking-tight">Hearth</span>
        </div>
        <div className="mt-1.5 pl-0.5">
          <OllamaIndicator />
        </div>
      </div>

      <div className="px-3">
        <button
          type="button"
          onClick={() => newChat()}
          className="flex h-10 w-full items-center gap-2.5 rounded-xl bg-accent px-3.5 text-[14px] font-semibold text-accent-fg shadow-sm transition-colors hover:bg-accent-hover"
        >
          <Plus size={17} strokeWidth={2.4} />
          New chat
          <span className="ml-auto text-[11px] font-medium opacity-60">{formatBinding(bindings.newChat)}</span>
        </button>
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="mt-2 flex h-9 w-full items-center gap-2.5 rounded-xl border border-border bg-surface/60 px-3.5 text-[13.5px] text-muted transition-colors hover:border-border-strong hover:bg-surface hover:text-fg"
        >
          <Search size={15} />
          Search chats
          <span className="ml-auto text-[11px] font-medium text-faint">{formatBinding(bindings.search)}</span>
        </button>
      </div>

      <div className="mt-5 flex items-center justify-between px-4">
        <span className="text-[12.5px] font-semibold text-muted">Projects</span>
        <button
          type="button"
          title="New project"
          aria-label="New project"
          onClick={() => openProjectModal()}
          className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-fg"
        >
          <Plus size={16} />
        </button>
      </div>

      <nav className="mt-1.5 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {projects.length === 0 ? (
          <div className="flex flex-col items-center px-4 pt-6 text-center">
            <EmptyBox />
            <p className="mt-3 text-[13.5px] font-semibold">No projects yet</p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
              Create a project to organize your work, files, and chats in one place.
            </p>
          </div>
        ) : visibleProjects.length === 0 ? (
          <p className="px-3 pt-2 text-[12.5px] leading-relaxed text-faint">All projects are hidden.</p>
        ) : (
          <div className="space-y-0.5">
            {visibleProjects.map((project) => (
              <ProjectItem
                key={project.id}
                project={project}
                chats={chatsByProject.get(project.id) ?? []}
                activeChatId={activeChatId}
                isCurrent={project.id === currentProjectId}
              />
            ))}
          </div>
        )}

        {looseChats.length > 0 && (
          <>
            <div className="mb-1.5 mt-5 px-2 text-[12.5px] font-semibold text-muted">Chats</div>
            <ChatList chats={looseChats} activeChatId={activeChatId} depth={0} />
          </>
        )}
      </nav>

      <HiddenProjects projects={hiddenProjects} />

      <div className="flex items-center justify-between border-t border-border px-3 py-3">
        <button
          type="button"
          onClick={() => setView({ kind: "settings" })}
          className={cn(
            "flex h-8 items-center gap-2 rounded-lg px-2 text-[13.5px] transition-colors",
            view.kind === "settings" ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
          )}
        >
          <Settings size={17} />
          Settings
        </button>
        <ThemeToggle />
      </div>
    </aside>
  );
}
