import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyMatch } from "./fuzzy";

describe("fuzzyMatch", () => {
  it("requires the query characters in order", () => {
    expect(fuzzyMatch("cmp", "src/Composer.tsx")).not.toBeNull();
    expect(fuzzyMatch("pmc", "src/Composer.tsx")).toBeNull();
  });

  it("ranks file names and word starts above scattered matches", () => {
    const files = ["src/components/chat/ToolCallCard.tsx", "src/components/chat/Composer.tsx", "src/lib/cn.ts", "src/compose/main.ts"];
    const ranked = fuzzyFilter("composer", files, (f) => f, 10).map((r) => r.item);
    expect(ranked[0]).toBe("src/components/chat/Composer.tsx");
    expect(fuzzyFilter("tcc", files, (f) => f, 10)[0].item).toBe("src/components/chat/ToolCallCard.tsx");
  });

  it("keeps the original order without a query", () => {
    expect(fuzzyFilter("", ["b", "a"], (x) => x, 10).map((r) => r.item)).toEqual(["b", "a"]);
  });
});
