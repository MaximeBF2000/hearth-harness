import { FileJson, FileText, Folder, MessageSquare, MoreHorizontal, Pencil } from "lucide-react";
import { exportChat } from "../../lib/chatActions";
import type { Chat, Project } from "../../lib/types";
import { useApp } from "../../store/app";
import { Button } from "../ui/Button";
import { MenuItem, Popover } from "../ui/Popover";

interface ChatHeaderProps {
  chat: Chat | undefined;
  project: Project | undefined;
  hasCustomPrompt: boolean;
  onEditPrompt: () => void;
}

export function ChatHeader({ chat, project, hasCustomPrompt, onEditPrompt }: ChatHeaderProps) {
  const parent = useApp((s) => (chat?.parentChatId ? s.chats.find((c) => c.id === chat.parentChatId) : undefined));
  const setView = useApp((s) => s.setView);
  const title = chat?.title ?? "New chat";

  return (
    <header data-tauri-drag-region className="flex h-[76px] shrink-0 items-center justify-between gap-4 border-b border-border px-7">
      <div data-tauri-drag-region className="min-w-0">
        <h1 data-tauri-drag-region className="truncate text-[20px] font-bold tracking-tight">{title}</h1>
        <div className="mt-0.5 flex items-center gap-2 text-[13px] text-muted">
          {project ? <Folder size={14} /> : <MessageSquare size={14} />}
          <span className="truncate">{project?.name ?? "No project"}</span>
          {parent && (
            <>
              <span className="text-faint">/</span>
              <button type="button" onClick={() => setView({ kind: "chat", chatId: parent.id })} className="truncate hover:text-fg hover:underline">
                {parent.title}
              </button>
            </>
          )}
          <span className="text-faint">/</span>
          <span className="truncate">{title}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button onClick={onEditPrompt} className={hasCustomPrompt ? "border-accent/50 text-accent-text" : ""}>
          <Pencil size={15} /> System prompt
        </Button>
        {chat && (
          <Popover
            align="end"
            className="min-w-48"
            trigger={({ toggle }) => (
              <Button onClick={toggle} aria-label="Chat options" title="Chat options" className="w-9 px-0">
                <MoreHorizontal size={16} />
              </Button>
            )}
          >
            {(close) => (
              <>
                <MenuItem icon={<FileText size={14} />} onSelect={() => { close(); void exportChat(chat, "markdown"); }}>
                  Export as Markdown
                </MenuItem>
                <MenuItem icon={<FileJson size={14} />} onSelect={() => { close(); void exportChat(chat, "json"); }}>
                  Export as JSON
                </MenuItem>
              </>
            )}
          </Popover>
        )}
      </div>
    </header>
  );
}
