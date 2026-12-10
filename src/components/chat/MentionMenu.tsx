import { EyeOff, FileText, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import { fuzzyFilter, type FuzzyMatch } from "../../lib/fuzzy";
import type { Skill } from "../../lib/types";

const MAX_RESULTS = 50;
/** File lists are reused for a while, then refreshed in the background. */
const FILES_TTL_MS = 30_000;

export type MentionKind = "skill" | "file";

/** The `$…` or `@…` word being typed at the caret. */
export interface ActiveMention {
  kind: MentionKind;
  query: string;
  /** Index of the trigger character in the text. */
  start: number;
  /** Index right after the typed word. */
  end: number;
}

const TRIGGERS: Record<string, MentionKind> = { $: "skill", "@": "file" };

/** Finds the mention being typed at `caret`, if any (the trigger must start a word). */
export function mentionAt(text: string, caret: number, enabled: Record<MentionKind, boolean>): ActiveMention | null {
  let start = caret;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  const kind = TRIGGERS[text[start]];
  if (!kind || !enabled[kind]) return null;
  const query = text.slice(start + 1, caret);
  if (/[$@]/.test(query)) return null;
  let end = caret;
  while (end < text.length && !/\s/.test(text[end])) end++;
  return { kind, query, start, end };
}

const fileCache = new Map<string, { at: number; files: string[] }>();

function useProjectFiles(projectId: string | null, active: boolean): string[] | null {
  const key = projectId ?? "";
  const [files, setFiles] = useState<string[] | null>(() => fileCache.get(key)?.files ?? null);
  useEffect(() => {
    if (!active) return;
    const cached = fileCache.get(key);
    if (cached) setFiles(cached.files);
    if (cached && Date.now() - cached.at < FILES_TTL_MS) return;
    let cancelled = false;
    api
      .listProjectFiles(projectId)
      .then((list) => {
        fileCache.set(key, { at: Date.now(), files: list });
        if (!cancelled) setFiles(list);
      })
      .catch(() => !cancelled && setFiles([]));
    return () => {
      cancelled = true;
    };
  }, [key, projectId, active]);
  return files;
}

export function useSkills(projectId: string | null, enabled: boolean): Skill[] {
  const [skills, setSkills] = useState<Skill[]>([]);
  useEffect(() => {
    if (!enabled) return setSkills([]);
    let cancelled = false;
    api
      .listSkills(projectId)
      .then((list) => !cancelled && setSkills(list))
      .catch(() => !cancelled && setSkills([]));
    return () => {
      cancelled = true;
    };
  }, [projectId, enabled]);
  return skills;
}

export interface MentionOption {
  key: string;
  /** Inserted after the trigger. */
  value: string;
  label: string;
  detail?: string;
  hidden?: boolean;
  match: FuzzyMatch;
}

/** Options for the active mention, best first. `null` while files load. */
export function useMentionOptions(mention: ActiveMention | null, skills: Skill[], projectId: string | null): MentionOption[] | null {
  const files = useProjectFiles(projectId, mention?.kind === "file");
  return useMemo(() => {
    if (!mention) return [];
    if (mention.kind === "skill") {
      return fuzzyFilter(mention.query, skills, (s) => s.name, MAX_RESULTS).map(({ item, match }) => ({
        key: item.location,
        value: item.name,
        label: item.name,
        detail: item.description,
        hidden: !item.discoverable,
        match,
      }));
    }
    if (!files) return null;
    return fuzzyFilter(mention.query, files, (f) => f, MAX_RESULTS).map(({ item, match }) => ({
      key: item,
      value: item.includes(" ") ? `"${item}"` : item,
      label: item,
      match,
    }));
  }, [mention, skills, files]);
}

function Highlighted({ text, positions }: { text: string; positions: number[] }) {
  const set = new Set(positions);
  return (
    <>
      {[...text].map((ch, i) => (
        <span key={i} className={set.has(i) ? "font-semibold text-accent-text" : undefined}>
          {ch}
        </span>
      ))}
    </>
  );
}

interface MentionMenuProps {
  kind: MentionKind;
  options: MentionOption[] | null;
  selected: number;
  onHover: (index: number) => void;
  onPick: (option: MentionOption) => void;
}

export function MentionMenu({ kind, options, selected, onHover, onPick }: MentionMenuProps) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const empty =
    options === null ? "Loading files…"
    : options.length > 0 ? null
    : kind === "skill" ? "No matching skills. Skills live in .agents/skills/<name>/SKILL.md."
    : "No matching files.";

  return (
    <div
      role="listbox"
      data-editor-keep-focus
      className="absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-xl border border-border bg-surface shadow-pop animate-fade-in"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] uppercase tracking-wide text-faint">
        <span>{kind === "skill" ? "Skills" : "Project files"}</span>
        <span className="normal-case tracking-normal">↑↓ to move · ↵ or Tab to insert · Esc to close</span>
      </div>
      <div ref={listRef} className="max-h-64 overflow-y-auto p-1">
        {empty && <p className="px-2.5 py-3 text-[12.5px] text-faint">{empty}</p>}
        {options?.map((option, i) => {
          const nameStart = kind === "file" ? option.label.lastIndexOf("/") + 1 : 0;
          return (
            <button
              key={option.key}
              type="button"
              role="option"
              aria-selected={i === selected}
              data-index={i}
              onMouseEnter={() => onHover(i)}
              onClick={() => onPick(option)}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px]",
                i === selected ? "bg-surface-2" : "hover:bg-surface-2",
              )}
            >
              {kind === "skill" ? (
                <Sparkles size={14} className="shrink-0 text-accent-text" />
              ) : (
                <FileText size={14} className="shrink-0 text-muted" />
              )}
              <span className="min-w-0 flex-1">
                {kind === "skill" ? (
                  <span className="flex min-w-0 items-baseline gap-2 font-mono text-[12.5px]">
                    <span className="shrink-0">
                      <Highlighted text={option.label} positions={option.match.positions} />
                    </span>
                    {option.hidden && (
                      <span className="flex shrink-0 items-center gap-1 self-center font-sans text-[11px] text-faint" title="Not listed to the model; only used when mentioned">
                        <EyeOff size={11} /> mention only
                      </span>
                    )}
                    {option.detail && <span className="truncate font-sans text-[12px] text-faint">{option.detail}</span>}
                  </span>
                ) : (
                  <span className="flex min-w-0 items-baseline gap-2 font-mono text-[12.5px]">
                    <span className="shrink-0">
                      <Highlighted
                        text={option.label.slice(nameStart)}
                        positions={option.match.positions.filter((p) => p >= nameStart).map((p) => p - nameStart)}
                      />
                    </span>
                    <span className="truncate text-faint">
                      <Highlighted text={option.label.slice(0, nameStart)} positions={option.match.positions.filter((p) => p < nameStart)} />
                    </span>
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
