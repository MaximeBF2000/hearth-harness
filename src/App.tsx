import { useEffect } from "react";
import { BrowserPanel } from "./components/browser/BrowserPanel";
import { ChatView } from "./components/chat/ChatView";
import { ProjectModal } from "./components/modals/ProjectModal";
import { SearchModal } from "./components/search/SearchModal";
import { Welcome } from "./components/onboarding/Welcome";
import { SettingsView } from "./components/settings/SettingsView";
import { Sidebar } from "./components/sidebar/Sidebar";
import { TerminalPanel } from "./components/terminal/TerminalPanel";
import { useAgentEvents } from "./hooks/useAgentEvents";
import { useBrowserEvents } from "./hooks/useBrowserEvents";
import { useOllamaStatus } from "./hooks/useOllamaStatus";
import { useZoom } from "./hooks/useZoom";
import { matchShortcut, shortcutRecording, type ShortcutAction } from "./lib/shortcuts";
import { useApp } from "./store/app";

function runShortcut(action: ShortcutAction) {
  const app = useApp.getState();
  switch (action) {
    case "newChat":
      return app.newChat();
    case "search":
      return app.setSearchOpen(!app.searchOpen);
    case "settings":
      return app.setView({ kind: "settings" });
    case "toggleTheme":
      return app.toggleTheme();
    case "toggleTerminal":
      return app.setTerminalOpen(!app.terminalOpen);
    case "toggleBrowser":
      return app.setBrowserOpen(!app.browserOpen);
  }
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shortcutRecording.active || e.repeat) return;
      const action = matchShortcut(e, useApp.getState().settings?.shortcuts);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      runShortcut(action);
    };
    // Capture phase: shortcuts work even while the terminal has focus.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);
}

function MainView() {
  const view = useApp((s) => s.view);
  switch (view.kind) {
    case "home":
      return <Welcome />;
    case "settings":
      return <SettingsView />;
    case "new":
      return <ChatView chatId={null} projectId={view.projectId} />;
    case "chat":
      return <ChatView chatId={view.chatId} projectId={null} />;
  }
}

export default function App() {
  const ready = useApp((s) => s.ready);
  useAgentEvents();
  useBrowserEvents();
  useOllamaStatus();
  useShortcuts();
  useZoom();

  useEffect(() => {
    void useApp.getState().init();
  }, []);

  if (!ready) return <div className="h-full bg-bg" />;
  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="min-w-0 flex-1">
        <MainView />
      </main>
      <TerminalPanel />
      <BrowserPanel />
      <ProjectModal />
      <SearchModal />
    </div>
  );
}
