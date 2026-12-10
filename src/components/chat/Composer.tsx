import { open } from "@tauri-apps/plugin-dialog";
import { ArrowUp, CornerDownRight, FileText, ListEnd, Paperclip, Square, X } from "lucide-react";
import { useFileDrop } from "../../hooks/useFileDrop";
import { cn } from "../../lib/cn";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { api, errorMessage } from "../../lib/api";
import { formatBinding, IS_MAC } from "../../lib/shortcuts";
import type { Attachment, FollowUpMode, PermissionMode } from "../../lib/types";
import { useApp } from "../../store/app";
import { IconButton } from "../ui/Button";
import { ModelPicker, PermissionPicker, ToolsPicker } from "./ComposerControls";
import { MentionEditor, type EditorMention, type MentionEditorHandle, type MentionEntity } from "./MentionEditor";
import { MentionMenu, useMentionOptions, useSkills, type MentionOption } from "./MentionMenu";

/** Absolute folder that `@path` mentions are relative to (the workspace for chats without a project). */
function useRootPath(projectRoot: string | null): string | null {
  const [workspace, setWorkspace] = useState<string | null>(null);
  useEffect(() => {
    if (!projectRoot) void api.workspaceDir().then(setWorkspace).catch(() => setWorkspace(null));
  }, [projectRoot]);
  return projectRoot ?? workspace;
}

function joinPath(root: string, relative: string): string {
  return root.endsWith("/") ? root + relative : `${root}/${relative}`;
}

export interface ComposerOptions {
  model: string;
  permissionMode: PermissionMode;
  disabledTools: string[];
}

export interface ComposerHandle {
  setText: (text: string) => void;
  focus: () => void;
}

interface ComposerProps {
  options: ComposerOptions;
  onOptionsChange: (patch: Partial<ComposerOptions>) => void;
  /** `mode` says how to deliver it if the agent is working: steer or queue. */
  onSend: (content: string, images: string[], mode: FollowUpMode) => void;
  onStop: () => void;
  running: boolean;
  supportsVision: boolean;
  /** Project whose files (`@path`) and skills (`$name`) can be mentioned. */
  projectId: string | null;
  /** The project's root folder, for the full path of file mentions. */
  rootPath: string | null;
  skillsEnabled: boolean;
  /** Shown attached above the input, e.g. the queue of pending messages. */
  above?: ReactNode;
}

/** Inlines text attachments into the message so any model can read them. */
function buildContent(text: string, attachments: Attachment[]): string {
  const files = attachments
    .filter((a) => a.kind === "text")
    .map((a) => `<file name="${a.name}">\n${a.data}\n</file>`);
  return [...files, text.trim()].filter(Boolean).join("\n\n");
}

function readImageFile(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result).split(",")[1] ?? "";
      resolve({ name: file.name || "pasted image", kind: "image", data });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  { options, onOptionsChange, onSend, onStop, running, supportsVision, projectId, rootPath, skillsEnabled, above },
  ref,
) {
  const [text, setText] = useState("");
  const [mention, setMention] = useState<EditorMention | null>(null);
  const [selected, setSelected] = useState(0);
  /** A mention closed with Escape stays closed until the caret leaves it. */
  const [dismissed, setDismissed] = useState<{ node: Text; start: number } | null>(null);
  const [focused, setFocused] = useState(true);
  const skills = useSkills(projectId, skillsEnabled);
  const root = useRootPath(rootPath);
  const activeMention =
    focused && mention && !(dismissed && dismissed.node === mention.node && dismissed.start === mention.start) ? mention : null;
  const mentionOptions = useMentionOptions(activeMention, skills, projectId);
  const optionCount = mentionOptions?.length ?? 0;
  useEffect(() => setSelected(0), [activeMention?.kind, activeMention?.query]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const editorRef = useRef<MentionEditorHandle>(null);

  useImperativeHandle(ref, () => ({
    setText: (value) => editorRef.current?.setText(value),
    focus: () => editorRef.current?.focus(),
  }));

  const enterMode: FollowUpMode = useApp((s) => s.settings?.enterBehavior) ?? "steer";
  const modMode: FollowUpMode = enterMode === "steer" ? "queue" : "steer";
  const hasContent = text.trim().length > 0 || attachments.length > 0;
  const canSend = hasContent && !!options.model;

  const pickMention = (option: MentionOption) => {
    if (!activeMention) return;
    const entity: MentionEntity =
      activeMention.kind === "skill"
        ? { kind: "skill", value: option.value, label: option.label, tooltipTitle: `$${option.value}`, tooltipBody: option.detail }
        : {
            kind: "file",
            value: option.value,
            label: option.label.split("/").pop() || option.label,
            tooltipTitle: root ? joinPath(root, option.label) : option.label,
          };
    editorRef.current?.insertMention(activeMention, entity);
  };

  /** Keyboard navigation in the mention menu; returns true when the key was used. */
  const mentionKey = (e: React.KeyboardEvent): boolean => {
    if (!activeMention) return false;
    if (e.key === "Escape") {
      setDismissed({ node: activeMention.node, start: activeMention.start });
      return true;
    }
    if (optionCount === 0) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      setSelected((i) => (i + step + optionCount) % optionCount);
      return true;
    }
    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      const option = mentionOptions?.[selected];
      if (option) pickMention(option);
      return true;
    }
    return false;
  };

  const submit = (mode: FollowUpMode = enterMode) => {
    if (!canSend) return;
    const images = attachments.filter((a) => a.kind === "image").map((a) => a.data);
    onSend(buildContent(text, attachments), images, mode);
    editorRef.current?.clear();
    setAttachments([]);
    setError(null);
  };

  const addAttachment = (attachment: Attachment) => {
    if (attachment.kind === "image" && !supportsVision) {
      setError(`${options.model} cannot see images. Pick a vision model to attach images.`);
      return;
    }
    setAttachments((list) => [...list, attachment]);
  };

  const attachPaths = async (paths: string[]) => {
    for (const path of paths) {
      try {
        addAttachment(await api.readAttachment(path));
      } catch (e) {
        setError(errorMessage(e));
      }
    }
    editorRef.current?.focus();
  };

  const pickFiles = async () => {
    const selected = await open({ multiple: true, directory: false });
    await attachPaths(Array.isArray(selected) ? selected : selected ? [selected] : []);
  };

  const draggingFiles = useFileDrop((paths) => void attachPaths(paths));

  const onPaste = async (e: React.ClipboardEvent) => {
    const images = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    e.preventDefault();
    for (const file of images) addAttachment(await readImageFile(file));
  };

  return (
    <div className="mx-auto w-full max-w-[920px] px-8 pb-5">
      {above}
      <div
        className={cn(
          "relative rounded-2xl border border-border-strong/70 bg-surface shadow-sm transition-colors focus-within:border-accent/50",
          draggingFiles && "border-accent",
        )}
      >
        {draggingFiles && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-accent-soft/90 text-[14px] font-medium text-accent-text">
            Drop files to attach
          </div>
        )}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 px-4 pt-3">
            {attachments.map((a, i) => (
              <div key={i} className="group relative flex h-12 items-center gap-2 rounded-lg border border-border bg-bg pr-3">
                {a.kind === "image" ? (
                  <img src={`data:image/*;base64,${a.data}`} alt={a.name} className="h-12 w-12 rounded-l-lg object-cover" />
                ) : (
                  <span className="flex h-12 w-10 items-center justify-center text-muted"><FileText size={18} /></span>
                )}
                <span className="max-w-40 truncate text-[12.5px]">{a.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${a.name}`}
                  onClick={() => setAttachments((list) => list.filter((_, j) => j !== i))}
                  className="absolute -right-1.5 -top-1.5 hidden h-5 w-5 items-center justify-center rounded-full bg-fg text-bg group-hover:flex"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {activeMention && (
          <MentionMenu
            kind={activeMention.kind}
            options={mentionOptions}
            selected={selected}
            onHover={setSelected}
            onPick={pickMention}
          />
        )}
        <div onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
          <MentionEditor
            ref={editorRef}
            triggers={{ skill: skillsEnabled && skills.length > 0, file: true }}
            onChange={setText}
            onMentionChange={(next) => {
              setMention(next);
              if (!next || next.node !== dismissed?.node || next.start !== dismissed.start) setDismissed(null);
            }}
            onPaste={onPaste}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (mentionKey(e)) {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                const mod = IS_MAC ? e.metaKey : e.ctrlKey;
                submit(mod ? modMode : enterMode);
              }
            }}
            placeholder={skillsEnabled && skills.length > 0 ? "Ask Hearth to do anything… ($ for skills, @ for files)" : "Ask Hearth to do anything… (@ for files)"}
            className="composer-input block max-h-[280px] min-h-[76px] w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent px-5 pb-2 pt-4 text-[15px] leading-relaxed text-fg outline-none"
          />
        </div>
        <div className="flex items-center gap-2 px-3 pb-3">
          <IconButton label="Attach files" onClick={pickFiles} className="h-8 w-8 border border-border bg-surface">
            <Paperclip size={16} />
          </IconButton>
          <ModelPicker value={options.model} onChange={(model) => onOptionsChange({ model })} />
          <PermissionPicker value={options.permissionMode} onChange={(permissionMode) => onOptionsChange({ permissionMode })} />
          <ToolsPicker disabled={options.disabledTools} onChange={(disabledTools) => onOptionsChange({ disabledTools })} />
          <div className="flex-1" />
          {error && (
            <span className="max-w-64 truncate text-[12px] text-danger" title={error}>
              {error}
            </span>
          )}
          {running && hasContent && (
            <button
              type="button"
              onClick={() => submit(enterMode)}
              disabled={!canSend}
              aria-label={enterMode === "steer" ? "Steer" : "Queue"}
              title={
                enterMode === "steer"
                  ? `Steer: interrupt the agent with this message (↵) · Queue it instead (${formatBinding("Mod+Enter")})`
                  : `Queue: send once the agent is done (↵) · Steer instead (${formatBinding("Mod+Enter")})`
              }
              className="flex h-9 items-center gap-1.5 rounded-xl border border-border bg-surface px-3 text-[13px] font-medium text-fg transition-colors hover:bg-surface-2 disabled:opacity-40"
            >
              {enterMode === "steer" ? <CornerDownRight size={15} /> : <ListEnd size={15} />}
              {enterMode === "steer" ? "Steer" : "Queue"}
            </button>
          )}
          {running ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop"
              title="Stop (Esc)"
              className="flex h-9 w-12 items-center justify-center rounded-xl bg-fg text-bg transition-opacity hover:opacity-85"
            >
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => submit()}
              disabled={!canSend}
              aria-label="Send"
              title={options.model ? "Send (↵)" : "Select a model first"}
              className="flex h-9 w-12 items-center justify-center rounded-xl bg-accent text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-40"
            >
              <ArrowUp size={18} strokeWidth={2.5} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
