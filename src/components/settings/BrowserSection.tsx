import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useApp } from "../../store/app";
import { useBrowser } from "../../store/browser";
import { SetupCard } from "../browser/BrowserPanel";
import { Switch, TextInput } from "../ui/fields";

function browserName(userAgent: string | null): string {
  if (!userAgent) return "Chrome";
  if (/Edg\//.test(userAgent)) return "Microsoft Edge";
  if (/Brave/.test(userAgent)) return "Brave";
  const version = userAgent.match(/Chrome\/(\d+)/)?.[1];
  return version ? `Chrome ${version}` : "Chrome";
}

/** Settings → Browser: switch, port, connection status and setup steps. */
export function BrowserSection() {
  const settings = useApp((s) => s.settings);
  const saveSettings = useApp((s) => s.saveSettings);
  const info = useBrowser((s) => s.info);
  const refresh = useBrowser((s) => s.refresh);
  const [port, setPort] = useState(String(settings?.browserPort ?? ""));
  useEffect(() => setPort(String(settings?.browserPort ?? "")), [settings?.browserPort]);
  useEffect(() => void refresh(), [refresh, settings?.browserEnabled, settings?.browserPort]);
  if (!settings) return null;

  const commitPort = () => {
    const n = Math.round(Number(port));
    if (Number.isFinite(n) && n >= 1024 && n <= 65535 && n !== settings.browserPort) void saveSettings({ browserPort: n });
    else setPort(String(settings.browserPort));
  };
  const stale = info?.connected && info.version && info.version !== info.bundledVersion;

  return (
    <>
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-[13.5px] font-medium">Allow browser control</div>
          <div className="mt-0.5 text-[12.5px] text-faint">Reading pages and screenshots are read actions; clicks, typing and scripts follow the chat's permission mode.</div>
        </div>
        <Switch checked={settings.browserEnabled} onChange={(browserEnabled) => void saveSettings({ browserEnabled })} label="browser" />
      </div>
      {settings.browserEnabled && (
        <>
          <div className="flex items-center justify-between gap-6">
            <div>
              <div className="text-[13.5px] font-medium">Port</div>
              <div className="mt-0.5 text-[12.5px] text-faint">Local port (127.0.0.1 only) the extension connects to. Change it in the extension's popup too.</div>
            </div>
            <TextInput type="number" className="w-32 text-right" value={port} min={1024} max={65535} onChange={(e) => setPort(e.target.value)} onBlur={commitPort} />
          </div>
          <div className="rounded-xl border border-border bg-surface-2/50 px-4 py-3 text-[13px]">
            {!info ? (
              <span className="flex items-center gap-2 text-muted"><Loader2 size={14} className="animate-spin" /> Checking…</span>
            ) : info.error ? (
              <span className="flex items-start gap-2 text-danger"><AlertTriangle size={15} className="mt-0.5 shrink-0" /> {info.error}</span>
            ) : info.connected ? (
              <div className="space-y-1">
                <span className="flex items-center gap-2 text-success">
                  <CheckCircle2 size={15} /> Connected to {browserName(info.userAgent)} · extension {info.version}
                  {info.paused && <span className="text-danger">· paused in the extension</span>}
                </span>
                {(stale || info.outdated) && (
                  <span className="flex items-start gap-2 text-[12.5px] text-accent-text">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                    This Hearth ships extension {info.bundledVersion}: click the reload icon of Hearth Browser Control in chrome://extensions to update it.
                  </span>
                )}
              </div>
            ) : (
              <span className="flex items-center gap-2 text-muted"><Loader2 size={14} className="animate-spin" /> Listening on port {info.port}, waiting for the extension…</span>
            )}
          </div>
          {info && !info.connected && !info.error && <SetupCard dir={info.extensionDir} error={null} embedded />}
        </>
      )}
    </>
  );
}
