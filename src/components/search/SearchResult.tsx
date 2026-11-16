import { EyeOff, Folder, GitBranch, MessageSquare } from "lucide-react";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/format";
import type { Chat, Project } from "../../lib/types";
import { highlightRanges, highlightSnippet } from "./highlight";

interface SearchResultProps {
  chat: Chat;
  project: Project | undefined;
  titleRanges: [number, number][];
  snippet: string | null;
  selected: boolean;
  onSelect: () => void;
  onHover: () => void;
}

export function SearchResult({ chat, project, titleRanges, snippet, selected, onSelect, onHover }: SearchResultProps) {
  const Icon = chat.parentChatId ? GitBranch : MessageSquare;
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      data-selected={selected || undefined}
      onClick={onSelect}
      onMouseMove={onHover}
      className={cn(
        "flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
        selected ? "bg-surface-2" : "hover:bg-surface-2/60",
      )}
    >
      <span
        className={cn(
          "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors",
          selected ? "border-accent/40 bg-accent-soft text-accent-text" : "border-border bg-surface text-muted",
        )}
      >
        <Icon size={14} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-fg">
            {highlightRanges(chat.title, titleRanges)}
          </span>
          <span className="shrink-0 text-[11.5px] text-faint">{formatRelative(chat.updatedAt)}</span>
        </span>
        {snippet && (
          <span className="mt-0.5 line-clamp-2 block text-[12.5px] leading-relaxed text-muted">{highlightSnippet(snippet)}</span>
        )}
        {project && (
          <span className="mt-1 flex items-center gap-1 text-[11.5px] text-faint">
            {project.hidden ? <EyeOff size={11} /> : <Folder size={11} />}
            <span className="truncate">{project.name}</span>
            {project.hidden && <span>· hidden</span>}
          </span>
        )}
      </span>
    </button>
  );
}
