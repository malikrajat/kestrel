// Formatting and visibility helpers shared across all Phase 3 views.

import { formatBytes, formatDate, formatNumber, formatRelativeTime, t } from "@/i18n";
import type { Entry, GroupKey, IconSizeKey } from "@/lib/ipc/types";
import type { SortKey } from "@/lib/views";

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "svg",
  "tif",
  "tiff",
  "avif",
  "heic",
]);
const VIDEO_EXTENSIONS = new Set(["mp4", "mkv", "avi", "mov", "webm", "m4v", "wmv", "mpg", "mpeg"]);
const OFFICE_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "odp",
  "rtf",
]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "flac", "ogg", "m4a", "aac"]);

/** Visibility rule honoring hidden items and Windows-protected OS files. */
export function browserEntryVisible(
  entry: Entry,
  showHidden: boolean,
  showProtectedOsFiles = false,
  platform = "",
): boolean {
  if (entry.hidden && !showHidden) return false;
  if (platform === "windows" && entry.isSystem && !(showHidden && showProtectedOsFiles)) {
    return false;
  }
  return true;
}

/** Protected OS entries stay hidden until both hidden items and the OS toggle are on. */
export function isProtectedOsEntry(entry: Entry, platform: string): boolean {
  return platform === "windows" && entry.isSystem;
}

export function isImageEntry(entry: Entry): boolean {
  return (
    entry.kind === "file" &&
    !!entry.extension &&
    IMAGE_EXTENSIONS.has(entry.extension.toLowerCase())
  );
}

export function isVideoEntry(entry: Entry): boolean {
  return (
    entry.kind === "file" &&
    !!entry.extension &&
    VIDEO_EXTENSIONS.has(entry.extension.toLowerCase())
  );
}

export function isAudioEntry(entry: Entry): boolean {
  return (
    entry.kind === "file" &&
    !!entry.extension &&
    AUDIO_EXTENSIONS.has(entry.extension.toLowerCase())
  );
}

/** Entries whose thumbnails the thumbnail service should attempt to generate. */
export function isPreviewableEntry(entry: Entry): boolean {
  if (entry.kind === "folder") return true;
  if (entry.kind !== "file" || !entry.extension) return false;
  const ext = entry.extension.toLowerCase();
  return IMAGE_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext) || OFFICE_EXTENSIONS.has(ext);
}

/** Whether an entry has an inline gallery/full preview renderer available now. */
export function isGalleryPreviewable(entry: Entry): boolean {
  return isImageEntry(entry) || isVideoEntry(entry);
}

/** Raster image formats that Quick Actions v1 can rotate in place. */
export function isRotatableImageEntry(entry: Entry): boolean {
  if (entry.kind !== "file" || !entry.extension) return false;
  return ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"].includes(
    entry.extension.toLowerCase(),
  );
}

export function displayNameFor(entry: Entry, showExtensions: boolean): string {
  if (!showExtensions && entry.kind !== "folder" && entry.extension) {
    const suffix = `.${entry.extension}`;
    if (entry.name.toLowerCase().endsWith(suffix.toLowerCase())) {
      return entry.name.slice(0, -suffix.length);
    }
  }
  return entry.name;
}

export function formatModified(
  ms: number | undefined,
  relative: boolean,
  nowMs = Date.now(),
): string {
  if (!ms) return "—";
  if (relative) {
    const delta = Math.abs(nowMs - ms);
    if (delta < 7 * 86_400_000) return formatRelativeTime(ms);
  }
  return formatDate(ms, undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatFullDate(ms: number | undefined): string {
  if (!ms) return "—";
  return formatDate(ms, undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return "—";
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatSizeValue(bytes: number | null | undefined): string {
  if (bytes === undefined || bytes === null) return "—";
  return formatBytes(bytes);
}

export function entryTypeLabel(entry: Entry): string {
  return (
    entry.kindLabel ?? (entry.kind === "folder" ? t("browser.kindFolder") : t("browser.kindFile"))
  );
}

export function entryInfoLine(entry: Entry): string {
  if (entry.dimensions) return entry.dimensions;
  if (entry.durationMs !== undefined) return formatDuration(entry.durationMs);
  if (entry.kind === "folder") {
    if (entry.tags && entry.tags.length > 0) return entry.tags.join(", ");
    return "";
  }
  if (entry.size !== undefined) return formatBytes(entry.size);
  return "";
}

export function secondaryInfoLines(entry: Entry): string[] {
  const lines: string[] = [entryTypeLabel(entry)];
  const details: string[] = [];
  if (entry.size !== undefined && entry.kind !== "folder") details.push(formatBytes(entry.size));
  if (entry.dimensions) details.push(entry.dimensions);
  if (entry.durationMs !== undefined) details.push(formatDuration(entry.durationMs));
  if (details.length > 0) lines.push(details.join(" · "));
  if (entry.modifiedMs) lines.push(formatFullDate(entry.modifiedMs));
  return lines.slice(0, 3);
}

export function formatColumnValue(
  entry: Entry,
  columnId: string,
  options: {
    showExtensions: boolean;
    relativeDates: boolean;
    platform: string;
    folderSizes?: Record<string, number>;
    nowMs?: number;
  },
): string {
  switch (columnId) {
    case "name":
      return displayNameFor(entry, options.showExtensions);
    case "modified":
      return formatModified(entry.modifiedMs, options.relativeDates, options.nowMs);
    case "created":
      return formatModified(entry.createdMs, options.relativeDates, options.nowMs);
    case "added":
      return formatModified(entry.addedMs, options.relativeDates, options.nowMs);
    case "kind":
      return entryTypeLabel(entry);
    case "size": {
      if (entry.kind === "folder") {
        const computed = options.folderSizes?.[entry.id];
        return computed === undefined ? "—" : formatBytes(computed);
      }
      return formatSizeValue(entry.size);
    }
    case "tags":
      return entry.tags && entry.tags.length > 0 ? entry.tags.join(", ") : "—";
    case "dimensions":
      return entry.dimensions ?? "—";
    case "duration":
      return formatDuration(entry.durationMs);
    case "path":
      return entry.id;
    case "extension":
      return entry.extension ? `.${entry.extension}` : "—";
    case "comments":
      return entry.comments || "—";
    case "title":
      return entry.title || "—";
    case "author":
      return entry.author || "—";
    case "album":
      return entry.album || "—";
    case "compressedSize":
      return formatSizeValue(entry.compressedSize);
    case "ratio":
      return entry.compressionRatio !== undefined ? `${entry.compressionRatio}%` : "—";
    default:
      return "—";
  }
}

export function formatCountLabel(count: number): string {
  return formatNumber(count);
}

export function sortKeyLabel(sortKey: SortKey): string {
  switch (sortKey) {
    case "name":
      return t("browser.sort.name");
    case "modified":
      return t("browser.sort.modified");
    case "created":
      return t("browser.sort.created");
    case "added":
      return t("browser.sort.added");
    case "kind":
      return t("browser.sort.kind");
    case "size":
      return t("browser.sort.size");
    case "dimensions":
      return t("browser.sort.dimensions");
    case "duration":
      return t("browser.sort.duration");
    case "tags":
      return t("browser.sort.tags");
    case "extension":
      return t("browser.sort.extension");
    case "path":
      return t("browser.sort.path");
    case "compressedSize":
      return t("browser.sort.compressedSize");
    case "ratio":
      return t("browser.sort.ratio");
  }
}

export function groupKeyLabel(groupBy: GroupKey): string {
  switch (groupBy) {
    case "none":
      return t("browser.group.none");
    case "kind":
      return t("browser.group.kind");
    case "modified":
      return t("browser.group.modified");
    case "created":
      return t("browser.group.created");
    case "size":
      return t("browser.group.size");
    case "tags":
      return t("browser.group.tags");
    case "firstLetter":
      return t("browser.group.firstLetter");
    case "location":
      return t("browser.group.location");
    default:
      return "";
  }
}

export function iconSizePx(key: IconSizeKey): number {
  switch (key) {
    case "small":
      return 16;
    case "medium":
      return 48;
    case "large":
      return 96;
    case "xlarge":
      return 256;
  }
}

export function thumbnailRequestSize(iconPx: number, dpr = 1): number {
  const scaled = iconPx * Math.max(1, Math.min(2, dpr));
  if (scaled <= 64) return 96;
  if (scaled <= 128) return 192;
  return 384;
}
