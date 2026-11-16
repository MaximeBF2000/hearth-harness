import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect } from "react";

const ZOOM_STORAGE_KEY = "hearth.zoom";
const DEFAULT_ZOOM = 1;
const ZOOM_STEP = 0.1;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;

function loadZoom(): number {
  try {
    const saved = Number(localStorage.getItem(ZOOM_STORAGE_KEY));
    return saved >= MIN_ZOOM && saved <= MAX_ZOOM ? saved : DEFAULT_ZOOM;
  } catch {
    return DEFAULT_ZOOM;
  }
}

function applyZoom(zoom: number) {
  try {
    localStorage.setItem(ZOOM_STORAGE_KEY, String(zoom));
  } catch {
    // Zoom still applies, it just won't be remembered.
  }
  void getCurrentWebview().setZoom(zoom);
}

/** ⌘+ / ⌘- / ⌘0 (Ctrl on Windows/Linux) zoom the whole interface; the level is remembered. */
export function useZoom() {
  useEffect(() => {
    let zoom = loadZoom();
    if (zoom !== DEFAULT_ZOOM) applyZoom(zoom);

    const setZoom = (next: number) => {
      // Round to avoid drifting values like 1.2000000000000002.
      zoom = Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)) * 100) / 100;
      applyZoom(zoom);
    };

    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (e.key === "=" || e.key === "+") setZoom(zoom + ZOOM_STEP);
      else if (e.key === "-" || e.key === "_") setZoom(zoom - ZOOM_STEP);
      else if (e.key === "0") setZoom(DEFAULT_ZOOM);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
