import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { confirm, save } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import type { Chat } from "./types";

const MAX_FILENAME_CHARS = 60;

function safeFilename(title: string): string {
  const cleaned = title.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().replace(/\s+/g, "-");
  return (cleaned || "chat").slice(0, MAX_FILENAME_CHARS);
}

/** Asks where to save, then writes the chat as Markdown or JSON. Returns the path or null if cancelled. */
export async function exportChat(chat: Chat, format: "markdown" | "json"): Promise<string | null> {
  const extension = format === "json" ? "json" : "md";
  const path = await save({
    defaultPath: `${safeFilename(chat.title)}.${extension}`,
    filters: [{ name: format === "json" ? "JSON" : "Markdown", extensions: [extension] }],
  });
  if (!path) return null;
  await api.exportChat(chat.id, format, path);
  return path;
}

export async function copyText(text: string): Promise<void> {
  try {
    await writeText(text);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}

/** Native confirmation dialog for destructive actions. */
export async function confirmDanger(message: string, okLabel = "Delete"): Promise<boolean> {
  return confirm(message, { title: "Hearth", kind: "warning", okLabel, cancelLabel: "Cancel" });
}
