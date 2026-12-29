import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import en from "./en.json";
import {
  formatBytes,
  formatDate,
  formatNumber,
  formatRelativeTime,
  getLocale,
  type MessageKey,
  plural,
  setLocale,
  t,
} from "./index";

describe("i18n", () => {
  it("translates dotted keys and interpolates variables", () => {
    expect(t("app.name")).toBe("Kestrel");
    expect(t("status.schema", { schema: 1 })).toBe("Settings schema v1");
    expect(t("toasts.diagnostics", { path: "C:\\tmp\\diag.zip" })).toContain("diag.zip");
  });

  it("falls back to the key for missing entries and leaves unknown variables intact", () => {
    expect(t("does.not.exist" as MessageKey)).toBe("does.not.exist");
    expect(t("status.schema")).toBe("Settings schema v{schema}");
  });

  it("only accepts shipped locales", () => {
    expect(getLocale()).toBe("en");
    setLocale("fr");
    expect(getLocale()).toBe("en");
    setLocale("en");
  });

  it("formats numbers, bytes and dates locale-aware", () => {
    expect(formatNumber(1234567)).toBe("1,234,567");
    expect(formatBytes(512)).toBe("512 byte");
    expect(formatBytes(2048)).toContain("2");
    expect(formatBytes(1024 * 1024)).toContain("MB");
    expect(formatBytes(1024 * 1024 * 1024 * 1024)).toMatch(/TB/i);
    expect(formatBytes(5 * 1024 ** 4)).toMatch(/^5.*TB$/i);
    expect(formatBytes(-1)).toBe("—");
    const date = formatDate(Date.UTC(2026, 11, 15, 12, 0), "en", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    });
    expect(date).toContain("2026");
  });

  it("formats relative times", () => {
    const now = Date.UTC(2026, 11, 15, 12, 0);
    expect(formatRelativeTime(now - 5_000, now)).toBe("5 seconds ago");
    expect(formatRelativeTime(now - 3_600_000, now)).toBe("1 hour ago");
    expect(formatRelativeTime(now + 86_400_000, now)).toBe("tomorrow");
  });

  it("pluralizes through Intl.PluralRules", () => {
    expect(plural(1, { one: "status.ready", other: "status.itemsPlaceholder" })).toBe("Ready");
    expect(plural(2, { one: "status.ready", other: "status.itemsPlaceholder" })).toBe(
      "No folder open",
    );
  });

  it("keeps the English catalog complete, non-empty and free of stale phase placeholders", () => {
    const catalog = en as unknown as Record<string, unknown>;
    const flatten = (
      node: Record<string, unknown>,
      prefix = "",
      out: Record<string, string> = {},
    ) => {
      for (const [key, value] of Object.entries(node)) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (typeof value === "string") out[path] = value;
        else if (value && typeof value === "object") {
          flatten(value as Record<string, unknown>, path, out);
        }
      }
      return out;
    };
    const entries = flatten(catalog);
    expect(Object.keys(entries).length).toBeGreaterThan(1900);
    for (const [key, value] of Object.entries(entries)) {
      expect(value.trim(), `empty copy for ${key}`).not.toBe("");
      expect(value, `replacement character in ${key}`).not.toContain("\uFFFD");
      expect(value, `stale phase placeholder in ${key}`).not.toMatch(
        /arrives in Phase|until Phase \d|Phase 2 brings|Phase \d+ connects/i,
      );
    }
    // Formerly hard-coded UI labels now resolve through the catalog.
    expect(t("shell.contentRegion")).toBe("Content");
    expect(t("shell.commandBar")).toBe("Command bar");
    expect(t("common.dismiss")).toBe("Dismiss");
    expect(t("common.notifications")).toBe("Notifications");
    expect(t("getInfo.modePlaceholder")).toBe("0644");
    expect(t("about.repositoryPlaceholder")).toBe("owner/repository");
  });

  it("resolves every static t() key used by the production UI", () => {
    const catalog = en as unknown as Record<string, unknown>;
    const flatten = (
      node: Record<string, unknown>,
      prefix = "",
      out = new Set<string>(),
    ): Set<string> => {
      for (const [key, value] of Object.entries(node)) {
        const full = prefix ? `${prefix}.${key}` : key;
        if (typeof value === "string") out.add(full);
        else if (value && typeof value === "object") {
          flatten(value as Record<string, unknown>, full, out);
        }
      }
      return out;
    };
    const keys = flatten(catalog);
    const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (
          /\.(ts|tsx)$/.test(entry.name) &&
          !/\.test\.(ts|tsx)$/.test(entry.name) &&
          !full.includes(`${path.sep}test${path.sep}`)
        ) {
          files.push(full);
        }
      }
    };
    walk(srcRoot);
    const missing: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      for (const match of text.matchAll(/\bt\(\s*["']([^"']+)["']/g)) {
        const key = match[1] ?? "";
        if (!keys.has(key)) {
          missing.push(`${path.relative(srcRoot, file)}: ${key}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
