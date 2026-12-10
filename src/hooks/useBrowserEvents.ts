import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import type { BrowserEvent } from "../lib/types";
import { useBrowser } from "../store/browser";

/** Subscribes once to the browser extension's events (status, tabs, preview frames). */
export function useBrowserEvents() {
  useEffect(() => {
    const unlisten = listen<BrowserEvent>("browser-event", (e) => useBrowser.getState().handleEvent(e.payload));
    void useBrowser.getState().refresh();
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);
}
