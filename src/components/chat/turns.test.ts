import { describe, expect, it } from "vitest";
import type { Message } from "../../lib/types";
import { buildTurns, groupCalls, indexResults, turnText } from "./turns";

let seq = 0;
function msg(role: Message["role"], patch: Partial<Message> = {}): Message {
  return {
    id: `m${++seq}`, chatId: "c", role, content: "", thinking: "", thinkingMs: 0, toolCalls: [],
    toolCallId: null, toolName: null, toolMeta: null, images: [], createdAt: seq, ...patch,
  };
}

describe("buildTurns", () => {
  it("groups assistant replies and tool results into one turn per user message", () => {
    const call = { id: "t1", name: "bash", arguments: {} };
    const messages = [
      msg("user", { content: "hi" }),
      msg("assistant", { toolCalls: [call] }),
      msg("tool", { toolCallId: "t1" }),
      msg("assistant", { content: "done" }),
      msg("user", { content: "again" }),
    ];
    const turns = buildTurns(messages);
    expect(turns.map((t) => t.kind)).toEqual(["user", "assistant", "user"]);
    const assistant = turns[1];
    if (assistant.kind !== "assistant") throw new Error("expected assistant turn");
    expect(assistant.messages).toHaveLength(3);
    expect(indexResults(assistant.messages).get("t1")?.role).toBe("tool");
    expect(turnText(assistant.messages)).toBe("done");
  });
});

describe("groupCalls", () => {
  it("merges consecutive read_file calls only", () => {
    const call = (name: string, id: string) => ({ id, name, arguments: {} });
    const groups = groupCalls([call("read_file", "a"), call("read_file", "b"), call("bash", "c"), call("read_file", "d")]);
    expect(groups.map((g) => (g.kind === "reads" ? g.calls.length : g.call.name))).toEqual([2, "bash", 1]);
  });
});
