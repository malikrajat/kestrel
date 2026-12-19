// Mock backend for Phase 8 search, indexing, Smart Folders, recents and the
// Gallery hub. Mirrors the Rust contract against the in-memory mock filesystem
// so Vite/Playwright/Vitest exercise the real UI flows.

import {
  classifyKind,
  collectHighlightTerms,
  type DateRange,
  type EvalContext,
  type Expr,
  fold,
  type MatchRow,
  matchesRow,
  parseQuery,
  resolveDateRange,
} from "@/lib/search/query";
import {
  type MockFileSnapshot,
  mockAllNodes,
  mockFsHome,
  mockPathExists,
  mockPathInfo,
} from "./mock_fs";
import type {
  GalleryRequest,
  GalleryResponse,
  GallerySource,
  IndexLocationInfo,
  IndexProgressEvent,
  IndexStatus,
  RecentSearch,
  SavedSearchInput,
  SavedSearchTransferResult,
  ScopeRoot,
  SearchRequest,
  SearchResponse,
  SearchResultItem,
  SmartFolder,
  SmartFolderImportResult,
} from "./types";

const SMART_KEY = "kestrel.mock.search.smartFolders.v1";
const RECENT_KEY = "kestrel.mock.search.recentSearches.v1";
const GALLERY_KEY = "kestrel.mock.search.gallerySources.v1";
const LOCATIONS_KEY = "kestrel.mock.search.indexLocations.v1";
const CLEARED_KEY = "kestrel.mock.search.cleared.v1";
const EXPORTED_KEY = "kestrel.mock.search.exported.v1";
const SETTINGS_KEY = "kestrel.mock.settings.v1";

interface StoredLocation {
  path: string;
  enabled: boolean;
  lastIndexedAt: number | null;
}

let mockPaused = false;
let mockSearchDelayMs = 0;
let mockSearchCounter = 0;
const cancelledRequests = new Set<string>();
const countRequests = new Set<string>();

function readJson<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore
  }
}

function readSearchSettings(): {
  contentIndexing: boolean;
  exclusionPatterns: string[];
  keepRecentSearches: boolean;
  indexLocationsEnabled: boolean;
  trackRecentFiles: boolean;
} {
  const raw = readJson<{
    search?: {
      contentIndexing?: boolean;
      exclusionPatterns?: string[];
      keepRecentSearches?: boolean;
      indexedLocations?: string[];
      indexLocationsEnabled?: boolean;
    };
    recents?: { trackRecentFiles?: boolean };
  }>(SETTINGS_KEY, {});
  return {
    contentIndexing: raw.search?.contentIndexing === true,
    exclusionPatterns: raw.search?.exclusionPatterns ?? [
      "$RECYCLE.BIN",
      "System Volume Information",
      "node_modules",
      ".git",
    ],
    keepRecentSearches: raw.search?.keepRecentSearches !== false,
    indexLocationsEnabled: raw.search?.indexLocationsEnabled !== false,
    trackRecentFiles: raw.recents?.trackRecentFiles !== false,
  };
}

function sepOf(path: string): string {
  return path.includes("\\") ? "\\" : "/";
}

function normalizePath(path: string): string {
  const sep = sepOf(path);
  let out = path.replace(/[\\/]+/g, sep);
  while (out.length > 1 && out.endsWith(sep) && !/^[A-Za-z]:\\$/.test(out)) {
    out = out.slice(0, -1);
  }
  return out;
}

function pathKey(path: string): string {
  const normalized = normalizePath(path);
  return /Windows/i.test(typeof navigator !== "undefined" ? navigator.userAgent : "")
    ? normalized.toLowerCase()
    : normalized;
}

function parentOf(path: string): string {
  const normalized = normalizePath(path);
  if (/^[A-Za-z]:\\$/.test(normalized) || normalized === "/") return "";
  const idx = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
  if (idx < 0) return "";
  if (idx === 2 && normalized[1] === ":") return normalized.slice(0, 3);
  if (idx === 0) return "/";
  return normalized.slice(0, idx);
}

function isWithin(path: string, root: string): boolean {
  const p = pathKey(path);
  const r = pathKey(root);
  return (
    p === r ||
    p.startsWith(r.endsWith("/") || r.endsWith("\\") ? r : `${r}/`) ||
    p.startsWith(`${r}\\`)
  );
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

function mimeForExtension(ext: string): string | undefined {
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "svg":
      return "image/svg+xml";
    case "pdf":
      return "application/pdf";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "flac":
      return "audio/flac";
    case "mp4":
      return "video/mp4";
    case "txt":
    case "md":
    case "log":
      return "text/plain";
    case "json":
      return "application/json";
    case "csv":
      return "text/csv";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "zip":
      return "application/zip";
    default:
      return undefined;
  }
}

function kindLabelFor(name: string, kind: string, fallback?: string): string {
  if (fallback) return fallback;
  if (kind === "folder") return "File folder";
  switch (kind) {
    case "image":
      return `${extensionOf(name).toUpperCase()} Image`;
    case "audio":
      return "Audio file";
    case "video":
      return "Video file";
    case "document":
      return "Document";
    case "archive":
      return "Archive";
    case "code":
      return "Source file";
    case "text":
      return "Text Document";
    case "executable":
      return "Application";
    case "font":
      return "Font";
    default: {
      const ext = extensionOf(name);
      return ext ? `${ext.toUpperCase()} File` : "File";
    }
  }
}

function readLocations(): StoredLocation[] {
  const stored = readJson<StoredLocation[] | null>(LOCATIONS_KEY, null);
  if (stored && Array.isArray(stored) && stored.length > 0) return stored;
  const home = mockFsHome();
  const defaults: StoredLocation[] = [
    { path: home, enabled: true, lastIndexedAt: Date.now() - 60_000 },
  ];
  writeJson(LOCATIONS_KEY, defaults);
  return defaults;
}

function writeLocations(locations: StoredLocation[]): void {
  writeJson(LOCATIONS_KEY, locations);
}

function isCleared(): boolean {
  return readJson<boolean>(CLEARED_KEY, false);
}

function setCleared(value: boolean): void {
  writeJson(CLEARED_KEY, value);
}

function isNodeExcluded(node: MockFileSnapshot, patterns: string[]): boolean {
  const parts = node.path.split(/[\\/]+/);
  const name = node.name;
  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim();
    if (!pattern) continue;
    if (pattern.includes("/") || pattern.includes("\\")) {
      const normalized = pattern.replace(/\\/g, "/");
      const pathNorm = node.path.replace(/\\/g, "/");
      if (pathNorm.toLowerCase().startsWith(normalized.toLowerCase())) return true;
      continue;
    }
    const regex = new RegExp(
      `^${pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\?/g, ".")}$`,
      "i",
    );
    if (regex.test(name) || parts.some((part) => regex.test(part))) return true;
  }
  return false;
}

function indexedNodes(): MockFileSnapshot[] {
  if (isCleared()) return [];
  const settings = readSearchSettings();
  const locations = readLocations().filter((location) => {
    if (!location.enabled) return false;
    if (!mockPathExists(location.path)) return false;
    return mockPathInfo(location.path)?.kind === "folder";
  });
  return mockAllNodes().filter((node) => {
    if (node.path === mockFsHome() && node.kind === "folder") {
      // The home folder itself is the root, not an indexed child entry.
      return false;
    }
    if (node.hidden) return false;
    if (isNodeExcluded(node, settings.exclusionPatterns)) return false;
    return locations.some(
      (location) =>
        isWithin(node.path, location.path) && pathKey(node.path) !== pathKey(location.path),
    );
  });
}

function nodeToRow(node: MockFileSnapshot, includeContent: boolean): MatchRow {
  const extension = node.extension ?? extensionOf(node.name);
  const mime = mimeForExtension(extension);
  const kind = node.kind === "folder" ? "folder" : classifyKind(node.name, mime, false);
  return {
    name: node.name,
    path: node.path,
    folder: parentOf(node.path),
    kind,
    extension,
    size: node.size ?? 0,
    modifiedMs: node.modifiedMs,
    createdMs: node.createdMs,
    tags: node.tags ?? [],
    comment: node.comments ?? "",
    content: includeContent ? node.content : undefined,
    hidden: node.hidden,
    system: false,
  };
}

function nodeToResult(
  node: MockFileSnapshot,
  indexed: boolean,
  expr: Expr | null,
  includeContent: boolean,
): SearchResultItem {
  const row = nodeToRow(node, includeContent);
  const mime = mimeForExtension(row.extension);
  const terms = collectHighlightTerms(expr);
  let snippet: string | undefined;
  if (includeContent && node.content) {
    const foldedContent = fold(node.content);
    for (const term of terms) {
      const needle = fold(term);
      if (!needle) continue;
      const found = foldedContent.indexOf(needle);
      if (found >= 0) {
        const start = Math.max(0, found - 60);
        const end = Math.min(node.content.length, found + 120);
        snippet = `${start > 0 ? "…" : ""}${node.content.slice(start, end).replace(/\s+/g, " ").trim()}${end < node.content.length ? "…" : ""}`;
        break;
      }
    }
  }
  return {
    path: node.path,
    name: node.name,
    kind: row.kind,
    size: row.size,
    modifiedMs: row.modifiedMs ?? null,
    createdMs: row.createdMs ?? null,
    extension: row.extension,
    kindLabel: kindLabelFor(node.name, row.kind, node.kindLabel),
    mime: mime ?? null,
    tags: row.tags,
    comment: row.comment,
    folder: row.folder,
    snippet: snippet ?? null,
    hidden: row.hidden,
    system: row.system,
    contentIndexed: Boolean(node.content && includeContent),
    indexed,
    takenMs: row.modifiedMs ?? null,
  };
}

function sortItems(items: SearchResultItem[], sortKey: string, sortDir: string): void {
  const descending = sortDir.toLowerCase() === "desc";
  items.sort((a, b) => {
    let diff = 0;
    switch (sortKey) {
      case "modified":
        diff = (a.modifiedMs ?? 0) - (b.modifiedMs ?? 0);
        break;
      case "created":
        diff = (a.createdMs ?? 0) - (b.createdMs ?? 0);
        break;
      case "size":
        diff = a.size - b.size;
        break;
      case "kind":
        diff = a.kind.localeCompare(b.kind);
        break;
      case "path":
        diff = fold(a.folder).localeCompare(fold(b.folder));
        break;
      case "tags":
        diff = a.tags.join(",").localeCompare(b.tags.join(","));
        break;
      default:
        diff = fold(a.name).localeCompare(fold(b.name));
    }
    if (diff === 0) diff = fold(a.path).localeCompare(fold(b.path));
    return descending ? -diff : diff;
  });
}

function coversScope(locations: StoredLocation[], root: string): boolean {
  if (isCleared()) return false;
  const key = pathKey(root);
  return locations.some((location) => {
    if (!location.enabled) return false;
    const locKey = pathKey(location.path);
    return key === locKey || key.startsWith(`${locKey}/`) || key.startsWith(`${locKey}\\`);
  });
}

function excludedBySettings(path: string, patterns: string[]): boolean {
  const name = path.split(/[\\/]+/).pop() ?? path;
  return isNodeExcluded({ path, name, kind: "file", hidden: name.startsWith(".") }, patterns);
}

function dispatchProgress(detail: {
  requestId: string;
  scanned: number;
  matched: number;
  currentPath: string;
  phase: string;
}): void {
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("kestrel-mock-search-progress", { detail }));
    }
  } catch {
    // ignore
  }
}

export async function mockSearchItems(request: SearchRequest): Promise<SearchResponse> {
  const requestId = request.requestId || `mock-search-${++mockSearchCounter}`;
  countRequests.add(requestId);
  cancelledRequests.delete(requestId);
  const started = performance.now();
  const settings = readSearchSettings();
  let expr: Expr | null = null;
  try {
    expr = parseQuery(request.query, request.matchMode === "any" ? "or" : "and");
  } catch (error) {
    throw {
      code: "INVALID_INPUT",
      message: "Search query is not valid.",
      detail: error instanceof Error ? error.message : String(error),
      retryable: false,
    };
  }
  const highlightTerms = collectHighlightTerms(expr);
  if (!expr) {
    return {
      items: [],
      total: 0,
      scanned: 0,
      tookMs: performance.now() - started,
      source: "indexed",
      cancelled: false,
      truncated: false,
      highlightTerms,
      warnings: [],
    };
  }
  const ctx: EvalContext = { nowMs: Date.now() };
  if (mockSearchDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, mockSearchDelayMs));
  }
  const locations = readLocations();
  const includeHidden = request.includeHidden === true;
  const includeSystem = request.includeSystem === true;
  const sortKey = request.sortKey ?? "name";
  const sortDir = request.sortDir ?? "asc";
  const limit = Math.max(1, request.limit ?? 2000);
  const offset = request.offset ?? 0;
  const allNodes = mockAllNodes();
  const expand = request.expandSubfolders !== false;
  let allIndexed = request.allIndexed;
  const indexedRoots: ScopeRoot[] = [];
  const liveRoots: ScopeRoot[] = [];
  if (!allIndexed) {
    if (request.scopeRoots.length === 0) allIndexed = true;
    for (const root of request.scopeRoots) {
      const adjusted = { path: root.path, recursive: expand ? root.recursive : false };
      if (coversScope(locations, root.path)) indexedRoots.push(adjusted);
      else liveRoots.push(adjusted);
    }
  }
  const sourceParts: string[] = [];
  const warnings: string[] = [];
  let scanned = 0;
  let cancelled = false;
  let items: SearchResultItem[] = [];
  let total = 0;
  let truncated = false;

  const delayStep = async (ms: number): Promise<void> => {
    if (ms <= 0) return;
    const step = Math.min(40, ms);
    let remaining = ms;
    while (remaining > 0) {
      if (cancelledRequests.has(requestId)) {
        cancelled = true;
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, step));
      remaining -= step;
    }
  };

  if (allIndexed || indexedRoots.length > 0) {
    sourceParts.push("indexed");
    const nodes = indexedNodes();
    const matched: SearchResultItem[] = [];
    for (const node of nodes) {
      const row = nodeToRow(node, settings.contentIndexing);
      if (!includeHidden && row.hidden) continue;
      if (!allIndexed) {
        const inScope = indexedRoots.some((root) =>
          root.recursive
            ? isWithin(node.path, root.path) && pathKey(node.path) !== pathKey(root.path)
            : pathKey(parentOf(node.path)) === pathKey(root.path),
        );
        if (!inScope) continue;
      }
      scanned += 1;
      if (mockSearchDelayMs > 0 && scanned % 40 === 0) {
        await delayStep(20);
        dispatchProgress({
          requestId,
          scanned,
          matched: matched.length,
          currentPath: parentOf(node.path),
          phase: "scanning",
        });
        if (cancelled) break;
      }
      if (matchesRow(row, expr, ctx)) {
        matched.push(nodeToResult(node, true, expr, settings.contentIndexing));
      }
    }
    sortItems(matched, sortKey, sortDir);
    total += matched.length;
    if (liveRoots.length === 0) {
      truncated = matched.length > offset + limit;
      items.push(...matched.slice(offset, offset + limit));
    } else {
      items.push(...matched.slice(0, 5000));
    }
  }
  if (liveRoots.length > 0) {
    sourceParts.push("live");
    const matched: SearchResultItem[] = [];
    for (const root of liveRoots) {
      const exists =
        mockPathExists(root.path) || allNodes.some((node) => isWithin(node.path, root.path));
      if (!exists) {
        warnings.push(`The location is not available: ${root.path}`);
        continue;
      }
      const scoped = allNodes.filter((node) => {
        if (pathKey(node.path) === pathKey(root.path)) return false;
        if (!isWithin(node.path, root.path)) return false;
        if (!root.recursive) return pathKey(parentOf(node.path)) === pathKey(root.path);
        return true;
      });
      for (const node of scoped) {
        if ((!includeHidden && node.hidden) || (!includeSystem && false)) continue;
        if (excludedBySettings(node.path, settings.exclusionPatterns)) continue;
        scanned += 1;
        if (mockSearchDelayMs > 0 && scanned % 25 === 0) {
          await delayStep(25);
          dispatchProgress({
            requestId,
            scanned,
            matched: matched.length,
            currentPath: parentOf(node.path),
            phase: "scanning",
          });
          if (cancelledRequests.has(requestId)) {
            cancelled = true;
            break;
          }
        }
        const row = nodeToRow(node, false);
        if (matchesRow(row, expr, ctx)) {
          matched.push(nodeToResult(node, false, expr, false));
        }
      }
      if (cancelled) break;
    }
    sortItems(matched, sortKey, sortDir);
    total += matched.length;
    if (indexedRoots.length === 0 && !allIndexed) {
      truncated = matched.length > offset + limit;
      items.push(...matched.slice(offset, offset + limit));
    } else {
      items.push(...matched);
    }
  }
  if (items.length > 5000) items = items.slice(0, 5000);
  if (cancelled) {
    // Return whatever partial results were collected so far.
    items = items.slice(0, limit);
  } else {
    const seen = new Set<string>();
    items = items.filter((item) => {
      const key = pathKey(item.path);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    sortItems(items, sortKey, sortDir);
    if (sourceParts.length > 1) {
      total = items.length;
      items = items.slice(offset, offset + limit);
    }
  }
  countRequests.delete(requestId);
  cancelledRequests.delete(requestId);
  const source = sourceParts.length > 1 ? "mixed" : sourceParts[0] === "live" ? "live" : "indexed";
  return {
    items,
    total,
    scanned,
    tookMs: performance.now() - started,
    source,
    cancelled,
    truncated,
    highlightTerms,
    warnings,
  };
}

export function mockCancelSearch(requestId: string): boolean {
  if (!countRequests.has(requestId) && !cancelledRequests.has(requestId)) return false;
  cancelledRequests.add(requestId);
  return true;
}

export function mockSetSearchDelay(ms: number): void {
  mockSearchDelayMs = Math.max(0, ms);
}

export function mockGetIndexStatus(): IndexStatus {
  const settings = readSearchSettings();
  const locations = readLocations();
  const cleared = isCleared();
  const nodes = cleared ? [] : indexedNodes();
  const contentCount = settings.contentIndexing
    ? nodes.filter((node) => node.kind === "file" && Boolean(node.content)).length
    : 0;
  const folderKeys = new Set(nodes.map((node) => pathKey(parentOf(node.path))));
  const paused = mockPaused || !settings.indexLocationsEnabled;
  const locationInfos: IndexLocationInfo[] = locations.map((location) => {
    const exists = mockPathExists(location.path) && mockPathInfo(location.path)?.kind === "folder";
    let status: string;
    if (!exists) status = "offline";
    else if (!location.enabled) status = "disabled";
    else if (paused) status = "paused";
    else if (cleared || !location.lastIndexedAt) status = "never";
    else status = "indexed";
    return {
      path: location.path,
      label:
        location.path
          .split(/[\\/]+/)
          .filter(Boolean)
          .pop() ?? location.path,
      enabled: location.enabled,
      status,
      fileCount: cleared ? 0 : nodes.filter((node) => isWithin(node.path, location.path)).length,
      lastIndexedMs: cleared ? null : location.lastIndexedAt,
      lastError: null,
      exists,
    };
  });
  const lastIndexed = locations.reduce<number | null>((latest, location) => {
    if (location.lastIndexedAt === null) return latest;
    return latest === null ? location.lastIndexedAt : Math.max(latest, location.lastIndexedAt);
  }, null);
  return {
    dbBytes: nodes.length > 0 ? 32768 + nodes.length * 512 : 0,
    schemaVersion: 1,
    fileCount: cleared ? 0 : nodes.length,
    contentCount,
    folderCount: cleared ? 0 : folderKeys.size,
    locations: locationInfos,
    paused,
    indexing: false,
    lastIndexedMs: cleared ? null : lastIndexed,
    corruptionRecovered: false,
    ftsAvailable: true,
    progress: null as IndexProgressEvent | null,
  };
}

export function mockAddIndexLocation(path: string): IndexStatus {
  const trimmed = path.trim();
  if (!trimmed)
    throw { code: "INVALID_INPUT", message: "A folder path is required.", retryable: false };
  if (!mockPathExists(trimmed) || mockPathInfo(trimmed)?.kind !== "folder") {
    throw {
      code: "NOT_FOUND",
      message: "The folder does not exist.",
      retryable: false,
      location: trimmed,
    };
  }
  const locations = readLocations();
  if (locations.some((location) => pathKey(location.path) === pathKey(trimmed))) {
    throw { code: "INVALID_INPUT", message: "That folder is already indexed.", retryable: false };
  }
  locations.push({ path: normalizePath(trimmed), enabled: true, lastIndexedAt: Date.now() });
  writeLocations(locations);
  return mockGetIndexStatus();
}

export function mockRemoveIndexLocation(path: string): IndexStatus {
  const locations = readLocations().filter((location) => pathKey(location.path) !== pathKey(path));
  writeLocations(locations);
  return mockGetIndexStatus();
}

export function mockSetIndexLocationEnabled(path: string, enabled: boolean): IndexStatus {
  const locations = readLocations();
  const target = locations.find((location) => pathKey(location.path) === pathKey(path));
  if (!target)
    throw { code: "NOT_FOUND", message: "The indexed location was not found.", retryable: false };
  target.enabled = enabled;
  if (enabled) target.lastIndexedAt = Date.now();
  writeLocations(locations);
  return mockGetIndexStatus();
}

export function mockSetIndexPaused(paused: boolean): IndexStatus {
  mockPaused = paused;
  return mockGetIndexStatus();
}

export function mockRebuildIndex(): IndexStatus {
  setCleared(false);
  const locations = readLocations().map((location) => ({
    ...location,
    lastIndexedAt: location.enabled ? Date.now() : location.lastIndexedAt,
  }));
  writeLocations(locations);
  return mockGetIndexStatus();
}

export function mockClearIndex(): IndexStatus {
  setCleared(true);
  const locations = readLocations().map((location) => ({
    ...location,
    lastIndexedAt: null,
  }));
  writeLocations(locations);
  return mockGetIndexStatus();
}

// ---- Smart folders ---------------------------------------------------------

function readSmartFolders(): SmartFolder[] {
  return readJson<SmartFolder[]>(SMART_KEY, []).sort(
    (a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt,
  );
}

function writeSmartFolders(folders: SmartFolder[]): void {
  writeJson(SMART_KEY, folders);
}

export function mockListSmartFolders(): SmartFolder[] {
  return readSmartFolders();
}

export function mockSaveSmartFolder(input: SavedSearchInput): SmartFolder {
  const name = input.name.trim();
  if (!name)
    throw { code: "INVALID_INPUT", message: "A Smart Folder name is required.", retryable: false };
  if (name.length > 100) {
    throw {
      code: "INVALID_INPUT",
      message: "Smart Folder names cannot be longer than 100 characters.",
      retryable: false,
    };
  }
  const matchMode = input.matchMode === "any" ? "any" : "all";
  try {
    parseQuery(input.query, matchMode === "any" ? "or" : "and");
  } catch (error) {
    throw {
      code: "INVALID_INPUT",
      message: "The Smart Folder query is not valid.",
      detail: error instanceof Error ? error.message : String(error),
      retryable: false,
    };
  }
  const folders = readSmartFolders();
  const now = Date.now();
  if (input.id) {
    const existing = folders.find((folder) => folder.id === input.id);
    if (!existing)
      throw { code: "NOT_FOUND", message: "The Smart Folder no longer exists.", retryable: false };
    const updated: SmartFolder = {
      ...existing,
      name,
      icon: input.icon ?? existing.icon ?? null,
      color: input.color ?? existing.color ?? null,
      query: input.query.trim(),
      scopes: [...(input.scopes ?? existing.scopes ?? [])],
      matchMode,
      viewMode: input.viewMode ?? existing.viewMode ?? null,
      sortKey: input.sortKey ?? existing.sortKey ?? null,
      sortDir: input.sortDir ?? existing.sortDir ?? null,
      groupBy: input.groupBy ?? existing.groupBy ?? null,
      pinned: input.pinned ?? existing.pinned,
      updatedAt: now,
    };
    writeSmartFolders(folders.map((folder) => (folder.id === existing.id ? updated : folder)));
    return updated;
  }
  const created: SmartFolder = {
    id: `smart-${now}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    icon: input.icon ?? null,
    color: input.color ?? null,
    query: input.query.trim(),
    scopes: [...(input.scopes ?? [])],
    matchMode,
    viewMode: input.viewMode ?? null,
    sortKey: input.sortKey ?? null,
    sortDir: input.sortDir ?? null,
    groupBy: input.groupBy ?? null,
    pinned: input.pinned ?? false,
    sortOrder: folders.length > 0 ? Math.max(...folders.map((folder) => folder.sortOrder)) + 1 : 0,
    createdAt: now,
    updatedAt: now,
  };
  writeSmartFolders([...folders, created]);
  return created;
}

export function mockDeleteSmartFolder(id: string): boolean {
  const folders = readSmartFolders();
  const next = folders.filter((folder) => folder.id !== id);
  writeSmartFolders(next);
  return next.length !== folders.length;
}

export function mockDuplicateSmartFolder(id: string): SmartFolder {
  const existing = readSmartFolders().find((folder) => folder.id === id);
  if (!existing)
    throw { code: "NOT_FOUND", message: "The Smart Folder no longer exists.", retryable: false };
  return mockSaveSmartFolder({
    id: null,
    name: `${existing.name} Copy`,
    icon: existing.icon,
    color: existing.color,
    query: existing.query,
    scopes: existing.scopes,
    matchMode: existing.matchMode,
    viewMode: existing.viewMode,
    sortKey: existing.sortKey,
    sortDir: existing.sortDir,
    groupBy: existing.groupBy,
    pinned: existing.pinned,
  });
}

export function mockReorderSmartFolders(orderedIds: string[]): SmartFolder[] {
  const folders = readSmartFolders();
  const position = new Map(orderedIds.map((id, index) => [id, index]));
  const next = folders
    .map((folder) => ({
      ...folder,
      sortOrder: position.has(folder.id)
        ? (position.get(folder.id) as number)
        : folder.sortOrder + 1000,
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
  writeSmartFolders(next);
  return readSmartFolders();
}

export function mockExportSmartFolders(path?: string | null): SavedSearchTransferResult {
  const folders = readSmartFolders();
  writeJson(EXPORTED_KEY, { version: 1, exportedAtMs: Date.now(), smartFolders: folders });
  return { path: path || "(mock) saved-searches.json", count: folders.length };
}

export function mockImportSmartFolders(path?: string | null): SmartFolderImportResult {
  const exported = readJson<{ smartFolders?: SmartFolder[] } | null>(EXPORTED_KEY, null);
  if (!exported?.smartFolders) {
    throw {
      code: "NOT_FOUND",
      message: "The saved searches file could not be found.",
      retryable: false,
    };
  }
  const current = readSmartFolders();
  let imported = 0;
  let skipped = 0;
  for (const folder of exported.smartFolders) {
    const duplicateName = current.some(
      (existing) =>
        existing.name.toLowerCase() === folder.name.toLowerCase() && existing.id !== folder.id,
    );
    if (duplicateName || !folder.name.trim()) {
      skipped += 1;
      continue;
    }
    try {
      mockSaveSmartFolder({
        id: current.some((existing) => existing.id === folder.id) ? folder.id : null,
        name: folder.name,
        icon: folder.icon,
        color: folder.color,
        query: folder.query,
        scopes: folder.scopes,
        matchMode: folder.matchMode,
        viewMode: folder.viewMode,
        sortKey: folder.sortKey,
        sortDir: folder.sortDir,
        groupBy: folder.groupBy,
        pinned: folder.pinned,
      });
      imported += 1;
    } catch {
      skipped += 1;
    }
  }
  void path;
  return { imported, skipped, smartFolders: readSmartFolders() };
}

// ---- Recent searches -------------------------------------------------------

export function mockListRecentSearches(): RecentSearch[] {
  return readJson<RecentSearch[]>(RECENT_KEY, []);
}

export function mockRecordRecentSearch(query: string): RecentSearch[] {
  if (!readSearchSettings().keepRecentSearches) return mockListRecentSearches();
  const trimmed = query.trim();
  if (!trimmed) return mockListRecentSearches();
  const existing = mockListRecentSearches().filter(
    (item) => item.query.toLowerCase() !== trimmed.toLowerCase(),
  );
  const next = [{ query: trimmed, searchedAtMs: Date.now() }, ...existing].slice(0, 20);
  writeJson(RECENT_KEY, next);
  return next;
}

export function mockRemoveRecentSearch(query: string): RecentSearch[] {
  const next = mockListRecentSearches().filter(
    (item) => item.query.toLowerCase() !== query.trim().toLowerCase(),
  );
  writeJson(RECENT_KEY, next);
  return next;
}

export function mockClearRecentSearches(): RecentSearch[] {
  writeJson(RECENT_KEY, []);
  return [];
}

// ---- Gallery ---------------------------------------------------------------

function defaultGallerySource(): GallerySource {
  const path = `${mockFsHome()}${sepOf(mockFsHome())}Pictures`;
  return { path, label: "Pictures", isDefault: true, exists: mockPathExists(path) };
}

export function mockGetGallerySources(): GallerySource[] {
  const stored = readJson<GallerySource[] | null>(GALLERY_KEY, null);
  if (!stored || stored.length === 0) {
    const defaults = [defaultGallerySource()];
    writeJson(GALLERY_KEY, defaults);
    return defaults.map((source) => ({
      ...source,
      exists: mockPathExists(source.path) && mockPathInfo(source.path)?.kind === "folder",
    }));
  }
  return stored.map((source) => ({
    ...source,
    exists: mockPathExists(source.path) && mockPathInfo(source.path)?.kind === "folder",
  }));
}

export function mockAddGallerySource(path: string): GallerySource[] {
  const trimmed = path.trim();
  if (!trimmed)
    throw {
      code: "INVALID_INPUT",
      message: "A gallery folder path is required.",
      retryable: false,
    };
  if (!mockPathExists(trimmed) || mockPathInfo(trimmed)?.kind !== "folder") {
    throw {
      code: "NOT_FOUND",
      message: "The folder does not exist.",
      retryable: false,
      location: trimmed,
    };
  }
  const sources = mockGetGallerySources();
  if (sources.some((source) => pathKey(source.path) === pathKey(trimmed))) return sources;
  const next = [
    ...sources,
    {
      path: normalizePath(trimmed),
      label:
        trimmed
          .split(/[\\/]+/)
          .filter(Boolean)
          .pop() ?? trimmed,
      isDefault: false,
      exists: true,
    },
  ];
  writeJson(GALLERY_KEY, next);
  return next;
}

export function mockRemoveGallerySource(path: string): GallerySource[] {
  const sources = mockGetGallerySources();
  const target = sources.find((source) => pathKey(source.path) === pathKey(path));
  if (target?.isDefault) {
    throw {
      code: "INVALID_INPUT",
      message: "The default Pictures folder cannot be removed.",
      retryable: false,
    };
  }
  const next = sources.filter((source) => pathKey(source.path) !== pathKey(path));
  writeJson(GALLERY_KEY, next);
  return next;
}

export function mockGetGalleryItems(request: GalleryRequest): GalleryResponse {
  const started = performance.now();
  const sources = mockGetGallerySources();
  const requested =
    request.sources && request.sources.length > 0 ? new Set(request.sources.map(pathKey)) : null;
  const selected = sources.filter((source) => !requested || requested.has(pathKey(source.path)));
  const now = Date.now();
  const recentOnly = request.recentOnly === true;
  const recentCutoff = now - 30 * 86_400_000;
  const collected = new Map<string, SearchResultItem>();
  for (const node of mockAllNodes()) {
    if (node.kind !== "file") continue;
    if (node.hidden) continue;
    const ext = node.extension ?? extensionOf(node.name);
    const mime = mimeForExtension(ext);
    const kind = classifyKind(node.name, mime, false);
    if (kind !== "image" && kind !== "video") continue;
    if (!selected.some((source) => isWithin(node.path, source.path))) continue;
    if (recentOnly && (node.modifiedMs ?? 0) < recentCutoff) continue;
    const row = nodeToRow(node, readSearchSettings().contentIndexing);
    const item: SearchResultItem = {
      path: node.path,
      name: node.name,
      kind,
      size: row.size,
      modifiedMs: row.modifiedMs ?? null,
      createdMs: row.createdMs ?? null,
      extension: row.extension,
      kindLabel: kindLabelFor(node.name, kind, node.kindLabel),
      mime: mime ?? null,
      tags: row.tags,
      comment: row.comment,
      folder: row.folder,
      snippet: null,
      hidden: row.hidden,
      system: false,
      contentIndexed: false,
      indexed: true,
      takenMs: row.modifiedMs ?? null,
    };
    collected.set(pathKey(item.path), item);
  }
  const items = [...collected.values()].sort(
    (a, b) => (b.takenMs ?? b.modifiedMs ?? 0) - (a.takenMs ?? a.modifiedMs ?? 0),
  );
  const total = items.length;
  const limit = request.limit ?? 5000;
  return {
    sources,
    items: items.slice(0, limit),
    total,
    tookMs: performance.now() - started,
  };
}

export function resetMockSearchState(): void {
  mockPaused = false;
  mockSearchDelayMs = 0;
  mockSearchCounter = 0;
  cancelledRequests.clear();
  countRequests.clear();
  try {
    if (typeof localStorage !== "undefined") {
      for (const key of [
        SMART_KEY,
        RECENT_KEY,
        GALLERY_KEY,
        LOCATIONS_KEY,
        CLEARED_KEY,
        EXPORTED_KEY,
      ]) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // ignore
  }
}

// Re-exported for tests that want to compute date range boundaries in the mock.
export function mockResolveDateRange(
  range: DateRange,
  nowMs: number,
): [number | null, number | null] {
  return resolveDateRange(range, nowMs);
}
