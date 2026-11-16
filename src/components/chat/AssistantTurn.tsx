import { RotateCcw } from "lucide-react";
import { memo, useMemo } from "react";
import { formatTime } from "../../lib/format";
import type { Message } from "../../lib/types";
import type { StreamingMessage } from "../../store/chat";
import { Flame } from "../ui/Flame";
import { GeneratedImage, generatedImagePaths } from "./GeneratedImage";
import { CopyButton, Markdown } from "./Markdown";
import { ThinkingBlock } from "./ThinkingBlock";
import { ReadFilesCard, ToolCallCard } from "./ToolCallCard";
import { groupCalls, indexResults, turnText } from "./turns";

export function Avatar() {
  return (
    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-accent">
      <Flame size={17} strokeWidth={2.2} />
    </div>
  );
}

function TypingIndicator() {
  return (
    <div className="flex h-7 items-center gap-1">
      {[0, 1, 2].map((i) => (
        <span key={i} className="typing-dot h-1.5 w-1.5 rounded-full bg-faint" style={{ animationDelay: `${i * 0.15}s` }} />
      ))}
    </div>
  );
}

const AssistantMessageView = memo(function AssistantMessageView({
  message,
  results,
  chatRunning,
}: {
  message: Message;
  results: Map<string, Message>;
  chatRunning: boolean;
}) {
  return (
    <div className="space-y-3">
      {message.thinking && <ThinkingBlock text={message.thinking} durationMs={message.thinkingMs} />}
      {message.content && <Markdown text={message.content} />}
      {groupCalls(message.toolCalls).map((group) =>
        group.kind === "reads" ? (
          <ReadFilesCard key={group.calls[0].id} calls={group.calls} results={results} chatRunning={chatRunning} />
        ) : (
          <ToolCallCard key={group.call.id} call={group.call} result={results.get(group.call.id)} chatRunning={chatRunning} />
        ),
      )}
      {generatedImagePaths(message.toolCalls, results).map((path) => (
        <GeneratedImage key={path} path={path} />
      ))}
    </div>
  );
});

function StreamingView({ streaming }: { streaming: StreamingMessage }) {
  const thinkingLive = !!streaming.thinking && streaming.thinkingEndedAt === null;
  const thinkingMs = (streaming.thinkingEndedAt ?? Date.now()) - streaming.startedAt;
  if (!streaming.thinking && !streaming.content) return <TypingIndicator />;
  return (
    <div className="space-y-3">
      {streaming.thinking && <ThinkingBlock text={streaming.thinking} durationMs={thinkingMs} live={thinkingLive} />}
      {streaming.content && <Markdown text={streaming.content} />}
    </div>
  );
}

interface AssistantTurnProps {
  messages: Message[];
  streaming: StreamingMessage | null;
  chatRunning: boolean;
  isLast: boolean;
  onRegenerate: () => void;
}

export const AssistantTurn = memo(function AssistantTurn({ messages, streaming, chatRunning, isLast, onRegenerate }: AssistantTurnProps) {
  const results = useMemo(() => indexResults(messages), [messages]);
  const replies = messages.filter((m) => m.role === "assistant");
  const text = turnText(messages);
  const startedAt = messages[0]?.createdAt ?? streaming?.startedAt ?? Date.now();
  const busy = isLast && chatRunning;
  // Tool cards show their own progress; dots only mean "waiting for the model".
  const toolsPending = replies.some((m) => m.toolCalls.some((c) => !results.has(c.id)));

  return (
    <div className="group/turn flex gap-3.5 animate-fade-in">
      <Avatar />
      <div className="min-w-0 flex-1 space-y-3 pt-1">
        {replies.map((m) => (
          <AssistantMessageView key={m.id} message={m} results={results} chatRunning={chatRunning} />
        ))}
        {streaming && <StreamingView streaming={streaming} />}
        {busy && !streaming && replies.length > 0 && !toolsPending && <TypingIndicator />}
        {!busy && (
          <div className="flex h-6 items-center gap-1 opacity-0 transition-opacity group-hover/turn:opacity-100">
            {text && <CopyButton text={text} label="Copy response" />}
            {isLast && (
              <button
                type="button"
                title="Regenerate"
                aria-label="Regenerate"
                onClick={onRegenerate}
                className="inline-flex h-6 items-center rounded-md px-1.5 text-faint hover:bg-surface-2 hover:text-fg"
              >
                <RotateCcw size={13} />
              </button>
            )}
            <span className="ml-1 text-[11.5px] text-faint">{formatTime(startedAt)}</span>
          </div>
        )}
      </div>
    </div>
  );
});
