const KB = 1024;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function formatBytes(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < KB * KB) return `${(bytes / KB).toFixed(1)} KB`;
  if (bytes < KB * KB * KB) return `${(bytes / KB / KB).toFixed(1)} MB`;
  return `${(bytes / KB / KB / KB).toFixed(1)} GB`;
}

export function formatDuration(ms: number): string {
  const seconds = ms / MS_PER_SECOND;
  if (seconds < 1) return `${Math.max(ms, 1).toFixed(0)}ms`;
  if (seconds < SECONDS_PER_MINUTE) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  return `${minutes}m ${Math.round(seconds % SECONDS_PER_MINUTE)}s`;
}

export function pluralize(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** File name of a path, for compact display. */
export function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
