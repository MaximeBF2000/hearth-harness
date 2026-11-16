import { cn } from "../../lib/cn";
import { ChevronRight, EyeOff, Folder, FolderOpen, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { confirmDanger } from "../../lib/chatActions";
import type { Chat, Project } from "../../lib/types";
import { useApp } from "../../store/app";
import { MenuDivider, MenuItem, Popover } from "../ui/Popover";
import { ChatItem } from "./ChatItem";

/** Renders chats with their subagent threads nested underneath. */
export function ChatList({ chats, activeChatId, depth }: { chats: Chat[]; activeChatId: string | null; depth: number }) {
  const { roots, children } = useMemo(() => {
    const ids = new Set(chats.map((c) => c.id));
    const children = new Map<string, Chat[]>();
    const roots: Chat[] = [];
    for (const chat of chats) {
      if (chat.parentChatId && ids.has(chat.parentChatId)) {
        children.set(chat.parentChatId, [...(children.get(chat.parentChatId) ?? []), chat]);
      } else {
        roots.push(chat);
      }
    }
    return { roots, children };
  }, [chats]);

  const renderChat = (chat: Chat, level: number): React.ReactNode => (
    <div key={chat.id}>
      <ChatItem chat={chat} active={chat.id === activeChatId} depth={level} />
      {children.get(chat.id)?.map((child) => renderChat(child, level + 1))}
    </div>
  );
  return <div className="space-y-0.5">{roots.map((chat) => renderChat(chat, depth))}</div>;
}

interface ProjectItemProps {
  project: Project;
  chats: Chat[];
  activeChatId: string | null;
  isCurrent: boolean;
}

export function ProjectItem({ project, chats, activeChatId, isCurrent }: ProjectItemProps) {
  const expanded = useApp((s) => !!s.expanded[project.id]);
  const { toggleProject, newChat, openProjectModal, deleteProject, setProjectHidden } = useApp.getState();

  const onDelete = async () => {
    const ok = await confirmDanger(
      `Delete project "${project.name}" and its ${chats.length} chat(s)? Files in the folder are not touched.`,
    );
    if (ok) await deleteProject(project.id);
  };

  return (
    <div>
      <div
        className={cn(
          "group flex h-9 items-center gap-1.5 rounded-lg pl-1.5 pr-1 text-[14px] transition-colors",
          isCurrent ? "bg-surface-2 text-fg" : "text-fg/90 hover:bg-surface-2",
        )}
        onClick={() => toggleProject(project.id)}
        title={project.rootPath}
      >
        <ChevronRight size={15} className={cn("shrink-0 text-faint transition-transform", expanded && "rotate-90")} />
        {expanded ? <FolderOpen size={16} className="shrink-0 text-muted" /> : <Folder size={16} className="shrink-0 text-muted" />}
        <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
        <div className="flex shrink-0 items-center opacity-0 group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            title="New chat in project"
            aria-label="New chat in project"
            onClick={() => newChat(project.id)}
            className="flex h-6 w-6 items-center justify-center rounded-md text-faint hover:bg-border hover:text-fg"
          >
            <Plus size={15} />
          </button>
          <Popover
            align="end"
            className="min-w-44"
            trigger={({ toggle }) => (
              <button
                type="button"
                onClick={toggle}
                aria-label="Project actions"
                className="flex h-6 w-6 items-center justify-center rounded-md text-faint hover:bg-border hover:text-fg"
              >
                <MoreHorizontal size={15} />
              </button>
            )}
          >
            {(close) => (
              <>
                <MenuItem icon={<Pencil size={14} />} onSelect={() => { close(); openProjectModal(project); }}>
                  Edit project
                </MenuItem>
                <MenuItem icon={<EyeOff size={14} />} onSelect={() => { close(); void setProjectHidden(project.id, true); }}>
                  Hide project
                </MenuItem>
                <MenuDivider />
                <MenuItem icon={<Trash2 size={14} />} danger onSelect={() => { close(); void onDelete(); }}>
                  Delete project
                </MenuItem>
              </>
            )}
          </Popover>
        </div>
      </div>
      {expanded && (
        <div className="mb-1 mt-0.5 pl-4">
          {chats.length === 0 ? (
            <button
              type="button"
              onClick={() => newChat(project.id)}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-3 text-[13px] text-faint hover:bg-surface-2 hover:text-fg"
            >
              <Plus size={14} /> Start a chat
            </button>
          ) : (
            <ChatList chats={chats} activeChatId={activeChatId} depth={0} />
          )}
        </div>
      )}
    </div>
  );
}
