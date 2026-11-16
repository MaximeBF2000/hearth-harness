import { open } from "@tauri-apps/plugin-dialog";
import { ArrowUp, FileText, Paperclip, Square, X } from "lucide-react";
import { useFileDrop } from "../../hooks/useFileDrop";
import { cn } from "../../lib/cn";
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import type { Attachment, PermissionMode } from "../../lib/types";
import { IconButton } from "../ui/Button";
import { ModelPicker, PermissionPicker, WebSearchToggle } from "./ComposerControls";

const MAX_TEXTAREA_HEIGHT_PX = 280;

export interface ComposerOptions {
  model: string;
  permissionMode: PermissionMode;
  webSearch: boolean;
}

export interface ComposerHandle {
  setText: (text: string) => void;
  focus: () => void;
}

interface ComposerProps {
  options: ComposerOptions;
  onOptionsChange: (patch: Partial<ComposerOptions>) => void;
  onSend: (content: string, images: string[]) => void;
  onStop: () => void;
  running: boolean;
  supportsVision: boolean;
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
  { options, onOptionsChange, onSend, onStop, running, supportsVision },
  ref,
) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useImperativeHandle(ref, () => ({
    setText: (value) => {
      setText(value);
      textareaRef.current?.focus();
    },
    focus: () => textareaRef.current?.focus(),
  }));

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT_PX)}px`;
  }, [text]);

  const canSend = !running && (text.trim().length > 0 || attachments.length > 0) && !!options.model;

  const submit = () => {
    if (!canSend) return;
    const images = attachments.filter((a) => a.kind === "image").map((a) => a.data);
    onSend(buildContent(text, attachments), images);
    setText("");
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
    textareaRef.current?.focus();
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
        <textarea
          ref={textareaRef}
          value={text}
          autoFocus
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="Ask Hearth to do anything…"
          className="block w-full resize-none bg-transparent px-5 pb-2 pt-4 text-[15px] leading-relaxed text-fg outline-none placeholder:text-faint"
        />
        <div className="flex items-center gap-2 px-3 pb-3">
          <IconButton label="Attach files" onClick={pickFiles} className="h-8 w-8 border border-border bg-surface">
            <Paperclip size={16} />
          </IconButton>
          <ModelPicker value={options.model} onChange={(model) => onOptionsChange({ model })} />
          <PermissionPicker value={options.permissionMode} onChange={(permissionMode) => onOptionsChange({ permissionMode })} />
          <WebSearchToggle value={options.webSearch} onChange={(webSearch) => onOptionsChange({ webSearch })} />
          <div className="flex-1" />
          {error && (
            <span className="max-w-64 truncate text-[12px] text-danger" title={error}>
              {error}
            </span>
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
              onClick={submit}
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
