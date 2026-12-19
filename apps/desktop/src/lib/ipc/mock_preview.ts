// Browser/mock implementation of the Phase 7 preview backend: handlers, cached
// results, cache info/clear and Quick Actions image rotation with undo.

import { parseArchiveEntryId } from "@/lib/archivePath";
import { mockGetFileInfo } from "./mock_content";
import { mockCreatePath, mockPathChildren, mockPathExists, mockPathInfo } from "./mock_fs";
import { mockArchiveRecordForExtract } from "./mock_phase11";
import type {
  ArchiveEntryInfo,
  ExtractedMetadata,
  FolderPreviewChild,
  PreviewCacheClearSummary,
  PreviewCacheStatus,
  PreviewDocument,
  RotateDirection,
  RotateImageResult,
  RotateMode,
  RotateUndoResult,
} from "./types";

const RASTER_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"]);

let previewCache = new Map<string, PreviewDocument>();
let rotationByPath = new Map<string, number>();
let undoRecords = new Map<string, { path: string; angle: number }>();
let undoCounter = 1;
let mockCacheBytes = 4096;

export function resetMockPreviewState(): void {
  previewCache = new Map();
  rotationByPath = new Map();
  undoRecords = new Map();
  undoCounter = 1;
  mockCacheBytes = 4096;
}

function extOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function stemAndExt(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, ext: "" };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function mockImageThumbnail(name: string, width: number, height: number, angle: number): string {
  const label = name.replace(/[<>&"']/g, "").slice(0, 28);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 640 480">
    <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2563eb"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs>
    <rect width="640" height="480" fill="url(#bg)"/>
    <g transform="rotate(${angle} 320 240)">
      <rect x="180" y="130" width="280" height="220" rx="18" fill="#ffffff" opacity="0.9"/>
      <circle cx="250" cy="200" r="36" fill="#f59e0b"/>
      <path d="M190 320 L280 230 L350 300 L410 240 L470 320 Z" fill="#10b981"/>
    </g>
    <text x="320" y="450" font-family="sans-serif" font-size="22" fill="#ffffff" text-anchor="middle">${label} · ${angle}°</text>
  </svg>`;
  return svgDataUrl(svg);
}

function mockDiagramSvg(angle: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
    <rect width="640" height="480" fill="#f8fafc"/>
    <g transform="rotate(${angle} 320 240)">
      <rect x="90" y="110" width="180" height="100" rx="12" fill="#2563eb"/>
      <rect x="370" y="110" width="180" height="100" rx="12" fill="#e11d48"/>
      <rect x="230" y="290" width="180" height="90" rx="12" fill="#10b981"/>
      <path d="M270 160 H370 M180 210 L260 290 M460 210 L380 290" stroke="#334155" stroke-width="6" fill="none"/>
      <text x="320" y="70" font-family="sans-serif" font-size="24" fill="#0f172a" text-anchor="middle">diagram.svg</text>
    </g>
  </svg>`;
}

function mockWavDataUrl(): string {
  const sampleRate = 8000;
  const samples = 1600;
  const dataSize = samples * 2;
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i);
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(Math.sin((i / sampleRate) * Math.PI * 2 * 440) * 6000);
    view.setInt16(44 + i * 2, value, true);
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:audio/wav;base64,${btoa(binary)}`;
}

function buildMockPdfBase64(): string {
  const stream = "BT /F1 20 Tf 40 120 Td (Hello PDF preview) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return btoa(pdf);
}

const MOCK_PDF_BASE64 = buildMockPdfBase64();
const MOCK_WAV_DATA_URL = mockWavDataUrl();

function baseMetadata(path: string, isFolder: boolean): ExtractedMetadata {
  if (isFolder)
    return { kindLabel: "File folder", details: [{ label: "Kind", value: "File folder" }] };
  try {
    const info = mockGetFileInfo([path])[0];
    return info?.metadata ?? {};
  } catch {
    return {};
  }
}

function textBody(name: string, ext: string): string {
  if (name === "notes.txt") {
    return "Project notes\n- Finish preview handlers\n- Verify Quick Look keyboard flow\n- Rotate image and undo\n";
  }
  if (name === "plan.md" || name === "README.md") {
    return `# ${name === "plan.md" ? "Weekly plan" : "Kestrel notes"}\n\n- [x] Views\n- [ ] Preview\n\n**Bold** text and \`inline code\`.\n\n<script>alert("blocked")</script>\n\n[Safe link](https://rajatmalik.dev)\n\n![Remote image](https://evil.example/pixel.png)\n`;
  }
  if (ext === "json") {
    return JSON.stringify(
      { name: "kestrel", phase: 7, preview: true, sanitize: "<script>alert(1)</script>" },
      null,
      2,
    );
  }
  if (ext === "xml") {
    return "<root><title>Preview</title><item>one</item></root>";
  }
  if (ext === "csv") {
    return "name,role,score\nAda,Engineer,98\nGrace,Admiral,97\nLinus,Maintainer,95\n";
  }
  if (ext === "html" || ext === "htm") {
    return `<h1>Static HTML preview</h1><script>alert("blocked")</script><p onclick="steal()">Safe text</p><img src="https://evil.example/track.png" alt="remote"><a href="javascript:alert(1)">bad link</a><a href="https://rajatmalik.dev">good link</a>`;
  }
  if (ext === "js" || ext === "ts" || ext === "tsx" || ext === "rs" || ext === "py") {
    return `// ${name}\nexport function preview(path: string) {\n  return path.length > 0 ? "ready" : "empty";\n}\n`;
  }
  if (ext === "svg") return "";
  return `${name}\n\nThis is a mock text preview for browser tests.\nLine three.\n`;
}

function languageFor(ext: string): string {
  switch (ext) {
    case "md":
    case "markdown":
      return "markdown";
    case "html":
    case "htm":
      return "html";
    case "json":
      return "json";
    case "xml":
      return "xml";
    case "js":
    case "ts":
    case "tsx":
      return "typescript";
    case "rs":
      return "rust";
    case "py":
      return "python";
    case "css":
      return "css";
    default:
      return "plaintext";
  }
}

function archiveEntries(format: string): ArchiveEntryInfo[] {
  if (format === "tar") {
    return [
      { name: "readme.txt", size: 120, isDir: false },
      { name: "notes/", size: 0, isDir: true },
      { name: "notes/todo.txt", size: 64, isDir: false },
    ];
  }
  return [
    { name: "readme.txt", size: 120, isDir: false },
    { name: "docs/", size: 0, isDir: true },
    { name: "docs/guide.md", size: 2048, isDir: false },
    { name: "images/logo.png", size: 4096, isDir: false },
    { name: "data/sample.csv", size: 512, isDir: false },
  ];
}

function officeSections(
  name: string,
  ext: string,
): { format: string; sections: { name: string; text: string }[] } {
  if (ext === "xlsx") {
    return {
      format: "xlsx",
      sections: [
        { name: "Summary", text: "Item\tAmount\nCoffee\t4.50\nBooks\t32.00\nTotal\t36.50" },
        { name: "Notes", text: "Quarterly budget mock workbook." },
      ],
    };
  }
  if (ext === "pptx") {
    return {
      format: "pptx",
      sections: [
        { name: "Slide 1", text: `Title: ${name}` },
        { name: "Slide 2", text: "Preview pipeline overview" },
      ],
    };
  }
  if (ext === "odt" || ext === "ods" || ext === "odp") {
    return {
      format: ext,
      sections: [
        { name: ext === "ods" ? "Sheet 1" : "Document", text: `Mock ODF preview for ${name}` },
      ],
    };
  }
  return {
    format: "docx",
    sections: [
      {
        name: "Document",
        text: `Quarterly summary\n\n${name} is a mock Word document used for preview tests.\nSecond paragraph with details.`,
      },
    ],
  };
}

function folderPreview(path: string, info: ReturnType<typeof mockPathInfo>): PreviewDocument {
  const children = mockPathChildren(path);
  let fileCount = 0;
  let folderCount = 0;
  const previewChildren: FolderPreviewChild[] = children.slice(0, 8).map((child) => {
    if (child.kind === "folder") folderCount += 1;
    else fileCount += 1;
    const ext = extOf(child.path);
    return {
      name: child.name,
      path: child.path,
      kind: child.kind,
      isImage: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"].includes(ext),
    };
  });
  // Count the full listing, not only the previewed slice.
  for (const child of children.slice(8)) {
    if (child.kind === "folder") folderCount += 1;
    else fileCount += 1;
  }
  const itemCount = children.length;
  return {
    status: "ready",
    kind: "folder",
    path: info?.path ?? path,
    name: info?.name ?? path,
    mime: "inode/directory",
    modifiedMs: info?.modifiedMs,
    metadata: {
      kindLabel: "File folder",
      details: [
        { label: "Kind", value: "File folder" },
        { label: "Items", value: String(itemCount) },
      ],
    },
    content: {
      type: "folder",
      itemCount,
      fileCount,
      folderCount,
      children: previewChildren,
    },
    truncated: false,
    cacheHit: false,
  };
}

function unsupportedDocument(
  path: string,
  info: ReturnType<typeof mockPathInfo>,
  kind: string,
  message: string,
): PreviewDocument {
  return {
    status: "unsupported",
    kind,
    path,
    name: info?.name ?? path,
    size: info?.size,
    modifiedMs: info?.modifiedMs,
    metadata: baseMetadata(path, false),
    message,
    truncated: false,
    cacheHit: false,
  };
}

function buildMockDocument(rawPath: string): PreviewDocument {
  const info = mockPathInfo(rawPath);
  if (!info) {
    const name = rawPath.split(/[\\/]/).pop() ?? rawPath;
    return {
      status: "notFound",
      kind: "unknown",
      path: rawPath,
      name,
      metadata: {},
      message: "The item could not be found.",
      truncated: false,
      cacheHit: false,
    };
  }
  const path = info.path;
  if (info.kind === "folder") return folderPreview(path, info);
  const name = info.name;
  const ext = extOf(path);
  const metadata = baseMetadata(path, false);
  const base = {
    status: "ready" as const,
    path,
    name,
    mime: metadata.mime,
    size: info.size,
    modifiedMs: info.modifiedMs,
    metadata,
    truncated: false,
    cacheHit: false,
  };
  const angle = rotationByPath.get(path) ?? 0;

  if (RASTER_EXTENSIONS.has(ext)) {
    const dimensions = /^(\d+)\s*[A-x]\s*(\d+)$/.exec(metadata.dimensions ?? "");
    const width = dimensions ? Number(dimensions[1]) : 640;
    const height = dimensions ? Number(dimensions[2]) : 480;
    return {
      ...base,
      kind: "image",
      content: {
        type: "image",
        dataUrl: mockImageThumbnail(name, 640, 480, angle),
        mime: "image/svg+xml",
        width,
        height,
        animated: ext === "gif",
      },
    };
  }
  if (ext === "svg") {
    return {
      ...base,
      kind: "svg",
      content: {
        type: "svg",
        svg: mockDiagramSvg(angle),
        width: 640,
        height: 480,
      },
    };
  }
  if (ext === "pdf") {
    return {
      ...base,
      kind: "pdf",
      mime: "application/pdf",
      content: {
        type: "pdf",
        dataBase64: MOCK_PDF_BASE64,
        byteLength: MOCK_PDF_BASE64.length,
        encrypted: false,
        pageCount: metadata.pageCount ?? 1,
      },
    };
  }
  if (ext === "mp3" || ext === "wav" || ext === "flac" || ext === "ogg" || ext === "m4a") {
    return {
      ...base,
      kind: "audio",
      mime: "audio/wav",
      content: {
        type: "audio",
        dataUrl: MOCK_WAV_DATA_URL,
        mime: "audio/wav",
        durationMs: metadata.durationMs,
      },
    };
  }
  if (["mp4", "mov", "webm", "m4v"].includes(ext)) {
    return {
      ...base,
      kind: "video",
      mime: "video/mp4",
      content: {
        type: "video",
        dataUrl: "",
        mime: "video/mp4",
        width: metadata.width,
        height: metadata.height,
        durationMs: metadata.durationMs,
        codec: metadata.codec ?? "H.264",
      },
      message: "Mock video preview (browser tests do not embed real video bytes).",
    };
  }
  if (["mkv", "avi", "wmv"].includes(ext)) {
    return unsupportedDocument(
      path,
      info,
      "video",
      "This video container/codec is not supported by the built-in preview. Open it in the default app instead.",
    );
  }
  if (ext === "zip" || ext === "7z" || ext === "tar") {
    const entries = archiveEntries(ext);
    return {
      ...base,
      kind: "archive",
      content: {
        type: "archive",
        format: ext,
        entries,
        totalEntries: entries.length,
        truncated: false,
      },
    };
  }
  if (["docx", "xlsx", "pptx", "odt", "ods", "odp"].includes(ext)) {
    const office = officeSections(name, ext);
    return {
      ...base,
      kind: "office",
      content: {
        type: "office",
        format: office.format,
        sections: office.sections,
        truncated: false,
      },
    };
  }
  if (ext === "csv") {
    const text = textBody(name, ext);
    const rows = text
      .trim()
      .split("\n")
      .map((line) => line.split(","));
    return {
      ...base,
      kind: "csv",
      content: { type: "csv", rows, totalRows: rows.length, truncated: false },
    };
  }
  if (ext === "json" || ext === "xml") {
    const text = textBody(name, ext);
    return {
      ...base,
      kind: ext,
      content: { type: "structured", format: ext, text, truncated: false },
    };
  }
  if (ext === "md" || ext === "markdown") {
    const text = textBody(name, ext);
    return {
      ...base,
      kind: "markdown",
      content: {
        type: "text",
        text,
        encoding: "UTF-8",
        language: "markdown",
        lineCount: text.split("\n").length,
        totalBytes: text.length,
      },
    };
  }
  if (ext === "html" || ext === "htm") {
    const text = textBody(name, ext);
    return {
      ...base,
      kind: "html",
      content: {
        type: "text",
        text,
        encoding: "UTF-8",
        language: "html",
        lineCount: text.split("\n").length,
        totalBytes: text.length,
      },
    };
  }
  if (ext === "ttf" || ext === "otf" || ext === "woff" || ext === "woff2") {
    return {
      ...base,
      kind: "font",
      content: {
        type: "font",
        family: name.replace(/\.[^.]+$/, ""),
        subfamily: "Regular",
        dataUrl: "",
        format: ext,
      },
    };
  }
  if (ext === "lnk" || ext === "desktop" || ext === "url") {
    return {
      ...base,
      kind: "shortcut",
      content: {
        type: "shortcut",
        target: undefined,
        note: "Windows shortcut summary. Target editing arrives in Phase 11.",
      },
    };
  }
  if (["exe", "msi", "dll", "bat", "cmd", "ps1", "appimage"].includes(ext)) {
    const doc = unsupportedDocument(
      path,
      info,
      "executable",
      "No built-in preview is available for this file type.",
    );
    doc.metadata = { ...metadata, kindLabel: metadata.kindLabel ?? "Application" };
    return doc;
  }
  if (
    [
      "txt",
      "log",
      "ini",
      "cfg",
      "conf",
      "css",
      "scss",
      "js",
      "jsx",
      "mjs",
      "cjs",
      "ts",
      "tsx",
      "py",
      "rs",
      "toml",
      "yaml",
      "yml",
      "sh",
      "c",
      "h",
      "cpp",
      "hpp",
      "java",
      "go",
      "rb",
      "php",
      "sql",
    ].includes(ext)
  ) {
    const text = textBody(name, ext);
    return {
      ...base,
      kind: "text",
      content: {
        type: "text",
        text,
        encoding: "UTF-8",
        language: languageFor(ext),
        lineCount: text.split("\n").length,
        totalBytes: text.length,
      },
    };
  }
  return unsupportedDocument(
    path,
    info,
    "unknown",
    "No built-in preview is available for this file type.",
  );
}

function archiveEntryPreview(path: string): PreviewDocument | null {
  const parsed = parseArchiveEntryId(path);
  if (!parsed) return null;
  const record = mockArchiveRecordForExtract(parsed.locationPath);
  const entry = record.entries.find((item) => item.path === parsed.inner);
  const name = parsed.inner.split("/").pop() ?? parsed.inner;
  if (!entry) {
    return {
      status: "notFound",
      kind: "unknown",
      path,
      name,
      metadata: {},
      message: "The archive entry could not be found.",
      truncated: false,
      cacheHit: false,
    };
  }
  const ext = name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : "";
  const base = {
    status: "ready" as const,
    path,
    name,
    size: entry.size,
    modifiedMs: entry.modifiedMs ?? 1_765_400_000_000,
    metadata: { mime: ext === "txt" ? "text/plain" : undefined } as PreviewDocument["metadata"],
    truncated: false,
    cacheHit: false,
  };
  if (entry.isDir) {
    return {
      ...base,
      kind: "unknown",
      status: "unsupported",
      message: "Folders inside archives have no file preview.",
    };
  }
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)) {
    return {
      ...base,
      kind: "image",
      mime: ext === "png" ? "image/png" : "image/jpeg",
      content: {
        type: "image",
        dataUrl: mockImageThumbnail(name, 640, 480, 0),
        mime: "image/svg+xml",
        width: 640,
        height: 480,
        animated: false,
      },
    };
  }
  if (ext === "pdf") {
    return {
      ...base,
      kind: "pdf",
      mime: "application/pdf",
      content: {
        type: "pdf",
        dataBase64: MOCK_PDF_BASE64,
        byteLength: MOCK_PDF_BASE64.length,
        encrypted: entry.encrypted === true,
        pageCount: 1,
      },
    };
  }
  const text = entry.content ?? `Archive entry: ${parsed.inner}`;
  return {
    ...base,
    kind: "text",
    mime: "text/plain",
    content: {
      type: "text",
      text,
      encoding: "UTF-8",
      language: "text",
      lineCount: text.split("\n").length,
      totalBytes: text.length,
    },
  };
}

export function mockGetPreview(_requestId: string, path: string): PreviewDocument {
  const existing = previewCache.get(path);
  if (existing) return { ...existing, cacheHit: true };
  const doc = archiveEntryPreview(path) ?? buildMockDocument(path);
  previewCache.set(path, doc);
  mockCacheBytes = Math.max(1024, Math.min(512 * 1024, previewCache.size * 1536));
  return doc;
}

export function mockCancelPreview(requestId: string): boolean {
  return Boolean(requestId);
}

export function mockGetPreviewCacheInfo(): PreviewCacheStatus {
  return {
    thumbnailBytes: 8192,
    thumbnailFiles: 2,
    previewBytes: mockCacheBytes,
    previewEntries: previewCache.size,
    memoryEntries: previewCache.size,
    memoryBytes: mockCacheBytes,
    memoryCapBytes: 32 * 1024 * 1024,
    totalBytes: 8192 + mockCacheBytes,
    limitBytes: 512 * 1024 * 1024,
  };
}

export function mockClearPreviewCache(): PreviewCacheClearSummary {
  const removedBytes = 8192 + mockCacheBytes;
  const removedFiles = 2 + previewCache.size;
  previewCache = new Map();
  mockCacheBytes = 1024;
  return { removedBytes, removedFiles };
}

function nextCopyDestination(originalPath: string): string {
  const sep = originalPath.includes("\\") ? "\\" : "/";
  const index = originalPath.lastIndexOf(sep);
  const parent = index >= 0 ? originalPath.slice(0, index) : "";
  const name = index >= 0 ? originalPath.slice(index + 1) : originalPath;
  const { stem, ext } = stemAndExt(name);
  const build = (suffix: string) =>
    `${parent ? `${parent}${sep}` : ""}${stem} - Rotated${suffix}${ext}`;
  const first = build("");
  if (!mockPathExists(first)) return first;
  for (let i = 2; i < 100; i += 1) {
    const candidate = build(` (${i})`);
    if (!mockPathExists(candidate)) return candidate;
  }
  return build(" (copy)");
}

export function mockRotateImage(
  path: string,
  direction: RotateDirection,
  mode: RotateMode,
): RotateImageResult {
  const info = mockPathInfo(path);
  const ext = extOf(path);
  if (info?.kind !== "file") {
    throw { code: "NOT_FOUND", message: "The image could not be found.", retryable: false };
  }
  if (!RASTER_EXTENSIONS.has(ext)) {
    throw {
      code: "PROVIDER_UNSUPPORTED",
      message: "Only PNG, JPEG, WebP, BMP and TIFF images can be rotated.",
      retryable: false,
    };
  }
  const previous = rotationByPath.get(path) ?? 0;
  const delta = direction === "right" ? 90 : -90;
  const next = (previous + delta + 360) % 360;
  const dimensions = /^(\d+)\s*[A-x]\s*(\d+)$/.exec(baseMetadata(path, false).dimensions ?? "");
  const width = dimensions ? Number(dimensions[1]) : 640;
  const height = dimensions ? Number(dimensions[2]) : 480;
  const swapped = next === 90 || next === 270;
  const resultWidth = swapped ? height : width;
  const resultHeight = swapped ? width : height;
  previewCache.delete(path);
  if (mode === "overwrite") {
    const undoId = `mock-undo-${undoCounter++}`;
    undoRecords.set(undoId, { path, angle: previous });
    rotationByPath.set(path, next);
    return {
      path,
      originalPath: path,
      undoId,
      width: resultWidth,
      height: resultHeight,
      format: ext === "jpg" ? "jpeg" : ext,
      bytesWritten: Math.max(info.size, 1024),
      mode,
      direction,
    };
  }
  const destination = nextCopyDestination(path);
  mockCreatePath(destination, "file");
  rotationByPath.set(destination, next);
  return {
    path: destination,
    originalPath: path,
    width: resultWidth,
    height: resultHeight,
    format: ext === "jpg" ? "jpeg" : ext,
    bytesWritten: Math.max(info.size, 1024),
    mode,
    direction,
  };
}

export function mockUndoRotateImage(undoId: string): RotateUndoResult {
  const record = undoRecords.get(undoId);
  if (!record) {
    throw {
      code: "NOT_FOUND",
      message: "That rotation can no longer be undone.",
      retryable: false,
    };
  }
  undoRecords.delete(undoId);
  rotationByPath.set(record.path, record.angle);
  previewCache.delete(record.path);
  return { path: record.path, bytesWritten: 1024 };
}
