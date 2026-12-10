import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { AlertTriangle, Check, Copy, EyeOff, Lock, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { cn } from "../../lib/cn";
import type { PermissionMode, PromptPreview, Skill } from "../../lib/types";
import { useApp } from "../../store/app";
import { Button } from "../ui/Button";
import { TextArea } from "../ui/fields";
import { Modal } from "../ui/Modal";

export type ChatSettingsTab = "user" | "app";

/** What the preview is computed from: an existing chat, or a new chat's draft options. */
export interface PromptSource {
  chatId: string | null;
  projectId: string | null;
  model: string;
  permissionMode: PermissionMode;
  disabledTools: string[];
}

interface ChatSettingsModalProps {
  open: boolean;
  source: PromptSource;
  value: string;
  onClose: () => void;
  onSave: (value: string) => void;
}

const TABS: { id: ChatSettingsTab; label: string }[] = [
  { id: "user", label: "System prompt" },
  { id: "app", label: "App system prompt" },
];

function SkillRow({ skill }: { skill: Skill }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-border bg-bg px-3 py-2">
      <Sparkles size={14} className="mt-0.5 shrink-0 text-accent-text" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[13px]">
          <span className="font-mono font-medium">${skill.name}</span>
          <span className="rounded bg-surface-2 px-1.5 text-[10.5px] uppercase tracking-wide text-faint">{skill.scope}</span>
          {!skill.discoverable && (
            <span className="flex items-center gap-1 text-[11px] text-faint" title="metadata.discoverable: false — only used when you mention it">
              <EyeOff size={11} /> mention only
            </span>
          )}
        </div>
        <p className="mt-0.5 line-clamp-2 text-[12px] text-muted">{skill.description}</p>
        {skill.warnings.map((w) => (
          <p key={w} className="mt-0.5 flex items-center gap-1 text-[11.5px] text-danger">
            <AlertTriangle size={11} /> {w}
          </p>
        ))}
      </div>
    </div>
  );
}

/** Chat settings (gear in the chat header): the user's prompt and a read-only view of the app's prompt. */
export function ChatSettingsModal({ open, source, value, onClose, onSave }: ChatSettingsModalProps) {
  const [tab, setTab] = useState<ChatSettingsTab>("user");
  const [draft, setDraft] = useState(value);
  const [preview, setPreview] = useState<PromptPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const settings = useApp((s) => s.settings);
  const project = useApp((s) => s.projects.find((p) => p.id === source.projectId));

  useEffect(() => {
    if (open) setDraft(value);
  }, [open, value]);

  const { chatId, projectId, model, permissionMode, disabledTools } = source;
  const disabledKey = disabledTools.join(",");
  useEffect(() => {
    if (!open) return;
    setError(null);
    api
      .previewPrompt({ chatId, projectId, model, permissionMode, disabledTools, systemPrompt: value })
      .then(setPreview)
      .catch((e) => setError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, chatId, projectId, model, permissionMode, disabledKey, value]);

  const save = () => {
    onSave(draft);
    onClose();
  };

  const copy = async () => {
    if (!preview) return;
    await writeText(preview.app).catch(() => navigator.clipboard?.writeText(preview.app));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const inherited = [
    settings?.globalSystemPrompt.trim() && { label: "Global (Settings)", text: settings.globalSystemPrompt.trim() },
    project?.instructions.trim() && { label: `Project instructions (${project.name})`, text: project.instructions.trim() },
  ].filter(Boolean) as { label: string; text: string }[];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Chat settings"
      description={project ? `Prompts for chats in ${project.name}.` : "Prompts for this chat."}
      width="max-w-3xl"
      footer={
        tab === "user" ? (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" onClick={save}>
              Save
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      <div className="-mt-1 mb-4 flex gap-1 border-b border-border">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cn(
              "-mb-px border-b-2 px-3 pb-2 text-[13.5px] transition-colors",
              tab === t.id ? "border-accent font-semibold text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
            {t.id === "app" && <Lock size={11} className="ml-1.5 inline text-faint" />}
          </button>
        ))}
      </div>

      {tab === "user" ? (
        <div className="space-y-3">
          <p className="text-[13px] text-muted">
            Your instructions for this chat. They come after the app system prompt and your global and project instructions.
          </p>
          <TextArea
            autoFocus
            rows={10}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
            }}
            placeholder="e.g. You are a senior Rust reviewer. Answer in French. Prefer minimal diffs."
            className="font-mono text-[13px]"
          />
          {inherited.length > 0 && (
            <details className="rounded-lg border border-border bg-bg px-3 py-2 text-[12.5px]">
              <summary className="cursor-pointer text-muted">Also applied: {inherited.map((i) => i.label).join(", ")}</summary>
              {inherited.map((i) => (
                <div key={i.label} className="mt-2">
                  <div className="font-semibold text-muted">{i.label}</div>
                  <pre className="selectable mt-1 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-[12px] text-fg/80">{i.text}</pre>
                </div>
              ))}
            </details>
          )}
          <p className="text-[12px] text-faint">⌘↵ to save</p>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-[13px] text-muted">
            Built by Hearth for every message: environment, tools and permissions, your AGENTS.md files and the skills catalog. Read-only.
          </p>
          {error && <p className="text-[13px] text-danger">{error}</p>}
          {preview && (
            <>
              {!preview.modelSupportsTools && (
                <p className="flex items-center gap-1.5 text-[12.5px] text-faint">
                  <AlertTriangle size={13} /> {model} cannot use tools: no tools or skills are offered.
                </p>
              )}
              <div className="relative">
                <pre className="selectable max-h-[340px] overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-code-bg p-3 pr-10 font-mono text-[12px] leading-relaxed text-fg/90">
                  {preview.app}
                </pre>
                <button
                  type="button"
                  onClick={() => void copy()}
                  title="Copy"
                  aria-label="Copy app system prompt"
                  className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-md border border-border bg-surface text-faint hover:text-fg"
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                </button>
              </div>
              <div>
                <div className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-faint">
                  Skills · {preview.skills.length}
                </div>
                {preview.skills.length === 0 ? (
                  <p className="text-[12.5px] text-faint">
                    No skills found. Add folders with a SKILL.md to <code>.agents/skills/</code> in the project, or to <code>~/.agents/skills/</code>.
                  </p>
                ) : (
                  <div className="grid max-h-56 gap-1.5 overflow-y-auto">
                    {preview.skills.map((s) => (
                      <SkillRow key={s.location} skill={s} />
                    ))}
                  </div>
                )}
              </div>
              {preview.tools.length > 0 && (
                <p className="text-[12px] text-faint">
                  Tools offered: <span className="font-mono">{preview.tools.join(", ")}</span>
                </p>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
