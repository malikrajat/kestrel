// Mock backend for Phase 11: archive listing, extraction/compression helpers
// and the shortcut/alias engine used by Vite/Playwright/Vitest.

import {
  archiveEntryId,
  archiveLocationFor,
  baseNameOfPath,
  buildArchivePath,
  parseArchivePath,
} from "@/lib/archivePath";
import {
  configureMockLinkInspector,
  mockCreatePath,
  mockGetNodeContent,
  mockIsWindowsPlatform,
  mockParentLocation,
  mockPathChildren,
  mockPathExists,
  mockPathInfo,
  mockPathSize,
  mockSetNodeContent,
} from "./mock_fs";
import type {
  ArchiveListResult,
  ArchiveParentInfo,
  CompressScanResult,
  CreateLinkRequest,
  Entry,
  LinkItem,
  LinkKind,
  LinkTargetEntry,
  TabLocation,
} from "./types";

interface MockArchiveEntryRecord {
  path: string;
  isDir: boolean;
  size: number;
  compressedSize?: number;
  content?: string;
  encrypted?: boolean;
  modifiedMs?: number;
  symlink?: boolean;
}

interface MockArchiveRecord {
  format: string;
  formatLabel: string;
  entries: MockArchiveEntryRecord[];
  encrypted: boolean;
  password?: string;
}

interface MockLinkRecord {
  kind: LinkKind;
  target?: string;
  createdName?: string;
}

const archives = new Map<string, MockArchiveRecord>();
const links = new Map<string, MockLinkRecord>();
const BASE_MODIFIED = 1_765_400_000_000;

function keyFor(path: string): string {
  return mockIsWindowsPlatform() ? path.toLowerCase() : path;
}

function seedDefaultArchive(archiveFile: string): MockArchiveRecord {
  const name = baseNameOfPath(archiveFile).toLowerCase();
  const format = name.endsWith(".7z")
    ? "7z"
    : name.endsWith(".tar.gz") || name.endsWith(".tgz")
      ? "tar.gz"
      : name.endsWith(".tar")
        ? "tar"
        : name.endsWith(".rar")
          ? "rar"
          : "zip";
  const formatLabel =
    format === "7z"
      ? "7z archive"
      : format === "tar.gz"
        ? "TAR.GZ archive"
        : format === "tar"
          ? "TAR archive"
          : format === "rar"
            ? "RAR archive"
            : "ZIP archive";
  const isLocked = name === "locked.zip" || name === "encrypted.zip";
  const content = "Kestrel archive fixture\n";
  const record: MockArchiveRecord = {
    format,
    formatLabel,
    encrypted: isLocked,
    password: isLocked ? "secret" : undefined,
    entries: [
      { path: "docs", isDir: true, size: 0, modifiedMs: BASE_MODIFIED - 86_400_000 },
      {
        path: "docs/readme.txt",
        isDir: false,
        size: 2048,
        compressedSize: 812,
        content,
        modifiedMs: BASE_MODIFIED - 86_400_000,
      },
      {
        path: "docs/sub",
        isDir: true,
        size: 0,
        modifiedMs: BASE_MODIFIED - 86_400_000,
      },
      {
        path: "docs/sub/notes.txt",
        isDir: false,
        size: 1234,
        compressedSize: 500,
        content: "nested notes\n",
        modifiedMs: BASE_MODIFIED - 40_000_000,
      },
      {
        path: "photo.png",
        isDir: false,
        size: 48_000,
        compressedSize: 47_500,
        modifiedMs: BASE_MODIFIED - 7_200_000,
      },
      {
        path: "Shortcut.desktop",
        isDir: false,
        size: 128,
        compressedSize: 96,
        content: "[Desktop Entry]\nType=Link\nName=Docs\nURL=file:///tmp/docs\n",
        modifiedMs: BASE_MODIFIED - 3_600_000,
      },
    ],
  };
  if (isLocked) {
    record.entries = record.entries.map((entry) => ({
      ...entry,
      encrypted: !entry.isDir,
    }));
  }
  archives.set(keyFor(archiveFile), record);
  return record;
}

function getArchive(archiveFile: string): MockArchiveRecord {
  const key = keyFor(archiveFile);
  const existing = archives.get(key);
  if (existing) return existing;
  return seedDefaultArchive(archiveFile);
}

function storeArchive(archiveFile: string, record: MockArchiveRecord | null): void {
  const key = keyFor(archiveFile);
  if (record) archives.set(key, record);
  else archives.delete(key);
}

function checkArchivePassword(
  archivePath: string,
  password?: string | null,
): { code: string; message: string; detail?: string; retryable: boolean } | null {
  const parsed = parseArchivePath(archivePath);
  const archiveFile = parsed.archives[0] ?? archivePath;
  const record = getArchive(archiveFile);
  if (!record.encrypted) return null;
  if (!password) {
    return {
      code: "ARCHIVE_ENCRYPTED",
      message: "This archive is password-protected.",
      detail: "password-required",
      retryable: false,
    };
  }
  if (password !== record.password) {
    return {
      code: "ARCHIVE_ENCRYPTED",
      message: "The archive password is incorrect.",
      detail: "wrong-password",
      retryable: false,
    };
  }
  return null;
}

function formatResultEntry(location: TabLocation, entry: MockArchiveEntryRecord): Entry {
  const name = entry.path.split("/").pop() ?? entry.path;
  const extension = entry.isDir
    ? undefined
    : name.includes(".")
      ? name.split(".").pop()?.toLowerCase()
      : undefined;
  const isLinkFile =
    !entry.isDir && extension !== undefined && ["lnk", "desktop", "url"].includes(extension);
  const ratio =
    !entry.isDir && entry.size > 0 && entry.compressedSize !== undefined
      ? Math.round((entry.compressedSize * 100) / entry.size)
      : undefined;
  const kind = entry.isDir ? "folder" : entry.symlink ? "symlink" : isLinkFile ? "alias" : "file";
  const lower = name.toLowerCase();
  let kindLabel = entry.isDir ? "Folder" : "File";
  if (entry.symlink) kindLabel = "Symbolic link";
  else if (isLinkFile)
    kindLabel =
      extension === "lnk" ? "Shortcut" : extension === "desktop" ? "Link" : "Internet Shortcut";
  else if (
    lower.endsWith(".zip") ||
    lower.endsWith(".7z") ||
    lower.endsWith(".tar.gz") ||
    lower.endsWith(".tar") ||
    lower.endsWith(".rar")
  ) {
    kindLabel = "Archive";
  } else if (extension === "txt") kindLabel = "Text Document";
  else if (extension === "png" || extension === "jpg" || extension === "jpeg") {
    kindLabel = `${extension.toUpperCase()} Image`;
  } else if (extension === "md") kindLabel = "Text Document";
  return {
    id: archiveEntryId(location.path, entry.path),
    location,
    name,
    kind,
    size: entry.isDir ? undefined : entry.size,
    modifiedMs: entry.modifiedMs ?? BASE_MODIFIED,
    hidden: name.startsWith("."),
    readOnly: true,
    isSystem: false,
    isSymlink: Boolean(entry.symlink),
    mime: entry.isDir
      ? "inode/directory"
      : extension === "txt"
        ? "text/plain"
        : extension === "png"
          ? "image/png"
          : undefined,
    kindLabel,
    extension,
    compressedSize: entry.isDir ? undefined : entry.compressedSize,
    compressionRatio: ratio,
  };
}

export function mockListArchiveDirectory(
  location: TabLocation,
  password?: string | null,
): ArchiveListResult {
  const parsed = parseArchivePath(location.path);
  const archiveFile = parsed.archives[0] ?? location.path;
  const problem = checkArchivePassword(location.path, password);
  if (problem) throw problem;
  const record = getArchive(archiveFile);
  const inner = parsed.inner;
  const prefix = inner ? `${inner}/` : "";
  const children: MockArchiveEntryRecord[] = [];
  const folderMap = new Map<string, MockArchiveEntryRecord>();
  for (const entry of record.entries) {
    if (entry.path === inner || !entry.path.startsWith(prefix)) continue;
    const rest = entry.path.slice(prefix.length);
    if (!rest) continue;
    if (rest.includes("/")) {
      const folderName = rest.split("/")[0] ?? "";
      const folderPath = inner ? `${inner}/${folderName}` : folderName;
      if (!folderMap.has(folderPath)) {
        folderMap.set(folderPath, {
          path: folderPath,
          isDir: true,
          size: 0,
          modifiedMs: entry.modifiedMs,
        });
      }
      continue;
    }
    children.push(entry);
  }
  for (const folder of folderMap.values()) {
    if (!children.some((child) => child.path === folder.path)) children.push(folder);
  }
  children.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return baseNameOfPath(a.path).localeCompare(baseNameOfPath(b.path), undefined, {
      sensitivity: "base",
    });
  });
  const entries = children.map((entry) => formatResultEntry(location, entry));
  const totalUncompressed = record.entries
    .filter((entry) => !entry.isDir)
    .reduce((sum, entry) => sum + entry.size, 0);
  return {
    entries,
    format: record.format,
    formatLabel: record.formatLabel,
    totalEntries: record.entries.length,
    totalUncompressed,
    encrypted: record.encrypted,
    encryptedHeaders: false,
    warnings: [],
    rarAdapter: record.format === "rar",
  };
}

export function mockArchiveParentLocation(location: TabLocation): ArchiveParentInfo | null {
  const parsed = parseArchivePath(location.path);
  if (parsed.inner) {
    const parts = parsed.inner.split("/");
    parts.pop();
    return {
      location: archiveLocationFor({
        archives: [...parsed.archives],
        inner: parts.join("/"),
      }),
      select: null,
    };
  }
  if (parsed.archives.length > 1) {
    const nested = parsed.archives[parsed.archives.length - 1] ?? "";
    const archives = parsed.archives.slice(0, -1);
    const parts = nested.split("/");
    parts.pop();
    const parentPath = buildArchivePath({ archives, inner: parts.join("/") });
    const select = archiveEntryId(parentPath, nested);
    return {
      location: archiveLocationFor({ archives, inner: parts.join("/") }),
      select,
    };
  }
  const outer = parsed.archives[0] ?? "";
  const parent = mockParentLocation({
    provider: "local",
    path: outer,
    display: outer,
  });
  if (!parent) return null;
  return { location: parent, select: outer };
}

export function mockOpenArchiveEntry(
  archivePath: string,
  entry: string,
  password?: string | null,
): string {
  const problem = checkArchivePassword(archivePath, password);
  if (problem) throw problem;
  const parsed = parseArchivePath(archivePath);
  const record = getArchive(parsed.archives[0] ?? archivePath);
  const found = record.entries.find((item) => item.path === entry);
  if (!found) {
    throw { code: "NOT_FOUND", message: "The archive entry could not be found.", retryable: false };
  }
  const lower = entry.toLowerCase();
  if (lower.endsWith(".desktop") || lower.endsWith(".lnk") || lower.endsWith(".url")) {
    throw {
      code: "INVALID_INPUT",
      message: "Shortcuts inside archives must be extracted before they can be opened.",
      retryable: false,
    };
  }
  return `/tmp/kestrel-mock-archive/${baseNameOfPath(entry)}`;
}

export function mockArchiveTempRoot(): string {
  return "/tmp/kestrel-mock-archive";
}

export function mockArchiveRecordForExtract(archivePath: string): {
  entries: MockArchiveEntryRecord[];
  problem: (password?: string | null) => ReturnType<typeof checkArchivePassword>;
  inner: string;
} {
  const parsed = parseArchivePath(archivePath);
  const record = getArchive(parsed.archives[0] ?? archivePath);
  return {
    entries: record.entries,
    problem: (password) => checkArchivePassword(archivePath, password),
    inner: parsed.inner,
  };
}

export function mockCompressCreateArchive(input: {
  directory: string;
  name: string;
  format: string;
  sources: string[];
  password?: string | null;
}): string {
  const extension =
    input.format === "7z"
      ? "7z"
      : input.format === "tar.gz"
        ? "tar.gz"
        : input.format === "tar"
          ? "tar"
          : "zip";
  const suffix = `.${extension}`;
  let baseName = input.name.trim() || "Archive";
  const lower = baseName.toLowerCase();
  if (!lower.endsWith(suffix) && !(input.format === "tar.gz" && lower.endsWith(".tgz"))) {
    baseName = `${baseName}${suffix}`;
  }
  const sep = mockIsWindowsPlatform() ? "\\" : "/";
  const join = (dir: string, name: string) =>
    dir.endsWith("\\") || dir.endsWith("/") ? `${dir}${name}` : `${dir}${sep}${name}`;
  let target = join(input.directory, baseName);
  if (mockPathExists(target)) {
    const dot = baseName.lastIndexOf(".");
    const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
    const ext = dot > 0 ? baseName.slice(dot) : "";
    let counter = 2;
    for (;;) {
      const candidate = join(input.directory, `${stem} (${counter})${ext}`);
      if (!mockPathExists(candidate)) {
        target = candidate;
        break;
      }
      counter += 1;
    }
  }
  mockCreatePath(target, "file");
  const entries: MockArchiveEntryRecord[] = [];
  const walk = (source: string, archivePath: string) => {
    const info = mockPathInfo(source);
    if (!info) return;
    if (info.kind === "folder") {
      entries.push({
        path: archivePath,
        isDir: true,
        size: 0,
        modifiedMs: info.modifiedMs,
      });
      for (const child of mockPathChildren(source)) {
        const name = baseNameOfPath(child.path);
        if (name === "$RECYCLE.BIN" || name.startsWith(".kestrel-part-")) continue;
        walk(child.path, `${archivePath}/${name}`);
      }
    } else {
      const content = mockGetNodeContent(source);
      const bytes = content !== undefined ? new TextEncoder().encode(content).length : info.size;
      entries.push({
        path: archivePath,
        isDir: false,
        size: bytes,
        compressedSize: Math.max(1, Math.round(bytes * (input.format === "zip" ? 0.65 : 0.55))),
        content,
        modifiedMs: info.modifiedMs,
      });
    }
  };
  for (const source of input.sources) {
    const name = baseNameOfPath(source);
    walk(source, name);
  }
  const formatLabel =
    input.format === "7z"
      ? "7z archive"
      : input.format === "tar.gz"
        ? "TAR.GZ archive"
        : input.format === "tar"
          ? "TAR archive"
          : "ZIP archive";
  storeArchive(target, {
    format: input.format,
    formatLabel,
    entries,
    encrypted: Boolean(input.password),
    password: input.password ?? undefined,
  });
  mockSetNodeContent(target, "mock archive", mockPathSize(target) || 1024);
  return target;
}

export function mockArchiveDeleteRecord(path: string): void {
  archives.delete(keyFor(path));
}

function resolveMockLinkChain(path: string, depth: number, visited: Set<string>): LinkItem {
  const name = baseNameOfPath(path);
  let record = links.get(keyFor(path));
  if (!record && name.toLowerCase() === "shortcut.lnk") {
    const sep = mockIsWindowsPlatform() ? "\\" : "/";
    const parent = path.replace(/[\\/][^\\/]+$/, "");
    record = { kind: "lnk", target: `${parent}${sep}todo.txt` };
  }
  const base: LinkItem = {
    path,
    name,
    kind: record?.kind ?? guessLinkKind(path),
    target: null,
    targetKind: "missing",
    targetDisplay: "Missing target",
    broken: true,
    loopDetected: false,
    editable: true,
    detail: null,
  };
  if (depth > 16 || visited.has(keyFor(path))) {
    return {
      ...base,
      loopDetected: true,
      detail: "The shortcut points to itself or forms a loop.",
    };
  }
  visited.add(keyFor(path));
  if (!record) {
    return { ...base, detail: "The shortcut has no readable target." };
  }
  if (!record.target) return base;
  if (/^https?:\/\//i.test(record.target)) {
    return {
      ...base,
      target: record.target,
      targetKind: "url",
      targetDisplay: record.target,
      broken: false,
    };
  }
  const target = record.target;
  if (links.has(keyFor(target))) {
    const resolved = resolveMockLinkChain(target, depth + 1, visited);
    return {
      ...resolved,
      path,
      name,
      kind: base.kind,
    };
  }
  if (!mockPathExists(target)) {
    return {
      ...base,
      target,
      targetDisplay: target,
      targetKind: "missing",
      broken: true,
    };
  }
  const info = mockPathInfo(target);
  return {
    ...base,
    target,
    targetDisplay: target,
    targetKind: info?.kind === "folder" ? "folder" : "file",
    broken: false,
  };
}

function guessLinkKind(path: string): LinkKind {
  const lower = path.toLowerCase();
  if (lower.endsWith(".desktop")) return "desktop";
  if (lower.endsWith(".url")) return "url";
  if (lower.endsWith(".lnk")) return "lnk";
  return "symlink";
}

export function mockInspectLink(path: string): LinkItem | null {
  const lower = path.toLowerCase();
  if (!links.has(keyFor(path))) {
    if (lower.endsWith(".desktop")) {
      const content = mockGetNodeContent(path) ?? "";
      if (!/^\s*Type\s*=\s*Link\s*$/im.test(content)) return null;
    } else if (!lower.endsWith(".lnk") && !lower.endsWith(".url")) {
      return null;
    }
  }
  return resolveMockLinkChain(path, 0, new Set());
}

export function mockResolveLink(path: string): LinkItem {
  if (!mockPathExists(path) && !links.has(keyFor(path))) {
    throw { code: "NOT_FOUND", message: "The shortcut could not be found.", retryable: false };
  }
  return resolveMockLinkChain(path, 0, new Set());
}

function uniqueLinkPath(directory: string, fileName: string): string {
  const sep = mockIsWindowsPlatform() ? "\\" : "/";
  const join = (name: string) =>
    directory.endsWith("\\") || directory.endsWith("/")
      ? `${directory}${name}`
      : `${directory}${sep}${name}`;
  if (!mockPathExists(join(fileName))) return join(fileName);
  const lower = fileName.toLowerCase();
  const suffix = lower.endsWith(".tar.gz") ? ".tar.gz" : "";
  const dot = suffix ? fileName.length - suffix.length : fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : "";
  let counter = 2;
  for (;;) {
    const candidate = join(`${stem} (${counter})${ext}`);
    if (!mockPathExists(candidate)) return candidate;
    counter += 1;
  }
}

export function mockCreateLink(request: CreateLinkRequest): LinkItem {
  const directory = request.directory.trim();
  const dirInfo = mockPathInfo(directory);
  if (!dirInfo) {
    throw {
      code: "NOT_FOUND",
      message: "The destination folder could not be found.",
      retryable: false,
    };
  }
  if (dirInfo.kind !== "folder") {
    throw {
      code: "NOT_A_DIRECTORY",
      message: "The destination is not a folder.",
      retryable: false,
    };
  }
  const targetRaw = request.target.trim();
  if (!targetRaw) {
    throw { code: "INVALID_INPUT", message: "Choose a shortcut target.", retryable: false };
  }
  const isUrl = /^https?:\/\//i.test(targetRaw);
  if (!isUrl) {
    const targetInfo = mockPathInfo(targetRaw);
    if (!targetInfo) {
      throw {
        code: "NOT_FOUND",
        message: "The shortcut target could not be found.",
        retryable: false,
      };
    }
  } else if (!/^https?:\/\/[^\s]+$/i.test(targetRaw)) {
    throw {
      code: "INVALID_INPUT",
      message: "The URL is not a valid http(s) address.",
      retryable: false,
    };
  }
  const windows = mockIsWindowsPlatform();
  const mode = request.mode ?? "default";
  if (mode === "symlink" && windows) {
    throw {
      code: "PROVIDER_UNSUPPORTED",
      message: "Symbolic links are only offered on Linux.",
      retryable: false,
    };
  }
  const sourceName = isUrl
    ? targetRaw.replace(/^https?:\/\//i, "").split(/[/:?#]/)[0] || "Link"
    : baseNameOfPath(targetRaw);
  const explicit = request.name?.trim();
  let fileName: string;
  let kind: LinkKind;
  if (mode === "symlink") {
    fileName = explicit ?? `${sourceName} - Symbolic Link`;
    kind = "symlink";
  } else if (isUrl) {
    if (windows && mode !== "desktop") {
      fileName = explicit
        ? explicit.toLowerCase().endsWith(".url")
          ? explicit
          : `${explicit}.url`
        : `${sourceName}.url`;
      kind = "url";
    } else {
      fileName = explicit
        ? explicit.toLowerCase().endsWith(".desktop")
          ? explicit
          : `${explicit}.desktop`
        : `${sourceName}.desktop`;
      kind = "desktop";
    }
  } else if (windows) {
    fileName = explicit
      ? explicit.toLowerCase().endsWith(".lnk")
        ? explicit
        : `${explicit}.lnk`
      : `${sourceName} - Shortcut.lnk`;
    kind = "lnk";
  } else {
    fileName = explicit
      ? explicit.toLowerCase().endsWith(".desktop")
        ? explicit
        : `${explicit}.desktop`
      : `${sourceName}.desktop`;
    kind = "desktop";
  }
  if (fileName.includes("/") || fileName.includes("\\")) {
    throw { code: "INVALID_INPUT", message: "The shortcut name is not valid.", retryable: false };
  }
  const linkPath = uniqueLinkPath(directory, fileName);
  mockCreatePath(linkPath, "file");
  const content =
    kind === "url"
      ? `[InternetShortcut]\r\nURL=${targetRaw}\r\n`
      : kind === "lnk"
        ? `mock-lnk:${targetRaw}`
        : kind === "symlink"
          ? targetRaw
          : `[Desktop Entry]\nType=Link\nName=${sourceName}\nURL=${
              isUrl
                ? targetRaw
                : `file://${targetRaw.replace(/\\/g, "/").startsWith("/") ? "" : "/"}${targetRaw.replace(/\\/g, "/")}`
            }\n`;
  mockSetNodeContent(linkPath, content);
  links.set(keyFor(linkPath), { kind, target: targetRaw });
  return resolveMockLinkChain(linkPath, 0, new Set());
}

export function mockUpdateLinkTarget(path: string, target: string): LinkItem {
  let existing = links.get(keyFor(path));
  if (!existing && baseNameOfPath(path).toLowerCase() === "shortcut.lnk") {
    const sep = mockIsWindowsPlatform() ? "\\" : "/";
    const parent = path.replace(/[\\/][^\\/]+$/, "");
    existing = { kind: "lnk", target: `${parent}${sep}todo.txt` };
  }
  if (!existing) {
    throw { code: "NOT_FOUND", message: "The shortcut could not be found.", retryable: false };
  }
  const trimmed = target.trim();
  if (!trimmed) {
    throw { code: "INVALID_INPUT", message: "Choose a shortcut target.", retryable: false };
  }
  const isUrl = /^https?:\/\//i.test(trimmed);
  if (isUrl) {
    if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) {
      throw {
        code: "INVALID_INPUT",
        message: "The URL is not a valid http(s) address.",
        retryable: false,
      };
    }
  } else if (!mockPathInfo(trimmed)) {
    throw {
      code: "NOT_FOUND",
      message: "The shortcut target could not be found.",
      retryable: false,
    };
  }
  links.set(keyFor(path), { ...existing, target: trimmed });
  return resolveMockLinkChain(path, 0, new Set());
}

export function mockOpenLinkTarget(path: string): LinkItem {
  const item = mockResolveLink(path);
  if (item.loopDetected) {
    throw { code: "LINK_LOOP", message: "The shortcut points to itself.", retryable: false };
  }
  if (item.broken) {
    throw {
      code: "LINK_BROKEN",
      message: "The shortcut target no longer exists.",
      retryable: false,
    };
  }
  return item;
}

export function mockListLinkTargets(directory: string): LinkTargetEntry[] {
  const info = mockPathInfo(directory);
  if (!info) {
    throw { code: "NOT_FOUND", message: "The folder could not be found.", retryable: false };
  }
  if (info.kind !== "folder") {
    throw { code: "NOT_A_DIRECTORY", message: "Not a folder.", retryable: false };
  }
  return mockPathChildren(directory)
    .slice(0, 500)
    .map((child) => ({
      name: child.name,
      path: child.path,
      kind: child.kind === "folder" ? ("folder" as const) : ("file" as const),
    }))
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
}

function scanPaths(paths: string[]): CompressScanResult {
  let files = 0;
  let folders = 0;
  let bytes = 0;
  const excluded = (name: string) => {
    const lower = name.toLowerCase();
    return (
      lower === "$recycle.bin" ||
      lower === "system volume information" ||
      lower === ".trash" ||
      lower.startsWith(".trash-") ||
      lower.startsWith(".kestrel-part-") ||
      lower.startsWith(".kestrel-old-")
    );
  };
  const walk = (path: string) => {
    const info = mockPathInfo(path);
    if (!info) {
      throw {
        code: "NOT_FOUND",
        message: "The item or folder could not be found.",
        retryable: false,
      };
    }
    if (info.kind === "folder") {
      folders += 1;
      for (const child of mockPathChildren(path)) {
        if (excluded(child.name)) continue;
        walk(child.path);
      }
    } else {
      files += 1;
      bytes += info.size;
    }
  };
  for (const path of paths) {
    const info = mockPathInfo(path);
    if (!info) {
      throw {
        code: "NOT_FOUND",
        message: "The item or folder could not be found.",
        retryable: false,
      };
    }
    if (excluded(info.name)) continue;
    walk(path);
  }
  return { files, folders, bytes };
}

export function mockScanCompressPaths(paths: string[]): CompressScanResult {
  if (paths.length === 0) {
    throw {
      code: "INVALID_INPUT",
      message: "Select at least one file or folder to compress.",
      retryable: false,
    };
  }
  const result = scanPaths(paths);
  if (result.files === 0) {
    throw {
      code: "INVALID_INPUT",
      message: "Folders without files cannot be compressed; select at least one file.",
      retryable: false,
    };
  }
  return result;
}

function seedLinks(): void {
  links.clear();
  archives.clear();
}

configureMockLinkInspector((path) => mockInspectLink(path));

export function resetMockPhase11State(): void {
  seedLinks();
}

export function mockPhase11Seed(): void {
  seedLinks();
}

// Ensure seeded links exist at module load.
seedLinks();
