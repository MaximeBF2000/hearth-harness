import { RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "../../lib/cn";
import {
  bindingFromEvent,
  FIXED_SHORTCUTS,
  formatBinding,
  isValidBinding,
  resolveBindings,
  shortcutRecording,
  SHORTCUTS,
  type ShortcutAction,
} from "../../lib/shortcuts";
import { useApp } from "../../store/app";
import { IconButton } from "../ui/Button";

function Keys({ binding }: { binding: string }) {
  return <kbd className="rounded-md border border-border bg-bg px-2 py-0.5 font-sans text-[12.5px] text-fg">{formatBinding(binding)}</kbd>;
}

/** Rebindable shortcuts: click a binding, then press the new key combination. */
export function ShortcutsSection() {
  const stored = useApp((s) => s.settings?.shortcuts);
  const overrides = useMemo(() => stored ?? {}, [stored]);
  const saveSettings = useApp((s) => s.saveSettings);
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bindings = useMemo(() => resolveBindings(overrides), [overrides]);

  useEffect(() => {
    shortcutRecording.active = recording !== null;
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(null);
      const binding = bindingFromEvent(e);
      if (!binding) return; // a lone modifier: keep waiting
      if (!isValidBinding(binding)) return setError("Use ⌘/Ctrl or ⌥/Alt with a key, so it doesn't fire while typing.");
      const taken = SHORTCUTS.find((s) => s.id !== recording && bindings[s.id] === binding);
      if (taken) return setError(`${formatBinding(binding)} is already used by “${taken.label}”.`);
      const def = SHORTCUTS.find((s) => s.id === recording)!;
      const next = { ...overrides };
      if (binding === def.defaultBinding) delete next[recording];
      else next[recording] = binding;
      void saveSettings({ shortcuts: next });
      setError(null);
      setRecording(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      shortcutRecording.active = false;
    };
  }, [recording, bindings, overrides, saveSettings]);

  const reset = (id: ShortcutAction) => {
    const next = { ...overrides };
    delete next[id];
    void saveSettings({ shortcuts: next });
  };

  return (
    <div className="space-y-1">
      {SHORTCUTS.map((s) => {
        const custom = !!overrides[s.id] && overrides[s.id] !== s.defaultBinding;
        return (
          <div key={s.id} className="flex items-center justify-between gap-6 py-1.5">
            <div>
              <div className="text-[13.5px] font-medium">{s.label}</div>
              <div className="mt-0.5 text-[12.5px] text-faint">{s.description}</div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {custom && (
                <IconButton label={`Reset to ${formatBinding(s.defaultBinding)}`} onClick={() => reset(s.id)}>
                  <RotateCcw size={13} />
                </IconButton>
              )}
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setRecording(recording === s.id ? null : s.id);
                }}
                className={cn(
                  "flex h-8 min-w-24 items-center justify-center rounded-lg border px-2.5 text-[12.5px] transition-colors",
                  recording === s.id ? "border-accent bg-accent-soft text-accent-text" : "border-border bg-surface hover:border-border-strong",
                )}
                title="Click, then press the new shortcut"
              >
                {recording === s.id ? "Press keys…" : <Keys binding={bindings[s.id]} />}
              </button>
            </div>
          </div>
        );
      })}
      {error && <p className="text-[12.5px] text-danger">{error}</p>}
      <div className="mt-4 border-t border-border pt-4">
        <div className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-faint">Built in</div>
        {FIXED_SHORTCUTS.map((s) => (
          <div key={s.label} className="flex items-center justify-between py-1 text-[13px]">
            <span className="text-muted">{s.label}</span>
            <span className="flex gap-1">
              {s.bindings.map((b) => (
                <Keys key={b} binding={b} />
              ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
