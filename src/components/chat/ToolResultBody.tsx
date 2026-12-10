import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { ArrowUpRight } from "lucide-react";
import type { Message, ToolCall, ToolMeta } from "../../lib/types";
import { useApp } from "../../store/app";
import { Markdown } from "./Markdown";

const PRE_CLASS =
  "selectable max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-fg/90";
const MAX_SUBAGENT_PREVIEW_CHARS = 1200;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function BashBody({ call, meta }: { call: ToolCall; meta: ToolMeta | null }) {
  const output = str(meta?.output);
  return (
    <div className="space-y-2.5 p-3">
      <div className="selectable rounded-lg border border-border bg-code-bg px-3 py-2 font-mono text-[12.5px]">
        <span className="text-faint">$ </span>
        {str(call.arguments.command)}
      </div>
      {output.trim() && <pre className={`${PRE_CLASS} px-1`}>{output}</pre>}
    </div>
  );
}

function DiffBody({ meta }: { meta: ToolMeta }) {
  const lines = (text: string, sign: string, cls: string) =>
    text.split("\n").map((line, i) => (
      <div key={`${sign}${i}`} className={cls}>
        <span className="select-none pr-2 opacity-60">{sign}</span>
        {line}
      </div>
    ));
  return (
    <div className="selectable max-h-80 overflow-auto p-3 font-mono text-[12px] leading-relaxed">
      {lines(str(meta.oldString), "-", "bg-danger-soft/70 text-danger")}
      {lines(str(meta.newString), "+", "bg-success-soft/70 text-success")}
    </div>
  );
}

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function SearchBody({ meta }: { meta: ToolMeta }) {
  const results = (meta.results as SearchResult[] | undefined) ?? [];
  if (results.length === 0) return <div className="p-3 text-[12.5px] text-faint">No results.</div>;
  return (
    <div className="divide-y divide-border">
      {results.map((r) => (
        <button
          key={r.url}
          type="button"
          onClick={() => void openUrl(r.url)}
          className="block w-full px-3.5 py-2.5 text-left hover:bg-surface-2"
        >
          <div className="flex items-center gap-1 text-[13px] font-medium text-accent-text">
            <span className="truncate">{r.title}</span>
            <ArrowUpRight size={13} className="shrink-0" />
          </div>
          <div className="truncate text-[11.5px] text-faint">{r.url}</div>
          {r.snippet && <div className="mt-0.5 line-clamp-2 text-[12.5px] text-muted">{r.snippet}</div>}
        </button>
      ))}
    </div>
  );
}

function SubagentBody({ meta, result }: { meta: ToolMeta; result: Message }) {
  const setView = useApp((s) => s.setView);
  const chatId = str(meta.chatId);
  const exists = useApp((s) => s.chats.some((c) => c.id === chatId));
  const preview = result.content.slice(0, MAX_SUBAGENT_PREVIEW_CHARS);
  return (
    <div className="space-y-2 p-3">
      {meta.background ? (
        <p className="text-[12.5px] text-muted">Running in the background as its own thread.</p>
      ) : (
        <div className="text-[13px]">
          <Markdown text={preview + (result.content.length > preview.length ? "…" : "")} />
        </div>
      )}
      {exists && (
        <button
          type="button"
          onClick={() => setView({ kind: "chat", chatId })}
          className="inline-flex items-center gap-1 text-[12.5px] font-medium text-accent-text hover:underline"
        >
          Open thread <ArrowUpRight size={13} />
        </button>
      )}
    </div>
  );
}

/** The image itself is shown in the conversation; the card shows what went in and came out. */
function ImageBody({ call, meta }: { call: ToolCall; meta: ToolMeta }) {
  const references = (meta.references as string[] | undefined) ?? [];
  const row = (label: string, value: string) => (
    <div className="flex gap-3">
      <span className="w-20 shrink-0 text-faint">{label}</span>
      <span className="selectable min-w-0 break-words">{value}</span>
    </div>
  );
  return (
    <div className="space-y-1.5 p-3 text-[12.5px]">
      {row("Prompt", str(call.arguments.prompt))}
      {references.map((path) => row("Reference", path))}
      {row("Model", `${str(meta.model)} · ${String(meta.width)}×${String(meta.height)}`)}
      <div className="flex gap-3">
        <span className="w-20 shrink-0 text-faint">Output</span>
        <button type="button" onClick={() => void revealItemInDir(str(meta.path))} className="min-w-0 break-all text-left font-mono text-accent-text hover:underline">
          {str(meta.path)}
        </button>
      </div>
    </div>
  );
}

/** A browser screenshot, as the model saw it. */
function ScreenshotBody({ result, meta }: { result: Message; meta: ToolMeta | null }) {
  const image = result.images[0];
  return (
    <div className="space-y-2 p-3">
      {image && (
        <img
          src={`data:image/jpeg;base64,${image}`}
          alt={`Screenshot of ${str(meta?.title) || "the page"}`}
          className="max-h-80 w-auto rounded-lg border border-border"
        />
      )}
      {meta?.url != null && <div className="truncate text-[11.5px] text-faint">{str(meta.title)} · {str(meta.url)}</div>}
    </div>
  );
}

/** Tool-specific rendering of a finished tool call. */
export function ToolResultBody({ call, result }: { call: ToolCall; result: Message }) {
  const meta = result.toolMeta;
  if (meta && (meta.status === "error" || meta.status === "denied")) {
    return <div className="selectable p-3 text-[12.5px] text-danger">{meta.error ?? result.content}</div>;
  }
  switch (call.name) {
    case "bash":
      return <BashBody call={call} meta={meta} />;
    case "edit_file":
      return meta ? <DiffBody meta={meta} /> : null;
    case "write_file":
      return <pre className={`${PRE_CLASS} p-3`}>{str(meta?.preview)}</pre>;
    case "web_search":
      return meta ? <SearchBody meta={meta} /> : null;
    case "spawn_subagent":
      return meta ? <SubagentBody meta={meta} result={result} /> : null;
    case "generate_image":
      return meta ? <ImageBody call={call} meta={meta} /> : null;
    case "browser_screenshot":
      return <ScreenshotBody result={result} meta={meta} />;
    default:
      return <pre className={`${PRE_CLASS} p-3`}>{result.content}</pre>;
  }
}

/** What a call is about to do, shown before it runs (e.g. while awaiting approval). */
export function ToolCallPreview({ call }: { call: ToolCall }) {
  const args = call.arguments;
  switch (call.name) {
    case "bash":
      return <BashBody call={call} meta={null} />;
    case "edit_file":
      return <DiffBody meta={{ status: "ok", oldString: args.old_string, newString: args.new_string }} />;
    case "write_file":
      return <pre className={`${PRE_CLASS} p-3`}>{str(args.content)}</pre>;
    default:
      return <pre className={`${PRE_CLASS} p-3 text-muted`}>{JSON.stringify(args, null, 2)}</pre>;
  }
}
