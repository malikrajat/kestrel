// Phase 14 mock backend: power tools, batch rename, advanced Quick Actions,
// plugins and deferred provider bridges. State resets via resetMockPhase14State.

import type {
  AdvancedActionResult,
  BatchRenamePlan,
  BatchRenameRequest,
  BatchRenameResult,
  ChecksumEntry,
  ChecksumManifestResult,
  ChecksumVerifyResult,
  DiskUsageNode,
  DiskUsageReport,
  DiskUsageRequest,
  DuplicateReport,
  DuplicateRequest,
  ExternalIndexConnector,
  ExternalIndexResult,
  ExtractPdfPagesRequest,
  FolderCompareRequest,
  FolderComparison,
  FolderSyncRequest,
  FolderSyncResult,
  ImageTransformRequest,
  JoinFilesRequest,
  JoinResult,
  LibraryInfo,
  MarkPdfRequest,
  MediaConvertRequest,
  MediaToolsStatus,
  MediaTrimRequest,
  MergePdfRequest,
  PdfOpResult,
  PluginActionResult,
  PluginCatalog,
  PluginInfo,
  PluginManifest,
  PluginProviderResult,
  PortableDeviceInfo,
  PowerUndoRecord,
  PowerUndoResult,
  SaveImageDataRequest,
  SecureDeleteResult,
  SplitFileRequest,
  SplitPdfRequest,
  SplitResult,
} from "./types";

function envelope(
  code: string,
  message: string,
  detail?: string,
): { code: string; message: string; detail?: string; retryable: boolean } {
  return { code, message, detail, retryable: false };
}

let platformResolver: () => boolean = () =>
  typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

export function configurePhase14Platform(resolver: () => boolean): void {
  platformResolver = resolver;
}

function mockIsWindows(): boolean {
  return platformResolver();
}

function mockPlatform(): string {
  return mockIsWindows() ? "windows" : "linux";
}

function sep(): string {
  return mockPlatform() === "windows" ? "\\" : "/";
}

function mockHome(): string {
  return mockPlatform() === "windows" ? "C:\\Users\\Mock" : "/home/mock";
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function parentDir(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (index <= 0) return trimmed.startsWith("/") ? "/" : "";
  return trimmed.slice(0, index);
}

function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  if (dir.endsWith("\\") || dir.endsWith("/")) return `${dir}${name}`;
  return `${dir}${sep()}${name}`;
}

function splitName(name: string): { stem: string; ext: string } {
  const index = name.lastIndexOf(".");
  if (index > 0 && index < name.length - 1) {
    return { stem: name.slice(0, index), ext: name.slice(index + 1) };
  }
  return { stem: name, ext: "" };
}

function hashHex(input: string, length: number): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let out = "";
  for (const ch of input) {
    h1 = Math.imul(h1 ^ ch.charCodeAt(0), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ch.charCodeAt(0), 0x85ebca6b) >>> 0;
  }
  while (out.length < length) {
    h1 = Math.imul(h1 ^ (h2 >>> 13), 0x01000193) >>> 0;
    h2 = (h2 ^ (h1 >>> 7)) >>> 0;
    out += h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
  }
  return out.slice(0, length);
}

// ---- State ----------------------------------------------------------------
let undoRecords: PowerUndoRecord[] = [];
let undoCounter = 1;
let renameResults: { renamed: number; skipped: number }[] = [];
let phase14Log: { command: string; args: Record<string, unknown> }[] = [];
let plugins: PluginInfo[] = [];
let pluginRunLog: { pluginId: string; actionId: string; paths: string[] }[] = [];
let mockFfmpegAvailable = true;
let mockPortableDevices: PortableDeviceInfo[] | null = null;
let mockLibraries: LibraryInfo[] | null = null;
let mockExternalItems: { path: string; name: string }[] | null = null;

export function resetMockPhase14State(): void {
  undoRecords = [];
  undoCounter = 1;
  renameResults = [];
  phase14Log = [];
  plugins = [];
  pluginRunLog = [];
  mockFfmpegAvailable = true;
  mockPortableDevices = null;
  mockLibraries = null;
  mockExternalItems = null;
}

export function mockGetPhase14Log(): { command: string; args: Record<string, unknown> }[] {
  return phase14Log.map((entry) => ({ command: entry.command, args: { ...entry.args } }));
}

export function mockGetPluginRunLog(): { pluginId: string; actionId: string; paths: string[] }[] {
  return pluginRunLog.map((entry) => ({ ...entry, paths: [...entry.paths] }));
}

export function mockSetFfmpegAvailable(available: boolean): void {
  mockFfmpegAvailable = available;
}

export function mockSetPortableDevices(devices: PortableDeviceInfo[] | null): void {
  mockPortableDevices = devices ? devices.map((device) => ({ ...device })) : null;
}

export function mockSetLibraries(libraries: LibraryInfo[] | null): void {
  mockLibraries = libraries
    ? libraries.map((library) => ({ ...library, paths: [...library.paths] }))
    : null;
}

export function mockSetExternalIndexItems(items: { path: string; name: string }[] | null): void {
  mockExternalItems = items ? items.map((item) => ({ ...item })) : null;
}

function recordUndo(record: Omit<PowerUndoRecord, "id" | "createdMs">): string {
  const id = `mock-power-undo-${undoCounter++}`;
  undoRecords.unshift({ ...record, id, createdMs: Date.now() });
  return id;
}

// ---- 14.03 Batch rename ----------------------------------------------------

export function mockPlanBatchRename(request: BatchRenameRequest): BatchRenamePlan {
  const options = request.options;
  if (!request.paths || request.paths.length === 0) {
    throw envelope("INVALID_INPUT", "Select at least one item to rename.");
  }
  if (options.step === 0) {
    throw envelope("INVALID_INPUT", "Numbering step must be at least 1.");
  }
  const templateMode = options.template.trim().length > 0;
  if (!templateMode && !options.find) {
    throw envelope("INVALID_INPUT", "Enter text to find or a template.");
  }
  let regex: RegExp | null = null;
  if (!templateMode && options.useRegex) {
    try {
      regex = new RegExp(options.find, options.caseSensitive ? "" : "i");
    } catch (error) {
      throw envelope("INVALID_INPUT", "The regular expression is not valid.", String(error));
    }
  }
  const applyCase = (value: string) => {
    if (options.caseMode === "lower") return value.toLowerCase();
    if (options.caseMode === "upper") return value.toUpperCase();
    if (options.caseMode === "title") {
      return value.replace(
        /(^|[^\p{L}\p{N}])(\p{L})/gu,
        (_m, a: string, b: string) => `${a}${b.toUpperCase()}`,
      );
    }
    return value;
  };
  const sourceSet = new Set(request.paths.map((path) => path.toLowerCase()));
  const targets: string[] = [];
  const items = request.paths.map((path, index) => {
    const oldName = baseName(path);
    const { stem, ext } = splitName(oldName);
    const number = options.startNumber + index * options.step;
    let newName: string;
    if (templateMode) {
      let rendered = options.template
        .trim()
        .replaceAll("{original}", stem)
        .replaceAll("{name}", stem)
        .replaceAll("{ext}", ext)
        .replaceAll("{n}", String(number))
        .replaceAll("{nn}", String(number).padStart(2, "0"))
        .replaceAll("{nnn}", String(number).padStart(3, "0"))
        .replaceAll("{nnnn}", String(number).padStart(4, "0"))
        .replaceAll("{date}", "2026-12-17")
        .replaceAll("{yyyy}", "2026")
        .replaceAll("{mm}", "12")
        .replaceAll("{dd}", "17");
      const hasExtToken = options.template.includes("{ext}");
      if (!hasExtToken && ext && !rendered.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) {
        rendered = `${rendered}.${ext}`;
      }
      newName = options.includeExtension ? applyCase(rendered) : rendered;
      if (!options.includeExtension) {
        const parts = splitName(rendered);
        newName = parts.ext ? `${applyCase(parts.stem)}.${parts.ext}` : applyCase(rendered);
      }
    } else {
      const source = options.includeExtension ? oldName : stem;
      const replaced = regex
        ? source.replace(regex, options.replace.replace(/\\(\d)/g, "$$$1"))
        : options.caseSensitive
          ? source.split(options.find).join(options.replace)
          : source.replace(
              new RegExp(options.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
              options.replace,
            );
      if (options.includeExtension) {
        newName = applyCase(replaced);
      } else {
        const cased = applyCase(replaced);
        newName = ext ? `${cased}.${ext}` : cased;
      }
    }
    const targetPath = joinPath(parentDir(path), newName);
    targets.push(targetPath);
    const invalidReason = !newName.trim()
      ? "The new name is empty."
      : /[\\/:*?"<>|]/.test(newName)
        ? "The new name contains characters that are not allowed in file names."
        : newName.endsWith(".") || newName.endsWith(" ")
          ? "The new name cannot end with a dot or space."
          : null;
    let status = invalidReason ? "invalid" : "ok";
    const error: string | null = invalidReason;
    if (!invalidReason && oldName === newName) {
      status = "unchanged";
    }
    return {
      path,
      oldName,
      newName,
      targetPath,
      status,
      error,
    };
  });
  const targetCounts = new Map<string, number>();
  for (const target of targets) {
    const key = target.toLowerCase();
    targetCounts.set(key, (targetCounts.get(key) ?? 0) + 1);
  }
  items.forEach((item, index) => {
    if (item.status !== "ok") return;
    const target = targets[index];
    if (!target) return;
    const key = target.toLowerCase();
    if ((targetCounts.get(key) ?? 0) > 1) {
      item.status = "duplicate";
      item.error = "Another item in this batch has the same new name.";
      return;
    }
    if (!sourceSet.has(key) && mockPathExists(target)) {
      item.status = "conflict";
      item.error = "An item with that name already exists in the folder.";
    }
  });
  return {
    items,
    renamable: items.filter((item) => item.status === "ok").length,
    conflicts: items.filter((item) => item.status === "conflict" || item.status === "duplicate")
      .length,
    errors: items.filter((item) => item.status === "invalid").length,
    unchanged: items.filter((item) => item.status === "unchanged").length,
  };
}

function mockPathExists(_path: string): boolean {
  // The lightweight mock keeps conflict detection deterministic without a
  // full virtual filesystem; real conflicts are detected by the Rust backend.
  return false;
}

export function mockExecuteBatchRename(plan: BatchRenamePlan): BatchRenameResult {
  const actionable = plan.items.filter((item) => item.status === "ok");
  if (actionable.length === 0) {
    return { renamed: 0, skipped: plan.items.length, undoId: null };
  }
  const undoId = recordUndo({
    kind: "rename",
    label: "Batch rename",
    renames: actionable.map((item) => ({ from: item.path, to: item.targetPath })),
    paths: [],
  });
  renameResults.push({
    renamed: actionable.length,
    skipped: plan.items.length - actionable.length,
  });
  return {
    renamed: actionable.length,
    skipped: plan.items.length - actionable.length,
    undoId,
  };
}

// ---- 14.05 Power tools -----------------------------------------------------

export function mockComputeChecksums(paths: string[]): ChecksumEntry[] {
  return paths.map((path) => {
    const name = baseName(path);
    if (path.endsWith("/") || path.endsWith("\\")) {
      return {
        path,
        name,
        size: 0,
        kind: "folder",
        crc32: "",
        sha256: "",
        error: "Folders do not have checksums.",
      };
    }
    return {
      path,
      name,
      size: path.length * 1024 + 7,
      kind: "file",
      crc32: hashHex(`crc:${path}`, 8),
      sha256: hashHex(`sha:${path}`, 64),
      error: null,
    };
  });
}

export function mockVerifyChecksum(path: string, expected: string): ChecksumVerifyResult {
  const trimmed = expected.trim().toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(trimmed) && !/^[0-9a-f]{64}$/.test(trimmed)) {
    throw envelope(
      "INVALID_INPUT",
      "Expected a CRC32 (8 hex digits) or SHA-256 (64 hex digits) checksum.",
    );
  }
  const algorithm = trimmed.length === 8 ? "crc32" : "sha256";
  const actual = mockComputeChecksums([path])[0]?.[algorithm] ?? "";
  return {
    path,
    expected: trimmed,
    algorithm,
    actual,
    matches: actual === trimmed,
    size: path.length * 1024 + 7,
  };
}

export function mockVerifyChecksumManifest(manifestPath: string): ChecksumManifestResult {
  if (!manifestPath.trim()) throw envelope("INVALID_INPUT", "Enter a manifest file path.");
  return {
    manifestPath,
    directory: parentDir(manifestPath),
    entries: [
      {
        path: joinPath(parentDir(manifestPath), "notes.txt"),
        expected: hashHex("sha:notes.txt", 64),
        algorithm: "sha256",
        actual: hashHex("sha:notes.txt", 64),
        matches: true,
        error: null,
      },
    ],
    matched: 1,
    failed: 0,
    missing: 0,
  };
}

export function mockWriteChecksumManifest(entries: ChecksumEntry[], manifestPath: string): string {
  if (entries.length === 0)
    throw envelope("INVALID_INPUT", "No hashed files are available to write a manifest.");
  if (!manifestPath.trim()) throw envelope("INVALID_INPUT", "Choose a manifest path.");
  phase14Log.push({
    command: "write_checksum_manifest",
    args: { manifestPath, count: entries.length },
  });
  return manifestPath;
}

export function mockFindDuplicates(request: DuplicateRequest): DuplicateReport {
  if (!request.roots || request.roots.length === 0) {
    throw envelope("INVALID_INPUT", "Choose at least one folder to search for duplicates.");
  }
  const root = request.roots[0] ?? "";
  const a = joinPath(root, "report.txt");
  const b = joinPath(root, "report copy.txt");
  const size = Math.max(12, request.minSize);
  return {
    groups: [
      {
        size,
        sha256: hashHex(`dup:${root}`, 64),
        files: [
          {
            path: a,
            name: baseName(a),
            modifiedMs: Date.now() - 5000,
            isSymlink: false,
            hardlinkGroup: null,
          },
          {
            path: b,
            name: baseName(b),
            modifiedMs: Date.now() - 1000,
            isSymlink: false,
            hardlinkGroup: null,
          },
        ],
        reclaimableBytes: size,
      },
    ],
    scannedFiles: 4,
    hashedFiles: 2,
    scannedBytes: size * 3,
    reclaimableBytes: size,
    symlinksSkipped: 0,
    truncated: false,
    warnings: [],
  };
}

export function mockCompareFolders(request: FolderCompareRequest): FolderComparison {
  if (!request.left.trim() || !request.right.trim()) {
    throw envelope("INVALID_INPUT", "Choose a left and a right folder to compare.");
  }
  return {
    left: request.left,
    right: request.right,
    entries: [
      {
        relativePath: "notes.txt",
        kind: "file",
        state: "same",
        leftSize: 120,
        rightSize: 120,
        leftModifiedMs: Date.now() - 10000,
        rightModifiedMs: Date.now() - 10000,
        leftHash: hashHex("notes", 64),
        rightHash: hashHex("notes", 64),
        suggestedAction: "none",
        detail: null,
      },
      {
        relativePath: "budget.csv",
        kind: "file",
        state: "different",
        leftSize: 400,
        rightSize: 512,
        leftModifiedMs: Date.now() - 5000,
        rightModifiedMs: Date.now() - 1000,
        leftHash: hashHex("left-budget", 64),
        rightHash: hashHex("right-budget", 64),
        suggestedAction: "copyRightToLeft",
        detail: null,
      },
      {
        relativePath: "only-left.txt",
        kind: "file",
        state: "leftOnly",
        leftSize: 30,
        rightSize: null,
        leftModifiedMs: Date.now() - 2000,
        rightModifiedMs: null,
        leftHash: null,
        rightHash: null,
        suggestedAction: "copyLeftToRight",
        detail: null,
      },
    ],
    same: 1,
    leftOnly: 1,
    rightOnly: 0,
    different: 1,
    typeMismatch: 0,
    truncated: false,
    warnings: [],
  };
}

export function mockApplyFolderSync(request: FolderSyncRequest): FolderSyncResult {
  if (!request.left.trim() || !request.right.trim()) {
    throw envelope("INVALID_INPUT", "Choose a left and a right folder to compare.");
  }
  const mode = request.mode ?? "suggested";
  if (!["suggested", "leftToRight", "rightToLeft"].includes(mode)) {
    throw envelope("INVALID_INPUT", `Unknown folder sync mode: ${mode}`);
  }
  const comparison = mockCompareFolders({
    left: request.left,
    right: request.right,
    compareContent: request.compareContent ?? true,
    includeHidden: request.includeHidden ?? false,
    maxEntries: request.maxEntries ?? 200000,
  });
  const selected = new Set(request.paths ?? []);
  let copied = 0;
  let overwritten = 0;
  let skipped = 0;
  let bytesCopied = 0;
  const items: FolderSyncResult["items"] = [];
  for (const entry of comparison.entries) {
    if (selected.size > 0 && !selected.has(entry.relativePath)) continue;
    if (entry.state === "same") continue;
    let action = "review";
    if (mode === "leftToRight" && entry.state !== "same" && entry.kind === "file") {
      action = "copyLeftToRight";
    } else if (mode === "rightToLeft" && entry.state !== "same" && entry.kind === "file") {
      action = "copyRightToLeft";
    } else if (
      mode === "suggested" &&
      (entry.suggestedAction === "copyLeftToRight" || entry.suggestedAction === "copyRightToLeft")
    ) {
      action = entry.suggestedAction;
    }
    if (action === "review") {
      skipped += 1;
      items.push({
        relativePath: entry.relativePath,
        action: "review",
        outcome: "skipped",
        detail: "Manual review",
      });
      continue;
    }
    if (entry.state === "different") {
      if (request.replaceExisting === false) {
        skipped += 1;
        items.push({
          relativePath: entry.relativePath,
          action,
          outcome: "skipped",
          detail: "Destination exists and replacement is disabled.",
        });
        continue;
      }
      overwritten += 1;
      bytesCopied += entry.leftSize ?? entry.rightSize ?? 0;
      items.push({
        relativePath: entry.relativePath,
        action,
        outcome: "overwritten",
        detail: null,
      });
    } else {
      copied += 1;
      bytesCopied += entry.leftSize ?? entry.rightSize ?? 0;
      items.push({ relativePath: entry.relativePath, action, outcome: "copied", detail: null });
    }
  }
  const undoId =
    copied + overwritten > 0
      ? recordUndo({
          kind: "folderSync",
          label: "Folder sync",
          target: null,
          backup: null,
          renames: [],
          paths: items
            .filter((item) => item.outcome === "copied")
            .map((item) => `${request.right}/${item.relativePath}`),
        })
      : null;
  phase14Log.push({ command: "apply_folder_sync", args: { ...request, mode } });
  return {
    left: request.left,
    right: request.right,
    mode,
    copied,
    overwritten,
    skipped,
    bytesCopied,
    directoriesCreated: 0,
    undoId,
    warnings: comparison.warnings,
    items,
  };
}

export function mockScanDiskUsage(request: DiskUsageRequest): DiskUsageReport {
  if (!request.root.trim()) {
    throw envelope("INVALID_INPUT", "Choose a folder to analyze disk usage.");
  }
  const root = request.root.trim();
  const documents: DiskUsageNode = {
    name: "Documents",
    path: joinPath(root, "Documents"),
    kind: "folder",
    size: 75_000_000,
    fileCount: 12,
    folderCount: 2,
    truncated: false,
    children: [],
  };
  const photos: DiskUsageNode = {
    name: "Photos",
    path: joinPath(root, "Photos"),
    kind: "folder",
    size: 250_000_000,
    fileCount: 40,
    folderCount: 0,
    truncated: false,
    children: [],
  };
  const archive: DiskUsageNode = {
    name: "archive.zip",
    path: joinPath(root, "archive.zip"),
    kind: "file",
    size: 25_000_000,
    fileCount: 1,
    folderCount: 0,
    truncated: false,
    children: [],
  };
  const total = photos.size + documents.size + archive.size;
  return {
    root: {
      name: baseName(root) || root,
      path: root,
      kind: "folder",
      size: total,
      fileCount: 53,
      folderCount: 2,
      truncated: false,
      children: [photos, documents, archive],
    },
    totalSize: total,
    totalFiles: 53,
    totalFolders: 2,
    symlinksSkipped: 0,
    hardlinksDeduped: 0,
    truncated: false,
    warnings: [],
  };
}

export function mockSplitFile(request: SplitFileRequest): SplitResult {
  if (!request.path.trim()) throw envelope("INVALID_INPUT", "Choose a file to split.");
  if (!Number.isFinite(request.chunkSize) || request.chunkSize <= 0) {
    throw envelope("INVALID_INPUT", "Chunk size must be greater than zero.");
  }
  const dir = request.outputDir.trim() || parentDir(request.path);
  const name = baseName(request.path);
  const partCount = 3;
  const parts = Array.from({ length: partCount }, (_, index) => ({
    index: index + 1,
    path: joinPath(dir, `${name}.part${String(index + 1).padStart(3, "0")}`),
    size: Math.round(request.chunkSize / 3),
  }));
  const totalSize = parts.reduce((sum, part) => sum + part.size, 0);
  const undoId = recordUndo({
    kind: "removeCreated",
    label: "Split file",
    renames: [],
    paths: parts.map((part) => part.path),
  });
  return {
    originalPath: request.path,
    parts,
    totalSize,
    sha256: hashHex(`split:${request.path}`, 64),
    undoId,
  };
}

export function mockJoinFiles(request: JoinFilesRequest): JoinResult {
  if (!request.parts || request.parts.length === 0) {
    throw envelope("INVALID_INPUT", "Choose at least one part file to join.");
  }
  if (!request.outputPath.trim()) throw envelope("INVALID_INPUT", "Choose an output file path.");
  const sha = hashHex(`join:${request.parts.join(",")}`, 64);
  if (request.expectedSha256?.trim() && request.expectedSha256.trim().toLowerCase() !== sha) {
    throw envelope(
      "INVALID_INPUT",
      "The joined file's SHA-256 did not match the expected checksum.",
    );
  }
  const undoId = request.overwrite
    ? recordUndo({
        kind: "replaceFile",
        label: "Join files",
        target: request.outputPath,
        backup: `${request.outputPath}.bak`,
        renames: [],
        paths: [],
      })
    : null;
  return {
    path: request.outputPath,
    size: request.parts.length * 4096,
    sha256: sha,
    partsJoined: request.parts.length,
    undoId,
  };
}

export function mockSecureDeletePaths(paths: string[]): SecureDeleteResult {
  if (!paths || paths.length === 0) {
    throw envelope("INVALID_INPUT", "Select at least one file to securely delete.");
  }
  return {
    deleted: [...paths],
    bytesOverwritten: paths.length * 1024,
    failures: [],
    disclaimer:
      "Overwriting file contents before unlinking is best-effort only. SSDs with wear leveling, copy-on-write filesystems (btrfs, ZFS, APFS), snapshots, backups, and filesystem journals can retain the original data; no tool can guarantee physical erasure on such storage.",
  };
}

// ---- 14.04 Advanced Quick Actions -----------------------------------------

export function mockTransformImage(request: ImageTransformRequest): AdvancedActionResult {
  if (!request.inputPath.trim()) throw envelope("INVALID_INPUT", "Choose an image to edit.");
  const mode = request.mode || "copy";
  const { stem, ext } = splitName(baseName(request.inputPath));
  const targetFormat =
    request.format === "preserve"
      ? ext.toLowerCase() || "png"
      : request.format === "jpg"
        ? "jpeg"
        : request.format;
  const outExt = targetFormat === "jpeg" ? "jpg" : targetFormat;
  const target =
    mode === "replace"
      ? request.inputPath
      : request.outputPath.trim() ||
        joinPath(
          parentDir(request.inputPath),
          `${stem}.${outExt === ext.toLowerCase() ? ext : outExt}`,
        );
  const undoId =
    mode === "replace"
      ? recordUndo({
          kind: "replaceFile",
          label: "Image quick action",
          target,
          backup: `${target}.bak`,
          renames: [],
          paths: [],
        })
      : recordUndo({
          kind: "removeCreated",
          label: "Image quick action",
          renames: [],
          paths: [target],
        });
  const rotate = ((request.rotate % 360) + 360) % 360;
  const baseWidth = Math.max(1, request.resize?.width ?? request.crop?.width ?? 640);
  const baseHeight = Math.max(1, request.resize?.height ?? request.crop?.height ?? 480);
  const width = rotate === 90 || rotate === 270 ? baseHeight : baseWidth;
  const height = rotate === 90 || rotate === 270 ? baseWidth : baseHeight;
  phase14Log.push({ command: "transform_image", args: { ...request } });
  return {
    path: target,
    originalPath: request.inputPath,
    kind: "image",
    bytesWritten: 2048,
    mode,
    undoId,
    width,
    height,
    detail: null,
  };
}

export function mockSaveImageData(request: SaveImageDataRequest): AdvancedActionResult {
  if (!request.dataUrl.trim())
    throw envelope("INVALID_INPUT", "No annotated image data was provided.");
  const mode = request.mode || "copy";
  const { stem, ext } = splitName(
    baseName(request.sourcePath || request.outputPath || "image.png"),
  );
  const target =
    request.outputPath.trim() ||
    (mode === "replace"
      ? request.sourcePath
      : joinPath(
          parentDir(request.sourcePath),
          `${stem}${request.nameSuffix || "-annotated"}.${ext || "png"}`,
        ));
  const undoId =
    mode === "replace"
      ? recordUndo({
          kind: "replaceFile",
          label: "Image markup",
          target,
          backup: `${target}.bak`,
          renames: [],
          paths: [],
        })
      : recordUndo({
          kind: "removeCreated",
          label: "Image markup",
          renames: [],
          paths: [target],
        });
  phase14Log.push({ command: "save_image_data", args: { sourcePath: request.sourcePath, mode } });
  return {
    path: target,
    originalPath: request.sourcePath,
    kind: "image",
    bytesWritten: Math.max(256, request.dataUrl.length),
    mode,
    undoId,
    width: 640,
    height: 480,
    detail: null,
  };
}

export function mockMediaToolsStatus(): MediaToolsStatus {
  return {
    ffmpegAvailable: mockFfmpegAvailable,
    ffmpegPath: mockFfmpegAvailable
      ? mockIsWindows()
        ? "C:\\Tools\\ffmpeg.exe"
        : "/usr/bin/ffmpeg"
      : null,
    wavTrimNative: true,
  };
}

export function mockTrimMedia(request: MediaTrimRequest): AdvancedActionResult {
  if (!request.inputPath.trim()) throw envelope("INVALID_INPUT", "Choose an audio or video file.");
  if (request.endMs <= request.startMs)
    throw envelope("INVALID_INPUT", "The trim end must be after the trim start.");
  const { stem, ext } = splitName(baseName(request.inputPath));
  const isWav = ext.toLowerCase() === "wav";
  if (!isWav && !mockFfmpegAvailable) {
    throw envelope(
      "PROVIDER_UNSUPPORTED",
      "ffmpeg was not found on PATH. Install ffmpeg (or set KESTREL_FFMPEG) for this media format; uncompressed PCM WAV can be trimmed natively.",
    );
  }
  const mode = request.mode || "copy";
  const target =
    mode === "replace"
      ? request.inputPath
      : request.outputPath.trim() ||
        joinPath(parentDir(request.inputPath), `${stem}-trimmed.${ext || "wav"}`);
  const undoId =
    mode === "replace"
      ? recordUndo({
          kind: "replaceFile",
          label: "Trim media",
          target,
          backup: `${target}.bak`,
          renames: [],
          paths: [],
        })
      : recordUndo({
          kind: "removeCreated",
          label: "Trim media",
          renames: [],
          paths: [target],
        });
  phase14Log.push({ command: "trim_media", args: { ...request } });
  return {
    path: target,
    originalPath: request.inputPath,
    kind: "media",
    bytesWritten: 4096,
    mode,
    undoId,
    width: null,
    height: null,
    detail: isWav && !request.reencode ? "Native PCM WAV trim" : "Trimmed with ffmpeg",
  };
}

export function mockConvertMedia(request: MediaConvertRequest): AdvancedActionResult {
  if (!request.inputPath.trim()) throw envelope("INVALID_INPUT", "Choose an audio or video file.");
  const allowed = [
    "mp3",
    "wav",
    "ogg",
    "flac",
    "m4a",
    "aac",
    "mp4",
    "webm",
    "mkv",
    "mov",
    "gif",
    "avi",
  ];
  if (!allowed.includes(request.targetFormat.trim().toLowerCase())) {
    throw envelope("INVALID_INPUT", `Unsupported target format '${request.targetFormat}'.`);
  }
  if (!mockFfmpegAvailable) {
    throw envelope(
      "PROVIDER_UNSUPPORTED",
      "ffmpeg was not found on PATH. Install ffmpeg (or set KESTREL_FFMPEG) to convert audio and video files.",
    );
  }
  const mode = request.mode || "copy";
  const { stem } = splitName(baseName(request.inputPath));
  const target =
    mode === "replace"
      ? joinPath(parentDir(request.inputPath), `${stem}.${request.targetFormat}`)
      : request.outputPath.trim() ||
        joinPath(parentDir(request.inputPath), `${stem}.${request.targetFormat}`);
  const undoId =
    mode === "replace"
      ? recordUndo({
          kind: "replaceFile",
          label: "Convert media",
          target,
          backup: `${target}.bak`,
          renames: [],
          paths: [],
        })
      : recordUndo({
          kind: "removeCreated",
          label: "Convert media",
          renames: [],
          paths: [target],
        });
  phase14Log.push({ command: "convert_media", args: { ...request } });
  return {
    path: target,
    originalPath: request.inputPath,
    kind: "media",
    bytesWritten: 8192,
    mode,
    undoId,
    width: null,
    height: null,
    detail: `Converted to ${request.targetFormat}`,
  };
}

export function mockPdfPageCount(path: string): number {
  if (!path.trim()) throw envelope("INVALID_INPUT", "Choose a PDF document.");
  return 3;
}

export function mockMergePdfs(request: MergePdfRequest): PdfOpResult {
  if (request.inputPaths.length < 2)
    throw envelope("INVALID_INPUT", "Choose at least two PDF files to merge.");
  if (!request.outputPath.trim()) throw envelope("INVALID_INPUT", "Choose an output PDF path.");
  const pages = request.inputPaths.length * 2;
  phase14Log.push({
    command: "merge_pdfs",
    args: { ...request, inputPaths: [...request.inputPaths] },
  });
  return { paths: [request.outputPath], pages, bytesWritten: pages * 2048, undoIds: [] };
}

export function mockSplitPdf(request: SplitPdfRequest): PdfOpResult {
  if (!request.inputPath.trim()) throw envelope("INVALID_INPUT", "Choose a PDF document.");
  const dir = request.outputDir.trim() || parentDir(request.inputPath);
  const prefix = request.namePrefix?.trim() || splitName(baseName(request.inputPath)).stem;
  const ranges =
    request.ranges.length > 0
      ? request.ranges
      : [
          { start: 1, end: 1 },
          { start: 2, end: 2 },
          { start: 3, end: 3 },
        ];
  const paths = ranges.map((range) =>
    joinPath(
      dir,
      range.start === range.end
        ? `${prefix}-page-${String(range.start).padStart(3, "0")}.pdf`
        : `${prefix}-pages-${range.start}-${range.end}.pdf`,
    ),
  );
  phase14Log.push({ command: "split_pdf", args: { ...request, ranges } });
  return {
    paths,
    pages: ranges.reduce((sum, range) => sum + (range.end - range.start + 1), 0),
    bytesWritten: paths.length * 1024,
    undoIds: [],
  };
}

export function mockExtractPdfPages(request: ExtractPdfPagesRequest): PdfOpResult {
  if (!request.inputPath.trim()) throw envelope("INVALID_INPUT", "Choose a PDF document.");
  if (!request.pages || request.pages.length === 0)
    throw envelope("INVALID_INPUT", "Choose at least one page to extract.");
  if (!request.outputPath.trim()) throw envelope("INVALID_INPUT", "Choose an output PDF path.");
  phase14Log.push({
    command: "extract_pdf_pages",
    args: { ...request, pages: [...request.pages] },
  });
  return {
    paths: [request.outputPath],
    pages: request.pages.length,
    bytesWritten: request.pages.length * 1024,
    undoIds: [],
  };
}

export function mockMarkPdf(request: MarkPdfRequest): PdfOpResult {
  if (!request.inputPath.trim()) throw envelope("INVALID_INPUT", "Choose a PDF document.");
  if (!request.text.trim() && !request.pageNumbers) {
    throw envelope("INVALID_INPUT", "Enter watermark text or enable page numbers.");
  }
  const mode = request.mode || "copy";
  const target =
    mode === "replace"
      ? request.inputPath
      : request.outputPath.trim() ||
        joinPath(
          parentDir(request.inputPath),
          `${splitName(baseName(request.inputPath)).stem}-marked.pdf`,
        );
  const undoId =
    mode === "replace"
      ? recordUndo({
          kind: "replaceFile",
          label: "PDF markup",
          target,
          backup: `${target}.bak`,
          renames: [],
          paths: [],
        })
      : recordUndo({
          kind: "removeCreated",
          label: "PDF markup",
          renames: [],
          paths: [target],
        });
  phase14Log.push({ command: "mark_pdf", args: { ...request } });
  return {
    paths: [target],
    pages: 3,
    bytesWritten: 4096,
    undoIds: [undoId],
  };
}

// ---- 14.06 Plugins ---------------------------------------------------------

function samplePluginManifests(): PluginInfo[] {
  const base = "sample.hello";
  const action = {
    id: "echo-info",
    name: "Sample: Echo File Info",
    description: "Prints a JSON summary for each selected item.",
    runtime: "node",
    entry: "action.mjs",
    args: ["{path}"],
    confirm: true,
    readOnly: true,
  };
  const hello: PluginManifest = {
    apiVersion: 1,
    id: base,
    name: "Sample: File Info Echo",
    version: "1.0.0",
    description: "Sample plugin that prints JSON metadata for selected items.",
    author: "Kestrel",
    permissions: ["filesystem:read"],
    enabled: true,
    actions: [action],
    previewProviders: [],
    columnProviders: [
      {
        id: "summary",
        name: "File summary",
        runtime: "node",
        entry: "column.mjs",
        args: ["{path}"],
      },
    ],
    archiveProviders: [
      {
        id: "knote-archive",
        name: "KNOTE bundle",
        extensions: [".knote"],
        runtime: "node",
        entry: "archive.mjs",
        args: ["{path}"],
      },
    ],
  };
  const notes: PluginManifest = {
    apiVersion: 1,
    id: "sample.notes-preview",
    name: "Sample: .kestrelnote Preview",
    version: "1.0.0",
    description: "Sample preview provider for .kestrelnote notes.",
    author: "Kestrel",
    permissions: ["filesystem:read"],
    enabled: true,
    actions: [],
    previewProviders: [
      {
        id: "notes",
        name: "Note preview",
        extensions: [".kestrelnote"],
        runtime: "node",
        entry: "preview.mjs",
        args: ["{path}"],
      },
    ],
    columnProviders: [],
    archiveProviders: [],
  };
  return [hello, notes].map((manifest) => ({
    pluginDir: `C:\\Users\\Mock\\.config\\Kestrel\\plugins\\${manifest.id}`,
    manifest,
    valid: true,
    error: null,
  }));
}

export function mockListPlugins(): PluginCatalog {
  return {
    apiVersion: 1,
    pluginsDir: `${mockHome()}\\.config\\Kestrel\\plugins`,
    plugins: plugins.map((plugin) => structuredClone(plugin)),
    permissions: ["filesystem:read", "filesystem:write", "process:spawn", "network", "clipboard"],
  };
}

export function mockInstallSamplePlugins(): PluginInfo[] {
  const existing = new Set(plugins.map((plugin) => plugin.manifest.id));
  for (const sample of samplePluginManifests()) {
    if (!existing.has(sample.manifest.id)) plugins.push(sample);
  }
  return plugins.map((plugin) => structuredClone(plugin));
}

export function mockSetPluginEnabled(pluginId: string, enabled: boolean): PluginInfo {
  const plugin = plugins.find((item) => item.manifest.id === pluginId);
  if (!plugin) throw envelope("NOT_FOUND", "That plugin is not installed.");
  plugin.manifest.enabled = enabled;
  return structuredClone(plugin);
}

export function mockRemovePlugin(pluginId: string): null {
  const index = plugins.findIndex((item) => item.manifest.id === pluginId);
  if (index < 0) throw envelope("NOT_FOUND", "That plugin is not installed.");
  plugins.splice(index, 1);
  return null;
}

export function mockRunPluginAction(
  pluginId: string,
  actionId: string,
  paths: string[],
): PluginActionResult {
  const plugin = plugins.find((item) => item.manifest.id === pluginId);
  if (!plugin) throw envelope("NOT_FOUND", "That plugin is not installed.");
  if (!plugin.manifest.enabled) throw envelope("INVALID_INPUT", "This plugin is disabled.");
  const action = plugin.manifest.actions.find((item) => item.id === actionId);
  if (!action) throw envelope("NOT_FOUND", "That plugin action could not be found.");
  if (!paths || paths.length === 0)
    throw envelope("INVALID_INPUT", "Select at least one item before running a plugin.");
  pluginRunLog.push({ pluginId, actionId, paths: [...paths] });
  return {
    pluginId,
    actionId,
    actionName: action.name,
    launched: paths.length,
    results: paths.map((path) => ({
      path,
      success: true,
      timedOut: false,
      exitCode: 0,
      stdout: JSON.stringify({
        plugin: pluginId,
        permissions: plugin.manifest.permissions,
        name: baseName(path),
        kind: "file",
        bytes: 123,
      }),
      stderr: "",
      durationMs: 42,
    })),
  };
}

export function mockRunPluginProvider(
  pluginId: string,
  kind: string,
  providerId: string,
  paths: string[],
): PluginProviderResult {
  const plugin = plugins.find((item) => item.manifest.id === pluginId);
  if (!plugin) throw envelope("NOT_FOUND", "That plugin is not installed.");
  if (!plugin.manifest.enabled) throw envelope("INVALID_INPUT", "This plugin is disabled.");
  if (!paths || paths.length === 0) throw envelope("INVALID_INPUT", "Select at least one item.");
  if (kind === "preview") {
    const provider = plugin.manifest.previewProviders.find((item) => item.id === providerId);
    if (!provider) throw envelope("NOT_FOUND", "That preview provider was not found.");
    const targetPath = paths[0] ?? "";
    const output = JSON.stringify({
      type: "kestrelnote",
      fileName: baseName(targetPath),
      lineCount: 2,
      preview: "Mock note preview line one\nline two",
    });
    return {
      pluginId,
      kind,
      providerId,
      output,
      invocation: {
        path: targetPath,
        success: true,
        timedOut: false,
        exitCode: 0,
        stdout: output,
        stderr: "",
        durationMs: 30,
      },
    };
  }
  let output = "{}";
  if (kind === "column") {
    const provider = plugin.manifest.columnProviders.find((item) => item.id === providerId);
    if (!provider) throw envelope("NOT_FOUND", "That column provider was not found.");
    output = JSON.stringify({
      value: `${baseName(paths[0] ?? "")} · 512 B`,
    });
  } else if (kind === "archive") {
    const provider = plugin.manifest.archiveProviders.find((item) => item.id === providerId);
    if (!provider) throw envelope("NOT_FOUND", "That archive provider was not found.");
    output = JSON.stringify({
      entries: [
        { name: baseName(paths[0] ?? ""), isDir: false, size: 512 },
        { name: "notes/readme.txt", isDir: false, size: 128 },
      ],
    });
  } else {
    throw envelope("INVALID_INPUT", "Provider kind must be preview, column or archive.");
  }
  return {
    pluginId,
    kind,
    providerId,
    output,
    invocation: {
      path: paths[0] ?? "",
      success: true,
      timedOut: false,
      exitCode: 0,
      stdout: output,
      stderr: "",
      durationMs: 20,
    },
  };
}

// ---- 14.07 Deferred providers ---------------------------------------------

export function mockListPortableDevices(): PortableDeviceInfo[] {
  if (mockPortableDevices) return mockPortableDevices.map((device) => ({ ...device }));
  if (mockPlatform() === "windows") {
    return [
      {
        id: "portable::{CLSID}\\mock-pixel",
        name: "Mock Pixel 8",
        kind: "mtp",
        detail: "Portable Device",
        path: "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\mock-pixel",
        canBrowse: true,
      },
    ];
  }
  return [
    {
      id: "portable:mtp:host=Mock%20Phone",
      name: "Mock Phone",
      kind: "mtp",
      detail: "Mounted through GVFS (gvfsd-mtp / gvfsd-gphoto2)",
      path: "/run/user/1000/gvfs/mtp:host=Mock%20Phone",
      canBrowse: true,
    },
  ];
}

export function mockListLibraries(): LibraryInfo[] {
  if (mockLibraries)
    return mockLibraries.map((library) => ({ ...library, paths: [...library.paths] }));
  if (mockPlatform() !== "windows") return [];
  return [
    {
      id: "Documents",
      name: "Documents",
      paths: [`${mockHome()}\\Documents`],
    },
    {
      id: "Work",
      name: "Work Library",
      paths: [`${mockHome()}\\Documents\\Work`, `${mockHome()}\\Projects`],
    },
  ];
}

export function mockListExternalIndexConnectors(): ExternalIndexConnector[] {
  if (mockPlatform() === "windows") {
    return [
      {
        id: "windows-search",
        name: "Windows Search",
        available: true,
        detail: "Optional connector that queries the Windows Search SYSTEMINDEX through ADO/COM.",
      },
    ];
  }
  return [
    {
      id: "tracker",
      name: "Tracker (GNOME)",
      available: true,
      detail: "Runs `tracker3 search` for optional indexed content lookups.",
    },
    {
      id: "recoll",
      name: "Recoll",
      available: true,
      detail: "Runs `recoll -t -q` for optional indexed content lookups.",
    },
  ];
}

export function mockSearchExternalIndex(
  connector: string,
  query: string,
  limit?: number | null,
): ExternalIndexResult {
  if (!query.trim()) throw envelope("INVALID_INPUT", "Enter a search query.");
  const cap = Math.max(1, Math.min(200, limit ?? 50));
  const items = mockExternalItems
    ? mockExternalItems.map((item) => ({ ...item, size: 512 }))
    : [
        {
          path: `${mockHome()}${sep()}Documents${sep()}notes.txt`,
          name: "notes.txt",
          size: 512,
        },
        {
          path: `${mockHome()}${sep()}Documents${sep()}Projects${sep()}roadmap.md`,
          name: "roadmap.md",
          size: 1024,
        },
      ];
  return {
    connector,
    query,
    items: items.slice(0, cap),
    tookMs: 12,
    warnings: [],
  };
}

// ---- Undo / misc ----------------------------------------------------------

export function mockUndoPowerAction(undoId: string): PowerUndoResult {
  const index = undoRecords.findIndex((record) => record.id === undoId);
  if (index < 0) throw envelope("NOT_FOUND", "That power action is no longer available to undo.");
  const [record] = undoRecords.splice(index, 1);
  if (!record) throw envelope("NOT_FOUND", "That power action is no longer available to undo.");
  const restored =
    record.kind === "rename"
      ? record.renames.length
      : record.kind === "replaceFile"
        ? 1
        : record.paths.length;
  return {
    id: record.id,
    kind: record.kind,
    restored,
    message: `Undid ${record.label}`,
  };
}

export function mockListPowerUndo(): PowerUndoRecord[] {
  return undoRecords.map((record) => structuredClone(record));
}

export function mockGetRenameResults(): { renamed: number; skipped: number }[] {
  return renameResults.map((item) => ({ ...item }));
}
