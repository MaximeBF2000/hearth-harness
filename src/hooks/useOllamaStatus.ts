import { useEffect } from "react";
import { useApp } from "../store/app";

const POLL_INTERVAL_MS = 5000;

/** Polls Ollama so the status indicator and model list stay current. */
export function useOllamaStatus() {
  useEffect(() => {
    const timer = setInterval(() => void useApp.getState().refreshStatus(), POLL_INTERVAL_MS);
    const onFocus = () => void useApp.getState().refreshModels();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);
}
