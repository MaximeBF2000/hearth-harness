import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { AppWindow, Check, Copy, ExternalLink, Globe, Hand, Loader2, Lock, MousePointer2, PauseCircle, Plug, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import { formatBinding, resolveBindings } from "../../lib/shortcuts";
import type { BrowserTab } from "../../lib/types";
import { selectCurrentChatId, useApp } from "../../store/app";
import { useBrowser } from "../../store/browser";
import { useChats } from "../../store/chat";
import { Button, IconButton } from "../ui/Button";

const WIDTH_STORAGE_KEY = "hearth.browserWidth";
const DEFAULT_WIDTH = 560;
const MIN_WIDTH = 360;
const MIN_MAIN_WIDTH = 420;
const SIDEBAR_WIDTH = 264;

function loadWidth(): number {
  const saved = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
  return saved >= MIN_WIDTH ? saved : DEFAULT_WIDTH;
}

function host(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

function Favicon({ tab, size = 14 }: { tab: BrowserTab; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (!tab.favIconUrl || broken || tab.favIconUrl.startsWith("chrome")) return <Globe size={size} className="shrink-0 text-faint" />;
  return <img src={tab.favIconUrl} alt="" width={size} height={size} className="shrink-0 rounded-sm" onError={() => setBroken(true)} />;
}

/** One-time setup: load the extension unpacked in Chrome. */
export function SetupCard({ dir, error, embedded = false }: { dir: string; error: string | null; embedded?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await writeText(dir);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const step = (n: number, body: React.ReactNode) => (
    <li className="flex gap-3">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-bold text-accent-text">{n}</span>
      <div className="min-w-0 flex-1 text-[13px] leading-relaxed text-muted">{body}</div>
    </li>
  );
  return (
    <div className={cn("rounded-2xl border border-border bg-surface p-5", !embedded && "m-5")}>
      <div className="flex items-center gap-2.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
          <Plug size={18} />
        </span>
        <div>
          <div className="text-[14.5px] font-semibold">Connect Chrome</div>
          <div className="text-[12.5px] text-faint">Let the agent see and use your browser tabs.</div>
        </div>
      </div>
      {error && <p className="mt-4 rounded-lg bg-danger-soft px-3 py-2 text-[12.5px] text-danger">{error}</p>}
      <ol className="mt-5 space-y-3.5">
        {step(1, <>Open <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[12px] text-fg">chrome://extensions</code> in Chrome and turn on <b className="text-fg">Developer mode</b> (top right).</>)}
        {step(
          2,
          <>
            Click <b className="text-fg">Load unpacked</b> and choose this folder:
            <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-border bg-code-bg py-1.5 pl-2.5 pr-1.5">
              <span className="selectable min-w-0 flex-1 truncate font-mono text-[11.5px] text-fg" title={dir}>{dir}</span>
              <IconButton label={copied ? "Copied" : "Copy path"} onClick={() => void copy()}>
                {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
              </IconButton>
              <IconButton label="Show in Finder" onClick={() => void revealItemInDir(`${dir}/manifest.json`)}>
                <ExternalLink size={14} />
              </IconButton>
            </div>
            <span className="mt-1.5 block text-[12px] text-faint">Tip: in the file picker, ⌘⇧G lets you paste the path.</span>
          </>,
        )}
        {step(3, <>That's it: <b className="text-fg">Hearth Browser Control</b> connects by itself whenever Hearth is running. Pin it to see its status.</>)}
      </ol>
    </div>
  );
}

function EmptyState({ icon: Icon, title, children }: { icon: typeof Globe; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-8 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-2 text-faint">
        <Icon size={22} />
      </span>
      <div className="mt-3 text-[14px] font-semibold">{title}</div>
      {children && <div className="mt-1 max-w-[320px] text-[12.5px] leading-relaxed text-muted">{children}</div>}
    </div>
  );
}

/** What the agent is doing, from the extension, or the running browser tool. */
function useActivity(chatId: string | null): { working: boolean; label: string } {
  const activity = useBrowser((s) => (chatId ? s.activity[chatId] : undefined));
  const running = useChats((s) => (chatId ? !!s.running[chatId] : false));
  const awaiting = useChats((s) =>
    chatId ? Object.values(s.approvals).some((a) => a.chatId === chatId && a.toolCall.name.startsWith("browser_")) : false,
  );
  if (awaiting) return { working: true, label: "Waiting for your approval" };
  if (!running) return { working: false, label: "" };
  return { working: true, label: activity?.working && activity.label && activity.label !== "Working…" ? activity.label : "Thinking…" };
}

function LivePreview({ chatId, tabs, current }: { chatId: string; tabs: BrowserTab[]; current: number | null }) {
  const frame = useBrowser((s) => s.frames[chatId]);
  const stopped = useBrowser((s) => s.stopped[chatId]);
  const activity = useActivity(chatId);
  const tab = tabs.find((t) => t.id === current) ?? tabs[0];
  const showFrame = frame && (!tab || frame.tabId === tab.id);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {tabs.length > 1 && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-3 py-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => void api.browserFocusTab(chatId, t.id)}
              title={`${t.title}\n${t.url}\nClick to show it in Chrome`}
              className={cn(
                "flex h-7 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px]",
                t.id === tab?.id ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface-2/60",
              )}
            >
              <Favicon tab={t} size={13} />
              <span className="truncate">{t.title || host(t.url) || "New tab"}</span>
            </button>
          ))}
        </div>
      )}
      {tab && (
        <div className="flex shrink-0 items-center gap-2 px-3 pt-3">
          <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-surface px-2.5">
            {tab.loading ? <Loader2 size={13} className="shrink-0 animate-spin text-faint" /> : tab.url.startsWith("https:") ? <Lock size={12} className="shrink-0 text-faint" /> : <Globe size={13} className="shrink-0 text-faint" />}
            <span className="selectable min-w-0 flex-1 truncate text-[12.5px]" title={tab.url}>
              <span className="text-fg">{host(tab.url)}</span>
              <span className="text-faint">{tab.url.replace(/^[a-z]+:\/\/[^/]+/, "").replace(/^\/$/, "")}</span>
            </span>
          </div>
        </div>
      )}
      <div className="relative min-h-0 flex-1 p-3">
        <div
          className={cn(
            "relative flex h-full items-center justify-center overflow-hidden rounded-xl border bg-surface-2 transition-shadow",
            activity.working ? "border-accent/60 shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_18%,transparent)]" : "border-border",
          )}
        >
          {showFrame ? (
            <img src={frame.src} alt={`Live view of ${tab?.title ?? "the tab"}`} className="max-h-full max-w-full object-contain" draggable={false} />
          ) : (
            <div className="flex flex-col items-center gap-2 text-[12.5px] text-faint">
              <Loader2 size={18} className="animate-spin" /> Connecting to the tab…
            </div>
          )}
          {(activity.working || stopped) && (
            <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3">
              <div className="flex max-w-full items-center gap-2 rounded-full border border-white/10 bg-[#11131a]/90 px-3 py-1.5 text-[12px] text-[#e8e8ec] shadow-pop backdrop-blur">
                {stopped ? (
                  <>
                    <Hand size={13} className="shrink-0 text-accent" /> You took over this tab
                  </>
                ) : (
                  <>
                    <span className="relative flex h-2 w-2 shrink-0">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-60" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
                    </span>
                    <MousePointer2 size={12} className="shrink-0 text-accent" />
                    <span className="truncate">{activity.label}</span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2.5">
        <span className="truncate text-[12px] text-faint">
          {tabs.length} tab{tabs.length === 1 ? "" : "s"} in the “Hearth” group
        </span>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" onClick={() => void api.browserFocusTab(chatId, tab?.id)}>
            <AppWindow size={13} /> Show in Chrome
          </Button>
          {activity.working && (
            <Button size="sm" variant="danger" onClick={() => void api.browserTakeOver(chatId)} title="Stop the agent and take over the tab">
              <Hand size={13} /> Take over
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Side panel showing the browser tabs the current chat controls, live. */
export function BrowserPanel() {
  const open = useApp((s) => s.browserOpen);
  const setOpen = useApp((s) => s.setBrowserOpen);
  const setView = useApp((s) => s.setView);
  const binding = useApp((s) => resolveBindings(s.settings?.shortcuts).toggleBrowser);
  const chatId = useApp(selectCurrentChatId);
  const info = useBrowser((s) => s.info);
  const session = useBrowser((s) => (chatId ? s.sessions[chatId] : undefined));
  const loadTabs = useBrowser((s) => s.loadTabs);
  const connected = !!info?.connected;
  const hasTabs = (session?.tabs.length ?? 0) > 0;

  const [width, setWidth] = useState(loadWidth);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const shownWidth = Math.max(MIN_WIDTH, Math.min(width, windowWidth - SIDEBAR_WIDTH - MIN_MAIN_WIDTH));

  useEffect(() => {
    if (open && connected && chatId) void loadTabs(chatId);
  }, [open, connected, chatId, loadTabs]);

  // Stream the chat's current tab while the panel shows it.
  useEffect(() => {
    if (!open || !connected || !chatId || !hasTabs) return;
    void api.browserPreview(chatId, true).catch(() => {});
    return () => void api.browserPreview(chatId, false).catch(() => {});
  }, [open, connected, chatId, hasTabs, session?.current]);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const max = window.innerWidth - MIN_MAIN_WIDTH - SIDEBAR_WIDTH;
      setWidth(Math.round(Math.min(Math.max(window.innerWidth - ev.clientX, MIN_WIDTH), Math.max(max, MIN_WIDTH))));
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      setWidth((w) => {
        localStorage.setItem(WIDTH_STORAGE_KEY, String(w));
        return w;
      });
    };
    document.body.style.cursor = "col-resize";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  if (!open) return null;

  const subtitle = !info?.listening
    ? "Browser control is off"
    : connected
      ? `Chrome connected${info.version ? ` · extension ${info.version}` : ""}`
      : "Waiting for Chrome";

  let body: React.ReactNode;
  if (!info?.listening) {
    body = (
      <EmptyState icon={Plug} title={info?.error ? "Browser control could not start" : "Browser control is off"}>
        {info?.error ?? "Turn it on in Settings → Browser to let the agent use Chrome."}
        <div className="mt-3">
          <Button size="sm" onClick={() => setView({ kind: "settings" })}>Open Settings</Button>
        </div>
      </EmptyState>
    );
  } else if (!connected) {
    body = <SetupCard dir={info.extensionDir} error={null} />;
  } else if (info.paused) {
    body = <EmptyState icon={PauseCircle} title="Paused in Chrome">Agent control is turned off in the extension's popup. Turn it back on to let the agent use the browser.</EmptyState>;
  } else if (!chatId) {
    body = <EmptyState icon={Globe} title="No chat open">Open a chat to see the tabs it controls.</EmptyState>;
  } else if (!hasTabs) {
    body = (
      <EmptyState icon={Globe} title="Ready to browse">
        Ask the agent to do something on the web — “find the cheapest flight to Lisbon on Google Flights”. It works in background tabs of your Chrome, in an orange “Hearth” group, and you watch it live here.
      </EmptyState>
    );
  } else {
    body = <LivePreview chatId={chatId} tabs={session!.tabs} current={session!.current} />;
  }

  return (
    <aside className="relative flex h-full shrink-0 flex-col border-l border-border bg-sidebar" style={{ width: shownWidth }} aria-label="Browser">
      <div onMouseDown={startResize} className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/30" title="Drag to resize" />
      <header data-tauri-drag-region className="flex h-[76px] shrink-0 items-center gap-2.5 border-b border-border px-4">
        <Globe size={17} className="shrink-0 text-accent-text" />
        <div data-tauri-drag-region className="min-w-0 flex-1">
          <div data-tauri-drag-region className="text-[14px] font-semibold">Browser</div>
          <div className="flex items-center gap-1.5 truncate text-[11.5px] text-faint">
            <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", connected ? (info?.paused ? "bg-danger" : "bg-success") : "bg-faint")} />
            {subtitle}
          </div>
        </div>
        <IconButton label={`Hide browser (${formatBinding(binding)})`} onClick={() => setOpen(false)}>
          <X size={16} />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
    </aside>
  );
}
