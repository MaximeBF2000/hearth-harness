import { RotateCw, SquareTerminal, X } from "lucide-react";
import { useEffect, useState } from "react";
import { formatBinding, resolveBindings } from "../../lib/shortcuts";
import { selectCurrentProjectId, useApp } from "../../store/app";
import { IconButton } from "../ui/Button";
import { TerminalView } from "./TerminalView";

const WIDTH_STORAGE_KEY = "hearth.terminalWidth";
const DEFAULT_WIDTH = 520;
const MIN_WIDTH = 320;
const MIN_MAIN_WIDTH = 420;
const SIDEBAR_WIDTH = 264;

/** Sessions are kept per project, so switching chats keeps each project's shell alive. */
const NO_PROJECT = "__none__";

function loadWidth(): number {
  const saved = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
  return saved >= MIN_WIDTH ? saved : DEFAULT_WIDTH;
}

interface Session {
  key: string;
  projectId: string | null;
  /** Bumped to restart the shell. */
  generation: number;
  cwd: string;
  exited: boolean;
}

/** Side terminal (⌘J), opened in the root folder of the current project. */
export function TerminalPanel() {
  const open = useApp((s) => s.terminalOpen);
  const projectId = useApp(selectCurrentProjectId);
  const project = useApp((s) => s.projects.find((p) => p.id === projectId));
  const theme = useApp((s) => s.settings?.theme ?? "dark");
  const binding = useApp((s) => resolveBindings(s.settings?.shortcuts).toggleTerminal);
  const setOpen = useApp((s) => s.setTerminalOpen);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [width, setWidth] = useState(loadWidth);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Never squeeze the chat below a usable width.
  const shownWidth = Math.max(MIN_WIDTH, Math.min(width, windowWidth - SIDEBAR_WIDTH - MIN_MAIN_WIDTH));

  const key = projectId ?? NO_PROJECT;
  const current = sessions.find((s) => s.key === key);

  // A project's shell starts the first time the terminal is shown for it.
  useEffect(() => {
    if (open && !current) setSessions((list) => [...list, { key, projectId, generation: 0, cwd: "", exited: false }]);
  }, [open, current, key, projectId]);

  // Sessions of deleted projects are closed.
  const projectIds = useApp((s) => s.projects.map((p) => p.id).join(","));
  useEffect(() => {
    const ids = new Set(projectIds.split(","));
    setSessions((list) => list.filter((s) => s.projectId === null || ids.has(s.projectId)));
  }, [projectIds]);

  const patch = (sessionKey: string, change: Partial<Session>) =>
    setSessions((list) => list.map((s) => (s.key === sessionKey ? { ...s, ...change } : s)));

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const max = window.innerWidth - MIN_MAIN_WIDTH - SIDEBAR_WIDTH;
      setWidth(Math.round(Math.min(Math.max(window.innerWidth - ev.clientX, MIN_WIDTH), Math.max(max, MIN_WIDTH))));
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      setWidth((w) => {
        localStorage.setItem(WIDTH_STORAGE_KEY, String(w));
        return w;
      });
    };
    document.body.style.cursor = "col-resize";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  return (
    <aside
      className="relative flex h-full shrink-0 flex-col border-l border-border bg-sidebar"
      style={{ width: shownWidth, display: open ? "flex" : "none" }}
      aria-label="Terminal"
    >
      <div
        onMouseDown={startResize}
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/30"
        title="Drag to resize"
      />
      <header data-tauri-drag-region className="flex h-[76px] shrink-0 items-center gap-2.5 border-b border-border px-4">
        <SquareTerminal size={17} className="shrink-0 text-accent-text" />
        <div data-tauri-drag-region className="min-w-0 flex-1">
          <div data-tauri-drag-region className="text-[14px] font-semibold">Terminal</div>
          <div className="truncate font-mono text-[11.5px] text-faint" title={current?.cwd}>
            {project?.name ?? "No project"}
            {current?.cwd ? ` · ${current.cwd}` : ""}
          </div>
        </div>
        <IconButton
          label="Restart shell"
          onClick={() => current && patch(current.key, { generation: current.generation + 1, exited: false, cwd: "" })}
        >
          <RotateCw size={15} />
        </IconButton>
        <IconButton label={`Hide terminal (${formatBinding(binding)})`} onClick={() => setOpen(false)}>
          <X size={16} />
        </IconButton>
      </header>
      <div className="relative min-h-0 flex-1">
        {sessions.map((s) => (
          <TerminalView
            key={`${s.key}:${s.generation}`}
            projectId={s.projectId}
            visible={open && s.key === key}
            theme={theme}
            onCwd={(cwd) => patch(s.key, { cwd })}
            onExit={() => patch(s.key, { exited: true })}
          />
        ))}
        {current?.exited && (
          <button
            type="button"
            onClick={() => patch(current.key, { generation: current.generation + 1, exited: false, cwd: "" })}
            className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-lg border border-border bg-surface px-3 py-1.5 text-[12.5px] text-fg shadow-pop hover:bg-surface-2"
          >
            Restart shell
          </button>
        )}
      </div>
    </aside>
  );
}
