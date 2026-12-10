import { cn } from "../../lib/cn";
import { Brain, Check, ChevronDown, Eye, RefreshCw, Shield, ShieldAlert, ShieldCheck, Sparkles, Wrench } from "lucide-react";
import { useState } from "react";
import { formatBytes } from "../../lib/format";
import type { PermissionMode } from "../../lib/types";
import { useApp } from "../../store/app";
import { MenuItem, MenuLabel, Popover } from "../ui/Popover";
import { globallyEnabledTools, toolInfoByName } from "./toolInfo";

const PILL =
  "flex h-8 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 text-[13px] text-fg transition-colors hover:border-border-strong hover:bg-surface-2";
const MODEL_SEARCH_THRESHOLD = 8;

export const PERMISSION_MODES: { value: PermissionMode; label: string; description: string; icon: typeof Shield }[] = [
  { value: "read_only", label: "Read only", description: "Can read and search, never modifies anything", icon: Eye },
  { value: "ask_for_write", label: "Ask for write", description: "Asks you before editing files or running commands", icon: ShieldCheck },
  { value: "auto", label: "Auto", description: "A reviewer model approves safe actions, rejects risky ones", icon: Sparkles },
  { value: "full_access", label: "Full access", description: "Edits files and runs commands without asking", icon: ShieldAlert },
];

const CAPABILITY_ICONS: Record<string, { icon: typeof Brain; label: string }> = {
  tools: { icon: Wrench, label: "Tool use" },
  thinking: { icon: Brain, label: "Thinking" },
  vision: { icon: Eye, label: "Vision" },
};

export function ModelPicker({ value, onChange }: { value: string; onChange: (model: string) => void }) {
  const models = useApp((s) => s.models);
  const running = useApp((s) => s.ollama.running);
  const refreshModels = useApp((s) => s.refreshModels);
  const [query, setQuery] = useState("");
  const filtered = models.filter((m) => m.name.toLowerCase().includes(query.toLowerCase()));
  const missing = value && !models.some((m) => m.name === value);

  return (
    <Popover
      placement="top"
      className="w-80"
      trigger={({ toggle }) => (
        <button type="button" onClick={toggle} className={PILL} title="Model">
          <span className={cn("h-2 w-2 rounded-full", running && !missing ? "bg-success" : "bg-danger")} />
          <span className="max-w-48 truncate">{value || "Select a model"}</span>
          <ChevronDown size={14} className="text-faint" />
        </button>
      )}
    >
      {(close) => (
        <div>
          {models.length > MODEL_SEARCH_THRESHOLD && (
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search models…"
              className="mb-1 h-8 w-full rounded-lg border border-border bg-bg px-2.5 text-[13px] outline-none focus:border-accent/60"
            />
          )}
          <div className="flex items-center justify-between">
            <MenuLabel>Local models</MenuLabel>
            <button
              type="button"
              title="Refresh models"
              aria-label="Refresh models"
              onClick={() => void refreshModels()}
              className="mr-1 flex h-6 w-6 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-fg"
            >
              <RefreshCw size={13} />
            </button>
          </div>
          <div className="max-h-80 overflow-y-auto">
            {filtered.length === 0 && (
              <p className="px-2.5 py-3 text-[12.5px] text-faint">
                {running ? "No models found. Pull one with `ollama pull qwen3`." : "Ollama is not running."}
              </p>
            )}
            {filtered.map((m) => (
              <MenuItem
                key={m.name}
                selected={m.name === value}
                onSelect={() => {
                  onChange(m.name);
                  close();
                }}
                description={[m.parameterSize, formatBytes(m.size)].filter(Boolean).join(" · ")}
                trailing={
                  <span className="flex items-center gap-1.5 text-faint">
                    {Object.entries(CAPABILITY_ICONS)
                      .filter(([cap]) => m.capabilities.includes(cap))
                      .map(([cap, { icon: Icon, label }]) => (
                        <span key={cap} title={label}>
                          <Icon size={13} />
                        </span>
                      ))}
                    {m.name === value && <Check size={14} className="text-accent-text" />}
                  </span>
                }
              >
                {m.name}
              </MenuItem>
            ))}
          </div>
        </div>
      )}
    </Popover>
  );
}

export function PermissionPicker({ value, onChange }: { value: PermissionMode; onChange: (mode: PermissionMode) => void }) {
  const current = PERMISSION_MODES.find((p) => p.value === value) ?? PERMISSION_MODES[1];
  return (
    <Popover
      placement="top"
      className="w-80"
      trigger={({ toggle }) => (
        <button
          type="button"
          onClick={toggle}
          className={cn(PILL, value === "full_access" && "border-danger/50 text-danger")}
          title="Permissions"
        >
          <current.icon size={15} />
          {current.label}
          <ChevronDown size={14} className="text-faint" />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuLabel>Permissions</MenuLabel>
          {PERMISSION_MODES.map((mode) => (
            <MenuItem
              key={mode.value}
              icon={<mode.icon size={15} />}
              selected={mode.value === value}
              description={mode.description}
              trailing={mode.value === value ? <Check size={14} className="text-accent-text" /> : null}
              onSelect={() => {
                onChange(mode.value);
                close();
              }}
            >
              {mode.label}
            </MenuItem>
          ))}
        </>
      )}
    </Popover>
  );
}

/** Per-chat tool switches; only tools enabled in Settings are listed. */
export function ToolsPicker({ disabled, onChange }: { disabled: string[]; onChange: (disabled: string[]) => void }) {
  const settings = useApp((s) => s.settings);
  const [query, setQuery] = useState("");
  const tools = settings ? globallyEnabledTools(settings) : [];
  const needle = query.trim().toLowerCase();
  const shown = tools.filter((name) => {
    const { label, description } = toolInfoByName(name);
    return [name, label, description].some((text) => text.toLowerCase().includes(needle));
  });
  const enabledCount = tools.filter((name) => !disabled.includes(name)).length;
  const toggle = (name: string) =>
    onChange(disabled.includes(name) ? disabled.filter((t) => t !== name) : [...disabled, name]);

  return (
    <Popover
      placement="top"
      className="w-72"
      trigger={({ toggle: open }) => (
        <button
          type="button"
          onClick={() => {
            setQuery("");
            open();
          }}
          className={PILL}
          title="Tools for this chat"
        >
          <Wrench size={15} />
          Tools
          <span className="text-faint">{enabledCount}/{tools.length}</span>
          <ChevronDown size={14} className="text-faint" />
        </button>
      )}
    >
      {() => (
        <>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tools…"
            className="mb-1 h-8 w-full rounded-lg border border-border bg-bg px-2.5 text-[13px] outline-none focus:border-accent/60"
          />
          <MenuLabel>Tools for this chat</MenuLabel>
          {shown.length === 0 && (
            <p className="px-2.5 py-3 text-[12.5px] text-faint">
              {tools.length === 0 ? "No tools are enabled in Settings." : "No matching tools."}
            </p>
          )}
          <div className="max-h-96 overflow-y-auto">
            {shown.map((name) => {
              const { label, description, icon: Icon } = toolInfoByName(name);
              const on = !disabled.includes(name);
              return (
                <MenuItem
                  key={name}
                  icon={<Icon size={15} />}
                  description={description}
                  trailing={
                    <span
                      className={cn(
                        "flex h-4 w-4 items-center justify-center rounded border",
                        on ? "border-accent bg-accent text-accent-fg" : "border-border-strong",
                      )}
                    >
                      {on && <Check size={11} strokeWidth={3} />}
                    </span>
                  }
                  onSelect={() => toggle(name)}
                >
                  {label}
                </MenuItem>
              );
            })}
          </div>
        </>
      )}
    </Popover>
  );
}
