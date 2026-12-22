// biome-ignore-all lint/suspicious/noArrayIndexKey: preview tables/code lines are positional and re-rendered per document
// Phase 7 preview renderer: renders every typed PreviewDocument payload with
// safe fallbacks, zoom/pan/rotate for images/SVG, local PDF.js, sanitized
// Markdown/HTML, structured text views, archive/Office/folder summaries.

import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { EntryVisual } from "@/components/browser/EntryVisual";
import {
  AlertTriangleIcon,
  CodeIcon,
  EyeIcon,
  FileIcon,
  FolderIcon,
  ImageIcon,
  PlayIcon,
  RotateLeftIcon,
  RotateRightIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@/components/icons";
import { Button } from "@/components/ui";
import { formatBytes, formatNumber, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { Entry, PreviewContent, PreviewDocument } from "@/lib/ipc/types";
import { renderMarkdown } from "@/lib/preview/markdown";
import {
  sandboxedHtmlDocument,
  sanitizeHtml,
  sanitizeSvg,
  svgDataUrl,
} from "@/lib/preview/sanitize";
import { formatDuration, formatFullDate } from "@/lib/viewFormat";
import { localLocation } from "@/stores/browser";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { PdfPreview } from "./PdfPreview";

export interface PreviewRendererProps {
  doc: PreviewDocument;
  variant?: "overlay" | "pane" | "gallery" | "column";
  compact?: boolean;
  onOpen?: () => void;
  onOpenWith?: () => void;
  onReveal?: () => void;
  imageZoom?: number;
  className?: string;
  /** Additional metadata rows (kind, created, location, tags, …) for fallback cards. */
  extraRows?: { label: string; value: string }[];
}

function TruncatedNotice({ doc }: { doc: PreviewDocument }) {
  if (!doc.truncated) return null;
  return (
    <div
      data-testid="preview-truncated"
      className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--warning-soft,var(--bg-subtle))] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
    >
      {doc.message ?? t("preview.truncated")}
    </div>
  );
}

type PreviewDisplayMode = "rendered" | "raw";

/** Preview / Raw source switch used by Markdown, HTML and SVG previews. */
function PreviewModeToggle({
  mode,
  onChange,
}: {
  mode: PreviewDisplayMode;
  onChange: (mode: PreviewDisplayMode) => void;
}) {
  const tabClass = (active: boolean) =>
    `inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] px-2 text-[length:var(--text-xs)] font-medium transition-colors ${
      active
        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]"
        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    }`;
  return (
    <fieldset
      aria-label={t("preview.viewMode.label")}
      className="m-0 inline-flex min-w-0 shrink-0 items-center gap-0.5 rounded-[var(--radius-md)] border-0 bg-[var(--bg-subtle)] p-0.5"
    >
      <button
        type="button"
        aria-pressed={mode === "rendered"}
        data-testid="preview-mode-rendered"
        onClick={() => onChange("rendered")}
        className={tabClass(mode === "rendered")}
      >
        <EyeIcon size={12} />
        {t("preview.viewMode.rendered")}
      </button>
      <button
        type="button"
        aria-pressed={mode === "raw"}
        data-testid="preview-mode-raw"
        onClick={() => onChange("raw")}
        className={tabClass(mode === "raw")}
      >
        <CodeIcon size={12} />
        {t("preview.viewMode.raw")}
      </button>
    </fieldset>
  );
}

const MAX_SOURCE_LINES = 4000;

/** Scrollbar-free monospace source view showing the actual file text. */
function RawSourceView({
  text,
  language,
  testId,
}: {
  text: string;
  language: string;
  testId: string;
}) {
  const [wrap, setWrap] = useState(true);
  const lines = useMemo(() => text.replace(/\r\n?/g, "\n").split("\n"), [text]);
  const visibleLines = lines.slice(0, MAX_SOURCE_LINES);
  const clipped = lines.length > MAX_SOURCE_LINES;
  const gutter = `${Math.max(3, String(lines.length).length) + 1}ch`;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        <span>{language}</span>
        <span aria-hidden="true">·</span>
        <span>{t("preview.text.lines", { count: lines.length })}</span>
        <span className="ml-auto" />
        <Button
          size="sm"
          variant="ghost"
          data-testid="raw-wrap-toggle"
          aria-pressed={wrap}
          onClick={() => setWrap((value) => !value)}
        >
          {wrap ? t("preview.text.nowrap") : t("preview.text.wrap")}
        </Button>
      </div>
      <div
        data-testid={testId}
        className="preview-scroll text-selectable min-h-0 flex-1 bg-[var(--bg-surface)] py-2 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-primary)]"
      >
        {visibleLines.map((line, index) => (
          <div key={index} className="flex min-w-0 px-1">
            <span
              aria-hidden="true"
              className="select-none pr-3 text-right text-[var(--text-tertiary)]"
              style={{ minWidth: gutter }}
            >
              {index + 1}
            </span>
            <span className={wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"}>
              {line || "\u00a0"}
            </span>
          </div>
        ))}
        {clipped ? (
          <p className="px-4 py-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("preview.text.linesClipped", { shown: MAX_SOURCE_LINES, total: lines.length })}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function FallbackCard({
  doc,
  onOpen,
  onOpenWith,
  onReveal,
  extraRows = [],
}: {
  doc: PreviewDocument;
  onOpen?: () => void;
  onOpenWith?: () => void;
  onReveal?: () => void;
  extraRows?: { label: string; value: string }[];
}) {
  const titleKey =
    doc.status === "tooLarge"
      ? "preview.fallback.tooLargeTitle"
      : doc.status === "corrupt"
        ? "preview.fallback.corruptTitle"
        : doc.status === "encrypted"
          ? "preview.fallback.encryptedTitle"
          : doc.status === "notFound"
            ? "preview.fallback.notFoundTitle"
            : doc.status === "cancelled"
              ? "preview.fallback.cancelledTitle"
              : doc.status === "error"
                ? "preview.fallback.errorTitle"
                : "preview.fallback.unsupportedTitle";
  const hintKey =
    doc.status === "tooLarge"
      ? "preview.fallback.tooLargeHint"
      : doc.status === "corrupt"
        ? "preview.fallback.corruptHint"
        : doc.status === "encrypted"
          ? "preview.fallback.encryptedHint"
          : doc.status === "notFound"
            ? "preview.fallback.notFoundHint"
            : doc.status === "cancelled"
              ? "preview.fallback.cancelledHint"
              : doc.status === "error"
                ? "preview.fallback.errorHint"
                : "preview.fallback.unsupportedHint";
  const details = doc.metadata.details ?? [];
  const metadataRows: { label: string; value: string }[] = [];
  if (details.length > 0) {
    metadataRows.push(...details.slice(0, 8));
  } else {
    if (doc.metadata.kindLabel)
      metadataRows.push({ label: t("preview.fields.kind"), value: doc.metadata.kindLabel });
    if (doc.size !== undefined)
      metadataRows.push({ label: t("preview.fields.size"), value: formatBytes(doc.size) });
    if (doc.modifiedMs !== undefined) {
      metadataRows.push({
        label: t("preview.fields.modified"),
        value: formatFullDate(doc.modifiedMs),
      });
    }
  }
  const seenLabels = new Set(metadataRows.map((row) => row.label.toLowerCase()));
  for (const row of extraRows) {
    const key = row.label.toLowerCase();
    if (!row.value || seenLabels.has(key)) continue;
    seenLabels.add(key);
    metadataRows.push(row);
  }
  const showImageIcon = doc.kind === "image" || doc.kind === "svg";
  const showFolderIcon = doc.kind === "folder";
  return (
    <div
      data-testid="preview-fallback"
      data-preview-status={doc.status}
      className="preview-scroll flex h-full min-h-0 min-w-0 flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
        {showImageIcon ? (
          <ImageIcon size={22} />
        ) : showFolderIcon ? (
          <FolderIcon size={22} />
        ) : doc.status === "corrupt" || doc.status === "error" ? (
          <AlertTriangleIcon size={22} />
        ) : (
          <FileIcon size={22} />
        )}
      </span>
      <div className="max-w-[440px]">
        <p className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
          {doc.name}
        </p>
        <p className="mt-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {t(titleKey)}
        </p>
        <p className="mt-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {doc.message ?? t(hintKey)}
        </p>
        {doc.detail ? (
          <p className="text-selectable mt-1 break-words text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {doc.detail}
          </p>
        ) : null}
      </div>
      {metadataRows.length > 0 ? (
        <dl
          data-testid="preview-metadata-card"
          className="grid max-w-[440px] grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left text-[length:var(--text-xs)]"
        >
          {metadataRows.map((row) => (
            <div key={row.label} className="contents">
              <dt className="text-[var(--text-tertiary)]">{row.label}</dt>
              <dd className="break-words text-[var(--text-secondary)]">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {onOpen || onOpenWith || onReveal ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {onOpen ? (
            <Button size="sm" variant="primary" data-testid="preview-open" onClick={onOpen}>
              {t("preview.actions.open")}
            </Button>
          ) : null}
          {onOpenWith ? (
            <Button
              size="sm"
              variant="secondary"
              data-testid="preview-open-with"
              onClick={onOpenWith}
            >
              {t("preview.actions.openWith")}
            </Button>
          ) : null}
          {onReveal ? (
            <Button size="sm" variant="ghost" data-testid="preview-reveal" onClick={onReveal}>
              {t("preview.actions.showInFolder")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface ImageLikeContent {
  dataUrl: string;
  width?: number;
  height?: number;
  label: string;
}

function ImageCanvas({
  content,
  doc,
  onOpen,
  variant,
  zoomProp,
}: {
  content: ImageLikeContent;
  doc: PreviewDocument;
  onOpen?: () => void;
  variant: "overlay" | "pane" | "gallery" | "column";
  zoomProp?: number;
}) {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [failed, setFailed] = useState(false);
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  // Reset view state when the image source changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: source identity resets the view
  useEffect(() => {
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    setFailed(false);
  }, [content.dataUrl]);

  useEffect(() => {
    if (zoomProp !== undefined) {
      setZoom(Math.max(0.25, Math.min(8, zoomProp)));
    }
  }, [zoomProp]);

  const clampZoom = (value: number) => Math.max(0.25, Math.min(8, Number(value.toFixed(2))));

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (zoom <= 1 || event.button !== 0) return;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setPan({ x: drag.panX + event.clientX - drag.x, y: drag.panY + event.clientY - drag.y });
  };
  const onPointerUp = () => {
    dragRef.current = null;
  };

  if (failed || !content.dataUrl) {
    return (
      <div
        data-testid="preview-image-error"
        className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <ImageIcon size={24} className="text-[var(--text-tertiary)]" />
        <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {t("preview.image.unavailable")}
        </p>
        {onOpen ? (
          <Button size="sm" variant="primary" onClick={onOpen}>
            {t("preview.actions.open")}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div data-testid="preview-image-wrap" className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--bg-subtle)] p-2"
        style={{ touchAction: "none", cursor: zoom > 1 ? "grab" : "default" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={(event) => {
          if (!event.ctrlKey && !event.metaKey) return;
          event.preventDefault();
          setZoom((value) => clampZoom(value * (event.deltaY < 0 ? 1.1 : 0.9)));
        }}
      >
        <img
          data-testid={content.label === "svg" ? "preview-svg" : "preview-image"}
          src={content.dataUrl}
          alt={doc.name}
          draggable={false}
          onError={() => setFailed(true)}
          className="max-h-full max-w-full select-none object-contain"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`,
            transformOrigin: "center center",
          }}
        />
      </div>
      {variant !== "column" && variant !== "gallery" ? (
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
          <button
            type="button"
            aria-label={t("preview.image.zoomOut")}
            title={t("preview.image.zoomOut")}
            data-testid="image-zoom-out"
            onClick={() => setZoom((value) => clampZoom(value / 1.25))}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <ZoomOutIcon size={14} />
          </button>
          <span
            data-testid="image-zoom"
            className="w-12 text-center text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            aria-label={t("preview.image.zoomIn")}
            title={t("preview.image.zoomIn")}
            data-testid="image-zoom-in"
            onClick={() => setZoom((value) => clampZoom(value * 1.25))}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <ZoomInIcon size={14} />
          </button>
          <Button
            size="sm"
            variant="ghost"
            data-testid="image-fit"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
          >
            {t("preview.image.fit")}
          </Button>
          <button
            type="button"
            aria-label={t("preview.image.rotateViewLeft")}
            title={t("preview.image.rotateViewLeft")}
            onClick={() => setRotation((value) => (value - 90 + 360) % 360)}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <RotateLeftIcon size={14} />
          </button>
          <button
            type="button"
            aria-label={t("preview.image.rotateViewRight")}
            title={t("preview.image.rotateViewRight")}
            onClick={() => setRotation((value) => (value + 90) % 360)}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <RotateRightIcon size={14} />
          </button>
          {content.width && content.height ? (
            <span className="ml-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {formatNumber(content.width)} × {formatNumber(content.height)}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function CodeTextPreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "text" }>;
}) {
  const [wrap, setWrap] = useState(true);
  const lines = useMemo(() => content.text.split("\n"), [content.text]);
  const MAX_RENDERED_LINES = 4000;
  const visibleLines = lines.slice(0, MAX_RENDERED_LINES);
  const clipped = lines.length > MAX_RENDERED_LINES;
  return (
    <div data-testid="preview-text-wrap" className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        <span>{content.language}</span>
        <span aria-hidden>·</span>
        <span>{content.encoding}</span>
        <span aria-hidden>·</span>
        <span>{t("preview.text.lines", { count: content.lineCount })}</span>
        <span className="ml-auto" />
        <Button
          size="sm"
          variant="ghost"
          data-testid="text-wrap-toggle"
          aria-pressed={wrap}
          onClick={() => setWrap((value) => !value)}
        >
          {wrap ? t("preview.text.nowrap") : t("preview.text.wrap")}
        </Button>
      </div>
      <div className="preview-scroll min-h-0 flex-1 bg-[var(--bg-surface)] py-2 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-primary)]">
        {visibleLines.map((line, index) => (
          <div key={index} className="flex min-w-0 px-1">
            <span
              aria-hidden="true"
              className="select-none pr-3 text-right text-[var(--text-tertiary)]"
              style={{ minWidth: `${Math.max(3, String(lines.length).length) + 1}ch` }}
            >
              {index + 1}
            </span>
            <span
              data-testid="text-line"
              className={wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"}
            >
              {line || "\u00a0"}
            </span>
          </div>
        ))}
        {clipped ? (
          <p className="px-4 py-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("preview.text.linesClipped", { shown: MAX_RENDERED_LINES, total: lines.length })}
          </p>
        ) : null}
      </div>
      <TruncatedNotice doc={doc} />
    </div>
  );
}

function MarkdownPreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "text" }>;
}) {
  const [mode, setMode] = useState<PreviewDisplayMode>("rendered");
  const html = useMemo(() => renderMarkdown(content.text), [content.text]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset to rendered preview when switching files
  useEffect(() => {
    setMode("rendered");
  }, [doc.path]);
  useEffect(() => {
    if (mode !== "rendered") return;
    const element = containerRef.current;
    if (!element) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.("a");
      if (!anchor) return;
      event.preventDefault();
      const href = anchor.getAttribute("href") ?? "";
      if (/^https?:\/\//i.test(href)) {
        void api.openExternalUrl(href).catch((reason) => {
          useToastStore.getState().pushError(toErrorEnvelope(reason));
        });
      }
    };
    element.addEventListener("click", onClick);
    return () => element.removeEventListener("click", onClick);
  }, [mode]);
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        <span>{content.language}</span>
        <span aria-hidden>·</span>
        <span>{content.encoding}</span>
        <span className="ml-auto" />
        <PreviewModeToggle mode={mode} onChange={setMode} />
      </div>
      {mode === "raw" ? (
        <RawSourceView
          text={content.text}
          language={content.language || "markdown"}
          testId="preview-markdown-source"
        />
      ) : (
        <div
          ref={containerRef}
          data-testid="preview-markdown"
          className="preview-scroll preview-markdown text-selectable min-h-0 min-w-0 flex-1 bg-[var(--bg-surface)] px-5 py-4 text-[length:var(--text-sm)] text-[var(--text-primary)]"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: output comes from the strict allowlist sanitizer
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
      <TruncatedNotice doc={doc} />
    </div>
  );
}

function HtmlPreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "text" }>;
}) {
  const [mode, setMode] = useState<PreviewDisplayMode>("rendered");
  const sanitized = useMemo(() => sanitizeHtml(content.text), [content.text]);
  const documentHtml = useMemo(() => sandboxedHtmlDocument(sanitized), [sanitized]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset to rendered preview when switching files
  useEffect(() => {
    setMode("rendered");
  }, [doc.path]);
  return (
    <div data-testid="preview-html-wrap" className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
        <span className="min-w-0 flex-1 truncate-1">{t("preview.html.sandboxNote")}</span>
        <PreviewModeToggle mode={mode} onChange={setMode} />
      </div>
      {mode === "raw" ? (
        <RawSourceView
          text={content.text}
          language={content.language || "html"}
          testId="preview-html-source"
        />
      ) : (
        <iframe
          data-testid="preview-html"
          title={doc.name}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={documentHtml}
          className="min-h-0 min-w-0 w-full flex-1 border-0 bg-white"
        />
      )}
      <TruncatedNotice doc={doc} />
    </div>
  );
}

function SvgPreview({
  doc,
  content,
  variant,
  zoomProp,
  onOpen,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "svg" }>;
  variant: "overlay" | "pane" | "gallery" | "column";
  zoomProp?: number;
  onOpen?: () => void;
}) {
  const [mode, setMode] = useState<PreviewDisplayMode>("rendered");
  const safeSvg = useMemo(() => sanitizeSvg(content.svg), [content.svg]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset to rendered preview when switching files
  useEffect(() => {
    setMode("rendered");
  }, [doc.path]);
  if (!safeSvg) {
    return (
      <FallbackCard
        doc={{ ...doc, status: "corrupt", message: t("preview.fallback.corruptHint") }}
        onOpen={onOpen}
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
        <span>
          SVG
          {content.width && content.height
            ? ` · ${formatNumber(content.width)} × ${formatNumber(content.height)}`
            : ""}
        </span>
        <span className="ml-auto" />
        <PreviewModeToggle mode={mode} onChange={setMode} />
      </div>
      {mode === "raw" ? (
        <RawSourceView text={content.svg} language="svg" testId="preview-svg-source" />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ImageCanvas
            doc={doc}
            variant={variant}
            zoomProp={zoomProp}
            content={{
              dataUrl: svgDataUrl(safeSvg),
              width: content.width,
              height: content.height,
              label: "svg",
            }}
            onOpen={onOpen}
          />
        </div>
      )}
    </div>
  );
}

function CsvPreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "csv" }>;
}) {
  const [header, ...rest] = content.rows;
  return (
    <div data-testid="preview-csv-wrap" className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="preview-scroll min-h-0 flex-1 bg-[var(--bg-surface)] p-2">
        {content.rows.length === 0 ? (
          <p className="p-4 text-[length:var(--text-sm)] text-[var(--text-tertiary)]">
            {t("preview.csv.empty")}
          </p>
        ) : (
          <table
            data-testid="preview-csv"
            className="w-full table-fixed border-collapse text-left text-[length:var(--text-xs)]"
          >
            {header ? (
              <thead className="sticky top-0 bg-[var(--bg-subtle)]">
                <tr>
                  {header.map((cell, index) => (
                    <th
                      key={index}
                      className="border border-[var(--border-subtle)] px-2 py-1 font-semibold break-words text-[var(--text-primary)]"
                    >
                      {cell}
                    </th>
                  ))}
                </tr>
              </thead>
            ) : null}
            <tbody>
              {rest.map((row, rowIndex) => (
                <tr key={rowIndex} className="odd:bg-[var(--bg-subtle)]/40">
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className="border border-[var(--border-subtle)] px-2 py-1 break-words text-[var(--text-secondary)]"
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {content.truncated || doc.truncated ? (
        <div
          data-testid="preview-truncated"
          className="shrink-0 border-t border-[var(--border-subtle)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
        >
          {t("preview.csv.truncated", { shown: content.rows.length, total: content.totalRows })}
        </div>
      ) : null}
    </div>
  );
}

function StructuredPreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "structured" }>;
}) {
  const [wrap, setWrap] = useState(true);
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        <span>{content.format.toUpperCase()}</span>
        <span className="ml-auto" />
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={wrap}
          onClick={() => setWrap((value) => !value)}
        >
          {wrap ? t("preview.text.nowrap") : t("preview.text.wrap")}
        </Button>
      </div>
      <pre
        data-testid="preview-structured"
        data-format={content.format}
        className={`preview-scroll text-selectable min-h-0 flex-1 bg-[var(--bg-surface)] p-3 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-primary)] ${
          wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"
        }`}
      >
        {content.text}
      </pre>
      {content.truncated || doc.truncated ? (
        <div
          data-testid="preview-truncated"
          className="shrink-0 border-t border-[var(--border-subtle)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
        >
          {doc.message ?? t("preview.truncated")}
        </div>
      ) : null}
    </div>
  );
}

function FontPreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "font" }>;
}) {
  const safeDataUrl = content.dataUrl.startsWith("data:") ? content.dataUrl : "";
  const fontFamily = safeDataUrl ? "KestrelPreviewFont" : "inherit";
  return (
    <div
      data-testid="preview-font"
      className="preview-scroll flex h-full min-h-0 min-w-0 flex-col gap-4 bg-[var(--bg-surface)] p-5"
    >
      {safeDataUrl ? (
        <style>{`@font-face{font-family:"KestrelPreviewFont";src:url("${safeDataUrl}");font-display:swap;}`}</style>
      ) : null}
      <div>
        <p className="text-[length:var(--text-lg)] font-semibold text-[var(--text-primary)]">
          {content.family}
        </p>
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {content.subfamily} · {content.format.toUpperCase()} · {doc.name}
        </p>
      </div>
      <div
        className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4"
        style={{ fontFamily }}
      >
        <p className="text-[28px] leading-tight">{t("preview.fontSpecimen")}</p>
        <p className="mt-2 text-[18px]">
          0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz
        </p>
        <p className="mt-2 text-[13px]">
          The quick brown fox jumps over the lazy dog. 0123456789 — !@#$%^&*()
        </p>
      </div>
      <div className="grid gap-2 text-[length:var(--text-sm)]" style={{ fontFamily }}>
        {[
          "Heading 1",
          "Heading 2",
          "Body — sample specimen text",
          "Caption — sample specimen text",
        ].map((sample, index) => (
          <p
            key={sample}
            className={index === 0 ? "text-[24px]" : index === 1 ? "text-[18px]" : "text-[13px]"}
          >
            {sample}
          </p>
        ))}
      </div>
    </div>
  );
}

function ArchivePreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "archive" }>;
}) {
  return (
    <div data-testid="preview-archive-wrap" className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        {t("preview.archive.summary", {
          format: content.format.toUpperCase(),
          shown: content.entries.length,
          total: content.totalEntries,
        })}
      </div>
      <div className="preview-scroll min-h-0 flex-1">
        <table
          data-testid="preview-archive"
          className="w-full table-fixed border-collapse text-left text-[length:var(--text-xs)]"
        >
          <thead className="sticky top-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
            <tr>
              <th className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                {t("preview.archive.name")}
              </th>
              <th className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
                {t("preview.archive.size")}
              </th>
            </tr>
          </thead>
          <tbody>
            {content.entries.map((entry, index) => (
              <tr key={`${entry.name}:${index}`} className="odd:bg-[var(--bg-subtle)]/40">
                <td className="max-w-[1px] truncate border-b border-[var(--border-subtle)] px-3 py-1 text-[var(--text-primary)]">
                  {entry.isDir ? (
                    <FolderIcon size={12} className="mr-1 inline text-[var(--accent)]" />
                  ) : null}
                  {entry.name}
                </td>
                <td className="whitespace-nowrap border-b border-[var(--border-subtle)] px-3 py-1 text-[var(--text-secondary)]">
                  {entry.isDir ? "—" : formatBytes(entry.size)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
        {doc.message ?? t("preview.archive.note")}
      </div>
    </div>
  );
}

function OfficePreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "office" }>;
}) {
  return (
    <div data-testid="preview-office-wrap" className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        {t("preview.office.summary", {
          format: content.format.toUpperCase(),
          count: content.sections.length,
        })}
      </div>
      <div
        data-testid="preview-office"
        className="preview-scroll min-h-0 flex-1 bg-[var(--bg-surface)] p-4"
      >
        {content.sections.map((section, index) => (
          <section key={`${section.name}:${index}`} className="mb-4 last:mb-0">
            <h3 className="mb-1 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {section.name}
            </h3>
            {section.text ? (
              <pre className="whitespace-pre-wrap break-words font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {section.text}
              </pre>
            ) : (
              <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {t("preview.office.emptySection")}
              </p>
            )}
          </section>
        ))}
      </div>
      {doc.truncated || doc.message ? (
        <div
          data-testid="preview-truncated"
          className="shrink-0 border-t border-[var(--border-subtle)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
        >
          {doc.message ?? t("preview.office.note")}
        </div>
      ) : null}
      {!doc.truncated && !doc.message ? (
        <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("preview.office.note")}
        </div>
      ) : null}
    </div>
  );
}

function FolderPreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "folder" }>;
}) {
  const location = localLocation(doc.path);
  return (
    <div
      data-testid="preview-folder"
      className="preview-scroll flex h-full min-h-0 min-w-0 flex-col gap-4 bg-[var(--bg-surface)] p-5"
    >
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
          <FolderIcon size={22} />
        </span>
        <div>
          <p className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
            {doc.name}
          </p>
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("preview.folder.counts", {
              items: formatNumber(content.itemCount),
              files: formatNumber(content.fileCount),
              folders: formatNumber(content.folderCount),
            })}
          </p>
        </div>
      </div>
      {content.children.length > 0 ? (
        <div className="grid grid-cols-4 gap-3">
          {content.children.map((child) => {
            const dot = child.name.lastIndexOf(".");
            const entry: Entry = {
              id: child.path,
              location,
              name: child.name,
              kind: child.kind === "folder" ? "folder" : "file",
              hidden: false,
              readOnly: false,
              isSystem: false,
              isSymlink: false,
              extension: dot > 0 ? child.name.slice(dot + 1).toLowerCase() : undefined,
            };
            return (
              <div
                key={child.path}
                data-testid="preview-folder-child"
                className="flex min-w-0 flex-col items-center gap-1 rounded-[var(--radius-md)] p-1.5 text-center"
              >
                <EntryVisual
                  entry={entry}
                  sizePx={52}
                  previewEnabled={child.isImage}
                  forceIcon={!child.isImage}
                />
                <span className="w-full truncate-1 text-[length:10px] text-[var(--text-secondary)]">
                  {child.name}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[length:var(--text-sm)] text-[var(--text-tertiary)]">
          {t("preview.folder.empty")}
        </p>
      )}
    </div>
  );
}

function ShortcutPreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "shortcut" }>;
}) {
  return (
    <div
      data-testid="preview-shortcut"
      className="flex h-full min-w-0 flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <FileIcon size={26} className="text-[var(--text-tertiary)]" />
      <p className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
        {doc.name}
      </p>
      {content.target ? (
        <dl className="grid max-w-[440px] grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-left text-[length:var(--text-xs)]">
          <dt className="text-[var(--text-tertiary)]">{t("preview.shortcut.target")}</dt>
          <dd className="text-selectable break-words text-[var(--text-secondary)]">
            {content.target}
          </dd>
        </dl>
      ) : null}
      <p className="max-w-[420px] text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
        {content.note}
      </p>
    </div>
  );
}

function MediaMetaRows({ doc }: { doc: PreviewDocument }) {
  const rows = [
    doc.metadata.title ? { label: t("preview.fields.title"), value: doc.metadata.title } : null,
    doc.metadata.artist ? { label: t("preview.fields.artist"), value: doc.metadata.artist } : null,
    doc.metadata.album ? { label: t("preview.fields.album"), value: doc.metadata.album } : null,
    doc.metadata.durationMs !== undefined
      ? { label: t("preview.fields.duration"), value: formatDuration(doc.metadata.durationMs) }
      : null,
    doc.metadata.dimensions
      ? { label: t("preview.fields.dimensions"), value: doc.metadata.dimensions }
      : null,
    doc.metadata.codec ? { label: t("preview.fields.codec"), value: doc.metadata.codec } : null,
  ].filter((row): row is { label: string; value: string } => row !== null);
  if (rows.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-left text-[length:var(--text-xs)]">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-[var(--text-tertiary)]">{row.label}</dt>
          <dd className="break-words text-[var(--text-secondary)]">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function AudioPreview({
  doc,
  content,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "audio" }>;
}) {
  if (!content.dataUrl)
    return (
      <FallbackCard
        doc={{ ...doc, status: "unsupported", message: t("preview.media.unavailable") }}
      />
    );
  return (
    <div
      data-testid="preview-audio-wrap"
      className="flex h-full min-w-0 flex-col items-center justify-center gap-4 p-6 text-center"
    >
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
        <PlayIcon size={22} />
      </span>
      <div>
        <p className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
          {doc.name}
        </p>
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {doc.metadata.kindLabel ?? "Audio"}
        </p>
      </div>
      <MediaMetaRows doc={doc} />
      {/* biome-ignore lint/a11y/useMediaCaption: user-provided media has no caption track */}
      <audio
        data-testid="preview-audio"
        controls
        src={content.dataUrl}
        className="w-full max-w-[420px]"
      >
        {t("preview.media.unavailable")}
      </audio>
    </div>
  );
}

function VideoPreview({
  doc,
  content,
  onOpen,
}: {
  doc: PreviewDocument;
  content: Extract<PreviewContent, { type: "video" }>;
  onOpen?: () => void;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const autoplay = useSettingsStore((state) => state.settings?.preview.autoplayVideos ?? false);
  const failed = content.dataUrl !== "" && failedSrc === content.dataUrl;
  if (!content.dataUrl || failed) {
    return (
      <div
        data-testid="preview-video-fallback"
        className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <PlayIcon size={24} className="text-[var(--text-tertiary)]" />
        <p className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
          {doc.name}
        </p>
        <p className="max-w-[420px] text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("preview.media.codecUnavailable")}
        </p>
        <MediaMetaRows doc={doc} />
        {onOpen ? (
          <Button size="sm" variant="primary" onClick={onOpen}>
            {t("preview.actions.open")}
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <div
      data-testid="preview-video-wrap"
      className="flex h-full min-w-0 flex-col items-center justify-center gap-3 bg-black/90 p-4"
    >
      {/* biome-ignore lint/a11y/useMediaCaption: user-provided media has no caption track */}
      <video
        data-testid="preview-video"
        controls
        autoPlay={autoplay}
        src={content.dataUrl}
        onError={() => setFailedSrc(content.dataUrl)}
        className="max-h-full max-w-full"
      />
      <div className="rounded-[var(--radius-md)] bg-black/60 px-3 py-2 text-white">
        <MediaMetaRows doc={doc} />
      </div>
    </div>
  );
}

export function PreviewRenderer({
  doc,
  variant = "pane",
  compact = false,
  onOpen,
  onOpenWith,
  onReveal,
  imageZoom,
  className = "",
  extraRows = [],
}: PreviewRendererProps) {
  const content = doc.content;
  if (doc.status !== "ready" || !content) {
    return (
      <div className={`min-h-0 ${className}`}>
        <FallbackCard
          doc={doc}
          onOpen={onOpen}
          onOpenWith={onOpenWith}
          onReveal={onReveal}
          extraRows={extraRows}
        />
      </div>
    );
  }

  let body: ReactNode;
  switch (content.type) {
    case "image": {
      body = (
        <ImageCanvas
          doc={doc}
          variant={variant}
          zoomProp={imageZoom}
          content={{
            dataUrl: content.dataUrl,
            width: content.width,
            height: content.height,
            label: "image",
          }}
          onOpen={onOpen}
        />
      );
      break;
    }
    case "svg": {
      body = (
        <SvgPreview
          doc={doc}
          content={content}
          variant={variant}
          zoomProp={imageZoom}
          onOpen={onOpen}
        />
      );
      break;
    }
    case "pdf":
      body = (
        <PdfPreview
          dataBase64={content.dataBase64}
          encrypted={content.encrypted}
          pageCountHint={content.pageCount}
          onOpen={onOpen}
          compact={compact}
        />
      );
      break;
    case "audio":
      body = <AudioPreview doc={doc} content={content} />;
      break;
    case "video":
      body = <VideoPreview doc={doc} content={content} onOpen={onOpen} />;
      break;
    case "text":
      if (doc.kind === "markdown") {
        body = <MarkdownPreview doc={doc} content={content} />;
      } else if (doc.kind === "html") {
        body = <HtmlPreview doc={doc} content={content} />;
      } else {
        body = <CodeTextPreview doc={doc} content={content} />;
      }
      break;
    case "csv":
      body = <CsvPreview doc={doc} content={content} />;
      break;
    case "structured":
      body = <StructuredPreview doc={doc} content={content} />;
      break;
    case "font":
      body = <FontPreview doc={doc} content={content} />;
      break;
    case "archive":
      body = <ArchivePreview doc={doc} content={content} />;
      break;
    case "office":
      body = <OfficePreview doc={doc} content={content} />;
      break;
    case "folder":
      body = <FolderPreview doc={doc} content={content} />;
      break;
    case "shortcut":
      body = <ShortcutPreview doc={doc} content={content} />;
      break;
    default:
      body = (
        <FallbackCard
          doc={{ ...doc, status: "unsupported" }}
          onOpen={onOpen}
          extraRows={extraRows}
        />
      );
  }

  return (
    <div
      data-testid="preview-renderer"
      data-preview-kind={doc.kind}
      className={`flex min-h-0 min-w-0 max-w-full flex-col overflow-hidden ${className}`}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{body}</div>
    </div>
  );
}
