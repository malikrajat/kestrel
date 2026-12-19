import { describe, expect, it } from "vitest";
import { parentPath, resolveDragEffect, validateDrop } from "@/lib/dragRules";

describe("drag modifier and volume rules (Section 5.5 / item 4.10)", () => {
  const none = { ctrlKey: false, shiftKey: false };
  it("defaults to move on the same volume and copy across volumes", () => {
    expect(resolveDragEffect({ sameVolume: true, modifiers: none })).toBe("move");
    expect(resolveDragEffect({ sameVolume: false, modifiers: none })).toBe("copy");
  });

  it("honors Ctrl copy, Shift move and Ctrl+Shift shortcut, including right-drag default", () => {
    expect(resolveDragEffect({ sameVolume: true, modifiers: { ...none, ctrlKey: true } })).toBe(
      "copy",
    );
    expect(resolveDragEffect({ sameVolume: false, modifiers: { ...none, shiftKey: true } })).toBe(
      "move",
    );
    expect(
      resolveDragEffect({ sameVolume: true, modifiers: { ctrlKey: true, shiftKey: true } }),
    ).toBe("link");
    expect(resolveDragEffect({ sameVolume: false, modifiers: none, rightDrag: true })).toBe("copy");
    expect(resolveDragEffect({ sameVolume: true, modifiers: none, rightDrag: true })).toBe("move");
  });
});

describe("drop validation (item 4.08)", () => {
  const context = { platform: "windows" };
  it("rejects dropping into the same parent, into itself, read-only or Smart Folders", () => {
    const sameParent = validateDrop(
      [{ path: "C:\\Users\\Rajat\\Documents\\notes.txt", kind: "file" }],
      { kind: "folder", path: "C:\\Users\\Rajat\\Documents" },
      context,
    );
    expect(sameParent.valid).toBe(false);
    expect(sameParent.reason).toBe("browser.drop.sameParent");

    const intoItself = validateDrop(
      [{ path: "C:\\Users\\Rajat\\Documents\\Projects", kind: "folder" }],
      { kind: "folder", path: "C:\\Users\\Rajat\\Documents\\Projects\\Inner" },
      context,
    );
    expect(intoItself.valid).toBe(false);
    expect(intoItself.reason).toBe("browser.drop.intoItself");

    expect(
      validateDrop(
        [{ path: "/a/file.txt", kind: "file" }],
        { kind: "folder", path: "/b" },
        { platform: "linux", provider: "trash", readOnly: true },
      ).valid,
    ).toBe(false);
    expect(
      validateDrop(
        [{ path: "/a/file.txt", kind: "file" }],
        { kind: "smart-folder" },
        { platform: "linux" },
      ).reason,
    ).toBe("browser.drop.smartFolderNoOp");
  });

  it("accepts folder targets, Favorites (folders only), tabs (folders), tags and Trash", () => {
    const file = { path: "/home/mock/Documents/notes.txt", kind: "file" };
    const folder = { path: "/home/mock/Documents/Projects", kind: "folder" };
    const linux = { platform: "linux" };
    expect(
      validateDrop([file], { kind: "sidebar-folder", path: "/home/mock/Downloads" }, linux).valid,
    ).toBe(true);
    expect(validateDrop([folder], { kind: "favorites" }, linux).valid).toBe(true);
    expect(validateDrop([file], { kind: "favorites" }, linux).valid).toBe(false);
    expect(validateDrop([folder], { kind: "tab" }, linux).valid).toBe(true);
    expect(validateDrop([file], { kind: "tab" }, linux).valid).toBe(false);
    expect(validateDrop([file], { kind: "tag" }, linux).valid).toBe(true);
    expect(validateDrop([file], { kind: "trash" }, linux).valid).toBe(true);
    expect(validateDrop([], { kind: "trash" }, linux).valid).toBe(false);
  });

  it("computes platform-aware parent paths", () => {
    expect(parentPath("C:\\Users\\Rajat\\file.txt", "windows")).toBe("C:\\Users\\Rajat");
    expect(parentPath("C:\\file.txt", "windows")).toBe("C:\\");
    expect(parentPath("/home/mock/file.txt", "linux")).toBe("/home/mock");
    expect(parentPath("/file.txt", "linux")).toBe("/");
  });
});
