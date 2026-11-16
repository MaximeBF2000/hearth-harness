import type { Message, ToolCall } from "../../lib/types";

export type Turn =
  | { kind: "user"; message: Message }
  | { kind: "assistant"; id: string; messages: Message[] };

/** Groups the flat message list into user turns and assistant turns (replies + tool runs). */
export function buildTurns(messages: Message[]): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      turns.push({ kind: "user", message });
      continue;
    }
    const last = turns[turns.length - 1];
    if (last?.kind === "assistant") last.messages.push(message);
    else turns.push({ kind: "assistant", id: message.id, messages: [message] });
  }
  return turns;
}

/** Tool results indexed by the id of the call that produced them. */
export function indexResults(messages: Message[]): Map<string, Message> {
  const map = new Map<string, Message>();
  for (const m of messages) if (m.role === "tool" && m.toolCallId) map.set(m.toolCallId, m);
  return map;
}

export type CallGroup = { kind: "reads"; calls: ToolCall[] } | { kind: "single"; call: ToolCall };

/** Groups consecutive successful-looking read_file calls so they render as one card. */
export function groupCalls(calls: ToolCall[]): CallGroup[] {
  const groups: CallGroup[] = [];
  for (const call of calls) {
    const last = groups[groups.length - 1];
    if (call.name === "read_file" && last?.kind === "reads") last.calls.push(call);
    else if (call.name === "read_file") groups.push({ kind: "reads", calls: [call] });
    else groups.push({ kind: "single", call });
  }
  return groups;
}

/** All visible text of an assistant turn, for copying. */
export function turnText(messages: Message[]): string {
  return messages
    .filter((m) => m.role === "assistant" && m.content)
    .map((m) => m.content)
    .join("\n\n");
}
