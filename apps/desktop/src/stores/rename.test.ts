import { describe, expect, it } from "vitest";
import type { Entry } from "@/lib/ipc/types";
import { extensionChanged, validateEntryName } from "@/stores/rename";

function entry(name: string, kind: Entry["kind"] = "file"): Entry {
  return {
    id: `/tmp/${name}`,
    location: { provider: "local", path: "/tmp", display: "/tmp" },
    name,
    kind,
    hidden: false,
    readOnly: false,
    isSystem: false,
    isSymlink: false,
  };
}

describe("rename validation matrix (Phase 6 item 6.04)", () => {
  const target = entry("notes.txt");
  const existing = [target, entry("Projects", "folder"), entry("café.txt")];

  it("rejects empty, invalid, duplicate and unchanged-style names", () => {
    expect(validateEntryName("", target, existing, "local", "windows")).toMatch(/required/);
    expect(validateEntryName("   ", target, existing, "local", "linux")).toMatch(/required/);
    expect(validateEntryName("bad/name", target, existing, "local", "windows")).toMatch(
      /not allowed/,
    );
    expect(validateEntryName("Projects", target, existing, "local", "windows")).toMatch(
      /already exists/,
    );
    expect(validateEntryName("PROJECTS", target, existing, "local", "linux")).toBeNull();
    expect(validateEntryName("PROJECTS", target, existing, "local", "windows")).toMatch(
      /already exists/,
    );
    // Unicode normalization collision on case-insensitive FS.
    expect(validateEntryName("cafe\u0301.txt", target, existing, "local", "windows")).toMatch(
      /already exists/,
    );
  });

  it("applies Windows reserved names, trailing dot/space and invalid characters", () => {
    for (const name of ["CON", "nul.txt", "COM1", "trailing.", "trailing ", "a<b", "a:b", "a*b"]) {
      expect(validateEntryName(name, target, existing, "local", "windows")).not.toBeNull();
    }
    expect(validateEntryName("a".repeat(256), target, existing, "local", "windows")).toMatch(
      /too long/,
    );
    // Linux allows most Windows-invalid characters and trailing dots/spaces.
    expect(validateEntryName("notes: draft", target, existing, "local", "linux")).toBeNull();
    expect(validateEntryName("trailing.", target, existing, "local", "linux")).toBeNull();
    // Linux enforces slash, NUL and byte length.
    expect(validateEntryName("bad/name", target, existing, "local", "linux")).toMatch(
      /not allowed/,
    );
    expect(validateEntryName(`${"é".repeat(130)}`, target, existing, "local", "linux")).toMatch(
      /too long/,
    );
  });

  it("detects extension changes for the Finder-style warning", () => {
    expect(extensionChanged("report.txt", "report.pdf")).toBe(true);
    expect(extensionChanged("report.txt", "report.TXT")).toBe(false);
    expect(extensionChanged("report.txt", "report")).toBe(true);
    expect(extensionChanged("report", "report.txt")).toBe(true);
    expect(extensionChanged("notes", "notes2")).toBe(false);
    expect(extensionChanged("archive.tar.gz", "archive.tar.zip")).toBe(true);
  });
});
