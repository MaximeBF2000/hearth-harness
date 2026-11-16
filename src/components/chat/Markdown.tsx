import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy } from "lucide-react";
import { memo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { copyText } from "../../lib/chatActions";

const COPIED_FEEDBACK_MS = 1500;

export function CopyButton({ text, label = "Copy", className = "" }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={async () => {
        await copyText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
      }}
      className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-faint transition-colors hover:bg-surface-2 hover:text-fg ${className}`}
    >
      {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
    </button>
  );
}

/** Extracts the raw text of a rendered code element (for the copy button). */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object" && "props" in node) {
    return textOf((node as { props: { children?: ReactNode } }).props.children);
  }
  return "";
}

const components: Components = {
  pre({ children }) {
    const code = textOf(children);
    const className = (children as { props?: { className?: string } })?.props?.className ?? "";
    const language = /language-([\w-]+)/.exec(className)?.[1] ?? "";
    return (
      <div className="not-prose my-3 overflow-hidden rounded-[10px] border border-border bg-code-bg">
        <div className="flex h-8 items-center justify-between border-b border-border px-3 text-[11.5px] text-faint">
          <span className="font-mono">{language || "text"}</span>
          <CopyButton text={code.replace(/\n$/, "")} label="Copy code" />
        </div>
        <pre className="selectable overflow-x-auto px-3.5 py-3 font-mono text-[12.5px] leading-relaxed">{children}</pre>
      </div>
    );
  },
  a({ href, children }) {
    return (
      <a
        href={href}
        onClick={(e) => {
          e.preventDefault();
          if (href) void openUrl(href);
        }}
        className="cursor-pointer"
      >
        {children}
      </a>
    );
  },
  table({ children }) {
    return (
      <div className="overflow-x-auto">
        <table>{children}</table>
      </div>
    );
  },
};

const remarkPlugins = [remarkGfm];
const rehypePlugins = [[rehypeHighlight, { detect: false, ignoreMissing: true }]] as never;

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose prose-hearth selectable max-w-none prose-p:my-2 prose-headings:mb-2 prose-headings:mt-4 prose-li:my-0.5 prose-ul:my-2 prose-ol:my-2">
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
