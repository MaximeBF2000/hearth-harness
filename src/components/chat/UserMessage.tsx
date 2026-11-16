import { Pencil, User } from "lucide-react";
import { memo, useState } from "react";
import { formatTime } from "../../lib/format";
import type { Message } from "../../lib/types";
import { Button } from "../ui/Button";
import { CopyButton } from "./Markdown";

interface UserMessageProps {
  message: Message;
  canEdit: boolean;
  onEdit: (content: string) => void;
}

export const UserMessage = memo(function UserMessage({ message, canEdit, onEdit }: UserMessageProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);

  const submit = () => {
    setEditing(false);
    if (draft.trim() && draft !== message.content) onEdit(draft);
  };

  return (
    <div className="group/user flex flex-col items-end animate-fade-in">
      <div className="flex max-w-[85%] items-start gap-3">
        <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted">
          <User size={16} />
        </div>
        {editing ? (
          <div className="w-[560px] max-w-full rounded-2xl border border-accent/60 bg-surface p-2">
            <textarea
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
                if (e.key === "Escape") setEditing(false);
              }}
              rows={Math.min(10, draft.split("\n").length + 1)}
              className="w-full resize-none bg-transparent px-2 py-1 text-[14.5px] outline-none"
            />
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setEditing(false)}>Cancel</Button>
              <Button size="sm" variant="primary" onClick={submit}>Send</Button>
            </div>
          </div>
        ) : (
          <div className="selectable min-w-0 rounded-2xl bg-user-bubble px-4 py-2.5 text-[14.5px] leading-relaxed">
            {message.images.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {message.images.map((img, i) => (
                  <img key={i} src={`data:image/*;base64,${img}`} alt="" className="h-28 rounded-lg object-cover" />
                ))}
              </div>
            )}
            <div className="whitespace-pre-wrap break-words">{message.content}</div>
          </div>
        )}
      </div>
      {!editing && (
        <div className="mt-1 flex h-6 items-center gap-1 opacity-0 transition-opacity group-hover/user:opacity-100">
          <span className="mr-1 text-[11.5px] text-faint">{formatTime(message.createdAt)}</span>
          <CopyButton text={message.content} label="Copy message" />
          {canEdit && (
            <button
              type="button"
              title="Edit and resend"
              aria-label="Edit and resend"
              onClick={() => {
                setDraft(message.content);
                setEditing(true);
              }}
              className="inline-flex h-6 items-center rounded-md px-1.5 text-faint hover:bg-surface-2 hover:text-fg"
            >
              <Pencil size={13} />
            </button>
          )}
        </div>
      )}
    </div>
  );
});
