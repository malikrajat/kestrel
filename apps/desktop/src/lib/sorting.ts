// Phase 3 sorting engine (item 3.11): natural, locale-aware, deterministic.

import type { Entry } from "@/lib/ipc/types";
import type { SortDir, SortKey } from "@/lib/views";

export type { SortDir, SortKey };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const tieCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "variant" });

export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b) || tieCollator.compare(a, b);
}

export function parseDimensions(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^(\d+)\s*[×xX]\s*(\d+)$/.exec(value.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return width * height;
}

interface KeyResult {
  /** -1/0/1 on the raw key (before direction factor). */
  cmp: number;
  /** True when both sides are missing the value (tie-break by name). */
  equal: boolean;
  /** True when this side is missing a value (sorts after present values). */
  aMissing?: boolean;
  bMissing?: boolean;
}

function compareOptionalNumber(
  a: number | null | undefined,
  b: number | null | undefined,
): KeyResult {
  const aMissing = a === null || a === undefined || Number.isNaN(a);
  const bMissing = b === null || b === undefined || Number.isNaN(b);
  if (aMissing && bMissing) return { cmp: 0, equal: true };
  if (aMissing) return { cmp: 0, equal: false, aMissing: true, bMissing: false };
  if (bMissing) return { cmp: 0, equal: false, aMissing: false, bMissing: true };
  return {
    cmp: a < b ? -1 : a > b ? 1 : 0,
    equal: a === b,
    aMissing: false,
    bMissing: false,
  };
}

function compareOptionalString(
  a: string | null | undefined,
  b: string | null | undefined,
): KeyResult {
  const aMissing = !a;
  const bMissing = !b;
  if (aMissing && bMissing) return { cmp: 0, equal: true };
  if (aMissing) return { cmp: 0, equal: false, aMissing: true, bMissing: false };
  if (bMissing) return { cmp: 0, equal: false, aMissing: false, bMissing: true };
  const cmp = collator.compare(a, b);
  return { cmp, equal: cmp === 0, aMissing: false, bMissing: false };
}

function keyFor(a: Entry, b: Entry, key: SortKey): KeyResult {
  switch (key) {
    case "name": {
      const cmp = collator.compare(a.name, b.name);
      return { cmp, equal: cmp === 0 };
    }
    case "modified":
      return compareOptionalNumber(a.modifiedMs, b.modifiedMs);
    case "created":
      return compareOptionalNumber(a.createdMs, b.createdMs);
    case "added":
      return compareOptionalNumber(a.addedMs, b.addedMs);
    case "kind": {
      const cmp = collator.compare(
        a.kindLabel ?? a.extension ?? "",
        b.kindLabel ?? b.extension ?? "",
      );
      return { cmp, equal: cmp === 0 };
    }
    case "size":
      return compareOptionalNumber(a.size, b.size);
    case "dimensions":
      return compareOptionalNumber(parseDimensions(a.dimensions), parseDimensions(b.dimensions));
    case "duration":
      return compareOptionalNumber(a.durationMs, b.durationMs);
    case "tags":
      return compareOptionalString((a.tags ?? []).join(", "), (b.tags ?? []).join(", "));
    case "extension":
      return compareOptionalString(a.extension, b.extension);
    case "path":
      return compareOptionalString(a.id, b.id);
    case "compressedSize":
      return compareOptionalNumber(a.compressedSize, b.compressedSize);
    case "ratio":
      return compareOptionalNumber(a.compressionRatio, b.compressionRatio);
    default:
      return { cmp: 0, equal: true };
  }
}

/**
 * Sorts entries by `key`/`dir`. Folders stay on top when `foldersOnTop` is true
 * (regardless of direction); missing values sort after present ones; ties are
 * broken by natural name then id so the order is deterministic.
 */
export function sortEntries(
  entries: Entry[],
  key: SortKey,
  dir: SortDir,
  foldersOnTop = true,
): Entry[] {
  const factor = dir === "asc" ? 1 : -1;
  const compare = (a: Entry, b: Entry): number => {
    if (foldersOnTop) {
      const aFolder = a.kind === "folder";
      const bFolder = b.kind === "folder";
      if (aFolder !== bFolder) return aFolder ? -1 : 1;
    }
    const result = keyFor(a, b, key);
    if (result.aMissing !== result.bMissing) return result.aMissing ? 1 : -1;
    if (!result.equal && result.cmp !== 0) return result.cmp * factor;
    return (
      collator.compare(a.name, b.name) ||
      tieCollator.compare(a.name, b.name) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  };
  // Search/listing backends already return sorted rows in the common case;
  // an O(n) check avoids re-sorting thousands of results with Intl.Collator.
  let sorted = true;
  for (let index = 1; index < entries.length; index += 1) {
    const previous = entries[index - 1];
    const current = entries[index];
    if (previous && current && compare(previous, current) > 0) {
      sorted = false;
      break;
    }
  }
  if (sorted) return [...entries];
  return [...entries].sort(compare);
}
