import { describe, expect, it } from "vitest";
import { isImeComposing, resolveKeymapAction, shortcutLabel } from "@/lib/keymap";

describe("keymap presets (Section 5.3)", () => {
  it("resolves open/rename/quick-look per preset", () => {
    expect(resolveKeymapAction("windows", { key: "Enter" })).toBe("open");
    expect(resolveKeymapAction("macos-style", { key: "Enter" })).toBe("rename");
    expect(resolveKeymapAction("macos-style", { key: "ArrowDown", ctrlKey: true })).toBe("open");
    expect(resolveKeymapAction("macos-style", { key: "o", ctrlKey: true })).toBe("open");
    expect(resolveKeymapAction("windows", { key: "F2" })).toBe("rename");
    expect(resolveKeymapAction("macos-style", { key: "F2" })).toBe("rename");
    expect(resolveKeymapAction("windows", { key: " " })).toBe("quickLook");
    expect(resolveKeymapAction("macos-style", { key: " " })).toBe("quickLook");
  });

  it("resolves navigation, clipboard and deletion shortcuts", () => {
    expect(resolveKeymapAction("windows", { key: "ArrowLeft", altKey: true })).toBe("back");
    expect(resolveKeymapAction("macos-style", { key: "[", ctrlKey: true })).toBe("back");
    expect(resolveKeymapAction("macos-style", { key: "]", ctrlKey: true })).toBe("forward");
    expect(resolveKeymapAction("windows", { key: "ArrowUp", altKey: true })).toBe("up");
    expect(resolveKeymapAction("macos-style", { key: "ArrowUp", ctrlKey: true })).toBe("up");
    expect(resolveKeymapAction("windows", { key: "l", ctrlKey: true })).toBe("editPath");
    expect(resolveKeymapAction("macos-style", { key: "G", ctrlKey: true, shiftKey: true })).toBe(
      "editPath",
    );
    expect(resolveKeymapAction("windows", { key: "c", ctrlKey: true })).toBe("copy");
    expect(resolveKeymapAction("windows", { key: "x", ctrlKey: true })).toBe("cut");
    expect(resolveKeymapAction("windows", { key: "v", ctrlKey: true })).toBe("paste");
    expect(resolveKeymapAction("windows", { key: "v", ctrlKey: true, shiftKey: true })).toBe(
      "pasteShortcut",
    );
    expect(resolveKeymapAction("macos-style", { key: "l", ctrlKey: true })).toBe("makeAlias");
    expect(resolveKeymapAction("macos-style", { key: "r", ctrlKey: true })).toBe("showOriginal");
    expect(resolveKeymapAction("windows", { key: "r", ctrlKey: true })).toBeNull();
    expect(resolveKeymapAction("macos-style", { key: "v", ctrlKey: true, altKey: true })).toBe(
      "pasteMove",
    );
    expect(resolveKeymapAction("windows", { key: "Delete" })).toBe("delete");
    expect(resolveKeymapAction("windows", { key: "n", ctrlKey: true, shiftKey: true })).toBe(
      "newFolder",
    );
    expect(resolveKeymapAction("macos-style", { key: "n", ctrlKey: true, shiftKey: true })).toBe(
      "newFolder",
    );
    expect(resolveKeymapAction("windows", { key: "n", ctrlKey: true })).toBeNull();
    expect(resolveKeymapAction("macos-style", { key: "Delete", ctrlKey: true })).toBe("delete");
    expect(resolveKeymapAction("windows", { key: "Delete", shiftKey: true })).toBe(
      "permanentDelete",
    );
    expect(resolveKeymapAction("windows", { key: "c", ctrlKey: true, shiftKey: true })).toBe(
      "copyPath",
    );
    expect(resolveKeymapAction("macos-style", { key: "c", ctrlKey: true, altKey: true })).toBe(
      "copyPath",
    );
    expect(resolveKeymapAction("windows", { key: "i", ctrlKey: true, shiftKey: true })).toBe(
      "invertSelection",
    );
    expect(resolveKeymapAction("windows", { key: "F10" })).toBe("contextMenu");
    expect(resolveKeymapAction("windows", { key: "F10", shiftKey: true })).toBe("contextMenu");
  });

  it("provides preset-specific shortcut labels and detects IME composition", () => {
    expect(shortcutLabel("open", "windows")).toBe("Enter");
    expect(shortcutLabel("open", "macos-style")).toBe("Ctrl+Down");
    expect(shortcutLabel("back", "macos-style")).toBe("Ctrl+[");
    expect(isImeComposing({ key: "Process" })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposing({ key: "a" })).toBe(false);
  });
});
