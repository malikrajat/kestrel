// Explorer-aligned fallback icon categories used when a native icon is not
// available (mock/dev, unsupported formats or extraction failures). Native
// Windows shell icons still take precedence in EntryVisual.

import type { Entry } from "@/lib/ipc/types";

export type EntryIconCategory =
  | "folder"
  | "file"
  | "executable"
  | "archive"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "document"
  | "spreadsheet"
  | "presentation"
  | "code"
  | "shortcut"
  | "drive"
  | "network";

const CATEGORY_EXTENSIONS: Record<Exclude<EntryIconCategory, "folder" | "file">, Set<string>> = {
  executable: new Set([
    "exe",
    "com",
    "msi",
    "msix",
    "appx",
    "bat",
    "cmd",
    "ps1",
    "appimage",
    "app",
    "run",
  ]),
  archive: new Set([
    "zip",
    "7z",
    "rar",
    "tar",
    "gz",
    "tgz",
    "bz2",
    "xz",
    "zst",
    "iso",
    "cab",
    "lz",
    "lzma",
    "deb",
    "rpm",
    "apk",
    "jar",
    "war",
    "ear",
  ]),
  image: new Set([
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "bmp",
    "svg",
    "avif",
    "heic",
    "tif",
    "tiff",
    "ico",
    "psd",
  ]),
  video: new Set([
    "mp4",
    "mkv",
    "mov",
    "avi",
    "webm",
    "m4v",
    "wmv",
    "mpg",
    "mpeg",
    "flv",
    "3gp",
    "m2ts",
    "mts",
    "ogv",
  ]),
  audio: new Set([
    "mp3",
    "wav",
    "flac",
    "ogg",
    "m4a",
    "aac",
    "wma",
    "opus",
    "mid",
    "midi",
    "aiff",
    "alac",
  ]),
  pdf: new Set(["pdf"]),
  document: new Set([
    "doc",
    "docx",
    "odt",
    "rtf",
    "txt",
    "md",
    "markdown",
    "log",
    "pages",
    "tex",
    "epub",
  ]),
  spreadsheet: new Set(["xls", "xlsx", "xlsm", "csv", "ods", "tsv", "numbers"]),
  presentation: new Set(["ppt", "pptx", "pps", "ppsx", "odp", "key"]),
  code: new Set([
    "js",
    "jsx",
    "ts",
    "tsx",
    "mjs",
    "cjs",
    "json",
    "jsonc",
    "html",
    "htm",
    "css",
    "scss",
    "sass",
    "less",
    "rs",
    "py",
    "rb",
    "go",
    "java",
    "kt",
    "kts",
    "c",
    "h",
    "cc",
    "cpp",
    "cxx",
    "hpp",
    "cs",
    "php",
    "sh",
    "bash",
    "zsh",
    "fish",
    "yml",
    "yaml",
    "xml",
    "toml",
    "ini",
    "cfg",
    "conf",
    "sql",
    "graphql",
    "gql",
    "vue",
    "svelte",
    "swift",
    "dart",
    "lua",
    "r",
    "pl",
  ]),
  shortcut: new Set(["lnk", "url", "desktop", "webloc"]),
  drive: new Set(),
  network: new Set(),
};

function normalizedExtension(entry: Pick<Entry, "extension" | "name">): string {
  const explicit = entry.extension?.trim().replace(/^\.+/, "").toLowerCase();
  if (explicit) return explicit;
  const name = entry.name.trim().toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1);
  return "";
}

/** Chooses the Explorer-style fallback glyph category for an entry. */
export function entryIconCategory(
  entry: Pick<Entry, "kind" | "extension" | "name">,
): EntryIconCategory {
  if (entry.kind === "folder") return "folder";
  if (entry.kind === "archive") return "archive";
  if (entry.kind === "drive") return "drive";
  if (entry.kind === "share") return "network";
  if (entry.kind === "symlink" || entry.kind === "alias" || entry.kind === "junction") {
    return "shortcut";
  }
  const ext = normalizedExtension(entry);
  if (ext) {
    for (const [category, extensions] of Object.entries(CATEGORY_EXTENSIONS)) {
      if (extensions.size > 0 && extensions.has(ext)) {
        return category as Exclude<EntryIconCategory, "folder" | "file">;
      }
    }
  }
  return "file";
}
