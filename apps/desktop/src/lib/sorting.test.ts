import { describe, expect, it } from "vitest";
import type { Entry } from "@/lib/ipc/types";
import { naturalCompare, parseDimensions, sortEntries } from "./sorting";

function entry(partial: Partial<Entry> & { name: string }): Entry {
  return {
    id: `/root/${partial.name}`,
    location: { provider: "local", path: "/root", display: "/root" },
    kind: "file",
    hidden: false,
    readOnly: false,
    isSystem: false,
    isSymlink: false,
    ...partial,
  };
}

const names = (entries: Entry[]) => entries.map((item) => item.name);

describe("sorting engine", () => {
  it("sorts names naturally and handles case/diacritics deterministically", () => {
    const items = [
      entry({ name: "file10.txt" }),
      entry({ name: "file2.txt" }),
      entry({ name: "File1.txt" }),
      entry({ name: "café.txt" }),
      entry({ name: "cafe.txt" }),
      entry({ name: "Äpfel" }),
      entry({ name: "apfel" }),
      entry({ name: "file002.txt" }),
    ];
    const sorted = sortEntries(items, "name", "asc", true);
    expect(names(sorted).indexOf("file2.txt")).toBeLessThan(names(sorted).indexOf("file10.txt"));
    expect(names(sorted).indexOf("File1.txt")).toBeLessThan(names(sorted).indexOf("file2.txt"));
    // Base collation ignores case/diacritics; variant tie-break is deterministic.
    expect(names(sorted).indexOf("cafe.txt")).toBeLessThan(names(sorted).indexOf("café.txt"));
    expect(names(sorted).indexOf("apfel")).toBeLessThan(names(sorted).indexOf("Äpfel"));
    // Sorting is stable across repeated calls and sorting already-sorted input.
    expect(names(sortEntries(sorted, "name", "asc", true))).toEqual(names(sorted));
    expect(naturalCompare("file2", "file10")).toBeLessThan(0);
  });

  it("keeps folders on top in both directions and can interleave them", () => {
    const items = [
      entry({ name: "b-folder", kind: "folder" }),
      entry({ name: "a-file.txt", size: 2 }),
      entry({ name: "a-folder", kind: "folder" }),
      entry({ name: "z-file.txt", size: 1 }),
    ];
    const asc = sortEntries(items, "size", "asc", true);
    expect(names(asc)).toEqual(["a-folder", "b-folder", "z-file.txt", "a-file.txt"]);
    const desc = sortEntries(items, "size", "desc", true);
    expect(names(desc)).toEqual(["a-folder", "b-folder", "a-file.txt", "z-file.txt"]);
    const mixed = sortEntries(items, "name", "asc", false);
    expect(names(mixed)).toEqual(["a-file.txt", "a-folder", "b-folder", "z-file.txt"]);
  });

  it("sorts missing values last regardless of direction and breaks ties by name/id", () => {
    const items = [
      entry({ name: "unknown-size.txt" }),
      entry({ name: "small.txt", size: 2 }),
      entry({ name: "large.txt", size: 20 }),
      entry({ name: "tiny.txt", size: 1 }),
    ];
    expect(names(sortEntries(items, "size", "asc", true))).toEqual([
      "tiny.txt",
      "small.txt",
      "large.txt",
      "unknown-size.txt",
    ]);
    expect(names(sortEntries(items, "size", "desc", true))).toEqual([
      "large.txt",
      "small.txt",
      "tiny.txt",
      "unknown-size.txt",
    ]);
    const ties = [
      entry({ name: "beta.txt", kindLabel: "Text", size: 5 }),
      entry({ name: "alpha.txt", kindLabel: "Text", size: 5 }),
    ];
    expect(names(sortEntries(ties, "kind", "asc", true))).toEqual(["alpha.txt", "beta.txt"]);
    expect(names(sortEntries(ties, "size", "desc", true))).toEqual(["alpha.txt", "beta.txt"]);
  });

  it("supports all metadata sort keys", () => {
    const a = entry({
      name: "a.jpg",
      kindLabel: "JPEG Image",
      extension: "jpg",
      size: 100,
      modifiedMs: 300,
      createdMs: 100,
      addedMs: 200,
      dimensions: "100 × 100",
      durationMs: 5000,
      tags: ["Work"],
      kind: "file",
    });
    const b = entry({
      name: "b.mp3",
      kindLabel: "Audio file",
      extension: "mp3",
      size: 200,
      modifiedMs: 100,
      createdMs: 300,
      addedMs: 100,
      dimensions: "200 × 100",
      durationMs: 9000,
      tags: ["Personal", "Work"],
      kind: "file",
    });
    expect(names(sortEntries([a, b], "modified", "asc", true))).toEqual(["b.mp3", "a.jpg"]);
    expect(names(sortEntries([a, b], "created", "asc", true))).toEqual(["a.jpg", "b.mp3"]);
    expect(names(sortEntries([a, b], "added", "asc", true))).toEqual(["b.mp3", "a.jpg"]);
    expect(names(sortEntries([a, b], "kind", "asc", true))).toEqual(["b.mp3", "a.jpg"]);
    expect(names(sortEntries([a, b], "size", "asc", true))).toEqual(["a.jpg", "b.mp3"]);
    expect(names(sortEntries([a, b], "dimensions", "asc", true))).toEqual(["a.jpg", "b.mp3"]);
    expect(names(sortEntries([a, b], "duration", "asc", true))).toEqual(["a.jpg", "b.mp3"]);
    expect(names(sortEntries([a, b], "tags", "asc", true))).toEqual(["b.mp3", "a.jpg"]);
    expect(names(sortEntries([a, b], "extension", "asc", true))).toEqual(["a.jpg", "b.mp3"]);
    expect(names(sortEntries([a, b], "path", "desc", true))).toEqual(["b.mp3", "a.jpg"]);
    expect(parseDimensions("3840 × 2160")).toBe(3840 * 2160);
    expect(parseDimensions("invalid")).toBeNull();
  });

  it("keeps already sorted input in order and returns a fresh array", () => {
    const sorted = [entry({ name: "a.txt" }), entry({ name: "b.txt" }), entry({ name: "c.txt" })];
    const result = sortEntries(sorted, "name", "asc", true);
    expect(names(result)).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(result).not.toBe(sorted);
    expect(names(sortEntries(result, "name", "desc", true))).toEqual(["c.txt", "b.txt", "a.txt"]);
  });

  it("treats hidden entries as normal items when they are shown", () => {
    const items = [
      entry({ name: "z-visible.txt" }),
      entry({ name: ".hidden", hidden: true }),
      entry({ name: "a-visible.txt" }),
    ];
    expect(names(sortEntries(items, "name", "asc", true))).toEqual([
      ".hidden",
      "a-visible.txt",
      "z-visible.txt",
    ]);
  });
});
