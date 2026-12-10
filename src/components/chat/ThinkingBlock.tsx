import { cn } from "../../lib/cn";
import { Brain, ChevronDown } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatDuration } from "../../lib/format";

/** Distance from the bottom (px) under which we keep following new reasoning. */
const STICK_THRESHOLD_PX = 24;

interface ThinkingBlockProps {
  text: string;
  durationMs: number;
  /** True while the model is still reasoning. */
  live?: boolean;
}

export function ThinkingBlock({ text, durationMs, live = false }: ThinkingBlockProps) {
  const [open, setOpen] = useState(live);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Like the message list: follow new text only while the reader is at the bottom.
  const stickRef = useRef(true);

  // Expanded while reasoning streams in, collapsed once the answer starts.
  useEffect(() => setOpen(live), [live]);
  useEffect(() => {
    if (open) stickRef.current = true;
  }, [open]);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (live && el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [text, live, open]);

  const onScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
  };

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
          onScroll={onScroll}
          className="selectable max-h-72 overflow-y-auto overscroll-contain whitespace-pre-wrap px-4 pb-3 pl-10 text-[13px] leading-relaxed text-muted"
        >
          {text}
        </div>
      )}
    </div>
  );
}
