import { describe, expect, it } from "vitest";
import type { ShellVerb } from "@/lib/ipc/types";
import {
  filterShellMenuDelta,
  normalizeShellLabel,
  PROMOTED_SHELL_CANONICALS,
} from "@/lib/shellMenuDelta";

const leaf = (id: number, label: string, canonical?: string): ShellVerb => ({
  id,
  label,
  isSeparator: false,
  isSubmenu: false,
  canonical,
});

const separator = (id: number): ShellVerb => ({
  id,
  label: "",
  isSeparator: true,
  isSubmenu: false,
});

describe("shellMenuDelta", () => {
  it("normalizes labels for duplicate comparison", () => {
    expect(normalizeShellLabel("Copy as path")).toBe("copy as path");
    expect(normalizeShellLabel("&Open with\u2026")).toBe("open with");
    expect(normalizeShellLabel("  Restore previous versions... ")).toBe(
      "restore previous versions",
    );
  });

  it("keeps only classic delta verbs for items and strips duplicates/separators", () => {
    const verbs: ShellVerb[] = [
      {
        id: 0,
        label: "Open with",
        isSeparator: false,
        isSubmenu: true,
        children: [leaf(11, "VS Code")],
      },
      leaf(1, "Open", "open"),
      leaf(2, "Copy", "copy"),
      leaf(32, "Print", "print"),
      leaf(33, "Share", "share"),
      separator(3),
      leaf(4, "Properties", "properties"),
      leaf(5, "Rename"),
      leaf(6, "Copy as path", "copyaspath"),
      {
        id: 41,
        label: "7-Zip",
        isSeparator: false,
        isSubmenu: true,
        children: [leaf(42, "Add to archive\u2026"), leaf(43, "Extract here")],
      },
      leaf(44, "Scan with Microsoft Defender", "scan"),
    ];
    const delta = filterShellMenuDelta(verbs, "item");
    expect(delta.map((verb) => verb.label)).toEqual(["7-Zip", "Scan with Microsoft Defender"]);
    expect(delta[0]?.children?.map((verb) => verb.label)).toEqual([
      "Add to archive\u2026",
      "Extract here",
    ]);
    for (const canonical of PROMOTED_SHELL_CANONICALS) {
      if (canonical === "print" || canonical === "edit") {
        expect(delta.some((verb) => verb.canonical === canonical)).toBe(false);
      }
    }
  });

  it("keeps old classic commands for folder backgrounds that are not in the main menu", () => {
    const verbs: ShellVerb[] = [
      leaf(51, "Open in Terminal", "open-terminal"),
      {
        id: 52,
        label: "Give access to",
        isSeparator: false,
        isSubmenu: true,
        children: [leaf(53, "Specific people\u2026")],
      },
      separator(54),
      leaf(55, "Properties", "properties"),
      leaf(56, "Refresh"),
      leaf(57, "Paste"),
      {
        id: 58,
        label: "Open with",
        isSeparator: false,
        isSubmenu: true,
        children: [],
      },
    ];
    const delta = filterShellMenuDelta(verbs, "background");
    expect(delta.map((verb) => verb.label)).toEqual(["Give access to"]);
    expect(delta[0]?.children?.[0]?.label).toBe("Specific people\u2026");
  });

  it("drops submenus whose children are all duplicates", () => {
    const verbs: ShellVerb[] = [
      {
        id: 70,
        label: "Send to",
        isSeparator: false,
        isSubmenu: true,
        children: [leaf(71, "Open", "open"), leaf(72, "Properties", "properties")],
      },
    ];
    expect(filterShellMenuDelta(verbs, "item")).toEqual([]);
  });
});
