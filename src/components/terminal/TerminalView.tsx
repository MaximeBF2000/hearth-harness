import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { api, errorMessage } from "../../lib/api";
import type { Theme } from "../../lib/types";

const DARK: ITheme = {
  background: "#0b0d12",
  foreground: "#e8e8ec",
  cursor: "#f0b13c",
  cursorAccent: "#0b0d12",
  selectionBackground: "#f0b13c44",
  black: "#1b1f2a",
  brightBlack: "#6d7382",
};
const LIGHT: ITheme = {
  background: "#fbfaf7",
  foreground: "#1d1b18",
  cursor: "#b27609",
  cursorAccent: "#fbfaf7",
  selectionBackground: "#f0b13c55",
  black: "#1d1b18",
  white: "#9a958c",
  brightWhite: "#6b6760",
  yellow: "#a06a00",
  brightYellow: "#b27609",
};

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

interface TerminalViewProps {
  projectId: string | null;
  visible: boolean;
  theme: Theme;
  onCwd: (cwd: string) => void;
  onExit: () => void;
}

/** One shell session rendered with xterm.js. It lives as long as the component is mounted. */
export function TerminalView({ projectId, visible, theme, onCwd, onExit }: TerminalViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const callbacks = useRef({ onCwd, onExit });
  callbacks.current = { onCwd, onExit };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      fontFamily: '"SF Mono", Menlo, Monaco, "Cascadia Code", monospace',
      fontSize: 12.5,
      lineHeight: 1.25,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
      macOptionIsMeta: true,
      theme: theme === "light" ? LIGHT : DARK,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;
    // ⌘/Ctrl shortcuts belong to the app (e.g. ⌘J closes the terminal), except copy/paste.
    term.attachCustomKeyEventHandler((e) => !(e.metaKey && !["c", "v", "a"].includes(e.key.toLowerCase())));
    try {
      fit.fit();
    } catch {
      // Not laid out yet; the resize observer fits it later.
    }

    let sessionId: string | null = null;
    let disposed = false;
    const unlisten: Array<() => void> = [];

    void (async () => {
      unlisten.push(
        await listen<{ id: string; data: string }>("terminal-output", ({ payload }) => {
          if (payload.id === sessionId) term.write(decodeBase64(payload.data));
        }),
        await listen<{ id: string }>("terminal-exit", ({ payload }) => {
          if (payload.id !== sessionId) return;
          sessionId = null;
          term.write("\r\n\x1b[2m[Process exited]\x1b[0m\r\n");
          callbacks.current.onExit();
        }),
      );
      try {
        const info = await api.terminalOpen(projectId, term.cols, term.rows);
        if (disposed) return void api.terminalClose(info.id);
        sessionId = info.id;
        callbacks.current.onCwd(info.cwd);
      } catch (e) {
        term.write(`\x1b[31m${errorMessage(e)}\x1b[0m\r\n`);
      }
    })();

    const input = term.onData((data) => sessionId && void api.terminalWrite(sessionId, data));
    const resize = term.onResize(({ cols, rows }) => sessionId && void api.terminalResize(sessionId, cols, rows));
    const observer = new ResizeObserver(() => {
      if (host.offsetParent === null) return; // hidden
      try {
        fit.fit();
      } catch {
        // Ignore transient layout states.
      }
    });
    observer.observe(host);

    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      resize.dispose();
      unlisten.forEach((u) => u());
      if (sessionId) void api.terminalClose(sessionId);
      term.dispose();
    };
    // The session is bound to its project for its whole life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = theme === "light" ? LIGHT : DARK;
  }, [theme]);

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
      } catch {
        // Ignore transient layout states.
      }
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  return (
    <div
      className="terminal-host h-full w-full px-3 py-2"
      style={{ display: visible ? "block" : "none", background: theme === "light" ? LIGHT.background : DARK.background }}
      ref={hostRef}
    />
  );
}
