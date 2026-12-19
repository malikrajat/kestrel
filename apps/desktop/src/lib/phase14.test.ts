import { describe, expect, it } from "vitest";
import {
  comboFromEvent,
  comboMatchesEvent,
  extraActionLabel,
  isValidCombo,
  parseCombo,
  resolveConfiguredAction,
} from "@/lib/keymap";
import {
  filterPaletteCommands,
  fuzzyScore,
  getRegisteredPaletteCommands,
  loadRecentCommandIds,
  type PaletteCommand,
  registerPaletteCommand,
  saveRecentCommandId,
} from "@/lib/palette";

describe("Phase 14 keybinding helpers", () => {
  it("builds and parses canonical key combos", () => {
    expect(comboFromEvent({ key: "p", ctrlKey: true, shiftKey: true })).toBe("Ctrl+Shift+P");
    expect(comboFromEvent({ key: " ", ctrlKey: false })).toBe("Space");
    expect(parseCombo("Ctrl+Shift+P")).toEqual({
      ctrl: true,
      alt: false,
      shift: true,
      key: "P",
    });
    expect(comboMatchesEvent("Ctrl+Shift+P", { key: "P", ctrlKey: true, shiftKey: true })).toBe(
      true,
    );
    expect(comboMatchesEvent("Ctrl+Shift+P", { key: "P", ctrlKey: true })).toBe(false);
    expect(parseCombo("not a combo")).not.toBeNull();
    expect(parseCombo("")).toBeNull();
  });

  it("validates combos and resolves user overrides before presets", () => {
    expect(isValidCombo("Ctrl+Shift+Y")).toBe(true);
    expect(isValidCombo("F5")).toBe(true);
    expect(isValidCombo("Alt+ArrowLeft")).toBe(true);
    expect(isValidCombo("Ctrl+[")).toBe(true);
    expect(isValidCombo("not a valid combo!!")).toBe(false);
    expect(isValidCombo("Ctrl+")).toBe(false);
    expect(isValidCombo("Ctrl+Escape")).toBe(false);
    // Overrides take precedence over preset defaults.
    expect(
      resolveConfiguredAction("windows", { key: "y", ctrlKey: true, shiftKey: true }, [
        { action: "commandPalette", combo: "Ctrl+Shift+Y" },
      ]),
    ).toBe("commandPalette");
    expect(resolveConfiguredAction("windows", { key: "k", ctrlKey: true }, [])).toBe(
      "commandPalette",
    );
    expect(
      resolveConfiguredAction("windows", { key: "p", ctrlKey: true, shiftKey: true }, [
        { action: "commandPalette", combo: "Ctrl+Shift+Y" },
      ]),
    ).toBe("commandPalette");
    expect(resolveConfiguredAction("windows", { key: "c", ctrlKey: true }, [])).toBe("copy");
    expect(resolveConfiguredAction("windows", { key: "z", ctrlKey: true }, [])).toBe("undo");
    expect(
      resolveConfiguredAction("windows", { key: "d", ctrlKey: true, shiftKey: true }, []),
    ).toBe("splitPane");
    expect(extraActionLabel("commandPalette", "windows")).toBe("Ctrl+Shift+P");
    expect(extraActionLabel("copyToOtherPane", "windows")).toBe("F5");
  });
});

describe("Phase 14 command palette helpers", () => {
  const commands: PaletteCommand[] = [
    {
      id: "a",
      title: "Toggle split view",
      category: "Commands",
      keywords: ["pane", "dual"],
      run: () => {},
    },
    {
      id: "b",
      title: "Open Settings",
      category: "Settings",
      run: () => {},
    },
    {
      id: "c",
      title: "Sample Plugin Action",
      category: "Actions",
      run: () => {},
    },
  ];

  it("scores fuzzy matches and filters with ranking", () => {
    expect(fuzzyScore("split", "Toggle split view")).toBeGreaterThan(0);
    expect(fuzzyScore("tsv", "Toggle split view")).not.toBeNull();
    expect(fuzzyScore("zzz", "Toggle split view")).toBeNull();
    expect(fuzzyScore("", "anything")).toBe(1);
    expect(filterPaletteCommands(commands, "settings").map((item) => item.id)).toEqual(["b"]);
    expect(filterPaletteCommands(commands, "dual").map((item) => item.id)).toEqual(["a"]);
    expect(filterPaletteCommands(commands, "").map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("supports registering external commands and recent command storage", () => {
    const unregister = registerPaletteCommand({
      id: "plugin:demo",
      title: "Demo plugin command",
      category: "Plugins",
      run: () => {},
    });
    expect(getRegisteredPaletteCommands().some((item) => item.id === "plugin:demo")).toBe(true);
    unregister();
    expect(getRegisteredPaletteCommands().some((item) => item.id === "plugin:demo")).toBe(false);
    saveRecentCommandId("x");
    saveRecentCommandId("y");
    expect(loadRecentCommandIds()[0]).toBe("y");
    saveRecentCommandId("x");
    expect(loadRecentCommandIds()[0]).toBe("x");
  });
});
