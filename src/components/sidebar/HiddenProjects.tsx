import { ChevronRight, Eye, EyeOff, Folder } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/cn";
import type { Project } from "../../lib/types";
import { useApp } from "../../store/app";

/** Collapsible list of hidden projects, pinned to the bottom of the sidebar. */
export function HiddenProjects({ projects }: { projects: Project[] }) {
  const [expanded, setExpanded] = useState(false);
  const { setProjectHidden, toggleProject } = useApp.getState();
  if (projects.length === 0) return null;

  const show = async (project: Project) => {
    await setProjectHidden(project.id, false);
    toggleProject(project.id, true);
  };

  return (
    <div className="border-t border-border px-2 py-1.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[13px] text-muted transition-colors hover:bg-surface-2 hover:text-fg"
      >
        <EyeOff size={15} className="shrink-0" />
        <span className="flex-1 text-left font-medium">Hidden projects</span>
        <span className="rounded-full bg-surface-2 px-1.5 text-[11px] font-semibold leading-[18px] text-muted">
          {projects.length}
        </span>
        <ChevronRight size={14} className={cn("shrink-0 text-faint transition-transform", expanded && "rotate-90")} />
      </button>
      {expanded && (
        <div className="mt-0.5 max-h-48 space-y-0.5 overflow-y-auto pb-0.5">
          {projects.map((project) => (
            <div
              key={project.id}
              title={project.rootPath}
              className="group flex h-8 items-center gap-2 rounded-lg pl-3 pr-1 text-[13px] text-muted hover:bg-surface-2"
            >
              <Folder size={14} className="shrink-0 text-faint" />
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
              <button
                type="button"
                onClick={() => void show(project)}
                className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] text-faint opacity-0 transition-opacity hover:bg-border hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
              >
                <Eye size={13} /> Show
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
