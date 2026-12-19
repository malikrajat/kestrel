// Browser/mock implementation of the Phase 6 content store: tags, comments,
// folder customization, cached metadata, Get Info attributes, Open With and
// template discovery. Kept separate from `mock.ts` so tests can exercise the
// UI without Tauri.

import {
  mockCreatePath,
  mockDuplicatePath,
  mockNodeMetadata,
  mockPathChildren,
  mockPathExists,
  mockPathInfo,
  mockSetNodeComments,
  mockSetNodeFolderCustomization,
  mockSetNodeTags,
} from "./mock_fs";
import type {
  ExtractedMetadata,
  FileAttributesInfo,
  FileAttributesPatch,
  FilePropertiesInfo,
  FolderCustomization,
  NewTemplate,
  OpenWithApp,
  OperationJob,
  TaggedItemInfo,
  TagMutationResult,
  TagRecord,
  TagTransferResult,
} from "./types";

interface MockTagDefinition {
  id: string;
  name: string;
  color: string;
  builtin: boolean;
}

interface MockChangeItem {
  op: "add" | "remove";
  path: string;
  tagId: string;
}

const BUILTIN_TAGS: MockTagDefinition[] = [
  { id: "red", name: "Red", color: "#ff3b30", builtin: true },
  { id: "orange", name: "Orange", color: "#ff9500", builtin: true },
  { id: "yellow", name: "Yellow", color: "#ffcc00", builtin: true },
  { id: "green", name: "Green", color: "#34c759", builtin: true },
  { id: "blue", name: "Blue", color: "#007aff", builtin: true },
  { id: "purple", name: "Purple", color: "#af52de", builtin: true },
  { id: "gray", name: "Gray", color: "#8e8e93", builtin: true },
];

let tags: MockTagDefinition[] = [];
let pathTags = new Map<string, Set<string>>();
let pathComments = new Map<string, string>();
let folderCustomizations = new Map<string, FolderCustomization>();
let attributeOverrides = new Map<
  string,
  {
    readOnly?: boolean;
    hidden?: boolean;
    system?: boolean;
    archive?: boolean;
    executable?: boolean;
    mode?: number;
  }
>();
let changeLog: MockChangeItem[][] = [];
let exportedBundle: string | null = null;
let tagCounter = 1;

function isWindowsEnv(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}

function keyFor(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  return isWindowsEnv() ? normalized.replace(/\//g, "\\").toLowerCase() : normalized;
}

function joinPath(parent: string, name: string): string {
  const sep = isWindowsEnv() ? "\\" : "/";
  return parent.endsWith(sep) ? `${parent}${name}` : `${parent}${sep}${name}`;
}

function parentPath(path: string): string {
  const sep = isWindowsEnv() ? "\\" : "/";
  const trimmed = path.replace(/[\\/]+$/, "");
  const idx = trimmed.lastIndexOf(sep);
  if (idx <= 0) return sep;
  return trimmed.slice(0, idx);
}

function baseName(path: string): string {
  const sepChars = /[\\/]/;
  const parts = path.replace(/[\\/]+$/, "").split(sepChars);
  return parts[parts.length - 1] ?? path;
}

function validColor(color: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(color);
}

function tagRecord(def: MockTagDefinition): TagRecord {
  let count = 0;
  for (const ids of pathTags.values()) {
    if (ids.has(def.id)) count += 1;
  }
  return { ...def, count };
}

function syncNodeTags(path: string): void {
  const ids = pathTags.get(keyFor(path));
  if (!ids || ids.size === 0) {
    mockSetNodeTags(path, undefined);
  } else {
    const names = tags.filter((tag) => ids.has(tag.id)).map((tag) => tag.name);
    mockSetNodeTags(path, names);
  }
}

function resetMockContent(): void {
  tags = BUILTIN_TAGS.map((tag) => ({ ...tag }));
  pathTags = new Map();
  pathComments = new Map();
  folderCustomizations = new Map();
  attributeOverrides = new Map();
  changeLog = [];
  exportedBundle = null;
  tagCounter = 1;
}

resetMockContent();

export { resetMockContent };

export function mockListTags(): TagRecord[] {
  return tags.map(tagRecord).sort((a, b) => a.name.localeCompare(b.name));
}

export function mockCreateTag(name: string, color: string): TagRecord {
  const clean = name.trim();
  if (!clean) {
    throw { code: "NAME_INVALID", message: "A tag name is required.", retryable: false };
  }
  if (tags.some((tag) => tag.name.toLowerCase() === clean.toLowerCase())) {
    throw {
      code: "ALREADY_EXISTS",
      message: "A tag with that name already exists.",
      retryable: false,
    };
  }
  if (!validColor(color)) {
    throw {
      code: "INVALID_INPUT",
      message: "Tag colors must be #rrggbb hex values.",
      retryable: false,
    };
  }
  const created: MockTagDefinition = {
    id: `mock-tag-${tagCounter++}`,
    name: clean,
    color: color.toLowerCase(),
    builtin: false,
  };
  tags.push(created);
  return tagRecord(created);
}

export function mockUpdateTag(id: string, name?: string | null, color?: string | null): TagRecord {
  const tag = tags.find((item) => item.id === id);
  if (!tag) throw { code: "NOT_FOUND", message: "The tag no longer exists.", retryable: false };
  if (name !== undefined && name !== null) {
    const clean = name.trim();
    if (!clean) {
      throw { code: "NAME_INVALID", message: "A tag name is required.", retryable: false };
    }
    if (tags.some((item) => item.id !== id && item.name.toLowerCase() === clean.toLowerCase())) {
      throw {
        code: "ALREADY_EXISTS",
        message: "A tag with that name already exists.",
        retryable: false,
      };
    }
    tag.name = clean;
  }
  if (color !== undefined && color !== null) {
    if (!validColor(color)) {
      throw {
        code: "INVALID_INPUT",
        message: "Tag colors must be #rrggbb hex values.",
        retryable: false,
      };
    }
    tag.color = color.toLowerCase();
  }
  for (const [pathKey, ids] of pathTags.entries()) {
    if (ids.has(id)) {
      const path = pathKeyToPath.get(pathKey);
      if (path) syncNodeTags(path);
    }
  }
  return tagRecord(tag);
}

function mapSubtreePath(oldPath: string, source: string, destination: string): string | null {
  const sourceKey = keyFor(source);
  const oldKey = keyFor(oldPath);
  if (oldKey === sourceKey) return destination;
  const sep = isWindowsEnv() ? "\\" : "/";
  const prefix = `${sourceKey}${sep}`;
  if (!oldKey.startsWith(prefix)) return null;
  const relative = oldPath.slice(source.replace(/[\\/]+$/, "").length).replace(/^[\\/]+/, "");
  if (!relative) return destination;
  return joinPath(destination, relative);
}

export function mockDeleteTag(id: string): null {
  const index = tags.findIndex((tag) => tag.id === id);
  if (index < 0)
    throw { code: "NOT_FOUND", message: "The tag no longer exists.", retryable: false };
  tags.splice(index, 1);
  for (const [pathKey, ids] of [...pathTags.entries()]) {
    if (ids.delete(id)) {
      const path = pathKeyToPath.get(pathKey);
      if (path) syncNodeTags(path);
      if (ids.size === 0) pathTags.delete(pathKey);
    }
  }
  return null;
}

// Track original path spelling per key so node updates work after case folding.
const pathKeyToPath = new Map<string, string>();

function rememberPath(path: string): string {
  const key = keyFor(path);
  pathKeyToPath.set(key, path);
  return key;
}

export function mockSetTags(
  paths: string[],
  addTagIds: string[],
  removeTagIds: string[],
): TagMutationResult {
  for (const id of [...addTagIds, ...removeTagIds]) {
    if (!tags.some((tag) => tag.id === id)) {
      throw { code: "NOT_FOUND", message: "The tag no longer exists.", retryable: false };
    }
  }
  let updated = 0;
  const changes: MockChangeItem[] = [];
  for (const path of paths) {
    const key = rememberPath(path);
    let ids = pathTags.get(key);
    if (!ids) {
      ids = new Set();
      pathTags.set(key, ids);
    }
    for (const tagId of removeTagIds) {
      if (ids.delete(tagId)) {
        changes.push({ op: "remove", path, tagId });
        updated += 1;
      }
    }
    for (const tagId of addTagIds) {
      if (removeTagIds.includes(tagId)) continue;
      if (!ids.has(tagId)) {
        ids.add(tagId);
        changes.push({ op: "add", path, tagId });
        updated += 1;
      }
    }
    if (ids.size === 0) pathTags.delete(key);
    syncNodeTags(path);
  }
  if (changes.length > 0) {
    changeLog.push(changes);
    if (changeLog.length > 50) changeLog.shift();
  }
  return {
    updated,
    portableWritten: 0,
    portableSkipped: 0,
    canUndo: changeLog.length > 0,
  };
}

export function mockUndoTagChange(): boolean {
  const changes = changeLog.pop();
  if (!changes) return false;
  for (const change of [...changes].reverse()) {
    const key = rememberPath(change.path);
    let ids = pathTags.get(key);
    if (!ids) {
      ids = new Set();
      pathTags.set(key, ids);
    }
    if (change.op === "add") ids.delete(change.tagId);
    else ids.add(change.tagId);
    if (ids.size === 0) pathTags.delete(key);
    syncNodeTags(change.path);
  }
  return true;
}

export function mockGetTagsForPaths(paths: string[]): Record<string, TagRecord[]> {
  const result: Record<string, TagRecord[]> = {};
  for (const path of paths) {
    const ids = pathTags.get(keyFor(path));
    if (!ids || ids.size === 0) continue;
    result[path] = tags.filter((tag) => ids.has(tag.id)).map(tagRecord);
  }
  return result;
}

export function mockListTaggedItems(tagId: string): TaggedItemInfo[] {
  const items: TaggedItemInfo[] = [];
  const seen = new Set<string>();
  for (const [key, ids] of pathTags.entries()) {
    if (tagId !== "*" && !ids.has(tagId)) continue;
    if (ids.size === 0) continue;
    const path = pathKeyToPath.get(key) ?? key;
    if (seen.has(key)) continue;
    seen.add(key);
    const info = mockPathInfo(path);
    const names = tags.filter((tag) => ids.has(tag.id)).map((tag) => tag.name);
    if (info) {
      items.push({
        path: info.path,
        name: info.name,
        kind: info.kind,
        size: info.size,
        modifiedMs: info.modifiedMs,
        tags: names,
        missing: false,
      });
    } else {
      items.push({
        path,
        name: baseName(path),
        kind: "file",
        size: 0,
        tags: names,
        missing: true,
        error: "The item is offline or no longer exists at this location.",
      });
    }
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  return items;
}

export function mockExportTags(path?: string | null): TagTransferResult {
  const assignments: { path: string; tagId: string }[] = [];
  for (const [key, ids] of pathTags.entries()) {
    const pathValue = pathKeyToPath.get(key) ?? key;
    for (const tagId of ids) assignments.push({ path: pathValue, tagId });
  }
  const comments = [...pathComments.entries()].map(([key, value]) => ({
    path: pathKeyToPath.get(key) ?? key,
    comments: value,
  }));
  exportedBundle = JSON.stringify({
    version: 1,
    exportedAtMs: Date.now(),
    tags: tags.map((tag) => ({ ...tag })),
    assignments,
    comments,
  });
  return {
    path: path || "(mock) tags-export.json",
    tags: tags.length,
    assignments: assignments.length,
  };
}

export function mockImportTags(path?: string | null): TagTransferResult {
  if (!exportedBundle) {
    throw {
      code: "NOT_FOUND",
      message: "The tag export file could not be found.",
      retryable: false,
    };
  }
  const bundle = JSON.parse(exportedBundle) as {
    tags: MockTagDefinition[];
    assignments: { path: string; tagId: string }[];
    comments?: { path: string; comments: string }[];
  };
  for (const tag of bundle.tags) {
    const existing = tags.find(
      (item) => item.id === tag.id || item.name.toLowerCase() === tag.name.toLowerCase(),
    );
    if (existing) existing.color = tag.color;
    else tags.push({ ...tag });
  }
  for (const assignment of bundle.assignments) {
    const key = rememberPath(assignment.path);
    const ids = pathTags.get(key) ?? new Set<string>();
    ids.add(assignment.tagId);
    pathTags.set(key, ids);
    syncNodeTags(assignment.path);
  }
  for (const comment of bundle.comments ?? []) {
    const key = rememberPath(comment.path);
    pathComments.set(key, comment.comments);
    mockSetNodeComments(comment.path, comment.comments);
  }
  return {
    path: path || "(mock) tags-export.json",
    tags: bundle.tags.length,
    assignments: bundle.assignments.length,
  };
}

export function mockSetComments(paths: string[], comments: string): number {
  const trimmed = comments.trim();
  for (const path of paths) {
    const key = rememberPath(path);
    if (trimmed.length > 0) {
      pathComments.set(key, trimmed);
      mockSetNodeComments(path, trimmed);
    } else {
      pathComments.delete(key);
      mockSetNodeComments(path, undefined);
    }
  }
  return paths.length;
}

export function mockSetFolderCustomization(
  path: string,
  color?: string | null,
  label?: string | null,
  icon?: string | null,
): FolderCustomization {
  const clean = (value?: string | null) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  };
  const customization: FolderCustomization = {
    color: clean(color),
    label: clean(label),
    icon: clean(icon),
  };
  if (customization.color && !validColor(customization.color)) {
    throw {
      code: "INVALID_INPUT",
      message: "Folder colors must be #rrggbb hex values.",
      retryable: false,
    };
  }
  const key = rememberPath(path);
  if (!customization.color && !customization.label && !customization.icon) {
    folderCustomizations.delete(key);
    mockSetNodeFolderCustomization(path, undefined, undefined);
  } else {
    folderCustomizations.set(key, customization);
    mockSetNodeFolderCustomization(path, customization.color, customization.label);
  }
  return customization;
}

export function mockNodeFileAttributes(path: string): FileAttributesInfo {
  const key = keyFor(path);
  const override = attributeOverrides.get(key);
  const info = mockPathInfo(path);
  const hidden = info ? baseName(info.path).startsWith(".") : false;
  return {
    readOnly: override?.readOnly ?? false,
    hidden: override?.hidden ?? hidden,
    system: override?.system ?? false,
    archive: override?.archive ?? false,
    executable: override?.executable ?? false,
    mode: override?.mode,
    owner: "Mock User",
    group: "Users",
  };
}

export function mockUpdateFileAttributes(
  path: string,
  patch: FileAttributesPatch,
): FileAttributesInfo {
  const key = keyFor(path);
  if (!mockPathExists(path)) {
    throw {
      code: "NOT_FOUND",
      message: "The item or folder could not be found.",
      retryable: false,
    };
  }
  const next = { ...(attributeOverrides.get(key) ?? {}) };
  if (patch.readOnly !== undefined) next.readOnly = patch.readOnly;
  if (patch.hidden !== undefined) next.hidden = patch.hidden;
  if (patch.executable !== undefined) next.executable = patch.executable;
  if (patch.mode !== undefined) next.mode = patch.mode;
  if (patch.system !== undefined) next.system = patch.system;
  if (patch.archive !== undefined) next.archive = patch.archive;
  attributeOverrides.set(key, next);
  return mockNodeFileAttributes(path);
}

export function mockExtractNodeMetadata(path: string): ExtractedMetadata | null {
  const raw = mockNodeMetadata(path);
  if (!raw) return null;
  const metadata: ExtractedMetadata = {
    details: raw.details,
  };
  if (raw.mime) metadata.mime = raw.mime;
  if (raw.kindLabel) metadata.kindLabel = raw.kindLabel;
  if (raw.dimensions) metadata.dimensions = raw.dimensions;
  if (raw.durationMs !== undefined) metadata.durationMs = raw.durationMs;
  if (raw.title) metadata.title = raw.title;
  if (raw.author) metadata.author = raw.author;
  if (raw.artist) metadata.artist = raw.artist;
  if (raw.album) metadata.album = raw.album;
  if (raw.width !== undefined) metadata.width = raw.width;
  if (raw.height !== undefined) metadata.height = raw.height;
  return metadata;
}

export function mockExtractMetadata(paths: string[]): Record<string, ExtractedMetadata> {
  const result: Record<string, ExtractedMetadata> = {};
  for (const path of paths.slice(0, 1000)) {
    const metadata = mockExtractNodeMetadata(path);
    if (metadata) result[path] = metadata;
  }
  return result;
}

export function mockGetFileInfo(paths: string[]): FilePropertiesInfo[] {
  return paths.slice(0, 200).map((path) => {
    const info = mockPathInfo(path);
    if (!info) {
      throw {
        code: "NOT_FOUND",
        message: "The item or folder could not be found.",
        retryable: false,
      };
    }
    const key = rememberPath(path);
    const ids = pathTags.get(key);
    const tagRecords = ids
      ? tags.filter((tag) => ids.has(tag.id)).map((tag) => ({ ...tagRecord(tag), count: 0 }))
      : [];
    const metadata =
      info.kind === "file" ? (mockExtractNodeMetadata(path) ?? undefined) : undefined;
    const custom = folderCustomizations.get(key);
    return {
      path: info.path,
      name: info.name,
      kind: info.kind,
      kindLabel: info.kind === "folder" ? "File folder" : (metadata?.kindLabel ?? "File"),
      mime: metadata?.mime,
      location: parentPath(info.path),
      size: info.size,
      sizeOnDisk: info.size,
      modifiedMs: info.modifiedMs,
      itemCount: info.kind === "folder" ? mockPathChildren(path).length : undefined,
      attributes: mockNodeFileAttributes(path),
      identity: { key: `mock:${key}`, volumeId: "mock", fileId: key },
      tags: tagRecords,
      comments: pathComments.get(key),
      metadata,
      portableSyncEnabled: false,
      portableMetadataPresent: false,
      folderCustomization: custom ? { ...custom } : undefined,
    };
  });
}

export function mockOpenWithApps(path: string): OpenWithApp[] {
  const info = mockPathInfo(path);
  const name = info?.name ?? baseName(path);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  const apps: OpenWithApp[] = [
    { id: "default", name: "Default app", isDefault: true },
    { id: "openas", name: "Choose Another App…", isDefault: false },
  ];
  if (["txt", "md", "log", "json", "csv"].includes(ext)) {
    apps.push({ id: "mock:notepad", name: "Notepad", isDefault: false });
  } else if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) {
    apps.push({ id: "mock:photos", name: "Photos", isDefault: false });
  }
  apps.push({ id: "mock:editor", name: "Text Editor", isDefault: false });
  return apps;
}

export function mockListNewTemplates(): NewTemplate[] {
  return [
    {
      id: "mock:template:Report.docx",
      label: "Report.docx",
      extension: "docx",
      kind: "template",
      source: "mock",
      templatePath: "mock-template:Report.docx",
    },
    {
      id: "mock:template:Budget.xlsx",
      label: "Budget.xlsx",
      extension: "xlsx",
      kind: "template",
      source: "mock",
      templatePath: "mock-template:Budget.xlsx",
    },
  ];
}

function copyKeyMap(source: string, destination: string): void {
  for (const [key, ids] of [...pathTags.entries()]) {
    const oldPath = pathKeyToPath.get(key) ?? key;
    const newPath = mapSubtreePath(oldPath, source, destination);
    if (!newPath) continue;
    const newKey = keyFor(newPath);
    pathTags.set(newKey, new Set(ids));
    pathKeyToPath.set(newKey, newPath);
    syncNodeTags(newPath);
  }
  for (const [key, value] of [...pathComments.entries()]) {
    const oldPath = pathKeyToPath.get(key) ?? key;
    const newPath = mapSubtreePath(oldPath, source, destination);
    if (!newPath) continue;
    const newKey = keyFor(newPath);
    pathComments.set(newKey, value);
    pathKeyToPath.set(newKey, newPath);
    mockSetNodeComments(newPath, value);
  }
  for (const [key, value] of [...folderCustomizations.entries()]) {
    const oldPath = pathKeyToPath.get(key) ?? key;
    const newPath = mapSubtreePath(oldPath, source, destination);
    if (!newPath) continue;
    folderCustomizations.set(keyFor(newPath), { ...value });
    pathKeyToPath.set(keyFor(newPath), newPath);
  }
}

function moveKeyMap(source: string, destination: string): void {
  for (const [key, ids] of [...pathTags.entries()]) {
    const oldPath = pathKeyToPath.get(key) ?? key;
    const newPath = mapSubtreePath(oldPath, source, destination);
    if (!newPath) continue;
    pathTags.delete(key);
    const newKey = keyFor(newPath);
    pathTags.set(newKey, ids);
    pathKeyToPath.delete(key);
    pathKeyToPath.set(newKey, newPath);
    syncNodeTags(newPath);
  }
  for (const [key, value] of [...pathComments.entries()]) {
    const oldPath = pathKeyToPath.get(key) ?? key;
    const newPath = mapSubtreePath(oldPath, source, destination);
    if (!newPath) continue;
    pathComments.delete(key);
    const newKey = keyFor(newPath);
    pathComments.set(newKey, value);
    pathKeyToPath.delete(key);
    pathKeyToPath.set(newKey, newPath);
    mockSetNodeComments(newPath, value);
  }
  for (const [key, value] of [...folderCustomizations.entries()]) {
    const oldPath = pathKeyToPath.get(key) ?? key;
    const newPath = mapSubtreePath(oldPath, source, destination);
    if (!newPath) continue;
    folderCustomizations.delete(key);
    folderCustomizations.set(keyFor(newPath), value);
    pathKeyToPath.delete(key);
    pathKeyToPath.set(keyFor(newPath), newPath);
  }
}

export function mockHandleOperationCompleted(job: OperationJob): void {
  if (job.status !== "completed" && job.status !== "completedWithErrors") return;
  if (job.kind === "copy" || job.kind === "duplicate") {
    if (job.origin !== "user") return;
    for (const item of job.items) {
      if (item.status !== "done" || !item.destination || item.source === item.destination) continue;
      copyKeyMap(item.source, item.destination);
    }
  } else if (job.kind === "move" || job.kind === "rename" || job.kind === "newFolderWithItems") {
    for (const item of job.items) {
      if (item.status !== "done" && item.status !== "failed") continue;
      if (!item.destination || item.source === item.destination) continue;
      if (
        job.kind === "newFolderWithItems" &&
        item.kind === "folder" &&
        item.source === item.destination
      ) {
        continue;
      }
      moveKeyMap(item.source, item.destination);
    }
  }
}

/** Mock create/duplicate helpers used by mock_ops Phase 6 job planning. */
export { joinPath, mockCreatePath, mockDuplicatePath };
