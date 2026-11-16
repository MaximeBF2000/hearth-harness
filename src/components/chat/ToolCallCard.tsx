import { cn } from "../../lib/cn";
import { Ban, CheckCircle2, ChevronDown, Loader2, ShieldCheck, ShieldQuestion, XCircle } from "lucide-react";
import { memo, useState } from "react";
import { formatBytes, formatDuration, pluralize } from "../../lib/format";
import type { Message, PendingApproval, ToolCall } from "../../lib/types";
import { useChats } from "../../store/chat";
import { Button } from "../ui/Button";
import { ToolCallPreview, ToolResultBody } from "./ToolResultBody";
import { toolInfo } from "./toolInfo";

const CARD = "overflow-hidden rounded-xl border border-border bg-surface";

function StatusBadge({ result, running, awaiting }: { result?: Message; running: boolean; awaiting: boolean }) {
  if (awaiting) {
    return <span className="inline-flex h-6 items-center rounded-md bg-accent-soft px-2 text-[11.5px] font-medium text-accent-text">Needs approval</span>;
  }
  if (running) return <Loader2 size={15} className="animate-spin text-accent-text" />;
  if (!result) return <span className="text-[11.5px] text-faint">Not run</span>;
  const status = result.toolMeta?.status ?? "ok";
  const styles = {
    ok: { cls: "bg-success-soft text-success", icon: CheckCircle2, label: "Passed" },
    failed: { cls: "bg-danger-soft text-danger", icon: XCircle, label: `Exit ${result.toolMeta?.exitCode ?? ""}` },
    error: { cls: "bg-danger-soft text-danger", icon: XCircle, label: "Error" },
    denied: { cls: "bg-surface-2 text-muted", icon: Ban, label: "Denied" },
  }[status];
  const label = status === "ok" && result.toolName !== "bash" ? "Done" : styles.label;
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium", styles.cls)}>
      <styles.icon size={13} /> {label}
    </span>
  );
}

function ApprovalPrompt({ approval }: { approval: PendingApproval }) {
  const respond = useChats((s) => s.respond);
  return (
    <div className="border-t border-thinking-border bg-thinking-bg px-3.5 py-3">
      <div className="flex items-center gap-2 text-[13px] font-medium">
        <ShieldQuestion size={16} className="text-accent-text" />
        Allow Hearth to run this?
      </div>
      {approval.reviewReason && <p className="mt-1 text-[12px] text-faint">{approval.reviewReason}</p>}
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Button size="sm" variant="primary" onClick={() => respond(approval.requestId, "allow")}>
          Allow
        </Button>
        <Button size="sm" onClick={() => respond(approval.requestId, "deny")}>
          Deny
        </Button>
        <Button size="sm" variant="ghost" onClick={() => respond(approval.requestId, "allow_all")}>
          Allow all for this chat
        </Button>
      </div>
    </div>
  );
}

interface ToolCallCardProps {
  call: ToolCall;
  result?: Message;
  chatRunning: boolean;
}

export const ToolCallCard = memo(function ToolCallCard({ call, result, chatRunning }: ToolCallCardProps) {
  const info = toolInfo(call);
  const active = useChats((s) => !!s.activeTools[call.id]);
  const approval = useChats((s) => Object.values(s.approvals).find((a) => a.toolCall.id === call.id));
  const isError = result?.toolMeta?.status === "error" || result?.toolMeta?.status === "failed";
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? (info.expanded || isError);
  const running = !result && chatRunning && active && !approval;
  const review = result?.toolMeta?.review;
  const Icon = info.icon;

  return (
    <div className={cn(CARD, approval && "border-thinking-border")}>
      <button
        type="button"
        onClick={() => setOpen(!expanded)}
        className="flex h-10 w-full items-center gap-2.5 px-3.5 text-left hover:bg-surface-2/60"
      >
        <Icon size={16} className="shrink-0 text-muted" />
        <span className="shrink-0 text-[13.5px] font-semibold">{info.label}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-faint">{info.summary(call.arguments)}</span>
        {review && (
          <span title={`Auto-review: ${review.reason}`} className="shrink-0 text-faint">
            <ShieldCheck size={14} className={review.approved ? "text-success" : "text-danger"} />
          </span>
        )}
        <StatusBadge result={result} running={running} awaiting={!!approval} />
        {result?.toolMeta?.durationMs != null && (
          <span className="shrink-0 text-[11.5px] text-faint">{formatDuration(result.toolMeta.durationMs)}</span>
        )}
        <ChevronDown size={15} className={cn("shrink-0 text-faint transition-transform", expanded && "rotate-180")} />
      </button>
      {expanded && result && (
        <div className="border-t border-border">
          <ToolResultBody call={call} result={result} />
        </div>
      )}
      {(expanded || approval) && !result && (
        <div className="border-t border-border">
          <ToolCallPreview call={call} />
        </div>
      )}
      {approval && <ApprovalPrompt approval={approval} />}
    </div>
  );
});

/** Consecutive read_file calls collapse into one compact card. */
export function ReadFilesCard({ calls, results, chatRunning }: { calls: ToolCall[]; results: Map<string, Message>; chatRunning: boolean }) {
  const [open, setOpen] = useState(true);
  const pending = calls.some((c) => !results.has(c.id)) && chatRunning;
  return (
    <div className={CARD}>
      <button type="button" onClick={() => setOpen(!open)} className="flex h-10 w-full items-center gap-2.5 px-3.5 hover:bg-surface-2/60">
        <FileTextIcon />
        <span className="text-[13.5px] font-semibold">Read files</span>
        <span className="flex-1" />
        {pending && <Loader2 size={15} className="animate-spin text-accent-text" />}
        <span className="text-[12px] text-faint">{pluralize(calls.length, "file")}</span>
        <ChevronDown size={15} className={cn("text-faint transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="divide-y divide-border border-t border-border">
          {calls.map((call) => (
            <ReadFileRow key={call.id} call={call} result={results.get(call.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

/** One file of a ReadFilesCard; click to see the content the model received. */
function ReadFileRow({ call, result }: { call: ToolCall; result?: Message }) {
  const [open, setOpen] = useState(false);
  const meta = result?.toolMeta;
  const failed = meta && meta.status !== "ok";
  return (
    <div>
      <button
        type="button"
        disabled={!result}
        onClick={() => setOpen(!open)}
        className="flex h-9 w-full items-center gap-2.5 px-3.5 text-left text-[13px] hover:bg-surface-2/60"
      >
        <span className="font-mono text-[12px] text-faint">{"</>"}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{String(call.arguments.path ?? "")}</span>
        {failed ? (
          <span className="truncate text-[12px] text-danger">{meta.error}</span>
        ) : meta ? (
          <span className="shrink-0 text-[12px] text-faint">
            {formatBytes(Number(meta.bytes ?? 0))} · {pluralize(Number(meta.lines ?? 0), "line")}
          </span>
        ) : null}
        {result && <ChevronDown size={14} className={cn("shrink-0 text-faint transition-transform", open && "rotate-180")} />}
      </button>
      {open && result && (
        <pre className="selectable max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-border bg-code-bg p-3 font-mono text-[12px] leading-relaxed text-fg/90">
          {result.content}
        </pre>
      )}
    </div>
  );
}

function FileTextIcon() {
  const Icon = toolInfo({ id: "", name: "read_file", arguments: {} }).icon;
  return <Icon size={16} className="text-muted" />;
}
