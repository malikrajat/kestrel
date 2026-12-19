// Phase 11 archive path helpers. Mirrors `crates/kestrel-archive/src/path.rs`
// so the UI can build breadcrumbs, nested archive locations and opaque entry
// ids without parsing raw OS paths itself.

import type { Entry, TabLocation } from "@/lib/ipc/types";

export const ARCHIVE_CHAIN_SEP = "\u001e";
export const ARCHIVE_INNER_SEP = "\u001f";
export const ARCHIVE_ENTRY_PREFIX = "archive-entry:";

export interface ParsedArchivePath {
  /** archives[0] is the outer local archive file; subsequent entries are nested archives. */
  archives: string[];
  /** Current folder inside the innermost archive ("" = root). */
  inner: string;
}

export function normalizeInnerPath(input: string): string {
  const parts: string[] = [];
  for (const segment of input.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join("/");
}

export function parseArchivePath(path: string): ParsedArchivePath {
  const sepIndex = path.indexOf(ARCHIVE_INNER_SEP);
  const chain = sepIndex >= 0 ? path.slice(0, sepIndex) : path;
  const inner = sepIndex >= 0 ? path.slice(sepIndex + ARCHIVE_INNER_SEP.length) : "";
  const archives = chain.split(ARCHIVE_CHAIN_SEP).filter((segment) => segment.length > 0);
  return { archives, inner: normalizeInnerPath(inner) };
}

export function buildArchivePath(parsed: ParsedArchivePath): string {
  return `${parsed.archives.join(ARCHIVE_CHAIN_SEP)}${ARCHIVE_INNER_SEP}${normalizeInnerPath(parsed.inner)}`;
}

export function baseNameOfPath(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed) return path;
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}\\`;
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

export function archiveNameOf(parsed: ParsedArchivePath): string {
  const last = parsed.archives[parsed.archives.length - 1] ?? "";
  return baseNameOfPath(last);
}

export function archiveDisplay(parsed: ParsedArchivePath): string {
  const root = archiveNameOf(parsed);
  return parsed.inner ? `${root}/${parsed.inner}` : root;
}

export function archiveLocationFor(parsed: ParsedArchivePath): TabLocation {
  return {
    provider: "archive",
    path: buildArchivePath(parsed),
    display: archiveDisplay(parsed),
  };
}

export function archiveRootLocation(archiveFilePath: string): TabLocation {
  return archiveLocationFor({ archives: [archiveFilePath], inner: "" });
}

export function joinInnerPath(parent: string, child: string): string {
  const base = normalizeInnerPath(parent);
  const next = normalizeInnerPath(child);
  if (!base) return next;
  if (!next) return base;
  return `${base}/${next}`;
}

export function enterInnerArchive(parsed: ParsedArchivePath, segment: string): ParsedArchivePath {
  return { archives: [...parsed.archives], inner: joinInnerPath(parsed.inner, segment) };
}

export function enterNestedArchive(
  parsed: ParsedArchivePath,
  entryPath: string,
): ParsedArchivePath {
  const nested = joinInnerPath(parsed.inner, entryPath);
  return { archives: [...parsed.archives, nested], inner: "" };
}

export type ArchiveParentTarget =
  | { kind: "inner"; path: ParsedArchivePath }
  | { kind: "nested"; path: ParsedArchivePath; selectInner: string }
  | { kind: "local"; archiveFile: string };

export function archiveParentTarget(parsed: ParsedArchivePath): ArchiveParentTarget {
  if (parsed.inner) {
    const parts = parsed.inner.split("/");
    parts.pop();
    return { kind: "inner", path: { archives: [...parsed.archives], inner: parts.join("/") } };
  }
  if (parsed.archives.length > 1) {
    const nestedEntry = parsed.archives[parsed.archives.length - 1] ?? "";
    const archives = parsed.archives.slice(0, -1);
    const parts = nestedEntry.split("/");
    parts.pop();
    return {
      kind: "nested",
      path: { archives, inner: parts.join("/") },
      selectInner: nestedEntry,
    };
  }
  return { kind: "local", archiveFile: parsed.archives[0] ?? "" };
}

export function archiveParentTabLocation(parsed: ParsedArchivePath): TabLocation | null {
  const parent = archiveParentTarget(parsed);
  if (parent.kind === "local") return null;
  return archiveLocationFor(parent.path);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let index = 0; index < hex.length; index += 1) {
    const nibble = Number.parseInt(hex.slice(index, index + 1), 16);
    if (Number.isNaN(nibble)) return null;
    const byteIndex = Math.floor(index / 2);
    out[byteIndex] = (out[byteIndex] ?? 0) | (index % 2 === 0 ? nibble << 4 : nibble);
  }
  return out;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function archiveEntryId(locationPath: string, innerPath: string): string {
  return `${ARCHIVE_ENTRY_PREFIX}${bytesToHex(encoder.encode(locationPath))}|${bytesToHex(
    encoder.encode(normalizeInnerPath(innerPath)),
  )}`;
}

export function parseArchiveEntryId(id: string): { locationPath: string; inner: string } | null {
  if (!id.startsWith(ARCHIVE_ENTRY_PREFIX)) return null;
  const rest = id.slice(ARCHIVE_ENTRY_PREFIX.length);
  const [left, right] = rest.split("|");
  if (left === undefined || right === undefined) return null;
  const locationBytes = hexToBytes(left);
  const innerBytes = hexToBytes(right);
  if (!locationBytes || !innerBytes) return null;
  try {
    return {
      locationPath: decoder.decode(locationBytes),
      inner: decoder.decode(innerBytes),
    };
  } catch {
    return null;
  }
}

export function entryInnerPath(entry: Pick<Entry, "id" | "location">): string | null {
  const parsed = parseArchiveEntryId(entry.id);
  if (parsed) return parsed.inner;
  return null;
}

/** Percent-encodes a location path the same way Rust `LocationRef::to_uri` does. */
export function archiveUriForPath(path: string): string {
  const bytes = encoder.encode(path);
  let out = "";
  for (const byte of bytes) {
    const isUnreserved =
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x2d ||
      byte === 0x5f ||
      byte === 0x2e ||
      byte === 0x7e;
    if (isUnreserved) {
      out += String.fromCharCode(byte);
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return `kestrel://archive/${out}`;
}

export function isArchiveFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return [".zip", ".7z", ".tar", ".tar.gz", ".tgz", ".gz", ".rar"].some((suffix) =>
    lower.endsWith(suffix),
  );
}

export function isNestedArchiveEntryName(name: string): boolean {
  const lower = name.toLowerCase();
  // Single-file `.gz` entries become ordinary files named without `.gz`, so
  // treat only real multi-entry archives as navigable containers here.
  return [".zip", ".7z", ".tar", ".tar.gz", ".tgz", ".rar"].some((suffix) =>
    lower.endsWith(suffix),
  );
}

export function defaultExtractFolderName(archiveName: string): string {
  const lower = archiveName.toLowerCase();
  for (const suffix of [".tar.gz", ".tgz", ".zip", ".7z", ".tar", ".rar", ".gz"]) {
    if (lower.endsWith(suffix) && archiveName.length > suffix.length) {
      return archiveName.slice(0, archiveName.length - suffix.length);
    }
  }
  return archiveName;
}

export function archiveOuterFilePath(parsed: ParsedArchivePath): string {
  return parsed.archives[0] ?? "";
}
