import { describe, expect, it } from "vitest";
import type { Entry } from "@/lib/ipc/types";
import { dateBucket, firstLetterBucket, groupEntries, sizeBucket } from "./grouping";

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

const NOW = new Date(2026, 11, 15, 12, 0, 0).getTime();
const DAY = 86_400_000;

describe("grouping engine", () => {
  it("computes deterministic local-calendar date buckets", () => {
    const today = new Date(2026, 11, 15, 0, 5).getTime();
    expect(dateBucket(today, NOW)).toBe("today");
    expect(dateBucket(NOW + 2 * DAY, NOW)).toBe("today");
    expect(dateBucket(today - DAY, NOW)).toBe("yesterday");
    expect(dateBucket(today - 2 * DAY, NOW)).toBe("prev7");
    expect(dateBucket(today - 7 * DAY, NOW)).toBe("prev7");
    expect(dateBucket(today - 8 * DAY, NOW)).toBe("prev30");
    expect(dateBucket(today - 30 * DAY, NOW)).toBe("prev30");
    expect(dateBucket(today - 31 * DAY, NOW)).toBe("earlier");
    expect(dateBucket(undefined, NOW)).toBe("unknown");
  });

  it("computes size buckets with exact boundaries", () => {
    const MB = 1024 * 1024;
    const GB = 1024 * MB;
    expect(sizeBucket(entry({ name: "f", kind: "folder" }))).toBe("unknown");
    expect(sizeBucket(entry({ name: "f" }))).toBe("unknown");
    expect(sizeBucket(entry({ name: "f", size: 0 }))).toBe("empty");
    expect(sizeBucket(entry({ name: "f", size: 1 }))).toBe("small");
    expect(sizeBucket(entry({ name: "f", size: MB - 1 }))).toBe("small");
    expect(sizeBucket(entry({ name: "f", size: MB }))).toBe("medium");
    expect(sizeBucket(entry({ name: "f", size: 100 * MB - 1 }))).toBe("medium");
    expect(sizeBucket(entry({ name: "f", size: 100 * MB }))).toBe("large");
    expect(sizeBucket(entry({ name: "f", size: GB - 1 }))).toBe("large");
    expect(sizeBucket(entry({ name: "f", size: GB }))).toBe("huge");
  });

  it("returns a single unlabelled group when grouping is disabled", () => {
    const entries = [entry({ name: "a" }), entry({ name: "b" })];
    const groups = groupEntries(entries, "none", NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: "all", label: "" });
    expect(groups[0]?.entries).toHaveLength(2);
    expect(groupEntries([], "none", NOW)).toEqual([]);
  });

  it("groups by date modified in fixed bucket order while preserving order", () => {
    const today = new Date(2026, 11, 15, 0, 5).getTime();
    const entries = [
      entry({ name: "old.txt", modifiedMs: today - 40 * DAY }),
      entry({ name: "b.txt", modifiedMs: today }),
      entry({ name: "a.txt", modifiedMs: today }),
      entry({ name: "week.txt", modifiedMs: today - 3 * DAY }),
      entry({ name: "unknown.txt" }),
    ];
    const groups = groupEntries(entries, "modified", NOW);
    expect(groups.map((group) => group.id)).toEqual([
      "modified:today",
      "modified:prev7",
      "modified:earlier",
      "modified:unknown",
    ]);
    expect(groups[0]?.label).toBe("Today");
    expect(groups[0]?.entries.map((item) => item.name)).toEqual(["b.txt", "a.txt"]);
    expect(groups[1]?.entries.map((item) => item.name)).toEqual(["week.txt"]);
  });

  it("groups created dates, size buckets, tags, first letters, kind and location", () => {
    const entries = [
      entry({
        name: "notes.txt",
        kindLabel: "Text Document",
        createdMs: NOW - 2 * DAY,
        size: 10,
        tags: ["Work"],
      }),
      entry({
        name: "photo.png",
        kindLabel: "PNG Image",
        createdMs: NOW - 40 * DAY,
        size: 2 * 1024 * 1024,
      }),
      entry({
        name: "1file.bin",
        kindLabel: "BIN File",
        kind: "folder",
        tags: ["Personal", "Work"],
      }),
      entry({ name: "café.txt", kindLabel: "Text Document", size: 0, tags: [] }),
    ];
    const created = groupEntries(entries, "created", NOW);
    expect(created.map((group) => group.id)).toEqual([
      "created:prev7",
      "created:earlier",
      "created:unknown",
    ]);
    const sizes = groupEntries(entries, "size", NOW);
    expect(sizes.map((group) => group.id)).toEqual([
      "size:empty",
      "size:small",
      "size:medium",
      "size:unknown",
    ]);
    const tags = groupEntries(entries, "tags", NOW);
    expect(tags.map((group) => group.label)).toEqual(["Personal", "Work", "Untagged"]);
    expect(tags.find((group) => group.label === "Work")?.entries).toHaveLength(2);
    const letters = groupEntries(entries, "firstLetter", NOW);
    expect(letters.map((group) => group.label)).toEqual(
      ["1", "C", "N", "P"].filter((l) => l !== "1").concat("#"),
    );
    expect(firstLetterBucket("café")).toBe("C");
    expect(firstLetterBucket("123abc")).toBe("#");
    expect(firstLetterBucket("")).toBe("#");
    const kind = groupEntries(entries, "kind", NOW);
    expect(kind.map((group) => group.label)).toEqual(["BIN File", "PNG Image", "Text Document"]);
    expect(kind.find((group) => group.label === "Text Document")?.entries).toHaveLength(2);
    const location = groupEntries(entries, "location", NOW);
    expect(location).toHaveLength(1);
    expect(location[0]?.label).toBe("This PC");
  });
});
