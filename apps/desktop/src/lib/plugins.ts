// Phase 14.06 plugin helpers shared by the UI surfaces (context menus, Quick
// Look/Preview, Details columns and archive browsing).

import type {
  PluginAction,
  PluginArchiveProvider,
  PluginCatalog,
  PluginColumnProvider,
  PluginInfo,
  PluginPreviewProvider,
  PluginProviderResult,
} from "@/lib/ipc/types";
import type { ColumnDefinition } from "@/lib/views";

export interface EnabledPlugin {
  plugin: PluginInfo;
  manifest: PluginInfo["manifest"];
}

export function enabledPlugins(catalog: PluginCatalog | null | undefined): EnabledPlugin[] {
  if (!catalog) return [];
  return catalog.plugins
    .filter((plugin) => plugin.valid && plugin.manifest.enabled)
    .map((plugin) => ({ plugin, manifest: plugin.manifest }));
}

export function pluginActionItems(
  catalog: PluginCatalog | null | undefined,
): { plugin: PluginInfo; action: PluginAction }[] {
  const items: { plugin: PluginInfo; action: PluginAction }[] = [];
  for (const { plugin, manifest } of enabledPlugins(catalog)) {
    for (const action of manifest.actions) items.push({ plugin, action });
  }
  return items;
}

export function pluginColumnProviders(catalog: PluginCatalog | null | undefined): {
  plugin: PluginInfo;
  provider: PluginColumnProvider;
}[] {
  const items: { plugin: PluginInfo; provider: PluginColumnProvider }[] = [];
  for (const { plugin, manifest } of enabledPlugins(catalog)) {
    for (const provider of manifest.columnProviders) items.push({ plugin, provider });
  }
  return items;
}

function nameExtension(nameOrPath: string): string {
  const base =
    nameOrPath
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? nameOrPath;
  const index = base.lastIndexOf(".");
  if (index <= 0 || index === base.length - 1) return "";
  return `.${base.slice(index + 1).toLowerCase()}`;
}

function matchesExtension(extensions: string[], nameOrPath: string): boolean {
  const extension = nameExtension(nameOrPath);
  if (!extension) return false;
  return extensions.some((candidate) => candidate.toLowerCase() === extension);
}

export function previewProviderFor(
  catalog: PluginCatalog | null | undefined,
  nameOrPath: string,
): { plugin: PluginInfo; provider: PluginPreviewProvider } | null {
  for (const { plugin, manifest } of enabledPlugins(catalog)) {
    for (const provider of manifest.previewProviders) {
      if (matchesExtension(provider.extensions, nameOrPath)) return { plugin, provider };
    }
  }
  return null;
}

export function archiveProviderFor(
  catalog: PluginCatalog | null | undefined,
  nameOrPath: string,
): { plugin: PluginInfo; provider: PluginArchiveProvider } | null {
  for (const { plugin, manifest } of enabledPlugins(catalog)) {
    for (const provider of manifest.archiveProviders) {
      if (matchesExtension(provider.extensions, nameOrPath)) return { plugin, provider };
    }
  }
  return null;
}

export const PLUGIN_COLUMN_PREFIX = "plugin:";

export function pluginColumnId(pluginId: string, providerId: string): string {
  return `${PLUGIN_COLUMN_PREFIX}${encodeURIComponent(pluginId)}:${encodeURIComponent(providerId)}`;
}

export function parsePluginColumnId(id: string): { pluginId: string; providerId: string } | null {
  if (!id.startsWith(PLUGIN_COLUMN_PREFIX)) return null;
  const rest = id.slice(PLUGIN_COLUMN_PREFIX.length);
  const separator = rest.indexOf(":");
  if (separator <= 0) return null;
  try {
    return {
      pluginId: decodeURIComponent(rest.slice(0, separator)),
      providerId: decodeURIComponent(rest.slice(separator + 1)),
    };
  } catch {
    return null;
  }
}

export interface PluginColumnDefinition extends ColumnDefinition {
  label: string;
  pluginId: string;
  providerId: string;
}

export function pluginColumnDefinitions(
  catalog: PluginCatalog | null | undefined,
): PluginColumnDefinition[] {
  return pluginColumnProviders(catalog).map(({ plugin, provider }) => ({
    id: pluginColumnId(plugin.manifest.id, provider.id),
    label: `${provider.name}`,
    defaultWidth: 150,
    minWidth: 80,
    align: "left" as const,
    defaultVisible: true,
    pluginId: plugin.manifest.id,
    providerId: provider.id,
  }));
}

/** Extracts a compact display value from a column provider's stdout. */
export function pluginColumnValue(result: PluginProviderResult | null | undefined): string {
  const output = (result?.output ?? "").trim();
  if (!output) return "";
  try {
    const parsed = JSON.parse(output) as unknown;
    if (typeof parsed === "string") return parsed;
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      for (const key of ["value", "text", "label", "result", "summary"]) {
        const candidate = record[key];
        if (typeof candidate === "string" || typeof candidate === "number")
          return String(candidate);
      }
    }
  } catch {
    // Plain-text provider output.
  }
  return output.replace(/\s+/g, " ");
}

export interface PluginPreviewPayload {
  title?: string;
  preview?: string;
  text?: string;
  raw: string;
}

/** Parses a preview provider's JSON payload or falls back to raw text. */
export function pluginPreviewPayload(
  result: PluginProviderResult | null | undefined,
): PluginPreviewPayload {
  const raw = (result?.output ?? "").trim();
  if (!raw) return { raw: "" };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      const preview =
        typeof record.preview === "string"
          ? record.preview
          : typeof record.text === "string"
            ? record.text
            : typeof record.content === "string"
              ? record.content
              : undefined;
      return {
        title: typeof record.title === "string" ? record.title : undefined,
        preview,
        raw,
      };
    }
    if (typeof parsed === "string") return { preview: parsed, raw };
  } catch {
    // Plain-text preview output is still rendered safely as text.
  }
  return { preview: raw, raw };
}

export interface PluginArchiveEntry {
  name: string;
  isDir: boolean;
  size?: number | null;
}

export function pluginArchiveEntries(
  result: PluginProviderResult | null | undefined,
): PluginArchiveEntry[] {
  const raw = (result?.output ?? "").trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { entries?: unknown }).entries)
        ? (parsed as { entries: unknown[] }).entries
        : [];
    const entries: PluginArchiveEntry[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const name = typeof record.name === "string" ? record.name.trim() : "";
      if (!name) continue;
      entries.push({
        name,
        isDir: record.isDir === true || record.isDirectory === true || record.kind === "folder",
        size: typeof record.size === "number" ? record.size : null,
      });
    }
    return entries;
  } catch {
    return [];
  }
}
