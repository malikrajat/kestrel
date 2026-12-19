import { describe, expect, it } from "vitest";
import { type ActionContext, getActionState } from "@/lib/actions";

const base: ActionContext = {
  hasSelection: false,
  selectionCount: 0,
  provider: "local",
  readOnly: false,
  clipboardHasFiles: false,
  locationPath: "/tmp/docs",
  historyIndex: 1,
  historyLength: 3,
};

describe("action enablement matrix (item 4.04)", () => {
  it("enables selection actions with a selection and clipboard actions appropriately", () => {
    expect(getActionState("copy", base).enabled).toBe(false);
    expect(getActionState("cut", base).enabled).toBe(false);
    const selected = { ...base, hasSelection: true, selectionCount: 2 };
    expect(getActionState("copy", selected).enabled).toBe(true);
    expect(getActionState("cut", selected).enabled).toBe(true);
    expect(getActionState("copyName", selected).enabled).toBe(true);
    expect(getActionState("paste", { ...selected, clipboardHasFiles: true }).enabled).toBe(true);
    expect(getActionState("paste", selected).enabled).toBe(false);
    expect(getActionState("invertSelection", selected).enabled).toBe(true);
    expect(getActionState("selectNone", selected).enabled).toBe(true);
    expect(getActionState("selectNone", base).enabled).toBe(false);
  });

  it("disables writes for read-only providers (Trash/search/archive) and in rename", () => {
    const selected = { ...base, hasSelection: true, selectionCount: 1 };
    for (const provider of ["trash", "search", "archive"]) {
      const ctx = { ...selected, provider, readOnly: true, clipboardHasFiles: true };
      expect(getActionState("cut", ctx).enabled).toBe(false);
      // Archive entries can be copied out through the extract job engine.
      expect(getActionState("copy", ctx).enabled).toBe(provider === "archive");
      expect(getActionState("paste", ctx).enabled).toBe(false);
      expect(getActionState("moveToTrash", ctx).enabled).toBe(false);
      expect(getActionState("moveToTrash", ctx).reason).toBe("browser.reason.readOnlyProvider");
    }
    const renaming = { ...selected, inRename: true };
    expect(getActionState("cut", renaming).enabled).toBe(false);
    expect(getActionState("copyPath", renaming).enabled).toBe(false);
    expect(getActionState("goBack", renaming).enabled).toBe(true);
  });

  it("exposes phase-gated hooks and navigation state", () => {
    const one = { ...base, hasSelection: true, selectionCount: 1 };
    expect(getActionState("rename", base).enabled).toBe(false);
    expect(getActionState("rename", one).enabled).toBe(true);
    expect(getActionState("rename", { ...one, selectionCount: 2 }).enabled).toBe(false);
    expect(getActionState("properties", base).enabled).toBe(true);
    expect(getActionState("newFolder", base).enabled).toBe(true);
    expect(getActionState("newFolderWithItems", one).enabled).toBe(true);
    expect(getActionState("duplicate", one).enabled).toBe(true);
    expect(getActionState("tag", one).enabled).toBe(true);
    expect(getActionState("rename", { ...one, provider: "trash", readOnly: true }).reason).toBe(
      "browser.reason.readOnlyProvider",
    );
    expect(getActionState("quickLook", base).enabled).toBe(false);
    expect(getActionState("quickLook", one).enabled).toBe(true);
    expect(getActionState("quickLook", { ...one, quickLookEnabled: false }).reason).toBe(
      "preview.quickLook.disabledReason",
    );
    expect(getActionState("quickLook", { ...one, provider: "trash", readOnly: true }).enabled).toBe(
      false,
    );
    expect(getActionState("rotateRight", { ...one, contextTargetKind: "file" }).enabled).toBe(true);
    expect(getActionState("rotateRight", { ...one, contextTargetKind: "folder" }).enabled).toBe(
      false,
    );
    expect(getActionState("pasteShortcut", base).enabled).toBe(false);
    expect(getActionState("pasteShortcut", one).enabled).toBe(false);
    expect(getActionState("pasteShortcut", { ...one, clipboardHasFiles: true }).enabled).toBe(true);
    expect(
      getActionState("pasteShortcut", { ...one, provider: "archive", readOnly: true }).enabled,
    ).toBe(false);
    expect(getActionState("makeAlias", one).enabled).toBe(true);
    expect(getActionState("compress", one).enabled).toBe(true);
    expect(
      getActionState("compress", { ...one, provider: "archive", readOnly: true }).enabled,
    ).toBe(false);
    expect(getActionState("extract", { ...one, provider: "archive", readOnly: true }).enabled).toBe(
      true,
    );
    expect(getActionState("goUp", { ...base, provider: "archive" }).enabled).toBe(true);
    expect(
      getActionState("moveToTrash", { ...base, hasSelection: true, selectionCount: 1 }).enabled,
    ).toBe(true);
    expect(getActionState("permanentDelete", base).enabled).toBe(false);
    expect(
      getActionState("permanentDelete", { ...base, hasSelection: true, selectionCount: 1 }).enabled,
    ).toBe(true);
    expect(getActionState("undo", { ...base, canUndo: true }).enabled).toBe(true);
    expect(getActionState("undo", base).enabled).toBe(false);
    expect(
      getActionState("restoreFromTrash", {
        ...base,
        provider: "trash",
        readOnly: true,
        hasSelection: true,
        selectionCount: 1,
      }).enabled,
    ).toBe(true);
    expect(
      getActionState("deleteFromTrash", {
        ...base,
        provider: "trash",
        readOnly: true,
        hasSelection: false,
      }).enabled,
    ).toBe(false);
    expect(
      getActionState("emptyTrash", { ...base, provider: "trash", trashCount: 2 }).enabled,
    ).toBe(true);
    expect(getActionState("goBack", base).enabled).toBe(true);
    expect(getActionState("goForward", base).enabled).toBe(true);
    expect(getActionState("goBack", { ...base, historyIndex: 0 }).enabled).toBe(false);
    expect(getActionState("goForward", { ...base, historyIndex: 2 }).enabled).toBe(false);
    expect(getActionState("goUp", { ...base, provider: "home" }).enabled).toBe(false);
  });
});
