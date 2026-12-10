/**
 * The composer's text field: plain text plus atomic "mention" chips for skills
 * (`$name`) and files (`@path`). A contenteditable element is needed because a
 * textarea can't show inline chips. The message sent is the serialized text, so
 * chips become `$name` / `@path` again and the backend sees plain text.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { mentionAt, type ActiveMention, type MentionKind } from "./MentionMenu";

const HOVER_DELAY_MS = 500;
const TOOLTIP_GAP_PX = 8;

// Lucide "file-text" and "sparkles", inlined because chips are plain DOM, not React.
const ICONS: Record<MentionKind, string> = {
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  skill:
    '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/>',
};

export interface MentionEntity {
  kind: MentionKind;
  /** Serialized after the trigger: skill name, or file path relative to the project. */
  value: string;
  /** Shown in the chip: the skill's name, or the file name. */
  label: string;
  /** Shown on hover. */
  tooltipTitle: string;
  tooltipBody?: string;
}

/** The mention being typed, with where it sits in the DOM so it can be replaced by a chip. */
export interface EditorMention extends ActiveMention {
  node: Text;
}

export interface MentionEditorHandle {
  focus: () => void;
  /** Replaces the whole content with plain text, caret at the end. */
  setText: (text: string) => void;
  clear: () => void;
  /** Replaces the mention being typed with a chip. */
  insertMention: (mention: EditorMention, entity: MentionEntity) => void;
}

interface MentionEditorProps {
  placeholder: string;
  /** Which triggers open a picker. */
  triggers: Record<MentionKind, boolean>;
  onChange: (text: string) => void;
  onMentionChange: (mention: EditorMention | null) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  /** Called first on paste; when it calls preventDefault, the text isn't pasted. */
  onPaste: (e: React.ClipboardEvent<HTMLDivElement>) => void;
  className?: string;
}

function isChip(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.dataset.mention !== undefined;
}

/** The plain text a message is sent as. */
function serialize(root: Node): string {
  let out = "";
  root.childNodes.forEach((node, i) => {
    if (node.nodeType === Node.TEXT_NODE) out += node.textContent ?? "";
    else if (isChip(node)) out += `${node.dataset.mention === "skill" ? "$" : "@"}${node.dataset.value}`;
    else if (node.nodeName === "BR") out += "\n";
    else {
      // Browsers wrap new lines in <div>s in some editing paths.
      if (i > 0 && (node.nodeName === "DIV" || node.nodeName === "P")) out += "\n";
      out += serialize(node);
    }
  });
  return out;
}

function chipElement(entity: MentionEntity): HTMLElement {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.className = "mention-chip";
  chip.dataset.mention = entity.kind;
  chip.dataset.value = entity.value;
  chip.dataset.tooltipTitle = entity.tooltipTitle;
  if (entity.tooltipBody) chip.dataset.tooltipBody = entity.tooltipBody;
  chip.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[entity.kind]}</svg>`;
  chip.append(document.createTextNode(entity.label));
  return chip;
}

function placeCaret(node: Node, offset: number) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function caretAtEnd(root: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

interface Tooltip {
  title: string;
  body?: string;
  rect: DOMRect;
}

/** Details of a chip, shown after hovering it for a moment. */
function ChipTooltip({ tooltip }: { tooltip: Tooltip }) {
  const { rect } = tooltip;
  return createPortal(
    <div
      role="tooltip"
      className="pointer-events-none fixed z-[60] max-w-[480px] -translate-x-1/2 -translate-y-full rounded-lg border border-border bg-surface px-3 py-2 shadow-pop animate-fade-in"
      style={{ left: Math.max(rect.left + rect.width / 2, 120), top: rect.top - TOOLTIP_GAP_PX }}
    >
      <div className="break-all font-mono text-[12px] text-fg">{tooltip.title}</div>
      {tooltip.body && <div className="mt-1 text-[12px] leading-snug text-muted">{tooltip.body}</div>}
    </div>,
    document.body,
  );
}

export const MentionEditor = forwardRef<MentionEditorHandle, MentionEditorProps>(function MentionEditor(
  { placeholder, triggers, onChange, onMentionChange, onKeyDown, onPaste, className },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(true);
  const [tooltip, setTooltip] = useState<Tooltip | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const callbacks = useRef({ onChange, onMentionChange, triggers });
  callbacks.current = { onChange, onMentionChange, triggers };

  /** Re-reads the content and the mention at the caret. */
  const sync = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    let text = serialize(root);
    // Browsers keep a trailing <br> so the last empty line has a height; it isn't content.
    if (root.lastChild?.nodeName === "BR" && text.endsWith("\n")) text = text.slice(0, -1);
    // Nothing left: drop the leftovers (<br>, empty text nodes) so the placeholder shows again.
    if (!text && !root.querySelector("[data-mention]") && root.childNodes.length > 0) root.replaceChildren();
    setEmpty(!text);
    callbacks.current.onChange(text);

    const selection = window.getSelection();
    const node = selection?.anchorNode;
    let mention: EditorMention | null = null;
    if (selection?.isCollapsed && node instanceof Text && root.contains(node)) {
      const found = mentionAt(node.data, selection.anchorOffset, callbacks.current.triggers);
      if (found) mention = { ...found, node };
    }
    callbacks.current.onMentionChange(mention);
  }, []);

  useEffect(() => {
    const onSelectionChange = () => {
      if (document.activeElement === rootRef.current) sync();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [sync]);

  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  // Like a textarea, clicking anywhere else ends editing. WebKit otherwise keeps
  // focus and the caret in a contenteditable when the click lands on
  // non-selectable UI (most of the app), so the field could never be left.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const root = rootRef.current;
      const target = e.target as Element | null;
      if (!root || document.activeElement !== root || !target) return;
      if (root.contains(target) || target.closest("[data-editor-keep-focus]")) return;
      root.blur();
      window.getSelection()?.removeAllRanges();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  const hideTooltip = () => {
    window.clearTimeout(hoverTimer.current);
    setTooltip(null);
  };

  useImperativeHandle(ref, () => ({
    focus: () => rootRef.current?.focus(),
    setText: (text) => {
      const root = rootRef.current;
      if (!root) return;
      root.replaceChildren(...(text ? [document.createTextNode(text)] : []));
      root.focus();
      caretAtEnd(root);
      sync();
    },
    clear: () => {
      rootRef.current?.replaceChildren();
      hideTooltip();
      sync();
    },
    insertMention: (mention, entity) => {
      const { node, start, end } = mention;
      if (!node.isConnected) return;
      const after = node.splitText(Math.min(end, node.length));
      node.deleteData(start, node.length - start);
      // Keep exactly one space after the chip so typing continues naturally.
      if (after.data.startsWith(" ")) after.deleteData(0, 1);
      after.insertData(0, " ");
      node.after(chipElement(entity));
      rootRef.current?.focus();
      placeCaret(after, 1);
      sync();
    },
  }));

  return (
    <>
      <div
        ref={rootRef}
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        data-empty={empty || undefined}
        className={className}
        onInput={sync}
        onKeyDown={(e) => {
          hideTooltip();
          onKeyDown(e);
          if (e.defaultPrevented || e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && e.shiftKey) {
            // A plain line break, not the <div> browsers insert by default.
            e.preventDefault();
            document.execCommand("insertLineBreak");
          }
        }}
        onPaste={(e) => {
          onPaste(e);
          if (e.defaultPrevented) return;
          // Paste as plain text: no foreign markup in the field.
          e.preventDefault();
          document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
        }}
        onDrop={(e) => {
          // Files are handled by the composer's file drop; dropped text stays plain.
          if (e.dataTransfer.types.includes("text/html")) {
            e.preventDefault();
            document.execCommand("insertText", false, e.dataTransfer.getData("text/plain"));
          }
        }}
        onMouseOver={(e) => {
          const chip = (e.target as HTMLElement).closest<HTMLElement>("[data-mention]");
          if (!chip) return;
          window.clearTimeout(hoverTimer.current);
          hoverTimer.current = window.setTimeout(() => {
            if (!chip.isConnected) return;
            setTooltip({ title: chip.dataset.tooltipTitle ?? "", body: chip.dataset.tooltipBody, rect: chip.getBoundingClientRect() });
          }, HOVER_DELAY_MS);
        }}
        onMouseOut={(e) => {
          const chip = (e.target as HTMLElement).closest("[data-mention]");
          if (chip && !chip.contains(e.relatedTarget as Node)) hideTooltip();
        }}
        onScroll={hideTooltip}
      />
      {tooltip && <ChipTooltip tooltip={tooltip} />}
    </>
  );
});
