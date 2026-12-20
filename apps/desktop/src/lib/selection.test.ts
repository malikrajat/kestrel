import { describe, expect, it } from "vitest";
import {
  invertSelection,
  itemsInMarquee,
  moveSelectionTo,
  normalizeRect,
  rangeSelection,
  reconcileSelection,
  toggleSelection,
  unionOrderedSelection,
} from "@/lib/selection";

describe("unified selection helpers", () => {
  it("inverts and reconciles selections", () => {
    expect(invertSelection(["a", "b", "c"], ["b"])).toEqual(["a", "c"]);
    expect(invertSelection(["a", "b"], ["a", "b"])).toEqual([]);
    expect(reconcileSelection(["a", "gone", "c"], ["a", "b", "c"])).toEqual({
      selection: ["a", "c"],
      changed: true,
    });
    expect(reconcileSelection(["a"], ["a"]).changed).toBe(false);
  });

  it("unions selections in visual order for Ctrl+Shift+Click", () => {
    expect(unionOrderedSelection(["a", "b", "c", "d"], ["b"], ["d", "a"])).toEqual(["a", "b", "d"]);
  });

  it("toggles individual items and computes contiguous ranges", () => {
    expect(toggleSelection(["a"], "b")).toEqual({ selection: ["a", "b"], selected: true });
    expect(toggleSelection(["a", "b"], "a")).toEqual({ selection: ["b"], selected: false });
    const forward = rangeSelection(["a", "b", "c", "d"], "b", "d");
    expect(forward).toEqual({ selection: ["b", "c", "d"], anchorId: "b" });
    const backward = rangeSelection(["a", "b", "c", "d"], "c", "a");
    expect(backward).toEqual({ selection: ["a", "b", "c"], anchorId: "c" });
  });

  it("handles extend, focus-only and replace movement modes", () => {
    const tab = { selection: ["b"], anchorId: "b", activeId: "b" };
    expect(moveSelectionTo(tab, ["a", "b", "c"], "c", { extend: true })).toEqual({
      selection: ["b", "c"],
      anchorId: "b",
      activeId: "c",
    });
    expect(moveSelectionTo(tab, ["a", "b", "c"], "c", { extend: false, focusOnly: true })).toEqual({
      selection: ["b"],
      anchorId: "b",
      activeId: "c",
    });
    expect(moveSelectionTo(tab, ["a", "b", "c"], "c", { extend: false })).toEqual({
      selection: ["c"],
      anchorId: "c",
      activeId: "c",
    });
  });

  it("normalizes marquee rectangles and intersects item boxes", () => {
    const rect = normalizeRect(100, 80, 20, 10);
    expect(rect).toEqual({ left: 20, top: 10, right: 100, bottom: 80 });
    const hits = itemsInMarquee(rect, [
      { id: "inside", left: 30, top: 20, right: 60, bottom: 60 },
      { id: "outside", left: 200, top: 20, right: 240, bottom: 60 },
      { id: "edge", left: 90, top: 70, right: 130, bottom: 110 },
    ]);
    expect(hits).toEqual(["inside", "edge"]);
    expect(itemsInMarquee(normalizeRect(5, 5, 6, 6), [])).toEqual([]);
  });
});
