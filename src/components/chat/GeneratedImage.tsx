import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { memo, useEffect, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import type { Message, ToolCall } from "../../lib/types";

const PLACEHOLDER_SIZE_PX = 256;

/** Paths of the images created by successful generate_image calls, in call order. */
export function generatedImagePaths(calls: ToolCall[], results: Map<string, Message>): string[] {
  return calls
    .filter((call) => call.name === "generate_image")
    .map((call) => results.get(call.id)?.toolMeta)
    .filter((meta) => meta?.status === "ok" && typeof meta.path === "string")
    .map((meta) => meta!.path as string);
}

/** An image created by the agent, shown in the conversation. */
export const GeneratedImage = memo(function GeneratedImage({ path }: { path: string }) {
  const [data, setData] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.readAttachment(path).then((a) => setData(a.data), (e) => setError(errorMessage(e)));
  }, [path]);

  if (error) return <div className="text-[12.5px] text-danger">{error}</div>;
  if (!data) {
    return <div className="animate-pulse rounded-xl bg-surface-2" style={{ width: PLACEHOLDER_SIZE_PX, height: PLACEHOLDER_SIZE_PX }} />;
  }
  return (
    <button type="button" title="Show in folder" onClick={() => void revealItemInDir(path)} className="block">
      <img src={`data:image/png;base64,${data}`} alt="Generated image" className="max-h-[512px] max-w-full rounded-xl border border-border" />
    </button>
  );
});
