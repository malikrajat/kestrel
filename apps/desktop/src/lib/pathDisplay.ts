// Path presentation helpers shared by breadcrumbs, path bar and proxy icon.

export interface PathSegment {
  /** Stable key for React lists. */
  key: string;
  label: string;
  /** Full path of this segment. */
  path: string;
  /** Parent folder whose children are the siblings of this segment (null for root). */
  parentPath: string | null;
  isRoot: boolean;
}

/** Splits a local path into clickable breadcrumb segments (Windows & POSIX). */
export function splitPathSegments(path: string, platform: string): PathSegment[] {
  if (!path) return [];
  if (platform === "windows") {
    const normalized = path.replace(/\//g, "\\");
    if (normalized.startsWith("\\\\")) {
      // UNC: \\server\share\dir\...
      const withoutPrefix = normalized.slice(2);
      const parts = withoutPrefix.split("\\").filter(Boolean);
      if (parts.length === 0) return [];
      const server = parts[0] ?? "";
      const share = parts[1] ?? "";
      const rootPath = share ? `\\\\${server}\\${share}` : `\\\\${server}`;
      const segments: PathSegment[] = [
        { key: rootPath, label: rootPath, path: rootPath, parentPath: null, isRoot: true },
      ];
      let current = rootPath;
      for (let i = 2; i < parts.length; i += 1) {
        const part = parts[i];
        if (!part) continue;
        const parentPath = current;
        current = `${current}\\${part}`;
        segments.push({ key: current, label: part, path: current, parentPath, isRoot: false });
      }
      return segments;
    }
    const parts = normalized.split("\\").filter(Boolean);
    if (parts.length === 0) return [];
    const rootPart = parts[0] ?? "";
    const isDrive = /^[A-Za-z]:$/.test(rootPart);
    if (!isDrive) {
      // Relative/odd path: present as a single crumb.
      return [
        { key: normalized, label: normalized, path: normalized, parentPath: null, isRoot: true },
      ];
    }
    const rootPath = `${rootPart}\\`;
    const segments: PathSegment[] = [
      { key: rootPath, label: rootPart, path: rootPath, parentPath: null, isRoot: true },
    ];
    let current = rootPath;
    for (let i = 1; i < parts.length; i += 1) {
      const part = parts[i];
      if (!part) continue;
      const parentPath = current;
      current = current.endsWith("\\") ? `${current}${part}` : `${current}\\${part}`;
      segments.push({ key: current, label: part, path: current, parentPath, isRoot: false });
    }
    return segments;
  }

  // POSIX
  const normalized = path.replace(/\/{2,}/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  const segments: PathSegment[] = [
    { key: "/", label: "/", path: "/", parentPath: null, isRoot: true },
  ];
  let current = "";
  for (const part of parts) {
    const parentPath = current === "" ? "/" : current;
    current = `${current}/${part}`;
    segments.push({ key: current, label: part, path: current, parentPath, isRoot: false });
  }
  return segments;
}

function decodeGvfsValue(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Splits a local path into display segments, showing GVFS FUSE mount folders
 * (smb-share:server=host,share=share) as readable `smb://host/share` roots.
 */
export function splitPathSegmentsDisplay(path: string, platform: string): PathSegment[] {
  if (platform === "windows") return splitPathSegments(path, platform);
  const marker = "/gvfs/";
  const markerIndex = path.indexOf(marker);
  if (markerIndex < 0) return splitPathSegments(path, platform);
  const prefix = path.slice(0, markerIndex + marker.length);
  const rest = path.slice(prefix.length);
  const parts = rest.split("/").filter(Boolean);
  const entry = parts[0];
  if (!entry) return splitPathSegments(path, platform);
  const colon = entry.indexOf(":");
  let rootLabel = entry;
  if (colon > 0) {
    const service = entry.slice(0, colon);
    const params: Record<string, string> = {};
    for (const pair of entry.slice(colon + 1).split(",")) {
      const eq = pair.indexOf("=");
      if (eq > 0) params[pair.slice(0, eq).toLowerCase()] = decodeGvfsValue(pair.slice(eq + 1));
    }
    if (service === "smb-share" && params.server && params.share) {
      rootLabel = `smb://${params.server}/${params.share}`;
    } else if (service === "sftp" && params.host) {
      rootLabel = `sftp://${params.host}`;
    } else if ((service === "dav" || service === "davs") && params.host) {
      rootLabel = `${service}://${params.host}`;
    }
  }
  const rootPath = `${prefix}${entry}`;
  const segments: PathSegment[] = [
    { key: rootPath, label: rootLabel, path: rootPath, parentPath: null, isRoot: true },
  ];
  let current = rootPath;
  for (let index = 1; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) continue;
    const parentPath = current;
    current = `${current}/${part}`;
    segments.push({
      key: current,
      label: decodeGvfsValue(part),
      path: current,
      parentPath,
      isRoot: false,
    });
  }
  return segments;
}

/** Extracts the first dropped path or `file://` URI from `text/uri-list` / plain text. */
export function firstDroppedPath(uriList: string, plainText?: string): string | null {
  const candidates = [uriList, plainText ?? ""]
    .join("\n")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  return candidates[0] ?? null;
}

/** Converts a local path to a `file://` URI for proxy icon drag data. */
export function pathToFileUri(path: string, platform: string): string {
  if (platform === "windows") {
    const normalized = path.replace(/\\/g, "/");
    const withLeading = normalized.startsWith("/") ? normalized : `/${normalized}`;
    return `file://${encodeURI(withLeading).replace(/#/g, "%23").replace(/\?/g, "%3F")}`;
  }
  return `file://${encodeURI(path).replace(/#/g, "%23").replace(/\?/g, "%3F")}`;
}

/** True when `child` is located at or below `parent` (platform-aware). */
export function isPathInside(child: string, parent: string, platform: string): boolean {
  if (platform === "windows") {
    const c = child.replace(/\//g, "\\").toLowerCase();
    const p = parent.replace(/\//g, "\\").toLowerCase();
    if (c === p) return true;
    return c.startsWith(p.endsWith("\\") ? p : `${p}\\`);
  }
  if (child === parent) return true;
  return child.startsWith(parent === "/" ? "/" : `${parent}/`);
}
