import { describe, expect, it } from "vitest";
import { entryIconCategory } from "@/lib/entryIcons";
import type { Entry } from "@/lib/ipc/types";

function entry(patch: Partial<Entry>): Pick<Entry, "kind" | "extension" | "name"> {
  return {
    kind: "file",
    name: patch.name ?? "file",
    extension: patch.extension,
    ...patch,
  };
}

describe("entryIconCategory", () => {
  it("classifies common Explorer item types into distinct categories", () => {
    expect(entryIconCategory(entry({ kind: "folder", name: "Projects" }))).toBe("folder");
    expect(entryIconCategory(entry({ name: "readme.txt", extension: "txt" }))).toBe("document");
    expect(entryIconCategory(entry({ name: "report.pdf", extension: "pdf" }))).toBe("pdf");
    expect(entryIconCategory(entry({ name: "budget.xlsx", extension: "xlsx" }))).toBe(
      "spreadsheet",
    );
    expect(entryIconCategory(entry({ name: "pitch.pptx", extension: "pptx" }))).toBe(
      "presentation",
    );
    expect(entryIconCategory(entry({ name: "setup.exe", extension: "exe" }))).toBe("executable");
    expect(entryIconCategory(entry({ name: "archive.zip", extension: "zip" }))).toBe("archive");
    expect(entryIconCategory(entry({ name: "photo2.png", extension: "png" }))).toBe("image");
    expect(entryIconCategory(entry({ name: "clip.mp4", extension: "mp4" }))).toBe("video");
    expect(entryIconCategory(entry({ name: "song1.mp3", extension: "mp3" }))).toBe("audio");
    expect(entryIconCategory(entry({ name: "main.ts", extension: "ts" }))).toBe("code");
    expect(entryIconCategory(entry({ name: "unknown.xyz", extension: "xyz" }))).toBe("file");
    expect(entryIconCategory(entry({ name: "LICENSE" }))).toBe("file");
  });

  it("handles special entry kinds and extension fallbacks", () => {
    expect(entryIconCategory(entry({ kind: "archive", name: "bundle" }))).toBe("archive");
    expect(entryIconCategory(entry({ kind: "drive", name: "C:" }))).toBe("drive");
    expect(entryIconCategory(entry({ kind: "share", name: "share" }))).toBe("network");
    expect(entryIconCategory(entry({ kind: "symlink", name: "link" }))).toBe("shortcut");
    expect(entryIconCategory(entry({ name: "archive.zip" }))).toBe("archive");
    expect(entryIconCategory(entry({ name: "photo.PNG", extension: ".PNG" }))).toBe("image");
  });
});
