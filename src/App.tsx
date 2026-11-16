import { useEffect } from "react";
import { ChatView } from "./components/chat/ChatView";
import { ProjectModal } from "./components/modals/ProjectModal";
import { SearchModal } from "./components/search/SearchModal";
import { Welcome } from "./components/onboarding/Welcome";
import { SettingsView } from "./components/settings/SettingsView";
import { Sidebar } from "./components/sidebar/Sidebar";
import { useAgentEvents } from "./hooks/useAgentEvents";
import { useOllamaStatus } from "./hooks/useOllamaStatus";
import { useZoom } from "./hooks/useZoom";
import { useApp } from "./store/app";

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const app = useApp.getState();
      if (e.key === "n") {
        e.preventDefault();
        app.newChat();
      } else if (e.key === "k") {
        e.preventDefault();
        app.setSearchOpen(!app.searchOpen);
      } else if (e.key === ",") {
        e.preventDefault();
        app.setView({ kind: "settings" });
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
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
      <ProjectModal />
      <SearchModal />
    </div>
  );
}
