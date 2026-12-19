import { describe, expect, it } from "vitest";
import {
  archiveEntryId,
  archiveLocationFor,
  archiveParentTarget,
  archiveUriForPath,
  buildArchivePath,
  defaultExtractFolderName,
  enterNestedArchive,
  isArchiveFileName,
  parseArchiveEntryId,
  parseArchivePath,
} from "@/lib/archivePath";
import { mockFsHome, mockScanCompressPaths } from "@/test/phase11Mocks";

describe("archive path helpers", () => {
  it("round-trips inner and nested archive paths", () => {
    const root = { archives: [String.raw`C:\tmp\a.zip`], inner: "" };
    const encoded = buildArchivePath(root);
    expect(parseArchivePath(encoded)).toEqual(root);
    const sub = { archives: root.archives, inner: "dir/sub" };
    expect(parseArchivePath(buildArchivePath(sub))).toEqual(sub);
    const nested = enterNestedArchive(sub, "inner.tar.gz");
    expect(nested).toEqual({
      archives: [String.raw`C:\tmp\a.zip`, "dir/sub/inner.tar.gz"],
      inner: "",
    });
    expect(parseArchivePath(buildArchivePath(nested))).toEqual(nested);
    const location = archiveLocationFor(nested);
    expect(location.provider).toBe("archive");
    expect(location.display).toBe("inner.tar.gz");
  });

  it("computes parent navigation targets for inner folders, nested archives and local roots", () => {
    const root = { archives: ["/home/u/a.zip"], inner: "" };
    expect(archiveParentTarget(root)).toEqual({ kind: "local", archiveFile: "/home/u/a.zip" });
    expect(archiveParentTarget({ archives: root.archives, inner: "docs/sub" })).toEqual({
      kind: "inner",
      path: { archives: root.archives, inner: "docs" },
    });
    const nested = { archives: ["/home/u/a.zip", "sub/inner.zip"], inner: "" };
    expect(archiveParentTarget(nested)).toEqual({
      kind: "nested",
      path: { archives: ["/home/u/a.zip"], inner: "sub" },
      selectInner: "sub/inner.zip",
    });
  });

  it("mirrors opaque archive entry id encoding and URI escaping", () => {
    const locationPath = `/home/mock/Documents/a.zip\u001fdocs`;
    const inner = "docs/😀 hello.txt";
    const id = archiveEntryId(locationPath, inner);
    expect(id.startsWith("archive-entry:")).toBe(true);
    expect(parseArchiveEntryId(id)).toEqual({ locationPath, inner });
    expect(parseArchiveEntryId("local:/tmp/a.txt")).toBeNull();
    expect(archiveUriForPath("/home/u/My Files/a.zip")).toBe(
      "kestrel://archive/%2Fhome%2Fu%2FMy%20Files%2Fa.zip",
    );
  });

  it("detects archive names and derives extract folder names", () => {
    expect(isArchiveFileName("Bundle.ZIP")).toBe(true);
    expect(isArchiveFileName("Bundle.tar.gz")).toBe(true);
    expect(isArchiveFileName("notes.txt")).toBe(false);
    expect(defaultExtractFolderName("Photos.zip")).toBe("Photos");
    expect(defaultExtractFolderName("Backup.tar.gz")).toBe("Backup");
    expect(defaultExtractFolderName(".zip")).toBe(".zip");
  });

  it("rejects empty-folder compression selections in the mock backend", () => {
    const empty = `${mockFsHome()}/Documents/Projects/Empty Folder`;
    expect(() => mockScanCompressPaths([empty])).toThrow(/Folders without files/);
    const file = `${mockFsHome()}/Documents/notes.txt`;
    const scan = mockScanCompressPaths([file]);
    expect(scan.files).toBe(1);
    expect(scan.bytes).toBeGreaterThan(0);
  });
});
