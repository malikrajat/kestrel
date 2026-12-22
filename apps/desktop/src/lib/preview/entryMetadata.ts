// Shared metadata rows for Preview/Details surfaces so both the docked Preview
// pane and the Columns view Item Info column expose the same rich details.

import { formatBytes, t } from "@/i18n";
import type { Entry } from "@/lib/ipc/types";
import { formatDuration, formatFullDate } from "@/lib/viewFormat";

export interface EntryDetailRow {
  label: string;
  value: string;
}

export interface EntryDetailRowOptions {
  folderSize?: number | null;
  includeKind?: boolean;
  includePath?: boolean;
}

export function entryDetailRows(
  entry: Entry,
  options: EntryDetailRowOptions = {},
): EntryDetailRow[] {
  const rows: EntryDetailRow[] = [];
  const folder = entry.kind === "folder";
  const kind = entry.kindLabel ?? (folder ? t("browser.kindFolder") : t("browser.kindFile"));
  if (options.includeKind !== false) {
    rows.push({ label: t("preview.fields.kind"), value: kind });
  }
  if (!folder) {
    if (entry.size !== undefined) {
      rows.push({ label: t("preview.fields.size"), value: formatBytes(entry.size) });
    }
  } else if (options.folderSize !== undefined && options.folderSize !== null) {
    rows.push({ label: t("preview.fields.size"), value: formatBytes(options.folderSize) });
  }
  if (entry.modifiedMs !== undefined) {
    rows.push({
      label: t("preview.fields.modified"),
      value: formatFullDate(entry.modifiedMs),
    });
  }
  if (entry.createdMs !== undefined) {
    rows.push({
      label: t("preview.fields.created"),
      value: formatFullDate(entry.createdMs),
    });
  }
  if (entry.dimensions) {
    rows.push({ label: t("preview.fields.dimensions"), value: entry.dimensions });
  }
  if (entry.durationMs !== undefined) {
    rows.push({
      label: t("preview.fields.duration"),
      value: formatDuration(entry.durationMs),
    });
  }
  if (entry.title) rows.push({ label: t("preview.fields.title"), value: entry.title });
  if (entry.author) rows.push({ label: t("preview.fields.author"), value: entry.author });
  if (entry.artist) rows.push({ label: t("preview.fields.artist"), value: entry.artist });
  if (entry.album) rows.push({ label: t("preview.fields.album"), value: entry.album });
  if (entry.tags && entry.tags.length > 0) {
    rows.push({ label: t("browser.columns.tags"), value: entry.tags.join(", ") });
  }
  if (entry.comments) {
    rows.push({ label: t("preview.fields.comments"), value: entry.comments });
  }
  if (options.includePath !== false && entry.id) {
    rows.push({ label: t("preview.fields.location"), value: entry.id });
  }
  return rows;
}
