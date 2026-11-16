import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import type { AgentEvent } from "../lib/types";
import { useChats } from "../store/chat";

/** Subscribes once to the agent event stream coming from Rust. */
export function useAgentEvents() {
  useEffect(() => {
    const unlisten = listen<AgentEvent>("agent-event", (e) => useChats.getState().handleEvent(e.payload));
    void useChats.getState().syncRuntime();
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);
}
