/**
 * Keyboard shortcuts. A binding is written like "Mod+Shift+K": `Mod` is ⌘ on
 * macOS and Ctrl elsewhere. Rebindable actions can be changed in Settings
 * (stored in `settings.shortcuts`); fixed ones are listed for reference.
 */

export type ShortcutAction = "newChat" | "search" | "settings" | "toggleTheme" | "toggleTerminal" | "toggleBrowser";

export interface ShortcutDef {
  id: ShortcutAction;
  label: string;
  description: string;
  defaultBinding: string;
}

export const SHORTCUTS: ShortcutDef[] = [
  { id: "newChat", label: "New chat", description: "Start a chat in the current project", defaultBinding: "Mod+N" },
  { id: "search", label: "Search chats", description: "Open chat search", defaultBinding: "Mod+K" },
  { id: "toggleTerminal", label: "Toggle terminal", description: "Show or hide the terminal, opened in the project root", defaultBinding: "Mod+J" },
  { id: "toggleBrowser", label: "Toggle browser", description: "Show or hide the live view of the browser tabs the chat controls", defaultBinding: "Mod+Shift+B" },
  { id: "toggleTheme", label: "Toggle dark mode", description: "Switch between the light and dark themes", defaultBinding: "Mod+L" },
  { id: "settings", label: "Settings", description: "Open Settings", defaultBinding: "Mod+," },
];

/** Shortcuts that can't be changed, shown for reference. */
export const FIXED_SHORTCUTS: { label: string; bindings: string[] }[] = [
  { label: "Send message (steers the agent while it works, by default)", bindings: ["Enter"] },
  { label: "Queue a message until the agent is done (swappable in General)", bindings: ["Mod+Enter"] },
  { label: "New line in a message", bindings: ["Shift+Enter"] },
  { label: "Mention a skill / a file", bindings: ["$", "@"] },
  { label: "Stop the agent", bindings: ["Escape"] },
  { label: "Save a system prompt", bindings: ["Mod+Enter"] },
  { label: "Zoom in / out / reset", bindings: ["Mod+=", "Mod+-", "Mod+0"] },
];

/** Set while Settings records a new binding, so the key press isn't run as a shortcut. */
export const shortcutRecording = { active: false };

export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const MODIFIER_KEYS = new Set(["Meta", "Control", "Shift", "Alt", "CapsLock", "Fn"]);

/** The key part of a binding: letters and digits by physical key, so Shift/Alt don't change them. */
function keyName(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3);
  if (/^Digit[0-9]$/.test(e.code)) return e.code.slice(5);
  if (e.key === " ") return "Space";
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}

/** The binding a key press stands for, or null for a lone modifier. */
export function bindingFromEvent(e: KeyboardEvent): string | null {
  const key = keyName(e);
  if (!key) return null;
  const parts: string[] = [];
  if (IS_MAC ? e.metaKey : e.ctrlKey) parts.push("Mod");
  if (IS_MAC && e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** Bindings must use ⌘/Ctrl (or Alt) so they don't fire while typing. */
export function isValidBinding(binding: string): boolean {
  const parts = binding.split("+");
  return parts.length > 1 && parts.some((p) => p === "Mod" || p === "Ctrl" || p === "Alt");
}

export function resolveBindings(overrides: Record<string, string> | undefined): Record<ShortcutAction, string> {
  return Object.fromEntries(SHORTCUTS.map((s) => [s.id, overrides?.[s.id] || s.defaultBinding])) as Record<ShortcutAction, string>;
}

/** The action bound to a key press, if any. */
export function matchShortcut(e: KeyboardEvent, overrides: Record<string, string> | undefined): ShortcutAction | null {
  const binding = bindingFromEvent(e);
  if (!binding) return null;
  const bindings = resolveBindings(overrides);
  return (Object.keys(bindings) as ShortcutAction[]).find((id) => bindings[id] === binding) ?? null;
}

const MAC_SYMBOLS: Record<string, string> = { Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Enter: "↵", Escape: "Esc" };
const OTHER_NAMES: Record<string, string> = { Mod: "Ctrl", Escape: "Esc" };

/** Human-readable binding: "⌘J" on macOS, "Ctrl+J" elsewhere. */
export function formatBinding(binding: string): string {
  const parts = binding.split("+").map((p) => (p === "" ? "+" : p));
  if (IS_MAC) return parts.map((p) => MAC_SYMBOLS[p] ?? p).join("");
  return parts.map((p) => OTHER_NAMES[p] ?? p).join("+");
}
