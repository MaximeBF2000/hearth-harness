import { AlertTriangle, ArrowDown, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Message } from "../../lib/types";
import { useChats } from "../../store/chat";
import { AssistantTurn } from "./AssistantTurn";
import { UserMessage } from "./UserMessage";
import { buildTurns } from "./turns";

/** Distance from the bottom (px) under which we keep following new content. */
const STICK_THRESHOLD_PX = 80;
const EMPTY: Message[] = [];

export function MessageList({ chatId }: { chatId: string }) {
  const messages = useChats((s) => s.messages[chatId] ?? EMPTY);
  const streaming = useChats((s) => s.streaming[chatId] ?? null);
  const running = useChats((s) => !!s.running[chatId]);
  const error = useChats((s) => s.errors[chatId] ?? null);
  const { send, regenerate, clearError } = useChats.getState();

  const turns = useMemo(() => buildTurns(messages), [messages]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const onRegenerate = useCallback(() => void regenerate(chatId), [chatId, regenerate]);
  const onEdit = useCallback((id: string, content: string) => void send(chatId, content, [], id), [chatId, send]);

  const scrollToBottom = (smooth = false) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  // Opening a chat always starts at the latest message.
  useLayoutEffect(() => {
    stickRef.current = true;
    scrollToBottom();
  }, [chatId]);

  useLayoutEffect(() => {
    if (stickRef.current) scrollToBottom();
  }, [messages, streaming, running]);

  // Tool cards may expand after render (e.g. images); keep following while stuck.
  useEffect(() => {
    const el = scrollRef.current?.firstElementChild;
    if (!el) return;
    const observer = new ResizeObserver(() => stickRef.current && scrollToBottom());
    observer.observe(el);
    return () => observer.disconnect();
  }, [chatId]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickRef.current = distance < STICK_THRESHOLD_PX;
    setShowJump(distance > STICK_THRESHOLD_PX * 4);
  };

  const lastTurn = turns[turns.length - 1];
  const needsPendingTurn = running && (!lastTurn || lastTurn.kind === "user");

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto">
        <div className="mx-auto w-full max-w-[880px] space-y-6 px-8 pb-10 pt-6">
          {turns.map((turn, i) =>
            turn.kind === "user" ? (
              <UserMessage
                key={turn.message.id}
                message={turn.message}
                canEdit={!running}
                onEdit={(content) => onEdit(turn.message.id, content)}
              />
            ) : (
              <AssistantTurn
                key={turn.id}
                messages={turn.messages}
                streaming={i === turns.length - 1 ? streaming : null}
                chatRunning={running && i === turns.length - 1}
                isLast={i === turns.length - 1}
                onRegenerate={onRegenerate}
              />
            ),
          )}
          {needsPendingTurn && (
            <AssistantTurn messages={EMPTY} streaming={streaming} chatRunning isLast onRegenerate={onRegenerate} />
          )}
          {error && (
            <div className="flex items-start gap-3 rounded-xl border border-danger/40 bg-danger-soft px-4 py-3 text-[13px] text-danger">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <span className="selectable flex-1">{error}</span>
              <button type="button" aria-label="Dismiss" onClick={() => clearError(chatId)} className="shrink-0 opacity-70 hover:opacity-100">
                <X size={15} />
              </button>
            </div>
          )}
        </div>
      </div>
      {showJump && (
        <button
          type="button"
          aria-label="Scroll to latest"
          onClick={() => {
            stickRef.current = true;
            scrollToBottom(true);
          }}
          className="absolute bottom-3 left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-surface text-muted shadow-pop hover:text-fg"
        >
          <ArrowDown size={16} />
        </button>
      )}
    </div>
  );
}
