import { CornerDownRight, Image as ImageIcon, ListEnd, Loader2, MoreHorizontal, Pause, Pencil, Trash2 } from "lucide-react";
import { useChats, type QueuedMessage } from "../../store/chat";
import type { Message } from "../../lib/types";
import { MenuItem, Popover } from "../ui/Popover";

const EMPTY_QUEUE: QueuedMessage[] = [];
const EMPTY_STEERING: Message[] = [];

/** One line of a message: its first non-empty line, or a note for image-only messages. */
function preview(content: string, images: string[]): string {
  const line = content.split("\n").find((l) => l.trim()) ?? "";
  if (line) return line;
  return images.length > 0 ? `${images.length} image${images.length > 1 ? "s" : ""}` : "(empty)";
}

function Row({ text, images, children }: { text: string; images: number; children: React.ReactNode }) {
  return (
    <div className="group flex h-9 items-center gap-2.5 rounded-lg px-2.5 hover:bg-surface-2/70">
      <ListEnd size={15} className="shrink-0 text-faint" />
      <span className="min-w-0 flex-1 truncate text-[13.5px] text-fg" title={text}>
        {text}
      </span>
      {images > 0 && (
        <span className="flex shrink-0 items-center gap-1 text-[11.5px] text-faint">
          <ImageIcon size={12} />
          {images}
        </span>
      )}
      {children}
    </div>
  );
}

const ROW_BUTTON =
  "flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12.5px] text-muted transition-colors hover:bg-surface-2 hover:text-fg";

interface QueuePanelProps {
  chatId: string;
  /** Puts a queued message back in the composer to edit it. */
  onEdit: (content: string) => void;
}

/**
 * Messages sent while the agent works, shown above the composer: steering
 * messages waiting for the next step, then follow-ups queued for after the run.
 */
export function QueuePanel({ chatId, onEdit }: QueuePanelProps) {
  const queued = useChats((s) => s.queued[chatId] ?? EMPTY_QUEUE);
  const steering = useChats((s) => s.steering[chatId] ?? EMPTY_STEERING);
  const onHold = useChats((s) => !!s.onHold[chatId]);
  const running = useChats((s) => !!s.running[chatId]);
  if (queued.length === 0 && steering.length === 0) return null;
  const { sendQueuedNow, removeQueued } = useChats.getState();

  return (
    <div className="mx-3 rounded-t-xl border border-b-0 border-border bg-surface/80 px-1.5 py-1.5 backdrop-blur" aria-label="Pending messages">
      {steering.map((m) => (
        <Row key={m.id} text={preview(m.content, m.images)} images={m.images.length}>
          <span className="flex shrink-0 items-center gap-1.5 rounded-md bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-accent-text">
            <Loader2 size={12} className="animate-spin" />
            Steering
          </span>
        </Row>
      ))}
      {queued.map((q) => (
        <Row key={q.id} text={preview(q.content, q.images)} images={q.images.length}>
          {onHold && (
            <span
              className="flex shrink-0 items-center gap-1 rounded-md bg-amber-500/12 px-2 py-0.5 text-[12px] font-medium text-amber-600 dark:text-amber-400"
              title="Not sent automatically because the last run was stopped or failed. It resumes after the next run."
            >
              <Pause size={11} fill="currentColor" />
              On hold
            </span>
          )}
          <button
            type="button"
            className={ROW_BUTTON}
            onClick={() => void sendQueuedNow(chatId, q.id)}
            title={running ? "Interrupt the agent with this message now" : "Send this message now"}
          >
            <CornerDownRight size={14} />
            {running ? "Steer" : "Send"}
          </button>
          <button type="button" className={ROW_BUTTON} onClick={() => removeQueued(chatId, q.id)} aria-label="Remove from queue" title="Remove">
            <Trash2 size={14} />
          </button>
          <Popover
            placement="top"
            align="end"
            className="min-w-40"
            trigger={({ toggle }) => (
              <button type="button" className={ROW_BUTTON} onClick={toggle} aria-label="More actions">
                <MoreHorizontal size={15} />
              </button>
            )}
          >
            {(close) => (
              <MenuItem
                icon={<Pencil size={14} />}
                onSelect={() => {
                  close();
                  removeQueued(chatId, q.id);
                  onEdit(q.content);
                }}
              >
                Edit
              </MenuItem>
            )}
          </Popover>
        </Row>
      ))}
    </div>
  );
}
