import {
  ArrowDownUp,
  Camera,
  Code,
  FilePen,
  FilePlus,
  FileSearch,
  FileText,
  FolderTree,
  GitBranch,
  Globe,
  History,
  ImageIcon,
  Keyboard,
  Layers,
  ListChecks,
  ListTree,
  MousePointer2,
  MousePointerClick,
  ScanText,
  TextCursorInput,
  Timer,
  Search,
  Sparkles,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ToolCall } from "../../lib/types";

interface ToolInfo {
  label: string;
  icon: LucideIcon;
  /** What the tool does, shown in Settings and the composer's Tools menu. */
  description: string;
  /** Short one-line description of what the call does. */
  summary: (args: Record<string, unknown>) => string;
  /** Whether the result is shown expanded by default. */
  expanded: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));

export const GENERATE_IMAGE = "generate_image";
export const ACTIVATE_SKILL = "activate_skill";
/** One switch for every chat history tool. */
export const CHAT_HISTORY = "chat_history";
/** One switch for every browser_* tool (Chrome through the Hearth extension). */
export const BROWSER = "browser";

/** Every tool switch (a tool, or a group of tools), in display order. */
const TOOLS: Record<string, ToolInfo> = {
  // Switch for both web tools (web_search and web_fetch).
  web_search: { label: "Web search", icon: Globe, description: "Search the web and read pages", summary: (a) => str(a.query), expanded: false },
  read_file: { label: "Read file", icon: FileText, description: "Read text files in the project", summary: (a) => str(a.path), expanded: false },
  list_dir: { label: "List directory", icon: FolderTree, description: "List directory contents", summary: (a) => str(a.path) || ".", expanded: false },
  glob: { label: "Find files", icon: FileSearch, description: "Find files by name pattern", summary: (a) => str(a.pattern), expanded: false },
  grep: { label: "Search code", icon: Search, description: "Search file contents with regular expressions", summary: (a) => str(a.pattern), expanded: false },
  write_file: { label: "Write file", icon: FilePlus, description: "Create or overwrite files", summary: (a) => str(a.path), expanded: false },
  edit_file: { label: "Edit file", icon: FilePen, description: "Make targeted edits to files", summary: (a) => str(a.path), expanded: true },
  bash: { label: "Bash", icon: SquareTerminal, description: "Run shell commands in the project folder", summary: (a) => str(a.command), expanded: true },
  spawn_subagent: { label: "Subagent", icon: GitBranch, description: "Delegate tasks to subagents in their own threads", summary: (a) => str(a.title) || str(a.task), expanded: true },
  [GENERATE_IMAGE]: { label: "Generate image", icon: ImageIcon, description: "Create images from a text prompt with the local image model", summary: (a) => str(a.prompt), expanded: false },
  [ACTIVATE_SKILL]: { label: "Skills", icon: Sparkles, description: "Use the agent skills of .agents/skills (also $skill-name in a message)", summary: (a) => str(a.name), expanded: false },
  [CHAT_HISTORY]: { label: "Chat history", icon: History, description: "Explore and analyze your past conversations", summary: () => "", expanded: false },
  [BROWSER]: { label: "Browser", icon: Globe, description: "Use your Chrome tabs through the Hearth extension: read pages, click, type (offered while Chrome is connected)", summary: () => "", expanded: false },
};

const target = (a: Record<string, unknown>) => (a.ref ? `ref ${str(a.ref)}` : a.x != null ? `at ${str(a.x)}, ${str(a.y)}` : "");

const period = (a: Record<string, unknown>) =>
  [a.since && `since ${str(a.since)}`, a.until && `until ${str(a.until)}`, a.project && `project ${str(a.project)}`].filter(Boolean).join(", ");

/** Tools that belong to a group switch, shown on their own in tool call cards. */
const GROUPED_TOOLS: Record<string, ToolInfo> = {
  web_fetch: { label: "Fetch page", icon: Globe, description: "", summary: (a) => str(a.url), expanded: false },
  list_projects: { label: "List projects", icon: History, description: "", summary: () => "all projects", expanded: false },
  list_chats: { label: "List chats", icon: History, description: "", summary: (a) => period(a) || "all chats", expanded: false },
  search_chats: { label: "Search chats", icon: History, description: "", summary: (a) => [str(a.query), period(a)].filter(Boolean).join(" · "), expanded: false },
  read_chat: { label: "Read chat", icon: History, description: "", summary: (a) => str(a.chat_id), expanded: false },
  browser_navigate: { label: "Open page", icon: Globe, description: "", summary: (a) => str(a.url), expanded: false },
  browser_snapshot: { label: "Read page outline", icon: ListTree, description: "", summary: () => "elements and refs", expanded: false },
  browser_find: { label: "Find on page", icon: ScanText, description: "", summary: (a) => str(a.query), expanded: false },
  browser_read: { label: "Read page text", icon: FileText, description: "", summary: () => "visible text", expanded: false },
  browser_click: { label: "Click", icon: MousePointerClick, description: "", summary: (a) => [a.double ? "double" : a.right ? "right" : "", target(a)].filter(Boolean).join(" · "), expanded: false },
  browser_hover: { label: "Hover", icon: MousePointer2, description: "", summary: target, expanded: false },
  browser_type: { label: "Type", icon: TextCursorInput, description: "", summary: (a) => `“${str(a.text)}”${a.ref ? ` in ${str(a.ref)}` : ""}${a.submit ? " ⏎" : ""}`, expanded: false },
  browser_press_key: { label: "Press keys", icon: Keyboard, description: "", summary: (a) => str(a.keys), expanded: false },
  browser_select: { label: "Choose option", icon: ListChecks, description: "", summary: (a) => [str(a.values), a.ref ? `in ${str(a.ref)}` : ""].filter(Boolean).join(" "), expanded: false },
  browser_scroll: { label: "Scroll", icon: ArrowDownUp, description: "", summary: (a) => [str(a.direction), a.ref ? `in ${str(a.ref)}` : ""].filter(Boolean).join(" ") || "into view", expanded: false },
  browser_screenshot: { label: "Screenshot", icon: Camera, description: "", summary: () => "visible part of the page", expanded: true },
  browser_tabs: { label: "Tabs", icon: Layers, description: "", summary: (a) => [str(a.action), a.tab_id != null ? `#${str(a.tab_id)}` : "", str(a.url)].filter(Boolean).join(" "), expanded: false },
  browser_wait: { label: "Wait", icon: Timer, description: "", summary: (a) => (a.text ? `for “${str(a.text)}”` : `${str(a.seconds) || 2} s`), expanded: false },
  browser_evaluate: { label: "Run script in page", icon: Code, description: "", summary: (a) => str(a.code), expanded: false },
};

export const TOOL_NAMES = Object.keys(TOOLS);

export function toolInfo(call: ToolCall): ToolInfo {
  return toolInfoByName(call.name);
}

export function toolInfoByName(name: string): ToolInfo {
  return TOOLS[name] ?? GROUPED_TOOLS[name] ?? { label: name, icon: Wrench, description: "", summary: () => "", expanded: false };
}

/** Tools enabled in Settings, in display order. `generate_image` is on when an image model is set. */
export function globallyEnabledTools(settings: { enabledTools: string[]; imageModel: string }): string[] {
  return TOOL_NAMES.filter((name) =>
    name === GENERATE_IMAGE ? !!settings.imageModel : settings.enabledTools.includes(name),
  );
}

/** Image models the local image server can run (ids match the server's model registry). */
export const IMAGE_MODELS = [
  { value: "flux2-klein-4b", label: "FLUX.2 [klein] 4B" },
  { value: "qwen-image-2.1-turbo", label: "Qwen-Image 2.1 Turbo (uncensored)" },
];

/** Tools that change things: subject to the permission mode. */
export const WRITE_TOOLS = new Set(["write_file", "edit_file", "bash", "browser_click", "browser_type", "browser_press_key", "browser_select", "browser_evaluate"]);
