// biome-ignore-all lint/a11y/useSemanticElements: custom styled checkbox button follows the WAI-ARIA checkbox pattern
// Shared entry visual: native icon or thumbnail with overlay badges, checkbox
// overlay and generic SVG fallback (Phase 3 items 3.02/3.04/3.14).

import { useEffect, useState } from "react";
import {
  AlertCircleIcon,
  ArchiveIcon,
  AudioIcon,
  CheckIcon,
  CloudIcon,
  CodeIcon,
  DocumentIcon,
  ExecutableIcon,
  FileIcon,
  FolderIcon,
  HardDriveIcon,
  ImageIcon,
  LinkIcon,
  NetworkIcon,
  PdfIcon,
  PresentationIcon,
  ScissorsIcon,
  ShareIcon,
  SpreadsheetIcon,
  VideoIcon,
} from "@/components/icons";
import { Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { type EntryIconCategory, entryIconCategory } from "@/lib/entryIcons";
import type { Entry } from "@/lib/ipc/types";
import { isPreviewableEntry, thumbnailRequestSize } from "@/lib/viewFormat";
import { useCutPaths } from "@/stores/clipboard";
import { useNetworkStore } from "@/stores/network";
import {
  iconRequestSize,
  useEntryOverlays,
  useNativeIconUrl,
  useThumbnailResolved,
  useThumbnailUrl,
} from "@/stores/resources";
import { useSettingsStore } from "@/stores/settings";

function useDpr(): number {
  const [dpr, setDpr] = useState(() =>
    typeof window !== "undefined" ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => setDpr(Math.min(2, Math.max(1, window.devicePixelRatio || 1)));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return dpr;
}

export function EntryCheckbox({
  entry,
  selected,
  onToggle,
  size = 14,
}: {
  entry: Entry;
  selected: boolean;
  onToggle: (entry: Entry) => void;
  size?: number;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label={t("browser.selectItem", { name: entry.name })}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        onToggle(entry);
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      data-checkbox-overlay="true"
      className={`flex shrink-0 items-center justify-center rounded-[3px] border ${
        selected
          ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-on)]"
          : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-transparent hover:border-[var(--accent)]"
      }`}
      style={{ width: size, height: size }}
    >
      <CheckIcon size={Math.max(8, size - 3)} strokeWidth={2.4} />
    </button>
  );
}

function EntryBadges({ entry, cut }: { entry: Entry; cut: boolean }) {
  const isShortcut =
    entry.kind === "symlink" ||
    entry.kind === "alias" ||
    entry.isSymlink ||
    entry.extension === "lnk" ||
    entry.extension === "desktop" ||
    entry.extension === "url";
  const isBrokenLink =
    entry.link?.broken === true ||
    entry.link?.loopDetected === true ||
    entry.kind === "alias" ||
    entry.kind === "symlink";
  const broken = Boolean(entry.link && (entry.link.broken || entry.link.loopDetected));
  const shortcutLabel =
    entry.link?.kind === "desktop"
      ? t("browser.badges.link")
      : entry.link?.kind === "symlink" || entry.kind === "symlink"
        ? t("browser.badges.symbolicLink")
        : t("browser.badges.shortcut");
  const isCloud = entry.kind === "cloud-placeholder";
  const cloudStatus = useNetworkStore((state) => state.cloudStatus[entry.id]);
  const cloudOnline = cloudStatus?.onlineOnly === true;
  const cloudAlways = cloudStatus?.alwaysKeep === true;
  const shellOverlays = useEntryOverlays(entry.id);
  const extraOverlays = shellOverlays.filter((overlay) => {
    if (overlay.kind === "shortcut" && (isShortcut || isBrokenLink)) return false;
    if ((overlay.kind === "cloud" || overlay.kind === "sync") && (isCloud || cloudOnline)) {
      return false;
    }
    if (overlay.kind === "readonly" && entry.readOnly) return false;
    return true;
  });
  if (
    !isShortcut &&
    !isCloud &&
    !cloudOnline &&
    !cloudAlways &&
    !entry.readOnly &&
    !cut &&
    extraOverlays.length === 0
  ) {
    return null;
  }
  return (
    <span className="pointer-events-none absolute -bottom-1 -left-1 flex items-center gap-0.5">
      {cut ? (
        <span
          data-testid="entry-cut-badge"
          role="img"
          aria-label={t("browser.badges.cut")}
          title={t("browser.badges.cut")}
          className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] shadow-[var(--shadow-sm)]"
        >
          <ScissorsIcon size={10} />
        </span>
      ) : null}
      {isShortcut ? (
        <span
          data-testid={broken ? "entry-badge-link-broken" : "entry-badge-shortcut"}
          role="img"
          aria-label={broken ? t("browser.badges.brokenLink") : shortcutLabel}
          title={
            broken
              ? (entry.link?.detail ?? t("browser.badges.brokenLink"))
              : (entry.link?.targetDisplay ?? shortcutLabel)
          }
          className={`flex h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[length:9px] font-bold shadow-[var(--shadow-sm)] ${
            broken ? "text-[var(--danger)]" : "text-[var(--accent)]"
          }`}
        >
          {broken ? "!" : "↗"}
        </span>
      ) : null}
      {isCloud ? (
        <span
          data-testid="entry-badge-cloud"
          role="img"
          aria-label={t("browser.badges.cloud")}
          title={t("browser.badges.cloud")}
          className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--accent)] shadow-[var(--shadow-sm)]"
        >
          <CloudIcon size={10} />
        </span>
      ) : null}
      {cloudOnline ? (
        <span
          data-testid="entry-badge-online-only"
          role="img"
          aria-label={t("cloud.status.onlineOnly")}
          title={cloudStatus?.detail ?? t("cloud.status.onlineOnly")}
          className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-on)] shadow-[var(--shadow-sm)]"
        >
          <CloudIcon size={10} />
        </span>
      ) : null}
      {cloudAlways ? (
        <span
          data-testid="entry-badge-cloud-keep"
          role="img"
          aria-label={t("cloud.status.alwaysAvailable")}
          title={cloudStatus?.detail ?? t("cloud.status.alwaysAvailable")}
          className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--success)] text-white shadow-[var(--shadow-sm)]"
        >
          <CloudIcon size={10} />
        </span>
      ) : null}
      {entry.readOnly ? (
        <span
          data-testid="entry-badge-readonly"
          role="img"
          aria-label={t("browser.badges.readOnly")}
          title={t("browser.badges.readOnly")}
          className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[length:8px] font-semibold text-[var(--warning)] shadow-[var(--shadow-sm)]"
        >
          RO
        </span>
      ) : null}
      {extraOverlays.slice(0, 3).map((overlay) => (
        <span
          key={`${overlay.kind}-${overlay.label}`}
          data-testid={`entry-badge-overlay-${overlay.kind}`}
          role="img"
          aria-label={overlay.label}
          title={overlay.label}
          className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] shadow-[var(--shadow-sm)]"
        >
          {overlay.kind === "shared" ? (
            <ShareIcon size={9} />
          ) : overlay.kind === "sync" || overlay.kind === "cloud" || overlay.kind === "offline" ? (
            <CloudIcon size={9} />
          ) : (
            <AlertCircleIcon size={9} />
          )}
        </span>
      ))}
    </span>
  );
}

const CATEGORY_ICONS: Record<EntryIconCategory, typeof FileIcon> = {
  folder: FolderIcon,
  file: FileIcon,
  executable: ExecutableIcon,
  archive: ArchiveIcon,
  image: ImageIcon,
  video: VideoIcon,
  audio: AudioIcon,
  pdf: PdfIcon,
  document: DocumentIcon,
  spreadsheet: SpreadsheetIcon,
  presentation: PresentationIcon,
  code: CodeIcon,
  shortcut: LinkIcon,
  drive: HardDriveIcon,
  network: NetworkIcon,
};

const CATEGORY_COLORS: Record<EntryIconCategory, string> = {
  folder: "var(--accent)",
  file: "var(--icon-file)",
  executable: "var(--icon-executable)",
  archive: "var(--icon-archive)",
  image: "var(--icon-image)",
  video: "var(--icon-video)",
  audio: "var(--icon-audio)",
  pdf: "var(--icon-pdf)",
  document: "var(--icon-document)",
  spreadsheet: "var(--icon-spreadsheet)",
  presentation: "var(--icon-presentation)",
  code: "var(--icon-code)",
  shortcut: "var(--icon-shortcut)",
  drive: "var(--icon-drive)",
  network: "var(--icon-network)",
};

function EntryCategoryIcon({
  entry,
  size,
  testId,
}: {
  entry: Entry;
  size: number;
  testId?: string;
}) {
  const category = entryIconCategory(entry);
  const Glyph = CATEGORY_ICONS[category];
  const color =
    category === "folder" && entry.folderColor ? entry.folderColor : CATEGORY_COLORS[category];
  return (
    <Glyph
      size={size}
      className="shrink-0"
      style={{ color }}
      data-testid={testId}
      data-icon-category={category}
    />
  );
}

function FallbackGlyph({ entry, size }: { entry: Entry; size: number }) {
  return (
    <EntryCategoryIcon
      entry={entry}
      size={Math.max(14, Math.min(size, 64))}
      testId="entry-fallback-icon"
    />
  );
}

export interface EntryVisualProps {
  entry: Entry;
  /** Display size in CSS pixels. */
  sizePx: number;
  /** Per-folder "show icon preview" preference. */
  previewEnabled?: boolean;
  /** Force native/SVG icon (e.g. list/content compact rows). */
  forceIcon?: boolean;
  showOverlayBadge?: boolean;
  className?: string;
}

/**
 * Renders the native icon, thumbnail or SVG fallback for an entry. Thumbnails
 * show a subtle shimmer while loading and fall back silently on failures.
 */
export function EntryVisual({
  entry,
  sizePx,
  previewEnabled = true,
  forceIcon = false,
  showOverlayBadge,
  className = "",
}: EntryVisualProps) {
  const settings = useSettingsStore((state) => state.settings);
  const thumbnailsAllowed =
    !forceIcon &&
    previewEnabled &&
    (settings?.views.showIconPreviews ?? true) &&
    !(settings?.views.alwaysShowIcons ?? false) &&
    isPreviewableEntry(entry);
  const overlaySetting = showOverlayBadge ?? settings?.views.showThumbnailOverlay ?? true;
  const cut = useCutPaths().has(entry.id);
  const dpr = useDpr();
  const thumbSize = thumbnailRequestSize(sizePx, dpr);
  const thumbUrl = useThumbnailUrl(thumbnailsAllowed ? entry : null, thumbSize, thumbnailsAllowed);
  const thumbResolved = useThumbnailResolved(
    thumbnailsAllowed ? entry : null,
    thumbSize,
    thumbnailsAllowed,
  );
  const iconSize = iconRequestSize(sizePx, dpr);
  const iconUrl = useNativeIconUrl(entry.id, iconSize, !thumbUrl);
  const hydrating = useNetworkStore((state) => state.hydratingPaths.includes(entry.id));
  const boxSize = { width: sizePx, height: sizePx };

  let content: React.ReactNode;
  if (thumbUrl) {
    content = (
      <span
        className="relative flex shrink-0 items-center justify-center"
        style={boxSize}
        data-testid="entry-thumbnail-wrap"
      >
        <img
          src={thumbUrl}
          alt=""
          draggable={false}
          data-testid="entry-thumbnail"
          className="h-full w-full rounded-[var(--radius-sm)] object-contain"
        />
        {overlaySetting ? (
          <span
            data-testid="entry-thumbnail-overlay"
            className="absolute bottom-0 right-0 flex h-4 w-4 items-center justify-center rounded-[3px] bg-[var(--bg-elevated)] text-[var(--text-secondary)] shadow-[var(--shadow-sm)]"
          >
            <EntryCategoryIcon entry={entry} size={10} />
          </span>
        ) : null}
      </span>
    );
  } else if (thumbnailsAllowed && !thumbResolved) {
    content = (
      <span
        className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] bg-[var(--bg-subtle)]"
        style={boxSize}
        data-testid="entry-thumb-placeholder"
      >
        <span className="skeleton-shimmer absolute inset-0" aria-hidden="true" />
        <FallbackGlyph entry={entry} size={Math.min(sizePx, 32)} />
      </span>
    );
  } else if (iconUrl) {
    content = (
      <img
        src={iconUrl}
        alt=""
        draggable={false}
        data-testid="entry-native-icon"
        className="shrink-0 object-contain"
        style={boxSize}
      />
    );
  } else {
    content = (
      <span className="flex shrink-0 items-center justify-center" style={boxSize}>
        <FallbackGlyph entry={entry} size={sizePx} />
      </span>
    );
  }

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
      style={boxSize}
    >
      {content}
      {hydrating ? (
        <span
          data-testid="entry-cloud-hydrating"
          role="status"
          aria-label={t("cloud.hydrating", { name: entry.name })}
          title={t("cloud.hydrating", { name: entry.name })}
          className="absolute inset-0 flex items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-elevated)]/80"
        >
          <Spinner
            size={Math.max(12, Math.min(sizePx * 0.45, 20))}
            label={t("cloud.hydratingShort")}
          />
        </span>
      ) : null}
      <EntryBadges entry={entry} cut={cut} />
    </span>
  );
}
