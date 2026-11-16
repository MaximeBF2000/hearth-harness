import {
  FilePen,
  FilePlus,
  FileSearch,
  FileText,
  FolderTree,
  GitBranch,
  Globe,
  ImageIcon,
  Search,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ToolCall } from "../../lib/types";

interface ToolInfo {
  label: string;
  icon: LucideIcon;
  /** Short one-line description of what the call does. */
  summary: (args: Record<string, unknown>) => string;
  /** Whether the result is shown expanded by default. */
  expanded: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));

const TOOLS: Record<string, ToolInfo> = {
  read_file: { label: "Read file", icon: FileText, summary: (a) => str(a.path), expanded: false },
  list_dir: { label: "List directory", icon: FolderTree, summary: (a) => str(a.path) || ".", expanded: false },
  glob: { label: "Find files", icon: FileSearch, summary: (a) => str(a.pattern), expanded: false },
  grep: { label: "Search code", icon: Search, summary: (a) => str(a.pattern), expanded: false },
  write_file: { label: "Write file", icon: FilePlus, summary: (a) => str(a.path), expanded: false },
  edit_file: { label: "Edit file", icon: FilePen, summary: (a) => str(a.path), expanded: true },
  bash: { label: "Bash", icon: SquareTerminal, summary: (a) => str(a.command), expanded: true },
  web_search: { label: "Web search", icon: Globe, summary: (a) => str(a.query), expanded: false },
  web_fetch: { label: "Fetch page", icon: Globe, summary: (a) => str(a.url), expanded: false },
  spawn_subagent: { label: "Subagent", icon: GitBranch, summary: (a) => str(a.title) || str(a.task), expanded: true },
  generate_image: { label: "Generate image", icon: ImageIcon, summary: (a) => str(a.prompt), expanded: false },
};

export function toolInfo(call: ToolCall): ToolInfo {
  return TOOLS[call.name] ?? { label: call.name, icon: Wrench, summary: () => "", expanded: false };
}

export const TOOL_DESCRIPTIONS: Record<string, string> = {
  read_file: "Read text files in the project",
  list_dir: "List directory contents",
  glob: "Find files by name pattern",
  grep: "Search file contents with regular expressions",
  write_file: "Create or overwrite files",
  edit_file: "Make targeted edits to files",
  bash: "Run shell commands in the project folder",
  web_search: "Search the web (when enabled in the chat)",
  web_fetch: "Read web pages (when enabled in the chat)",
  spawn_subagent: "Delegate tasks to subagents in their own threads",
};

/** Image models the local image server can run (ids match the server's model registry). */
export const IMAGE_MODELS = [
  { value: "flux2-klein-4b", label: "FLUX.2 [klein] 4B" },
  { value: "qwen-image-2.1-turbo", label: "Qwen-Image 2.1 Turbo (uncensored)" },
];

/** Tools that change things: subject to the permission mode. */
export const WRITE_TOOLS = new Set(["write_file", "edit_file", "bash"]);
