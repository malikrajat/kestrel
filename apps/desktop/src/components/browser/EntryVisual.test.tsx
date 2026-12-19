import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { EntryVisual } from "@/components/browser/EntryVisual";
import type { Entry } from "@/lib/ipc/types";
import { resetResourceState } from "@/stores/resources";

function makeEntry(patch: Partial<Entry>): Entry {
  return {
    id: patch.name ?? "item",
    location: { provider: "local", path: patch.id ?? "C:\\items", display: "items" },
    name: patch.name ?? "item",
    kind: "file",
    hidden: false,
    readOnly: false,
    isSystem: false,
    isSymlink: false,
    ...patch,
  };
}

function renderIcon(entry: Entry) {
  return render(<EntryVisual entry={entry} sizePx={16} previewEnabled={false} forceIcon />);
}

describe("EntryVisual fallback icons", () => {
  beforeEach(() => {
    resetResourceState();
  });

  it("shows distinct Explorer-aligned glyph categories for folders, files and apps", () => {
    const cases: Array<[Entry, string]> = [
      [makeEntry({ kind: "folder", name: "Projects" }), "folder"],
      [makeEntry({ name: "notes.txt", extension: "txt", id: "C:\\items\\notes.txt" }), "document"],
      [
        makeEntry({ name: "budget.xlsx", extension: "xlsx", id: "C:\\items\\budget.xlsx" }),
        "spreadsheet",
      ],
      [
        makeEntry({ name: "setup.exe", extension: "exe", id: "C:\\items\\setup.exe" }),
        "executable",
      ],
      [
        makeEntry({ name: "archive.zip", extension: "zip", id: "C:\\items\\archive.zip" }),
        "archive",
      ],
      [makeEntry({ name: "photo.png", extension: "png", id: "C:\\items\\photo.png" }), "image"],
      [makeEntry({ name: "clip.mp4", extension: "mp4", id: "C:\\items\\clip.mp4" }), "video"],
      [makeEntry({ name: "song.mp3", extension: "mp3", id: "C:\\items\\song.mp3" }), "audio"],
      [makeEntry({ name: "report.pdf", extension: "pdf", id: "C:\\items\\report.pdf" }), "pdf"],
      [makeEntry({ name: "main.py", extension: "py", id: "C:\\items\\main.py" }), "code"],
      [makeEntry({ name: "data.xyz", extension: "xyz", id: "C:\\items\\data.xyz" }), "file"],
    ];
    for (const [entry, expected] of cases) {
      const { unmount } = renderIcon(entry);
      const fallback = screen.getByTestId("entry-fallback-icon");
      expect(fallback).toHaveAttribute("data-icon-category", expected);
      expect(screen.queryByTestId("entry-badge-cloud")).not.toBeInTheDocument();
      unmount();
    }
  });
});
