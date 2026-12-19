import { describe, expect, it } from "vitest";
import { matchTypeAhead } from "@/lib/typeAhead";

describe("type-ahead matching (item 4.03)", () => {
  const labels = ["Alpha", "Alpine", "Beta", "beta-2", "Café"];
  it("matches buffered prefixes case-insensitively and falls back to contained matches", () => {
    expect(matchTypeAhead(labels, "al", -1).index).toBe(0);
    expect(matchTypeAhead(labels, "alpi", -1).index).toBe(1);
    expect(matchTypeAhead(labels, "2", -1).index).toBe(3);
    expect(matchTypeAhead(labels, "zz", -1).index).toBe(-1);
  });

  it("cycles repeated single-character prefixes", () => {
    expect(matchTypeAhead(labels, "b", -1).index).toBe(2);
    expect(matchTypeAhead(labels, "bb", 2).index).toBe(3);
    expect(matchTypeAhead(labels, "bbb", 3).index).toBe(2);
  });
});
