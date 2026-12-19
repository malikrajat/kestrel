// Helpers for search / Smart Folder / Gallery virtual tab locations.

import { t } from "@/i18n";
import type {
  Entry,
  GallerySource,
  ScopeRoot,
  SearchResultItem,
  TabLocation,
} from "@/lib/ipc/types";

export type SearchScopeKind =
  "current" | "current-and-subfolders" | "home" | "all-indexed" | "custom";

export interface SearchTabSpec {
  q: string;
  scopeKind: SearchScopeKind;
  roots: ScopeRoot[];
  allIndexed: boolean;
  matchMode: "all" | "any";
  customPath?: string;
}

export interface GalleryTabSpec {
  sources?: string[];
  recentOnly?: boolean;
}

export function searchLocation(spec: SearchTabSpec): TabLocation {
  return {
    provider: "search",
    path: JSON.stringify(spec),
    display: spec.q.trim() ? spec.q.trim() : t("search.title"),
  };
}

export function parseSearchSpec(location: TabLocation | null | undefined): SearchTabSpec | null {
  if (location?.provider !== "search") return null;
  try {
    const parsed = JSON.parse(location.path) as Partial<SearchTabSpec>;
    return {
      q: typeof parsed.q === "string" ? parsed.q : "",
      scopeKind: (parsed.scopeKind ?? "current-and-subfolders") as SearchScopeKind,
      roots: Array.isArray(parsed.roots)
        ? parsed.roots.filter(
            (root): root is ScopeRoot =>
              Boolean(root) && typeof root.path === "string" && typeof root.recursive === "boolean",
          )
        : [],
      allIndexed: parsed.allIndexed === true,
      matchMode: parsed.matchMode === "any" ? "any" : "all",
      customPath: typeof parsed.customPath === "string" ? parsed.customPath : undefined,
    };
  } catch {
    return null;
  }
}

export function smartFolderLocation(id: string, name: string): TabLocation {
  return { provider: "smart-folder", path: id, display: name || t("sidebar.smartFolders") };
}

export function galleryLocation(spec: GalleryTabSpec = {}): TabLocation {
  const hasSpec = Boolean(spec.sources?.length) || spec.recentOnly === true;
  return {
    provider: "gallery",
    path: hasSpec ? JSON.stringify(spec) : "",
    display: t("sidebar.gallery"),
  };
}

export function parseGallerySpec(location: TabLocation | null | undefined): GalleryTabSpec {
  if (location?.provider !== "gallery" || !location.path) return {};
  try {
    const parsed = JSON.parse(location.path) as Partial<GalleryTabSpec>;
    return {
      sources: Array.isArray(parsed.sources) ? parsed.sources : undefined,
      recentOnly: parsed.recentOnly === true,
    };
  } catch {
    return {};
  }
}

export function scopeLabelFor(spec: SearchTabSpec | null, homePath?: string): string {
  if (!spec) return t("search.title");
  switch (spec.scopeKind) {
    case "current":
      return spec.roots[0]?.path
        ? t("search.scope.currentFolderNamed", { name: spec.roots[0].path })
        : t("search.scope.thisFolder");
    case "current-and-subfolders":
      return spec.roots[0]?.path
        ? t("search.scope.subfoldersNamed", { name: spec.roots[0].path })
        : t("search.scope.thisFolderSubfolders");
    case "home":
      return homePath ? t("search.scope.homeNamed", { name: homePath }) : t("search.scope.home");
    case "custom":
      return spec.customPath ?? t("search.scope.custom");
    default:
      return t("search.scope.allIndexed");
  }
}

/** Maps a backend search result to a browser Entry (real local file/folder). */
export function searchItemToEntry(item: SearchResultItem, _location: TabLocation): Entry {
  const kind = item.kind === "folder" ? "folder" : "file";
  return {
    id: item.path,
    location: {
      provider: "local",
      path: item.folder,
      display: item.folder,
    },
    name: item.name,
    kind,
    size: kind === "folder" ? undefined : item.size,
    modifiedMs: item.modifiedMs ?? undefined,
    createdMs: item.createdMs ?? undefined,
    hidden: item.hidden,
    readOnly: false,
    isSystem: item.system,
    isSymlink: false,
    mime: item.mime ?? undefined,
    kindLabel:
      item.kindLabel ??
      (kind === "folder"
        ? t("browser.kindFolder")
        : item.extension
          ? `${item.extension.toUpperCase()} File`
          : item.kind),
    extension: kind === "folder" ? undefined : item.extension || undefined,
    tags: item.tags.length > 0 ? item.tags : undefined,
    comments: item.comment || undefined,
    snippet: item.snippet ?? undefined,
    missing: false,
  };
}

export function gallerySourceLabel(source: GallerySource): string {
  return source.label || source.path;
}
