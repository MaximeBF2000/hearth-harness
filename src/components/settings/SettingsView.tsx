import { formatBinding } from "../../lib/shortcuts";
import { useEffect, useState, type ReactNode } from "react";
import type { Settings } from "../../lib/types";
import { useApp } from "../../store/app";
import { PERMISSION_MODES } from "../chat/ComposerControls";
import { GENERATE_IMAGE, IMAGE_MODELS, TOOL_NAMES, toolInfoByName, WRITE_TOOLS } from "../chat/toolInfo";
import { Field, Select, Switch, TextArea, TextInput } from "../ui/fields";
import { BrowserSection } from "./BrowserSection";
import { ShortcutsSection } from "./ShortcutsSection";

const SECTIONS = ["General", "Models", "Image generation", "Permissions", "Tools", "Web search", "Browser", "System prompt", "Shortcuts"] as const;

function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 rounded-2xl border border-border bg-surface p-6">
      <h2 className="text-[16px] font-bold">{title}</h2>
      {description && <p className="mt-1 text-[13px] text-muted">{description}</p>}
      <div className="mt-5 space-y-5">{children}</div>
    </section>
  );
}

function Row({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="text-[13.5px] font-medium">{label}</div>
        {description && <div className="mt-0.5 text-[12.5px] text-faint">{description}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** A text field that saves when it loses focus, so typing stays snappy. */
function BufferedInput({ value, onCommit, ...props }: { value: string; onCommit: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value">) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return <TextInput value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== value && onCommit(draft)} {...props} />;
}

function NumberInput({ value, onCommit, min, max }: { value: number; onCommit: (v: number) => void; min: number; max: number }) {
  return (
    <BufferedInput
      type="number"
      className="w-32 text-right"
      value={String(value)}
      min={min}
      max={max}
      onCommit={(v) => {
        const n = Math.round(Number(v));
        if (Number.isFinite(n)) onCommit(Math.min(max, Math.max(min, n)));
      }}
    />
  );
}

export function SettingsView() {
  const settings = useApp((s) => s.settings);
  const models = useApp((s) => s.models);
  const saveSettings = useApp((s) => s.saveSettings);
  const setTheme = useApp((s) => s.setTheme);
  const [prompt, setPrompt] = useState(settings?.globalSystemPrompt ?? "");
  useEffect(() => setPrompt(settings?.globalSystemPrompt ?? ""), [settings?.globalSystemPrompt]);
  if (!settings) return null;

  const save = (patch: Partial<Settings>) => void saveSettings(patch);
  const modelOptions = (emptyLabel: string) => [
    { value: "", label: emptyLabel },
    ...models.map((m) => ({ value: m.name, label: m.name })),
  ];
  const toggleTool = (name: string, on: boolean) =>
    save({ enabledTools: on ? [...settings.enabledTools, name] : settings.enabledTools.filter((t) => t !== name) });

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header data-tauri-drag-region className="flex h-[76px] shrink-0 items-center border-b border-border px-7">
        <h1 data-tauri-drag-region className="text-[20px] font-bold tracking-tight">Settings</h1>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className="w-48 shrink-0 space-y-0.5 px-4 py-6">
          {SECTIONS.map((s) => (
            <a key={s} href={`#${s}`} className="block rounded-lg px-3 py-1.5 text-[13.5px] text-muted hover:bg-surface-2 hover:text-fg">
              {s}
            </a>
          ))}
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="max-w-[760px] space-y-5 px-4 py-6 pr-8">
            <Section id="General" title="General">
              <Row label="Appearance">
                <Select value={settings.theme} onChange={setTheme} options={[{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} />
              </Row>
              <Row
                label="Messages sent while the agent works"
                description="Steer interrupts the agent at its next step to read your message. Queue sends it once the agent is done. ⌘/Ctrl+Enter always does the other one."
              >
                <Select
                  value={settings.enterBehavior}
                  onChange={(enterBehavior) => save({ enterBehavior })}
                  options={[
                    { value: "steer", label: `Enter steers, ${formatBinding("Mod+Enter")} queues` },
                    { value: "queue", label: `Enter queues, ${formatBinding("Mod+Enter")} steers` },
                  ]}
                />
              </Row>
              <Row label="Automatic chat titles" description="Ask the model for a short title after the first reply.">
                <Switch checked={settings.autoTitle} onChange={(autoTitle) => save({ autoTitle })} />
              </Row>
            </Section>

            <Section id="Models" title="Models" description="Hearth runs models through your local Ollama server.">
              <Field label="Ollama URL">
                <BufferedInput value={settings.ollamaUrl} onCommit={(ollamaUrl) => save({ ollamaUrl })} />
              </Field>
              <Field label="Default model" hint="Used for new chats.">
                <Select value={settings.defaultModel} onChange={(defaultModel) => save({ defaultModel })} options={modelOptions("First tool-capable model")} />
              </Field>
              <Field label="Reviewer model (Auto mode)" hint="Approves or rejects actions in Auto permission mode. A small, fast model works well.">
                <Select value={settings.reviewerModel} onChange={(reviewerModel) => save({ reviewerModel })} options={modelOptions("Same as the chat model")} />
              </Field>
              <Row label="Context length" description="Tokens of context per request (num_ctx). Higher uses more memory.">
                <NumberInput value={settings.contextLength} min={2048} max={262144} onCommit={(contextLength) => save({ contextLength })} />
              </Row>
            </Section>

            <Section
              id="Image generation"
              title="Image generation"
              description="Lets the agent create images with a local image model (generate_image tool), served by your local image server."
            >
              <Field label="Image model">
                <Select
                  value={settings.imageModel}
                  onChange={(imageModel) => save({ imageModel })}
                  options={[{ value: "", label: "Off — no image generation" }, ...IMAGE_MODELS]}
                />
              </Field>
              {settings.imageModel && (
                <Field label="Image server URL" hint="Must answer POST /generate with a PNG image.">
                  <BufferedInput value={settings.imageServerUrl} placeholder="http://127.0.0.1:8000" onCommit={(imageServerUrl) => save({ imageServerUrl })} />
                </Field>
              )}
            </Section>

            <Section id="Permissions" title="Permissions">
              <Field label="Default mode for new chats">
                <Select
                  value={settings.defaultPermissionMode}
                  onChange={(defaultPermissionMode) => save({ defaultPermissionMode })}
                  options={PERMISSION_MODES.map((m) => ({ value: m.value, label: `${m.label} — ${m.description}` }))}
                />
              </Field>
              <Row label="Command timeout" description="Seconds before a shell command is stopped.">
                <NumberInput value={settings.bashTimeoutSecs} min={5} max={600} onCommit={(bashTimeoutSecs) => save({ bashTimeoutSecs })} />
              </Row>
              <Row label="Max tool rounds" description="Safety limit on consecutive tool steps per message.">
                <NumberInput value={settings.maxToolRounds} min={1} max={500} onCommit={(maxToolRounds) => save({ maxToolRounds })} />
              </Row>
            </Section>

            <Section id="Tools" title="Tools" description="Choose which tools the agent can use. Disabled tools are never offered to the model.">
              {/* generate_image is switched on by picking an image model above. */}
              {TOOL_NAMES.filter((name) => name !== GENERATE_IMAGE).map((name) => (
                <Row key={name} label={toolInfoByName(name).label} description={`${toolInfoByName(name).description}${WRITE_TOOLS.has(name) ? " · needs write permission" : ""}`}>
                  <Switch checked={settings.enabledTools.includes(name)} onChange={(on) => toggleTool(name, on)} label={name} />
                </Row>
              ))}
            </Section>

            <Section id="Web search" title="Web search" description="Web tools can be turned off per chat from the Tools menu in the composer.">
              <Field label="Search provider">
                <Select
                  value={settings.searchProvider}
                  onChange={(searchProvider) => save({ searchProvider })}
                  options={[
                    { value: "duckduckgo", label: "DuckDuckGo — free, no API key" },
                    { value: "searxng", label: "SearXNG — your own instance, fully private" },
                  ]}
                />
              </Field>
              {settings.searchProvider === "searxng" && (
                <Field label="SearXNG URL" hint="The instance must have the JSON format enabled (search.formats: [html, json]).">
                  <BufferedInput value={settings.searxngUrl} placeholder="http://localhost:8080" onCommit={(searxngUrl) => save({ searxngUrl })} />
                </Field>
              )}
            </Section>

            <Section
              id="Browser"
              title="Browser"
              description="Lets the agent use your Chrome — your tabs and sign-ins — through the Hearth Browser Control extension, with a live view in the chat (globe button)."
            >
              <BrowserSection />
            </Section>

            <Section
              id="System prompt"
              title="Global system prompt"
              description="Your instructions for every chat, after the app system prompt and before project instructions and the chat's own prompt. See both in a chat's settings (gear icon)."
            >
              <TextArea
                rows={8}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onBlur={() => prompt !== settings.globalSystemPrompt && save({ globalSystemPrompt: prompt })}
                placeholder="e.g. I'm a backend developer on macOS. Prefer concise answers and TypeScript examples."
                className="font-mono text-[13px]"
              />
            </Section>

            <Section id="Shortcuts" title="Shortcuts" description="Click a shortcut, then press the new key combination. Esc cancels.">
              <ShortcutsSection />
            </Section>
          </div>
        </div>
      </div>
    </div>
  );
}
