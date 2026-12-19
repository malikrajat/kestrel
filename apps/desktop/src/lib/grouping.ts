// Phase 3 grouping engine (item 3.12): deterministic group buckets.

import { t } from "@/i18n";
import type { Entry } from "@/lib/ipc/types";
import { naturalCompare } from "@/lib/sorting";
import type { GroupKey } from "@/lib/views";

export interface EntryGroup {
  id: string;
  label: string;
  entries: Entry[];
}

const DAY_MS = 86_400_000;

export type DateBucket = "today" | "yesterday" | "prev7" | "prev30" | "earlier" | "unknown";

const DATE_BUCKET_ORDER: DateBucket[] = [
  "today",
  "yesterday",
  "prev7",
  "prev30",
  "earlier",
  "unknown",
];

function startOfLocalDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Deterministic local-calendar date bucket relative to `nowMs`. */
export function dateBucket(ms: number | undefined, nowMs: number): DateBucket {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return "unknown";
  const todayStart = startOfLocalDay(nowMs);
  const itemStart = startOfLocalDay(ms);
  const deltaDays = Math.floor((todayStart - itemStart) / DAY_MS);
  if (deltaDays <= 0) return "today";
  if (deltaDays === 1) return "yesterday";
  if (deltaDays <= 7) return "prev7";
  if (deltaDays <= 30) return "prev30";
  return "earlier";
}

function dateBucketLabel(bucket: DateBucket): string {
  switch (bucket) {
    case "today":
      return t("browser.groups.today");
    case "yesterday":
      return t("browser.groups.yesterday");
    case "prev7":
      return t("browser.groups.previous7");
    case "prev30":
      return t("browser.groups.previous30");
    case "earlier":
      return t("browser.groups.earlier");
    default:
      return t("browser.groups.unknown");
  }
}

export type SizeBucket = "empty" | "small" | "medium" | "large" | "huge" | "unknown";

const SIZE_BUCKET_ORDER: SizeBucket[] = ["empty", "small", "medium", "large", "huge", "unknown"];

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Deterministic size buckets: Empty, Small (<1 MB), Medium (<100 MB), Large (<1 GB), Huge. */
export function sizeBucket(entry: Entry): SizeBucket {
  if (entry.kind === "folder" || entry.size === undefined || entry.size === null) return "unknown";
  if (entry.size === 0) return "empty";
  if (entry.size < MB) return "small";
  if (entry.size < 100 * MB) return "medium";
  if (entry.size < GB) return "large";
  return "huge";
}

function sizeBucketLabel(bucket: SizeBucket): string {
  switch (bucket) {
    case "empty":
      return t("browser.groups.sizeEmpty");
    case "small":
      return t("browser.groups.sizeSmall");
    case "medium":
      return t("browser.groups.sizeMedium");
    case "large":
      return t("browser.groups.sizeLarge");
    case "huge":
      return t("browser.groups.sizeHuge");
    default:
      return t("browser.groups.unknown");
  }
}

export function firstLetterBucket(name: string): string {
  if (!name) return "#";
  const first = Array.from(name.trim())[0] ?? "";
  if (!first) return "#";
  const normalized = first.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const upper = normalized.toUpperCase();
  return /^[A-Z]$/.test(upper) ? upper : "#";
}

/**
 * Groups already-sorted entries. Groups have deterministic ordering and labels;
 * entries keep their incoming (sorted) order inside each group.
 */
export function groupEntries(
  entries: Entry[],
  groupBy: GroupKey,
  nowMs = Date.now(),
): EntryGroup[] {
  if (groupBy === "none") {
    return entries.length > 0 ? [{ id: "all", label: "", entries }] : [];
  }

  if (groupBy === "kind") {
    const map = new Map<string, Entry[]>();
    for (const entry of entries) {
      const label =
        entry.kindLabel ??
        (entry.kind === "folder" ? t("browser.kindFolder") : t("browser.kindFile"));
      const list = map.get(label);
      if (list) list.push(entry);
      else map.set(label, [entry]);
    }
    return [...map.entries()]
      .sort((a, b) => naturalCompare(a[0], b[0]))
      .map(([label, list]) => ({ id: `kind:${label}`, label, entries: list }));
  }

  if (groupBy === "modified" || groupBy === "created") {
    const field = groupBy;
    const buckets = new Map<DateBucket, Entry[]>();
    for (const entry of entries) {
      const bucket = dateBucket(field === "modified" ? entry.modifiedMs : entry.createdMs, nowMs);
      const list = buckets.get(bucket);
      if (list) list.push(entry);
      else buckets.set(bucket, [entry]);
    }
    const result: EntryGroup[] = [];
    for (const bucket of DATE_BUCKET_ORDER) {
      const list = buckets.get(bucket);
      if (list && list.length > 0) {
        result.push({
          id: `${field}:${bucket}`,
          label: dateBucketLabel(bucket),
          entries: list,
        });
      }
    }
    return result;
  }

  if (groupBy === "size") {
    const buckets = new Map<SizeBucket, Entry[]>();
    for (const entry of entries) {
      const bucket = sizeBucket(entry);
      const list = buckets.get(bucket);
      if (list) list.push(entry);
      else buckets.set(bucket, [entry]);
    }
    const result: EntryGroup[] = [];
    for (const bucket of SIZE_BUCKET_ORDER) {
      const list = buckets.get(bucket);
      if (list && list.length > 0) {
        result.push({
          id: `size:${bucket}`,
          label: sizeBucketLabel(bucket),
          entries: list,
        });
      }
    }
    return result;
  }

  if (groupBy === "tags") {
    const map = new Map<string, Entry[]>();
    for (const entry of entries) {
      const tags =
        entry.tags && entry.tags.length > 0 ? entry.tags : [t("browser.groups.untagged")];
      for (const tag of tags) {
        const list = map.get(tag);
        if (list) list.push(entry);
        else map.set(tag, [entry]);
      }
    }
    const untagged = t("browser.groups.untagged");
    return [...map.entries()]
      .sort((a, b) => {
        if (a[0] === untagged) return 1;
        if (b[0] === untagged) return -1;
        return naturalCompare(a[0], b[0]);
      })
      .map(([tag, list]) => ({ id: `tag:${tag}`, label: tag, entries: list }));
  }

  if (groupBy === "firstLetter") {
    const map = new Map<string, Entry[]>();
    for (const entry of entries) {
      const letter = firstLetterBucket(entry.name);
      const list = map.get(letter);
      if (list) list.push(entry);
      else map.set(letter, [entry]);
    }
    return [...map.entries()]
      .sort((a, b) => {
        if (a[0] === "#") return 1;
        if (b[0] === "#") return -1;
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
      })
      .map(([letter, list]) => ({ id: `letter:${letter}`, label: letter, entries: list }));
  }

  // location/provider
  const map = new Map<string, { label: string; entries: Entry[] }>();
  for (const entry of entries) {
    const location = entry.location;
    const key = `${location.provider}:${location.path}`;
    const label =
      location.provider === "local"
        ? t("browser.groups.local")
        : location.display || location.provider;
    const existing = map.get(key);
    if (existing) existing.entries.push(entry);
    else map.set(key, { label, entries: [entry] });
  }
  return [...map.entries()]
    .sort((a, b) => naturalCompare(a[1].label, b[1].label))
    .map(([key, value]) => ({ id: `location:${key}`, label: value.label, entries: value.entries }));
}
