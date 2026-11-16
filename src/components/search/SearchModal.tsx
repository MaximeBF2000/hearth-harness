import { Loader2, Search, SearchX } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Chat } from "../../lib/types";
import { useApp } from "../../store/app";
import { SearchResult } from "./SearchResult";
import { useChatSearch } from "./useChatSearch";

const RECENT_CHATS_SHOWN = 8;

interface ResultItem {
  chat: Chat;
  titleRanges: [number, number][];
  snippet: string | null;
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-border bg-surface-2 px-1 font-sans text-[11px] text-muted">
      {children}
    </kbd>
  );
}

/** Spotlight-style chat search, opened with ⌘K or from the sidebar. */
export function SearchModal() {
  const open = useApp((s) => s.searchOpen);
  if (!open) return null;
  return <SearchPanel />;
}

function SearchPanel() {
  const chats = useApp((s) => s.chats);
  const projects = useApp((s) => s.projects);
  const { setSearchOpen, setView, toggleProject } = useApp.getState();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const { hits, loading } = useChatSearch(query);
  const searching = query.trim().length > 0;

  const items: ResultItem[] = useMemo(() => {
    if (!searching) {
      return chats.slice(0, RECENT_CHATS_SHOWN).map((chat) => ({ chat, titleRanges: [], snippet: null }));
    }
    const byId = new Map(chats.map((c) => [c.id, c]));
    return hits.flatMap((hit) => {
      const chat = byId.get(hit.chatId);
      return chat ? [{ chat, titleRanges: hit.titleRanges, snippet: hit.snippet }] : [];
    });
  }, [searching, chats, hits]);

  useEffect(() => setSelected(0), [items]);

  useEffect(() => {
    listRef.current?.querySelector("[data-selected]")?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const close = () => setSearchOpen(false);

  const openChat = (chat: Chat) => {
    close();
    setView({ kind: "chat", chatId: chat.id });
    if (chat.projectId) toggleProject(chat.projectId, true);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && items[selected]) {
      e.preventDefault();
      openChat(items[selected].chat);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  const projectOf = (chat: Chat) => projects.find((p) => p.id === chat.projectId);
  const showEmpty = searching && !loading && items.length === 0;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-center bg-black/45 px-4 pt-[14vh] backdrop-blur-[3px] animate-fade-in"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <div
        role="dialog"
        aria-modal
        aria-label="Search chats"
        className="flex h-fit max-h-[72vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-pop"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-3 border-b border-border px-4">
          {loading ? (
            <Loader2 size={19} className="shrink-0 animate-spin text-accent-text" />
          ) : (
            <Search size={19} className="shrink-0 text-muted" />
          )}
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats by title or conversation…"
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded
            aria-controls="search-results"
            className="h-14 min-w-0 flex-1 bg-transparent text-[16.5px] text-fg outline-none placeholder:text-faint"
          />
          <Kbd>esc</Kbd>
        </div>

        <div ref={listRef} id="search-results" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-2">
          {items.length > 0 && (
            <div className="px-3 pb-1 pt-1.5 text-[11.5px] font-medium text-faint">
              {searching ? `${items.length} ${items.length === 1 ? "result" : "results"}` : "Recent chats"}
            </div>
          )}
          {items.map((item, i) => (
            <SearchResult
              key={item.chat.id}
              chat={item.chat}
              project={projectOf(item.chat)}
              titleRanges={item.titleRanges}
              snippet={item.snippet}
              selected={i === selected}
              onSelect={() => openChat(item.chat)}
              onHover={() => i !== selected && setSelected(i)}
            />
          ))}
          {showEmpty && (
            <div className="flex flex-col items-center px-6 py-10 text-center">
              <SearchX size={26} className="text-faint" />
              <p className="mt-3 text-[14px] font-medium">No chats match “{query.trim()}”</p>
              <p className="mt-1 text-[12.5px] text-muted">Try fewer words or a different spelling.</p>
            </div>
          )}
          {!searching && items.length === 0 && (
            <p className="px-6 py-10 text-center text-[13px] text-muted">No chats yet. Start one and it will show up here.</p>
          )}
        </div>

        <div className="flex items-center gap-4 border-t border-border bg-surface-2/50 px-4 py-2 text-[11.5px] text-faint">
          <span className="flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd> Navigate</span>
          <span className="flex items-center gap-1.5"><Kbd>↵</Kbd> Open</span>
          <span className="ml-auto flex items-center gap-1.5"><Kbd>⌘</Kbd><Kbd>K</Kbd> Toggle search</span>
        </div>
      </div>
    </div>
  );
}
