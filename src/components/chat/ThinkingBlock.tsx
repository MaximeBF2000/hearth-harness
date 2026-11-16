import { cn } from "../../lib/cn";
import { Brain, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatDuration } from "../../lib/format";

interface ThinkingBlockProps {
  text: string;
  durationMs: number;
  /** True while the model is still reasoning. */
  live?: boolean;
}

export function ThinkingBlock({ text, durationMs, live = false }: ThinkingBlockProps) {
  const [open, setOpen] = useState(live);
  const bodyRef = useRef<HTMLDivElement>(null);

  // Expanded while reasoning streams in, collapsed once the answer starts.
  useEffect(() => setOpen(live), [live]);
  useEffect(() => {
    if (live && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [text, live]);

  return (
    <div className="rounded-xl border border-thinking-border bg-thinking-bg">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 w-full items-center gap-2.5 px-3.5 text-[13px] text-muted hover:text-fg"
      >
        <ChevronDown size={15} className={cn("transition-transform", !open && "-rotate-90")} />
        <Brain size={15} className="text-accent-text" />
        <span className="font-medium">{live ? "Thinking" : "Thought"}</span>
        {(durationMs > 0 || live) && <span className="text-faint">· {formatDuration(durationMs)}</span>}
        {live && (
          <span className="ml-1 flex gap-0.5">
            {[0, 1, 2].map((i) => (
              <span key={i} className="typing-dot h-1 w-1 rounded-full bg-accent" style={{ animationDelay: `${i * 0.15}s` }} />
            ))}
          </span>
        )}
      </button>
      {open && (
        <div
          ref={bodyRef}
          className="selectable max-h-72 overflow-y-auto whitespace-pre-wrap px-4 pb-3 pl-10 text-[13px] leading-relaxed text-muted"
        >
          {text}
        </div>
      )}
    </div>
  );
}
