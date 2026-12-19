// Clipboard formatting helpers for the context-menu "Copy Path As" submenu.
// Pure functions so Windows/Linux path variants stay unit-testable.

import { parentPath } from "@/lib/dragRules";
import { pathToFileUri } from "@/lib/pathDisplay";

export type PathCopyFormat =
  "absolute" | "relative" | "quoted" | "unix" | "quotedUnix" | "fileUrl" | "parent" | "markdown";

export interface PathCopyEntry {
  id: string;
  name: string;
}

export interface PathCopyOptions {
  basePath: string;
  platform: string;
}

function splitRelativePath(value: string, platform: string): { root: string; parts: string[] } {
  const normalized = value.replace(/\\/g, "/");
  if (platform === "windows") {
    const unc = /^\/\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(normalized);
    if (unc) {
      return {
        root: `//${unc[1]?.toLowerCase()}/${unc[2]?.toLowerCase()}`,
        parts: (unc[3] ?? "").split("/").filter(Boolean),
      };
    }
    const drive = /^([A-Za-z]:)(?:\/(.*))?$/.exec(normalized);
    if (drive) {
      return {
        root: drive[1]?.toLowerCase() ?? "",
        parts: (drive[2] ?? "").split("/").filter(Boolean),
      };
    }
    return { root: "", parts: normalized.split("/").filter(Boolean) };
  }
  const rooted = normalized.startsWith("/");
  return {
    root: rooted ? "/" : "",
    parts: normalized.split("/").filter(Boolean),
  };
}

/**
 * Returns `target` expressed relative to `base` using the platform's native
 * separators, or `null` when both paths are on different roots/drives.
 */
export function relativePath(target: string, base: string, platform: string): string | null {
  const targetSplit = splitRelativePath(target, platform);
  const baseSplit = splitRelativePath(base, platform);
  if (targetSplit.root !== baseSplit.root) return null;
  const fold =
    platform === "windows" ? (part: string) => part.toLowerCase() : (part: string) => part;
  const targetParts = targetSplit.parts;
  const baseParts = baseSplit.parts;
  let common = 0;
  while (
    common < targetParts.length &&
    common < baseParts.length &&
    fold(targetParts[common] ?? "") === fold(baseParts[common] ?? "")
  ) {
    common += 1;
  }
  const segments = [
    ...Array.from({ length: baseParts.length - common }, () => ".."),
    ...targetParts.slice(common),
  ];
  if (segments.length === 0) return ".";
  return segments.join(platform === "windows" ? "\\" : "/");
}

/** Converts a native path to forward-slash form (existing Unix-style copy). */
export function toUnixStylePath(path: string): string {
  return path.replace(/\\/g, "/");
}

/** Wraps a path in double quotes for shell paste, escaping embedded quotes. */
export function quotePath(path: string): string {
  return `"${path.replace(/"/g, '\\"')}"`;
}

export function formatPathValue(
  path: string,
  format: PathCopyFormat,
  options: PathCopyOptions,
): string | null {
  switch (format) {
    case "absolute":
      return path;
    case "relative":
      return relativePath(path, options.basePath, options.platform);
    case "quoted":
      return quotePath(path);
    case "unix":
      return toUnixStylePath(path);
    case "quotedUnix":
      return quotePath(toUnixStylePath(path));
    case "fileUrl":
      return pathToFileUri(path, options.platform);
    case "parent": {
      const parent = parentPath(path, options.platform);
      return parent || null;
    }
    case "markdown":
      return null;
  }
}

/** Formats a selection for the clipboard; returns `null` if a relative path is not possible. */
export function formatCopyPaths(
  entries: PathCopyEntry[],
  format: PathCopyFormat,
  options: PathCopyOptions,
): string | null {
  if (entries.length === 0) return null;
  if (format === "markdown") {
    return entries
      .map((entry) => `[${entry.name}](${encodeURI(toUnixStylePath(entry.id))})`)
      .join("\n");
  }
  const lines: string[] = [];
  for (const entry of entries) {
    const value = formatPathValue(entry.id, format, options);
    if (value === null) return null;
    lines.push(value);
  }
  return lines.join("\n");
}
