import { cn } from "../../lib/cn";
import { GitBranch, Loader2, MessageSquare, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { memo, useState } from "react";
import { confirmDanger } from "../../lib/chatActions";
import type { Chat } from "../../lib/types";
import { useApp } from "../../store/app";
import { useChats } from "../../store/chat";
import { MenuDivider, MenuItem, Popover } from "../ui/Popover";

interface ChatItemProps {
  chat: Chat;
  active: boolean;
  depth: number;
}

export const ChatItem = memo(function ChatItem({ chat, active, depth }: ChatItemProps) {
  const [renaming, setRenaming] = useState(false);
  const running = useChats((s) => !!s.running[chat.id]);
  const needsApproval = useChats((s) => Object.values(s.approvals).some((a) => a.chatId === chat.id));
  const { setView, updateChat, deleteChat } = useApp.getState();
  const isSubagent = !!chat.parentChatId;

  const commitRename = (value: string) => {
    setRenaming(false);
    const title = value.trim();
    if (title && title !== chat.title) void updateChat(chat.id, { title });
  };

  return (
    <div
      className={cn(
        "group relative flex h-8 items-center gap-2 rounded-lg pr-1 text-[13.5px] transition-colors",
        active ? "bg-accent-soft text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
      )}
      style={{ paddingLeft: 12 + depth * 14 }}
      onClick={() => !renaming && setView({ kind: "chat", chatId: chat.id })}
      onDoubleClick={() => setRenaming(true)}
    >
      {active && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent" />}
      {running ? (
        <Loader2 size={15} className="shrink-0 animate-spin text-accent-text" />
      ) : isSubagent ? (
        <GitBranch size={14} className="shrink-0" />
      ) : (
        <MessageSquare size={15} className="shrink-0" />
      )}
      {renaming ? (
        <input
          autoFocus
          defaultValue={chat.title}
          className="h-6 min-w-0 flex-1 rounded border border-accent/60 bg-bg px-1.5 text-[13px] text-fg outline-none"
          onClick={(e) => e.stopPropagation()}
          onBlur={(e) => commitRename(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename(e.currentTarget.value);
            if (e.key === "Escape") setRenaming(false);
          }}
        />
      ) : (
        <span className="min-w-0 flex-1 truncate">{chat.title}</span>
      )}
      {needsApproval && <span className="h-2 w-2 shrink-0 rounded-full bg-accent" title="Waiting for your approval" />}
      <div className={cn("shrink-0", active ? "opacity-100" : "opacity-0 group-hover:opacity-100")} onClick={(e) => e.stopPropagation()}>
        <Popover
          align="end"
          className="min-w-44"
          trigger={({ toggle }) => (
            <button
              type="button"
              onClick={toggle}
              aria-label="Chat actions"
              className="flex h-6 w-6 items-center justify-center rounded-md text-faint hover:bg-border hover:text-fg"
            >
              <MoreHorizontal size={15} />
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuItem icon={<Pencil size={14} />} onSelect={() => { close(); setRenaming(true); }}>
                Rename
              </MenuItem>
              <MenuDivider />
              <MenuItem icon={<Trash2 size={14} />} danger onSelect={async () => { close(); if (await confirmDanger(`Delete "${chat.title}"? This cannot be undone.`)) void deleteChat(chat.id); }}>
                Delete chat
              </MenuItem>
            </>
          )}
        </Popover>
      </div>
    </div>
  );
});
