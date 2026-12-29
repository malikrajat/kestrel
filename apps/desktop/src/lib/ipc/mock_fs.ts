// Deterministic in-memory virtual filesystem used by the browser/mock backend
// (Vite dev, Playwright, Vitest) for Phase 2 browsing features.

import type {
  BrowserBootstrap,
  ChildFolder,
  DirEntryBatchEvent,
  Entry,
  FavoriteItem,
  FolderViewPrefs,
  LinkItem,
  RecentItem,
  RootInfo,
  StandardLocation,
  StreamSummary,
  TabLocation,
  WindowSession,
} from "./types";

const FAVORITES_KEY = "kestrel.mock.favorites.v1";
const RECENTS_KEY = "kestrel.mock.recents.v1";
const SESSION_KEY = "kestrel.mock.session.v1";
const SETTINGS_KEY = "kestrel.mock.settings.v1";
const VIEW_MEMORY_KEY = "kestrel.mock.viewmemory.v1";

interface MockNode {
  key: string;
  path: string;
  name: string;
  kind: "folder" | "file";
  size?: number;
  modifiedMs?: number;
  createdMs?: number;
  hidden: boolean;
  parentKey: string | null;
  extension?: string;
  kindLabel?: string;
  tags?: string[];
  dimensions?: string;
  durationMs?: number;
  title?: string;
  author?: string;
  artist?: string;
  album?: string;
  comments?: string;
  content?: string;
  folderColor?: string;
  folderLabel?: string;
}

export interface MockFileSnapshot {
  path: string;
  name: string;
  kind: "file" | "folder";
  size?: number;
  modifiedMs?: number;
  createdMs?: number;
  hidden: boolean;
  extension?: string;
  kindLabel?: string;
  tags?: string[];
  dimensions?: string;
  durationMs?: number;
  title?: string;
  author?: string;
  artist?: string;
  album?: string;
  comments?: string;
  content?: string;
  folderColor?: string;
  folderLabel?: string;
}

function notifyMockIndexUpdated(): void {
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("kestrel-mock-index-updated"));
    }
  } catch {
    // ignore in non-browser environments
  }
}

function isWindowsEnv(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}

function kindLabelFor(kind: "folder" | "file", ext?: string): string {
  if (kind === "folder") return "File folder";
  if (!ext) return "File";
  switch (ext) {
    case "txt":
    case "md":
    case "log":
      return "Text Document";
    case "pdf":
      return "PDF Document";
    case "doc":
    case "docx":
      return "Word Document";
    case "xls":
    case "xlsx":
    case "csv":
      return "Spreadsheet";
    case "ppt":
    case "pptx":
      return "Presentation";
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "bmp":
    case "svg":
      return `${ext.toUpperCase()} Image`;
    case "mp3":
    case "wav":
    case "flac":
    case "ogg":
      return "Audio file";
    case "mp4":
    case "mkv":
    case "mov":
    case "webm":
      return "Video file";
    case "zip":
    case "7z":
    case "rar":
    case "tar":
    case "gz":
      return "Archive";
    case "exe":
    case "msi":
      return "Application";
    case "lnk":
      return "Shortcut";
    default:
      return `${ext.toUpperCase()} File`;
  }
}

const BASE_TIME = 1_765_400_000_000;

class MockFileSystem {
  readonly windows = mockPlatformIsWindows();
  readonly sep = this.windows ? "\\" : "/";
  readonly home: string;
  readonly standard: StandardLocation[];
  readonly roots: RootInfo[];
  readonly nodes = new Map<string, MockNode>();

  constructor() {
    this.home = this.windows ? "C:\\Users\\Mock" : "/home/mock";
    const std = (id: string, label: string, sub: string): StandardLocation => ({
      id,
      label,
      path: this.join(this.home, sub),
    });
    this.standard = [
      { id: "home", label: "Home", path: this.home },
      std("desktop", "Desktop", "Desktop"),
      std("documents", "Documents", "Documents"),
      std("downloads", "Downloads", "Downloads"),
      std("pictures", "Pictures", "Pictures"),
      std("music", "Music", "Music"),
      std("videos", "Videos", "Videos"),
    ];
    this.roots = this.windows
      ? [
          {
            path: "C:\\",
            label: "Local Disk (C:)",
            kind: "fixed",
            detail: "120 GB free of 256 GB",
            freeBytes: 128_849_018_880,
            totalBytes: 274_877_906_944,
          },
        ]
      : [{ path: "/", label: "File System", kind: "root" }];
    this.build();
  }

  join(base: string, name: string): string {
    if (base.endsWith(this.sep)) return `${base}${name}`;
    return `${base}${this.sep}${name}`;
  }

  normalize(input: string): string {
    let p = input.trim();
    if (p.toLowerCase().startsWith("file://")) {
      try {
        p = decodeURIComponent(p.slice("file://".length));
        if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
      } catch {
        // keep raw
      }
    }
    if (p === "~") p = this.home;
    else if (p.startsWith("~/") || p.startsWith("~\\")) p = this.join(this.home, p.slice(2));
    if (this.windows) {
      const unc =
        p.startsWith("\\\\") ||
        p.startsWith("//") ||
        (/^smb:\/\//i.test(p) && p.toLowerCase().startsWith("smb://"));
      if (unc) {
        const rest = p
          .replace(/^smb:\/\//i, "")
          .replace(/\\/g, "/")
          .replace(/^\/+/, "");
        const slash = rest.indexOf("/");
        const authority = slash >= 0 ? rest.slice(0, slash) : rest;
        const host = authority.includes("@")
          ? authority.slice(authority.lastIndexOf("@") + 1)
          : authority;
        const tail = slash >= 0 ? rest.slice(slash + 1) : "";
        const parts = tail.split("/").filter(Boolean);
        return parts.length > 0 ? `\\\\${host}\\${parts.join("\\")}` : `\\\\${host}`;
      }
      p = p.replace(/\//g, "\\");
      p = p.replace(/\\{2,}/g, "\\");
      if (/^[a-z]:/.test(p)) p = (p[0] ?? "").toUpperCase() + p.slice(1);
      if (p.length > 3 && p.endsWith("\\") && !/^[A-Z]:\\$/.test(p)) p = p.slice(0, -1);
    } else {
      p = p.replace(/\/{2,}/g, "/");
      if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
      if (!p.startsWith("/")) p = `/${p}`;
    }
    return p;
  }

  key(path: string): string {
    const normalized = this.normalize(path);
    return this.windows ? normalized.toLowerCase() : normalized;
  }

  parentPath(path: string): string | null {
    const p = this.normalize(path);
    if (this.windows) {
      if (/^[A-Z]:\\$/.test(p)) return null;
      if (p.startsWith("\\\\")) {
        const parts = p.slice(2).split("\\").filter(Boolean);
        if (parts.length <= 1) return null;
        return `\\\\${parts.slice(0, -1).join("\\")}`;
      }
      const idx = p.lastIndexOf("\\");
      if (idx <= 0) return null;
      if (idx === 2 && p[1] === ":") return p.slice(0, 3);
      return p.slice(0, idx);
    }
    if (p === "/") return null;
    const idx = p.lastIndexOf("/");
    return idx <= 0 ? "/" : p.slice(0, idx);
  }

  baseName(path: string): string {
    const p = this.normalize(path);
    if (this.windows && /^[A-Z]:\\$/.test(p)) return p;
    if (p === "/") return "/";
    const idx = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
    return idx >= 0 ? p.slice(idx + 1) : p;
  }

  ensureFolder(path: string): MockNode {
    const normalized = this.normalize(path);
    const k = this.key(normalized);
    const existing = this.nodes.get(k);
    if (existing) return existing;
    const parent = this.parentPath(normalized);
    const parentKey = parent ? this.key(parent) : null;
    if (parent && parentKey && !this.nodes.has(parentKey)) this.ensureFolder(parent);
    const node: MockNode = {
      key: k,
      path: normalized,
      name: this.baseName(normalized),
      kind: "folder",
      hidden: this.baseName(normalized).startsWith("."),
      parentKey,
      modifiedMs: BASE_TIME - this.nodes.size * 60_000,
      createdMs: BASE_TIME - this.nodes.size * 60_000 - 86_400_000,
    };
    this.nodes.set(k, node);
    return node;
  }

  addFile(path: string, size: number, hidden = false, minutesAgo = 0): void {
    const normalized = this.normalize(path);
    const parent = this.parentPath(normalized);
    if (parent) this.ensureFolder(parent);
    const name = this.baseName(normalized);
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : undefined;
    const modifiedMs = BASE_TIME - minutesAgo * 60_000;
    this.nodes.set(this.key(normalized), {
      key: this.key(normalized),
      path: normalized,
      name,
      kind: "file",
      size,
      hidden: hidden || name.startsWith("."),
      parentKey: parent ? this.key(parent) : null,
      modifiedMs,
      createdMs: modifiedMs - 86_400_000 * 3,
      extension,
      kindLabel: kindLabelFor("file", extension),
    });
  }

  setMeta(
    path: string,
    meta: Partial<
      Pick<
        MockNode,
        | "tags"
        | "dimensions"
        | "durationMs"
        | "title"
        | "author"
        | "artist"
        | "album"
        | "comments"
        | "content"
      >
    >,
  ): void {
    const node = this.nodes.get(this.key(path));
    if (node) Object.assign(node, meta);
  }

  private build(): void {
    const home = this.home;
    this.ensureFolder(home);
    for (const loc of this.standard.slice(1)) this.ensureFolder(loc.path);
    const at = (id: string, ...parts: string[]): string => {
      let base = this.standard.find((s) => s.id === id)?.path ?? home;
      for (const part of parts) base = this.join(base, part);
      return base;
    };

    // Synthetic large-directory fixtures for first-paint benchmarks (streamed
    // lazily by mockStreamEntries; no 100k nodes are stored in memory).
    this.ensureFolder(this.join(home, "benchmark-1k"));
    this.ensureFolder(this.join(home, "benchmark-100k"));
    this.ensureFolder(this.join(home, "benchmark-10k-images"));
    this.addFile(this.join(home, "README.md"), 1204, false, 60);
    this.addFile(this.join(home, "welcome.txt"), 340, false, 120);
    this.addFile(this.join(home, ".secret.txt"), 12, true, 240);
    this.ensureFolder(this.join(home, ".config"));
    this.addFile(this.join(this.join(home, ".config"), "settings.json"), 220, true, 300);

    // Desktop
    this.addFile(at("desktop", "todo.txt"), 512, false, 20);
    this.addFile(at("desktop", "screenshot.png"), 245_000, false, 45);
    this.addFile(at("desktop", "Shortcut.lnk"), 1_024, false, 90);
    this.ensureFolder(at("desktop", "Drafts"));

    // Documents
    this.ensureFolder(at("documents", "Projects", "Empty Folder"));
    this.addFile(at("documents", "Projects", "plan.md"), 2_300, false, 15);
    this.addFile(at("documents", "Projects", "notes.txt"), 640, false, 30);
    this.addFile(at("documents", "Projects", "budget.xlsx"), 18_400, false, 85);
    this.ensureFolder(at("documents", "Reports"));
    this.addFile(at("documents", "Reports", "report.pdf"), 1_240_000, false, 180);
    this.addFile(at("documents", "Reports", "summary.docx"), 45_000, false, 240);
    this.addFile(at("documents", "notes.txt"), 900, false, 75);
    this.addFile(at("documents", "budget.xlsx"), 16_000, false, 150);
    this.addFile(at("documents", "archive.zip"), 500_000, false, 600);
    this.addFile(at("documents", "locked.zip"), 2_048, false, 200);
    this.addFile(at("documents", "café 日本語 😀.txt"), 42, false, 300);
    this.addFile(at("documents", "photo2.png"), 2_100_000, false, 360);
    this.addFile(at("documents", "song1.mp3"), 3_400_000, false, 400);
    this.addFile(at("documents", "clip.mp4"), 8_000_000, false, 420);
    this.addFile(at("documents", "setup.exe"), 4_500_000, false, 480);
    this.ensureFolder(at("documents", ".hidden-only"));
    this.addFile(at("documents", ".hidden-only", ".hidden.txt"), 18, true, 30);

    // Downloads
    this.addFile(at("downloads", "setup.exe"), 4_500_000, false, 10);
    this.addFile(at("downloads", "sample.zip"), 2_300_000, false, 25);
    this.addFile(at("downloads", "photo.jpg"), 890_000, false, 55);
    this.addFile(at("downloads", "song.mp3"), 3_400_000, false, 140);
    this.addFile(at("downloads", "data.csv"), 12_000, false, 200);

    // Pictures
    this.addFile(at("pictures", "photo1.jpg"), 1_200_000, false, 35);
    this.addFile(at("pictures", "photo2.png"), 2_100_000, false, 50);
    this.addFile(at("pictures", "diagram.svg"), 5_000, false, 70);
    this.ensureFolder(at("pictures", "Vacation"));
    this.addFile(at("pictures", "Vacation", "beach.jpg"), 1_800_000, false, 400);

    // Music / Videos
    this.addFile(at("music", "song1.mp3"), 3_400_000, false, 100);
    this.addFile(at("music", "song2.flac"), 12_000_000, false, 130);
    this.addFile(at("videos", "clip.mp4"), 8_000_000, false, 160);

    // Rich metadata (dimensions/duration/tags/media fields) for Phase 3 views.
    this.setMeta(at("pictures", "photo1.jpg"), {
      dimensions: "4000 × 3000",
      title: "Sunset",
    });
    this.setMeta(at("pictures", "photo2.png"), { dimensions: "1920 × 1080" });
    this.setMeta(at("pictures", "diagram.svg"), { dimensions: "1024 × 768" });
    this.setMeta(at("pictures", "Vacation", "beach.jpg"), {
      dimensions: "3840 × 2160",
      tags: ["Travel"],
    });
    this.setMeta(at("documents", "photo2.png"), { dimensions: "1920 × 1080" });
    this.setMeta(at("documents", "clip.mp4"), { durationMs: 12_000 });
    this.setMeta(at("documents", "song1.mp3"), {
      durationMs: 214_000,
      title: "Morning Light",
      artist: "Demo",
    });
    this.setMeta(at("documents", "notes.txt"), {
      tags: ["Personal"],
      comments: "Scratch notes",
      content: "Phase eight content search sample about quarterly planning",
    });
    this.setMeta(at("documents", "Reports", "report.pdf"), {
      tags: ["Work"],
      title: "Quarterly report",
      author: "Rajat",
      content: "Quarterly report budget figures for the team",
    });
    this.setMeta(at("documents", "Projects", "plan.md"), {
      content: "# Project plan\nMilestones and deliverables for phase eight",
    });
    this.setMeta(at("documents", "budget.xlsx"), {
      content: "Budget spreadsheet revenue forecast",
    });
    this.setMeta(this.join(home, "README.md"), {
      content: "Kestrel README searchable content",
    });
    this.setMeta(this.join(home, "welcome.txt"), {
      content: "Welcome to Kestrel search",
    });
    this.setMeta(at("desktop", "screenshot.png"), { dimensions: "2560 × 1440" });
    this.setMeta(at("music", "song1.mp3"), {
      durationMs: 214_000,
      title: "Morning Light",
      album: "Demo Sessions",
    });
    this.setMeta(at("music", "song2.flac"), {
      durationMs: 305_000,
      title: "Night Drive",
      album: "Demo Sessions",
    });
    this.setMeta(at("videos", "clip.mp4"), { durationMs: 12_000, dimensions: "1920 × 1080" });
    this.setMeta(at("downloads", "photo.jpg"), { dimensions: "1600 × 1200" });

    // Deep fixture (50 levels) for Columns view column virtualization tests.
    let deepPath = this.ensureFolder(this.join(home, "Deep")).path;
    for (let level = 1; level <= 50; level += 1) {
      deepPath = this.ensureFolder(
        this.join(deepPath, `level-${String(level).padStart(2, "0")}`),
      ).path;
    }
    this.addFile(this.join(deepPath, "deep.txt"), 12, false, 10);

    // Root-level extras so tree navigation has siblings at the root.
    if (this.windows) {
      this.ensureFolder("C:\\Windows\\System32");
      this.addFile("C:\\Windows\\notepad.exe", 201_216, false, 5000);
      // Phase 10 cloud + network fixtures (UNC + OneDrive).
      this.ensureFolder(this.join(home, "OneDrive"));
      this.addFile(this.join(this.join(home, "OneDrive"), "online-report.docx"), 42_000, false, 15);
      this.addFile(this.join(this.join(home, "OneDrive"), "cloud-synced.txt"), 512, false, 30);
      this.ensureFolder("\\\\NAS\\Team");
      this.addFile("\\\\NAS\\Team\\roadmap.docx", 18_400, false, 45);
      this.ensureFolder("\\\\NAS\\Team\\Design");
      this.addFile("\\\\NAS\\Team\\Design\\mockup.png", 240_000, false, 90);
      this.ensureFolder("\\\\NAS\\Photos");
      this.addFile("\\\\NAS\\Photos\\sunset.jpg", 820_000, false, 120);
      this.ensureFolder("\\\\FILES\\Public");
      this.addFile("\\\\FILES\\Public\\readme.txt", 320, false, 300);
    } else {
      this.ensureFolder("/tmp");
      this.addFile("/tmp/example.txt", 64, false, 5);
      this.ensureFolder("/etc");
      this.addFile("/etc/hostname", 32, false, 6000);
      this.ensureFolder("/usr/share/applications");
      this.addFile("/usr/share/applications/org.example.Editor.desktop", 256, false, 700);
      // Phase 10 cloud + GVFS network fixtures.
      this.ensureFolder(this.join(home, "Nextcloud"));
      this.addFile(this.join(this.join(home, "Nextcloud"), "cloud-sync-item.txt"), 900, false, 45);
      this.addFile(
        this.join(this.join(home, "Nextcloud"), "remote-sync-item.nextcloud"),
        1_200,
        false,
        60,
      );
      this.ensureFolder("/run/user/1000/gvfs/smb-share:server=nas.local,share=Team");
      this.addFile(
        "/run/user/1000/gvfs/smb-share:server=nas.local,share=Team/roadmap.docx",
        18_400,
        false,
        45,
      );
      this.ensureFolder("/run/user/1000/gvfs/smb-share:server=nas.local,share=Team/Design");
      this.addFile(
        "/run/user/1000/gvfs/smb-share:server=nas.local,share=Team/Design/mockup.png",
        240_000,
        false,
        90,
      );
      this.ensureFolder("/run/user/1000/gvfs/smb-share:server=nas.local,share=Photos");
      this.addFile(
        "/run/user/1000/gvfs/smb-share:server=nas.local,share=Photos/sunset.jpg",
        820_000,
        false,
        120,
      );
      this.ensureFolder("/run/user/1000/gvfs/smb-share:server=files.local,share=Public");
      this.addFile(
        "/run/user/1000/gvfs/smb-share:server=files.local,share=Public/readme.txt",
        320,
        false,
        300,
      );
    }
  }

  childrenOf(folderPath: string): MockNode[] {
    const folderKey = this.key(folderPath);
    const children: MockNode[] = [];
    for (const node of this.nodes.values()) {
      if (node.parentKey === folderKey) children.push(node);
    }
    children.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
    );
    return children;
  }

  get(path: string): MockNode | undefined {
    return this.nodes.get(this.key(path));
  }

  nodeToEntry(node: MockNode, folderPath: string): Entry {
    let link: LinkItem | undefined;
    if (
      node.kind === "file" &&
      node.extension &&
      ["lnk", "desktop", "url"].includes(node.extension.toLowerCase()) &&
      mockLinkInspector
    ) {
      link = mockLinkInspector(node.path) ?? undefined;
    }
    return {
      id: node.path,
      location: { provider: "local", path: folderPath, display: folderPath },
      name: node.name,
      kind: link ? "alias" : node.kind,
      size: node.size,
      modifiedMs: node.modifiedMs,
      createdMs: node.createdMs,
      addedMs: node.createdMs,
      tags: node.tags,
      dimensions: node.dimensions,
      durationMs: node.durationMs,
      title: node.title,
      author: node.author,
      artist: node.artist,
      album: node.album,
      comments: node.comments,
      folderColor: node.folderColor,
      folderLabel: node.folderLabel,
      hidden: node.hidden,
      readOnly: false,
      isSystem: false,
      isSymlink: false,
      kindLabel: link ? (link.kind === "desktop" ? "Link" : "Shortcut") : node.kindLabel,
      extension: node.extension,
      link,
    };
  }
}

let fsInstance: MockFileSystem | null = null;
let mockPlatformResolver: () => boolean = isWindowsEnv;
let mockLinkInspector: ((path: string) => LinkItem | null) | null = null;

export function configureMockFsPlatform(resolver: () => boolean): void {
  mockPlatformResolver = resolver;
}

export function configureMockLinkInspector(
  resolver: ((path: string) => LinkItem | null) | null,
): void {
  mockLinkInspector = resolver;
}

export function mockIsWindowsPlatform(): boolean {
  return mockPlatformIsWindows();
}

export function mockGetNodeContent(path: string): string | undefined {
  return fs().get(path)?.content;
}

export function mockSetNodeContent(path: string, content: string | undefined, size?: number): void {
  const node = fs().get(path);
  if (!node) return;
  if (content !== undefined) node.content = content;
  if (typeof size === "number") node.size = size;
  else if (content !== undefined) node.size = new TextEncoder().encode(content).length;
}

function mockPlatformIsWindows(): boolean {
  return mockPlatformResolver();
}

function fs(): MockFileSystem {
  if (!fsInstance) fsInstance = new MockFileSystem();
  return fsInstance;
}

export function mockFsHome(): string {
  return fs().home;
}

/** Returns snapshots of every node in the mock filesystem for the Phase 8 search mock. */
export function mockAllNodes(): MockFileSnapshot[] {
  const f = fs();
  return [...f.nodes.values()].map((node) => ({
    path: node.path,
    name: node.name,
    kind: node.kind,
    size: node.size,
    modifiedMs: node.modifiedMs,
    createdMs: node.createdMs,
    hidden: node.hidden,
    extension: node.extension,
    kindLabel: node.kindLabel,
    tags: node.tags ? [...node.tags] : undefined,
    dimensions: node.dimensions,
    durationMs: node.durationMs,
    title: node.title,
    author: node.author,
    artist: node.artist,
    album: node.album,
    comments: node.comments,
    content: node.content,
    folderColor: node.folderColor,
    folderLabel: node.folderLabel,
  }));
}

function notFound(path: string) {
  return {
    code: "NOT_FOUND",
    message: "The item or folder could not be found.",
    retryable: false,
    location: path,
  };
}

function notADirectory(path: string) {
  return {
    code: "NOT_A_DIRECTORY",
    message: "The location is not a folder.",
    retryable: false,
    location: path,
  };
}

export interface MockNetworkTarget {
  localPath: string;
  display: string;
  uri: string;
}

function networkUnavailable(path: string): ErrorEnvelopeLike {
  return {
    code: "NETWORK_UNAVAILABLE",
    message: "The network location is unreachable or offline.",
    retryable: true,
    location: path,
  };
}

type ErrorEnvelopeLike = {
  code: string;
  message: string;
  detail?: string;
  retryable: boolean;
  location?: string;
};

function rcEnvelope(code: string, message: string, detail?: string): ErrorEnvelopeLike {
  return { code, message, detail, retryable: false };
}

/** Resolves a mock UNC/GVFS network path to a browsable mock folder. */
export function mockNetworkResolve(input: string): MockNetworkTarget {
  const f = fs();
  const trimmed = input.trim();
  if (!trimmed) throw rcEnvelope("INVALID_INPUT", "Enter a network path.");
  if (mockPlatformIsWindows()) {
    let unc = trimmed;
    if (/^smb:\/\//i.test(trimmed)) {
      unc = f.normalize(trimmed);
    } else if (trimmed.startsWith("\\\\")) {
      unc = `\\\\${trimmed.slice(2).replace(/\//g, "\\").replace(/\\+/g, "\\").replace(/\\+$/g, "")}`;
    } else {
      throw rcEnvelope("INVALID_INPUT", "Enter a UNC path such as \\\\server\\share.");
    }
    const node = f.get(unc);
    if (!node) throw networkUnavailable(unc);
    if (node.kind !== "folder") throw notADirectory(unc);
    return { localPath: node.path, display: node.path, uri: node.path };
  }
  let uri = trimmed;
  if (trimmed.startsWith("\\\\")) {
    const parts = trimmed.replace(/\\/g, "/").replace(/^\/+/, "").split("/").filter(Boolean);
    if (parts.length === 0) throw rcEnvelope("INVALID_INPUT", "That network path is not valid.");
    uri = `smb://${parts.join("/")}`;
  }
  const match = /^(smb):\/\/(?:[^@/]+@)?([^/]+)(?:\/([^/]+))?(?:\/(.*))?$/i.exec(uri);
  if (!match) {
    throw rcEnvelope("INVALID_INPUT", "Enter a server address such as smb://server/share.");
  }
  const host = match[2] ?? "";
  const share = match[3] ?? "";
  const rest = match[4] ?? "";
  if (!host) throw rcEnvelope("INVALID_INPUT", "Enter a network host.");
  if (!share) throw networkUnavailable(uri);
  const target = `/run/user/1000/gvfs/smb-share:server=${host.toLowerCase()},share=${share}${
    rest ? `/${rest}` : ""
  }`;
  const node = f.get(target);
  if (!node) throw networkUnavailable(uri);
  if (node.kind !== "folder") throw notADirectory(uri);
  const display = `smb://${host}/${share}${rest ? `/${rest}` : ""}`;
  return { localPath: node.path, display, uri: display };
}

export function mockResolvePathInput(input: string): TabLocation {
  let effective = input.trim();
  const rawLower = effective.toLowerCase();
  if (rawLower.startsWith("shell:")) {
    const rest = rawLower.slice("shell:".length).replace(/[\\/]+$/, "");
    const aliases: Record<string, string> = {
      "": "home",
      home: "home",
      profile: "home",
      usersfilesfolder: "home",
      desktop: "desktop",
      desktopdirectory: "desktop",
      documents: "documents",
      personal: "documents",
      mydocuments: "documents",
      downloads: "downloads",
      thispc: "computer",
      mycomputerfolder: "computer",
      computer: "computer",
      network: "network",
      networkplaces: "network",
    };
    const alias = aliases[rest];
    if (!alias) {
      throw rcEnvelope(
        "INVALID_INPUT",
        "Unknown shell: location. Try shell:Downloads, shell:Documents, shell:Desktop, shell:Home, shell:ThisPC or shell:Network.",
      );
    }
    effective = alias;
  } else {
    const home = mockPlatformIsWindows() ? "C:\\Users\\Mock" : "/home/mock";
    effective = effective
      .replace(/%USERPROFILE%/gi, home)
      .replace(/%HOME%/gi, home)
      .replace(/\$\{HOME\}/g, home)
      .replace(/\$HOME\b/g, home);
  }
  const trimmed = effective.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === "home") {
    return { provider: "home", path: "", display: "Home" };
  }
  if (["desktop", "documents", "downloads"].includes(lower)) {
    const label = lower.charAt(0).toUpperCase() + lower.slice(1);
    const home = mockPlatformIsWindows() ? "C:\\Users\\Mock" : "/home/mock";
    const path = mockPlatformIsWindows() ? `${home}\\${label}` : `${home}/${label}`;
    return { provider: "local", path, display: path };
  }
  if (lower === "recents") {
    return { provider: "recents", path: "", display: "Recents" };
  }
  if (["computer", "this pc", "thispc", "pc"].includes(lower)) {
    return {
      provider: "computer",
      path: "",
      display: mockPlatformIsWindows() ? "This PC" : "Computer",
    };
  }
  if (lower === "network") {
    return { provider: "network", path: "", display: "Network" };
  }
  if (
    /^smb:\/\//i.test(trimmed) ||
    (trimmed.startsWith("\\\\") && !trimmed.startsWith("\\\\?\\"))
  ) {
    const resolved = mockNetworkResolve(trimmed);
    return {
      provider: "local",
      path: resolved.localPath,
      display: resolved.display,
    };
  }
  if (trimmed.startsWith("kestrel://archive/")) {
    let encoded = trimmed.slice("kestrel://archive/".length);
    try {
      encoded = decodeURIComponent(encoded);
    } catch {
      throw rcEnvelope("INVALID_INPUT", "The archive location URI is not valid.");
    }
    const sepIndex = encoded.indexOf("\u001f");
    const chain = sepIndex >= 0 ? encoded.slice(0, sepIndex) : encoded;
    const inner = sepIndex >= 0 ? encoded.slice(sepIndex + 1) : "";
    const archives = chain.split("\u001e").filter(Boolean);
    if (archives.length === 0) {
      throw rcEnvelope("INVALID_INPUT", "The archive location has no archive file.");
    }
    const outer = fs().get(archives[0] ?? "");
    if (outer?.kind !== "file") throw notFound(archives[0] ?? encoded);
    return {
      provider: "archive",
      path: `${archives.join("\u001e")}\u001f${inner}`,
      display: `${baseName(archives[archives.length - 1] ?? "")}${inner ? `/${inner}` : ""}`,
    };
  }
  const normalized = fs().normalize(trimmed);
  const node = fs().get(normalized);
  if (!node) throw notFound(normalized);
  if (node.kind === "file") {
    if (isArchiveExtension(node.name)) {
      return {
        provider: "archive",
        path: `${node.path}\u001f`,
        display: node.name,
      };
    }
    throw notADirectory(normalized);
  }
  return { provider: "local", path: node.path, display: node.path };
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function isArchiveExtension(name: string): boolean {
  const lower = name.toLowerCase();
  return [".zip", ".7z", ".tar", ".tar.gz", ".tgz", ".gz", ".rar"].some((suffix) =>
    lower.endsWith(suffix),
  );
}

export function mockParentLocation(location: TabLocation): TabLocation | null {
  if (location.provider !== "local") return { provider: "home", path: "", display: "Home" };
  const parent = fs().parentPath(location.path);
  if (!parent) return null;
  return { provider: "local", path: parent, display: parent };
}

export function mockListChildFolders(path: string, showHidden: boolean): ChildFolder[] {
  const node = fs().get(path);
  if (!node) throw notFound(fs().normalize(path));
  if (node.kind !== "folder") throw notADirectory(node.path);
  return fs()
    .childrenOf(node.path)
    .filter((child) => child.kind === "folder" && (showHidden || !child.hidden))
    .map((child) => ({ name: child.name, path: child.path }));
}

const MOCK_FOLDER_TREE_MAX_DEPTH = 5;
const MOCK_FOLDER_TREE_MAX_ENTRIES = 500;
const MOCK_FOLDER_TREE_SKIPPED_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
]);

/** Mirrors the Rust `folder_structure` command for mock IPC/UI tests. */
export function mockFolderStructure(path: string) {
  const f = fs();
  const normalized = f.normalize(path);
  const node = f.get(normalized);
  if (!node) throw notFound(normalized);
  if (node.kind !== "folder") throw notADirectory(node.path);
  const lines: string[] = [node.name.endsWith("/") ? node.name : `${node.name}/`];
  let entries = 0;
  let truncated = false;
  const appendDir = (dirKeyPath: string, prefix: string, depth: number): void => {
    if (depth >= MOCK_FOLDER_TREE_MAX_DEPTH) {
      if (f.childrenOf(dirKeyPath).length > 0) truncated = true;
      return;
    }
    const items = [...f.childrenOf(dirKeyPath)].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      const lower = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      return lower !== 0 ? lower : a.name.localeCompare(b.name);
    });
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!item) continue;
      if (entries >= MOCK_FOLDER_TREE_MAX_ENTRIES) {
        truncated = true;
        break;
      }
      entries += 1;
      const last = index + 1 === items.length;
      const connector = last ? "└── " : "├── ";
      const childPrefix = `${prefix}${last ? "    " : "│   "}`;
      if (item.kind === "folder") {
        if (MOCK_FOLDER_TREE_SKIPPED_DIRS.has(item.name)) {
          lines.push(`${prefix}${connector}${item.name}/ (skipped)`);
        } else {
          lines.push(`${prefix}${connector}${item.name}/`);
          appendDir(item.path, childPrefix, depth + 1);
        }
      } else {
        lines.push(`${prefix}${connector}${item.name}`);
      }
    }
  };
  appendDir(node.path, "", 0);
  if (truncated) lines.push("… (truncated)");
  return {
    rootName: node.name,
    text: lines.join("\n"),
    entries,
    truncated,
    maxDepth: MOCK_FOLDER_TREE_MAX_DEPTH,
    maxEntries: MOCK_FOLDER_TREE_MAX_ENTRIES,
  };
}

const entryCancelFlags = new Map<string, { cancelled: boolean }>();

export function mockCancelEntryStream(requestId: string): boolean {
  const state = entryCancelFlags.get(requestId);
  if (!state) return false;
  state.cancelled = true;
  return true;
}

export async function mockStreamEntries(options: {
  path: string;
  requestId: string;
  batchSize: number;
  onBatch: (event: DirEntryBatchEvent) => void;
}): Promise<StreamSummary> {
  const started = performance.now();
  const { path, requestId, batchSize, onBatch } = options;
  const normalized = fs().normalize(path);
  const node = fs().get(normalized);
  if (!node) throw notFound(normalized);
  if (node.kind !== "folder") throw notADirectory(normalized);
  const cancelState = { cancelled: false };
  entryCancelFlags.set(requestId, cancelState);
  const benchMatch = /^benchmark-(1k|100k|10k-images)$/.exec(node.name);
  const benchKind = benchMatch?.[1] ?? "";
  const benchCount =
    benchKind === "100k"
      ? 100_000
      : benchKind === "1k"
        ? 1_000
        : benchKind === "10k-images"
          ? 10_000
          : 0;
  const makeBenchEntry = (index: number): Entry => {
    const isImage = benchKind === "10k-images";
    const name = isImage
      ? `image-${String(index).padStart(6, "0")}.png`
      : `item-${String(index).padStart(6, "0")}.txt`;
    return {
      id: `${node.path}${fs().sep}${name}`,
      location: { provider: "local", path: node.path, display: node.path },
      name,
      kind: "file",
      size: 1024 + index,
      modifiedMs: BASE_TIME - index * 1000,
      createdMs: BASE_TIME - index * 1000 - 86_400_000,
      hidden: false,
      readOnly: false,
      isSystem: false,
      isSymlink: false,
      kindLabel: isImage ? "PNG Image" : "Text Document",
      extension: isImage ? "png" : "txt",
      ...(isImage ? { dimensions: "640 x 480" } : {}),
    };
  };
  const entries =
    benchCount > 0
      ? []
      : fs()
          .childrenOf(node.path)
          .map((child) => fs().nodeToEntry(child, node.path));
  const totalCount = benchCount > 0 ? benchCount : entries.length;
  const safeBatch = Math.max(1, Math.min(batchSize, 5000));
  let items = 0;
  let batches = 0;
  let firstBatchMs: number | null = null;
  try {
    await new Promise((resolve) => setTimeout(resolve, 8));
    if (cancelState.cancelled) {
      return {
        items: 0,
        batches: 0,
        cancelled: true,
        skippedErrors: 0,
        elapsedMs: performance.now() - started,
        firstBatchMs: null,
      };
    }
    if (totalCount === 0) {
      onBatch({ requestId, entries: [], isFinal: true });
      return {
        items: 0,
        batches: 1,
        cancelled: false,
        skippedErrors: 0,
        elapsedMs: performance.now() - started,
        firstBatchMs: performance.now() - started,
      };
    }
    while (items < totalCount) {
      if (cancelState.cancelled) break;
      await new Promise((resolve) => setTimeout(resolve, 3));
      if (cancelState.cancelled) break;
      const slice =
        benchCount > 0
          ? Array.from({ length: Math.min(safeBatch, totalCount - items) }, (_, offset) =>
              makeBenchEntry(items + offset),
            )
          : entries.slice(items, items + safeBatch);
      items += slice.length;
      batches += 1;
      if (firstBatchMs === null) firstBatchMs = performance.now() - started;
      onBatch({ requestId, entries: slice, isFinal: items >= totalCount });
    }
    return {
      items,
      batches,
      cancelled: cancelState.cancelled,
      skippedErrors: 0,
      elapsedMs: performance.now() - started,
      firstBatchMs,
    };
  } finally {
    entryCancelFlags.delete(requestId);
  }
}

// ---- Favorites / recents / session storage --------------------------------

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
    // ignore storage errors
  }
}

function recentsWithExistence(items: RecentItem[]): RecentItem[] {
  return items.map((item) => ({ ...item, exists: Boolean(fs().get(item.path)) }));
}

export function mockGetFavorites(): FavoriteItem[] {
  return readJson<FavoriteItem[]>(FAVORITES_KEY, []);
}

export function mockSetFavorites(items: FavoriteItem[]): FavoriteItem[] {
  const seen = new Set<string>();
  const cleaned = items.filter((item) => {
    if (!item.path.trim() || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  writeJson(FAVORITES_KEY, cleaned);
  return cleaned;
}

export function mockGetRecents(): RecentItem[] {
  return recentsWithExistence(readJson<RecentItem[]>(RECENTS_KEY, []));
}

function trackRecentFilesEnabled(): boolean {
  const settings = readJson<{ recents?: { trackRecentFiles?: boolean } }>(SETTINGS_KEY, {});
  return settings.recents?.trackRecentFiles !== false;
}

export function mockRecordRecent(kind: string, path: string, name: string): RecentItem[] {
  if (!trackRecentFilesEnabled()) return mockGetRecents();
  const existing = readJson<RecentItem[]>(RECENTS_KEY, []).filter((item) => item.path !== path);
  const normalizedKind: "folder" | "file" = kind === "folder" ? "folder" : "file";
  const next: RecentItem[] = [
    { path, name, kind: normalizedKind, accessedAtMs: Date.now() },
    ...existing,
  ].slice(0, 80);
  writeJson(RECENTS_KEY, next);
  return recentsWithExistence(next);
}

export function mockRemoveRecent(path: string): RecentItem[] {
  const next = readJson<RecentItem[]>(RECENTS_KEY, []).filter((item) => item.path !== path);
  writeJson(RECENTS_KEY, next);
  return recentsWithExistence(next);
}

export function mockClearRecents(): RecentItem[] {
  writeJson(RECENTS_KEY, []);
  return [];
}

export function mockOpenItem(path: string): null {
  const node = fs().get(path);
  if (!node) throw notFound(path);
  if (node.kind === "file") mockRecordRecent("file", node.path, node.name);
  return null;
}

interface SessionFile {
  windows: Record<string, WindowSession>;
}

function readSessions(): SessionFile {
  return readJson<SessionFile>(SESSION_KEY, { windows: {} });
}

function writeSessions(data: SessionFile): void {
  writeJson(SESSION_KEY, data);
}

let windowCounter = 1;

export function mockCreateKestrelWindow(location?: TabLocation | null): string {
  const label = `win-mock-${windowCounter++}`;
  const loc: TabLocation = location ?? { provider: "home", path: "", display: "Home" };
  const title =
    loc.provider === "home"
      ? "Home"
      : loc.provider === "recents"
        ? "Recents"
        : fs().baseName(loc.path);
  const session: WindowSession = {
    tabs: [
      {
        location: loc,
        title,
        history: [{ location: loc, selection: [], anchorId: null }],
        historyIndex: 0,
        activeView: null,
      },
    ],
    activeTabIndex: 0,
  };
  const data = readSessions();
  data.windows[label] = session;
  writeSessions(data);
  return label;
}

export function mockSaveWindowSession(label: string, session: WindowSession): null {
  const data = readSessions();
  data.windows[label] = session;
  writeSessions(data);
  return null;
}

export function mockMergeAllWindows(keepLabel: string): WindowSession {
  const data = readSessions();
  const keep = data.windows[keepLabel] ?? { tabs: [], activeTabIndex: 0 };
  const merged: WindowSession = {
    tabs: [...keep.tabs],
    activeTabIndex: keep.activeTabIndex,
  };
  for (const [label, session] of Object.entries(data.windows)) {
    if (label !== keepLabel) merged.tabs.push(...session.tabs);
  }
  const nextWindows: Record<string, WindowSession> = { [keepLabel]: merged };
  writeSessions({ windows: nextWindows });
  return merged;
}

export function mockGetSession(label: string): WindowSession | null {
  return readSessions().windows[label] ?? null;
}

export function mockGetRoots(): RootInfo[] {
  return fs().roots;
}

export function mockBootstrap(windowLabel: string): BrowserBootstrap {
  const f = fs();
  return {
    platform: f.windows ? "windows" : "linux",
    home: f.home,
    standardLocations: f.standard,
    roots: f.roots,
    favorites: mockGetFavorites(),
    recents: mockGetRecents(),
    session: mockGetSession(windowLabel),
  };
}

// ---- Phase 3: view memory, icons, thumbnails and folder sizes --------------

function viewMemoryMap(): Record<string, FolderViewPrefs> {
  return readJson<Record<string, FolderViewPrefs>>(VIEW_MEMORY_KEY, {});
}

function viewMemoryKey(provider: string, path: string): string {
  const normalized = provider === "local" ? fs().normalize(path) : path;
  return `${provider}:${fs().windows ? normalized.toLowerCase() : normalized}`;
}

export function mockGetViewMemory(provider: string, path: string): FolderViewPrefs | null {
  return viewMemoryMap()[viewMemoryKey(provider, path)] ?? null;
}

export function mockSaveViewMemory(provider: string, path: string, prefs: FolderViewPrefs): null {
  const map = viewMemoryMap();
  map[viewMemoryKey(provider, path)] = prefs;
  writeJson(VIEW_MEMORY_KEY, map);
  return null;
}

export function mockRemoveViewMemory(provider: string, path: string): null {
  const map = viewMemoryMap();
  delete map[viewMemoryKey(provider, path)];
  writeJson(VIEW_MEMORY_KEY, map);
  return null;
}

export function mockResetAllViewMemory(): null {
  writeJson(VIEW_MEMORY_KEY, {});
  return null;
}

export function mockRenameViewMemory(provider: string, oldPath: string, newPath: string): boolean {
  const map = viewMemoryMap();
  const oldKey = viewMemoryKey(provider, oldPath);
  if (!(oldKey in map)) return false;
  const prefs = map[oldKey];
  delete map[oldKey];
  if (prefs) map[viewMemoryKey(provider, newPath)] = prefs;
  writeJson(VIEW_MEMORY_KEY, map);
  return true;
}

export function mockPruneViewMemory(): number {
  const map = viewMemoryMap();
  let removed = 0;
  for (const key of Object.keys(map)) {
    if (!key.startsWith("local:")) continue;
    const path = key.slice("local:".length);
    const node = fs().get(path);
    if (node?.kind !== "folder") {
      delete map[key];
      removed += 1;
    }
  }
  writeJson(VIEW_MEMORY_KEY, map);
  return removed;
}

export function mockGetNativeIcons(_paths: string[], _size: number): Record<string, string> {
  // Browser mock falls back to the built-in SVG icons; the real Tauri runtime
  // extracts native shell/theme icons through Rust.
  return {};
}

function mockThumbnailFor(node: { name: string; kind: string }): string {
  const isFolder = node.kind === "folder";
  const fill = isFolder ? "#3b82f6" : "#8b5cf6";
  const label = node.name.replace(/[<>&"]/g, "").slice(0, 10);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="10" fill="${fill}" opacity="0.85"/><text x="48" y="54" font-family="sans-serif" font-size="11" fill="white" text-anchor="middle">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function mockGetThumbnails(
  requests: { requestId: string; path: string; size: number }[],
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const request of requests) {
    if (!request.path) continue;
    const node = fs().get(request.path);
    if (node) {
      result[request.requestId] = mockThumbnailFor(node);
      continue;
    }
    // Synthetic 10k-image benchmark folder entries are not stored as nodes.
    if (/(^|[\\/])benchmark-10k-images[\\/]/.test(request.path)) {
      const name = request.path.split(/[\\/]/).pop() ?? "image.png";
      result[request.requestId] = mockThumbnailFor({ name, kind: "file" });
    }
  }
  return result;
}

export function mockCalculateFolderSizes(paths: string[]): Record<string, number | null> {
  const f = fs();
  const result: Record<string, number | null> = {};
  for (const path of paths) {
    const node = f.get(path);
    if (node?.kind !== "folder") {
      result[path] = null;
      continue;
    }
    const prefix = node.key.endsWith(f.sep) ? node.key : `${node.key}${f.sep}`;
    let total = 0;
    for (const [key, child] of f.nodes.entries()) {
      if (key !== node.key && (key.startsWith(prefix) || key === prefix)) {
        if (child.kind === "file") total += child.size ?? 0;
      }
    }
    result[path] = total;
  }
  return result;
}

// ---- Phase 5: mock filesystem operations (copy/move/trash/restore) ---------

interface SubtreeSnapshot {
  relPath: string;
  kind: "file" | "folder";
  size?: number;
  modifiedMs?: number;
  createdMs?: number;
  hidden: boolean;
  extension?: string;
  kindLabel?: string;
  tags?: string[];
  dimensions?: string;
  durationMs?: number;
  title?: string;
  author?: string;
  artist?: string;
  album?: string;
  comments?: string;
  content?: string;
  folderColor?: string;
  folderLabel?: string;
}

interface MockTrashRecord {
  id: string;
  name: string;
  kind: "file" | "folder";
  originalPath: string;
  deletedMs: number;
  size: number;
  snapshot: SubtreeSnapshot[];
}

const mockTrash: MockTrashRecord[] = [];
let mockTrashCounter = 1;

export interface MockPathInfo {
  path: string;
  name: string;
  kind: "file" | "folder";
  size: number;
  modifiedMs?: number;
}

function joinPath(base: string, name: string): string {
  return fs().join(base, name);
}

function snapshotNodes(rootPath: string): SubtreeSnapshot[] {
  const f = fs();
  const root = f.get(rootPath);
  if (!root) return [];
  const rootKey = root.key;
  const prefix = root.key.endsWith(f.sep) ? root.key : `${root.key}${f.sep}`;
  const snapshots: SubtreeSnapshot[] = [];
  for (const node of f.nodes.values()) {
    if (node.key !== rootKey && !node.key.startsWith(prefix)) continue;
    const relPath =
      node.key === rootKey ? "" : node.path.slice(root.path.length).replace(/^[\\/]+/, "");
    snapshots.push({
      relPath,
      kind: node.kind,
      size: node.size,
      modifiedMs: node.modifiedMs,
      createdMs: node.createdMs,
      hidden: node.hidden,
      extension: node.extension,
      kindLabel: node.kindLabel,
      tags: node.tags ? [...node.tags] : undefined,
      dimensions: node.dimensions,
      durationMs: node.durationMs,
      title: node.title,
      author: node.author,
      artist: node.artist,
      album: node.album,
      comments: node.comments,
      content: node.content,
      folderColor: node.folderColor,
      folderLabel: node.folderLabel,
    });
  }
  snapshots.sort((a, b) => a.relPath.length - b.relPath.length);
  return snapshots;
}

function subtreeSize(rootPath: string): number {
  const f = fs();
  const root = f.get(rootPath);
  if (!root) return 0;
  if (root.kind === "file") return root.size ?? 0;
  const rootKey = root.key;
  const prefix = root.key.endsWith(f.sep) ? root.key : `${root.key}${f.sep}`;
  let total = 0;
  for (const node of f.nodes.values()) {
    if (node.kind !== "file") continue;
    if (node.key === rootKey || node.key.startsWith(prefix)) total += node.size ?? 0;
  }
  return total;
}

function removeSubtree(rootPath: string): boolean {
  const f = fs();
  const root = f.get(rootPath);
  if (!root) return false;
  const rootKey = root.key;
  const prefix = root.key.endsWith(f.sep) ? root.key : `${root.key}${f.sep}`;
  for (const key of [...f.nodes.keys()]) {
    if (key === rootKey || key.startsWith(prefix)) f.nodes.delete(key);
  }
  return true;
}

function writeSnapshotTree(rootDestPath: string, snapshots: SubtreeSnapshot[]): void {
  const f = fs();
  for (const snap of snapshots) {
    let target: string;
    if (!snap.relPath) {
      target = f.normalize(rootDestPath);
      if (snap.kind === "folder") {
        const node = f.ensureFolder(target);
        applySnapshotMeta(node, snap);
      } else {
        const parent = f.parentPath(target);
        if (parent) f.ensureFolder(parent);
        f.addFile(target, snap.size ?? 0, snap.hidden);
        const node = f.get(target);
        if (node) applySnapshotMeta(node, snap);
      }
    } else {
      const normalizedRoot = f.normalize(rootDestPath);
      const rel = snap.relPath.split(/[\\/]/).filter(Boolean);
      target = normalizedRoot;
      for (const part of rel) target = joinPath(target, part);
      if (snap.kind === "folder") {
        const node = f.ensureFolder(target);
        applySnapshotMeta(node, snap);
      } else {
        const parent = f.parentPath(target);
        if (parent) f.ensureFolder(parent);
        f.addFile(target, snap.size ?? 0, snap.hidden);
        const node = f.get(target);
        if (node) applySnapshotMeta(node, snap);
      }
    }
  }
}

function applySnapshotMeta(node: MockNode, snap: SubtreeSnapshot): void {
  node.hidden = snap.hidden;
  if (snap.modifiedMs !== undefined) node.modifiedMs = snap.modifiedMs;
  if (snap.createdMs !== undefined) node.createdMs = snap.createdMs;
  if (snap.extension !== undefined) node.extension = snap.extension;
  if (snap.kindLabel !== undefined) node.kindLabel = snap.kindLabel;
  if (snap.tags !== undefined) node.tags = [...snap.tags];
  if (snap.dimensions !== undefined) node.dimensions = snap.dimensions;
  if (snap.durationMs !== undefined) node.durationMs = snap.durationMs;
  if (snap.title !== undefined) node.title = snap.title;
  if (snap.author !== undefined) node.author = snap.author;
  if (snap.artist !== undefined) node.artist = snap.artist;
  if (snap.album !== undefined) node.album = snap.album;
  if (snap.comments !== undefined) node.comments = snap.comments;
  if (snap.content !== undefined) node.content = snap.content;
  if (snap.folderColor !== undefined) node.folderColor = snap.folderColor;
  if (snap.folderLabel !== undefined) node.folderLabel = snap.folderLabel;
}

/** Test/content helper: updates the in-memory node tags for a path. */
export function mockSetNodeTags(path: string, tags: string[] | undefined): void {
  const node = fs().get(path);
  if (!node) return;
  if (tags && tags.length > 0) node.tags = [...tags];
  else delete node.tags;
  notifyMockIndexUpdated();
}

export function mockSetNodeComments(path: string, comments: string | undefined): void {
  const node = fs().get(path);
  if (!node) return;
  if (comments && comments.trim().length > 0) node.comments = comments;
  else delete node.comments;
  notifyMockIndexUpdated();
}

export function mockSetNodeFolderCustomization(
  path: string,
  color: string | undefined,
  label: string | undefined,
): void {
  const node = fs().get(path);
  if (node?.kind !== "folder") return;
  if (color) node.folderColor = color;
  else delete node.folderColor;
  if (label) node.folderLabel = label;
  else delete node.folderLabel;
}

/** Creates a folder or file in the mock filesystem. */
export function mockCreatePath(path: string, kind: "folder" | "file"): string {
  const f = fs();
  const normalized = f.normalize(path);
  if (f.get(normalized)) {
    throw {
      code: "ALREADY_EXISTS",
      message: "An item with that name already exists.",
      retryable: false,
    };
  }
  const parent = f.parentPath(normalized);
  if (!parent || !f.get(parent)) {
    throw {
      code: "NOT_FOUND",
      message: "The destination folder could not be found.",
      retryable: false,
    };
  }
  if (kind === "folder") {
    f.ensureFolder(normalized);
  } else {
    f.addFile(normalized, 0);
    const node = f.get(normalized);
    if (node) {
      node.tags = undefined;
      node.comments = undefined;
    }
  }
  notifyMockIndexUpdated();
  return normalized;
}

/** Picks Finder-style `name - Copy.ext` / `name - Copy (2).ext` in mock FS. */
export function mockDuplicatePath(source: string): string {
  const f = fs();
  const info = mockPathInfo(source);
  if (!info) throw notFound(f.normalize(source));
  const base = f.baseName(info.path);
  let stem = base;
  let ext = "";
  if (info.kind === "file") {
    const dot = base.lastIndexOf(".");
    if (dot > 0) {
      stem = base.slice(0, dot);
      ext = base.slice(dot);
    }
  }
  const parent = f.parentPath(info.path);
  if (!parent) throw notFound(info.path);
  let counter = 1;
  for (;;) {
    const suffix = counter === 1 ? " - Copy" : ` - Copy (${counter})`;
    const candidate = joinPath(parent, `${stem}${suffix}${ext}`);
    if (!f.get(candidate)) return candidate;
    counter += 1;
  }
}

/** Metadata lookup used by the mock metadata service. */
export function mockNodeMetadata(path: string): {
  mime?: string;
  kindLabel?: string;
  dimensions?: string;
  durationMs?: number;
  title?: string;
  author?: string;
  artist?: string;
  album?: string;
  width?: number;
  height?: number;
  details: { label: string; value: string }[];
} | null {
  const node = fs().get(path);
  if (node?.kind !== "file") return null;
  const ext = node.extension ?? "";
  const mime = mockMimeForExtension(ext);
  const details: { label: string; value: string }[] = [];
  if (node.kindLabel) details.push({ label: "Kind", value: node.kindLabel });
  if (mime) details.push({ label: "MIME type", value: mime });
  if (node.dimensions) details.push({ label: "Dimensions", value: node.dimensions });
  if (node.title) details.push({ label: "Title", value: node.title });
  if (node.author) details.push({ label: "Author", value: node.author });
  if (node.artist) details.push({ label: "Artist", value: node.artist });
  if (node.album) details.push({ label: "Album", value: node.album });
  const match = node.dimensions ? /^(\d+)\s*[×x]\s*(\d+)$/.exec(node.dimensions) : null;
  return {
    mime: mime ?? undefined,
    kindLabel: node.kindLabel,
    dimensions: node.dimensions,
    durationMs: node.durationMs,
    title: node.title,
    author: node.author,
    artist: node.artist,
    album: node.album,
    width: match ? Number(match[1]) : undefined,
    height: match ? Number(match[2]) : undefined,
    details,
  };
}

function mockMimeForExtension(ext: string): string | null {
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
    case "pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case "zip":
      return "application/zip";
    default:
      return null;
  }
}

export function mockPathInfo(path: string): MockPathInfo | null {
  const f = fs();
  const node = f.get(path);
  if (!node) return null;
  return {
    path: node.path,
    name: node.name,
    kind: node.kind,
    size: node.kind === "folder" ? subtreeSize(node.path) : (node.size ?? 0),
    modifiedMs: node.modifiedMs,
  };
}

export function mockPathExists(path: string): boolean {
  return Boolean(fs().get(path));
}

export function mockPathSize(path: string): number {
  return subtreeSize(path);
}

export function mockPathChildren(path: string): MockPathInfo[] {
  const f = fs();
  const node = f.get(path);
  if (node?.kind !== "folder") return [];
  return f.childrenOf(node.path).map((child) => ({
    path: child.path,
    name: child.name,
    kind: child.kind,
    size: child.kind === "folder" ? subtreeSize(child.path) : (child.size ?? 0),
    modifiedMs: child.modifiedMs,
  }));
}

export function mockKeepBothPath(destination: string, isFolder: boolean): string {
  const f = fs();
  const parent = f.parentPath(destination) ?? "";
  const baseName = f.baseName(destination);
  let stem = baseName;
  let ext = "";
  if (!isFolder) {
    const dot = baseName.lastIndexOf(".");
    if (dot > 0) {
      stem = baseName.slice(0, dot);
      ext = baseName.slice(dot);
    }
  }
  let counter = 1;
  for (;;) {
    const candidate = joinPath(parent, `${stem} (${counter})${ext}`);
    if (!f.get(candidate)) return candidate;
    counter += 1;
  }
}

/** Copies a path to an exact destination path. Returns the created path. */
export function mockCopyPath(source: string, destination: string, overwrite: boolean): string {
  const f = fs();
  const sourceNode = f.get(source);
  if (!sourceNode) throw notFound(f.normalize(source));
  const normalizedDest = f.normalize(destination);
  const sourceKey = sourceNode.key;
  const destKey = f.key(normalizedDest);
  if (sourceKey === destKey) return normalizedDest;
  if (normalizedDest === sourceNode.path) return normalizedDest;
  const existing = f.get(normalizedDest);
  if (existing && !overwrite) {
    throw { code: "ALREADY_EXISTS", message: "The destination already exists.", retryable: false };
  }
  if (existing) removeSubtree(normalizedDest);
  const parent = f.parentPath(normalizedDest);
  if (!parent || !f.get(parent)) {
    throw {
      code: "NOT_FOUND",
      message: "The destination folder could not be found.",
      retryable: false,
    };
  }
  const snapshots = snapshotNodes(sourceNode.path);
  const rootSnap = snapshots[0];
  if (!rootSnap) throw notFound(sourceNode.path);
  rootSnap.relPath = "";
  writeSnapshotTree(normalizedDest, snapshots);
  return normalizedDest;
}

/** Moves a path to an exact destination path. Returns the new path. */
export function mockMovePath(source: string, destination: string, overwrite: boolean): string {
  const f = fs();
  const sourceNode = f.get(source);
  if (!sourceNode) throw notFound(f.normalize(source));
  const normalizedDest = f.normalize(destination);
  if (sourceNode.key === f.key(normalizedDest)) {
    if (sourceNode.path === normalizedDest) return normalizedDest;
    // Case-only rename on a case-insensitive mock FS: rewrite the node path.
    const snapshots = snapshotNodes(sourceNode.path);
    const rootSnap = snapshots[0];
    if (!rootSnap) throw notFound(sourceNode.path);
    removeSubtree(sourceNode.path);
    rootSnap.relPath = "";
    if (rootSnap.kind === "file") {
      const dot = normalizedDest.lastIndexOf(".");
      rootSnap.extension = dot > 0 ? normalizedDest.slice(dot + 1).toLowerCase() : undefined;
    }
    writeSnapshotTree(normalizedDest, snapshots);
    return normalizedDest;
  }
  const existing = f.get(normalizedDest);
  if (existing && !overwrite) {
    throw { code: "ALREADY_EXISTS", message: "The destination already exists.", retryable: false };
  }
  const parent = f.parentPath(normalizedDest);
  if (!parent || !f.get(parent)) {
    throw {
      code: "NOT_FOUND",
      message: "The destination folder could not be found.",
      retryable: false,
    };
  }
  const snapshots = snapshotNodes(sourceNode.path);
  const rootSnap = snapshots[0];
  if (!rootSnap) throw notFound(sourceNode.path);
  if (existing) removeSubtree(normalizedDest);
  removeSubtree(sourceNode.path);
  rootSnap.relPath = "";
  writeSnapshotTree(normalizedDest, snapshots);
  notifyMockIndexUpdated();
  return normalizedDest;
}

export function mockDeletePath(path: string): void {
  const f = fs();
  const node = f.get(path);
  if (!node) throw notFound(f.normalize(path));
  removeSubtree(node.path);
  notifyMockIndexUpdated();
}

export function mockTrashPath(path: string): {
  id: string;
  name: string;
  kind: "file" | "folder";
  originalPath: string;
  deletedMs: number;
  size: number;
} {
  const f = fs();
  const node = f.get(path);
  if (!node) throw notFound(f.normalize(path));
  const snapshots = snapshotNodes(node.path);
  const size = subtreeSize(node.path);
  removeSubtree(node.path);
  const record: MockTrashRecord = {
    id: `mock-trash-${mockTrashCounter++}`,
    name: node.name,
    kind: node.kind,
    originalPath: node.path,
    deletedMs: Date.now(),
    size,
    snapshot: snapshots,
  };
  mockTrash.unshift(record);
  notifyMockIndexUpdated();
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    originalPath: record.originalPath,
    deletedMs: record.deletedMs,
    size: record.size,
  };
}

export function mockTrashEntries(): {
  id: string;
  name: string;
  kind: "file" | "folder";
  originalPath: string;
  deletedMs: number;
  size: number;
}[] {
  return mockTrash.map((entry) => ({
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    originalPath: entry.originalPath,
    deletedMs: entry.deletedMs,
    size: entry.size,
  }));
}

export function mockTrashEntry(id: string): MockTrashRecord | null {
  return mockTrash.find((entry) => entry.id === id) ?? null;
}

export function mockRestoreTrashPath(id: string, destination: string): string {
  const f = fs();
  const index = mockTrash.findIndex((entry) => entry.id === id);
  if (index < 0) {
    throw { code: "NOT_FOUND", message: "The Trash item no longer exists.", retryable: false };
  }
  const entry = mockTrash[index];
  if (!entry) {
    throw { code: "NOT_FOUND", message: "The Trash item no longer exists.", retryable: false };
  }
  const normalizedDest = f.normalize(destination);
  const parent = f.parentPath(normalizedDest);
  if (!parent || !f.get(parent)) {
    throw { code: "NOT_FOUND", message: "The original folder no longer exists.", retryable: false };
  }
  if (f.get(normalizedDest)) {
    throw {
      code: "ALREADY_EXISTS",
      message: "The original location already exists.",
      retryable: false,
    };
  }
  writeSnapshotTree(normalizedDest, entry.snapshot);
  mockTrash.splice(index, 1);
  notifyMockIndexUpdated();
  return normalizedDest;
}

export function mockDeleteTrashEntry(id: string): void {
  const index = mockTrash.findIndex((entry) => entry.id === id);
  if (index >= 0) mockTrash.splice(index, 1);
}

export function resetMockBrowserState(): void {
  fsInstance = null;
  windowCounter = 1;
  mockTrash.length = 0;
  mockTrashCounter = 1;
  entryCancelFlags.clear();
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(FAVORITES_KEY);
      localStorage.removeItem(RECENTS_KEY);
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(VIEW_MEMORY_KEY);
    }
  } catch {
    // ignore
  }
}
