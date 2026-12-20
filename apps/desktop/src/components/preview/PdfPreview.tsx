// Local PDF.js preview handler (item 7.02/7.08): bundled worker, pages,
// zoom/fit, page navigation, selectable text layer, text search and outline.
// Password-protected PDFs prompt for a password; scripts/evals are disabled.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  SearchIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@/components/icons";
import { Button, Input, Spinner } from "@/components/ui";
import { t } from "@/i18n";

type PdfJsModule = typeof import("pdfjs-dist");
type PdfDocument = import("pdfjs-dist").PDFDocumentProxy;
type PdfPage = import("pdfjs-dist").PDFPageProxy;

let pdfjsPromise: Promise<PdfJsModule> | null = null;

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist");
      const workerModule = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
      return pdfjs;
    })();
  }
  return pdfjsPromise;
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isPasswordError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: string; code?: number };
  return candidate.name === "PasswordException" || candidate.code === 1 || candidate.code === 2;
}

interface TextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
  hasEOL?: boolean;
}

export interface PdfPreviewProps {
  dataBase64: string;
  encrypted: boolean;
  pageCountHint?: number;
  onOpen?: () => void;
  compact?: boolean;
}

export function PdfPreview({
  dataBase64,
  encrypted,
  pageCountHint,
  onOpen,
  compact,
}: PdfPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pdfjs, setPdfjs] = useState<PdfJsModule | null>(null);
  const [documentProxy, setDocumentProxy] = useState<PdfDocument | null>(null);
  const [numPages, setNumPages] = useState(pageCountHint ?? 0);
  const [pageNumber, setPageNumber] = useState(1);
  const [zoom, setZoom] = useState(compact ? 0.9 : 1.25);
  const userZoomedRef = useRef(false);
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(encrypted);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [textItems, setTextItems] = useState<
    Array<TextItemLike & { left: number; top: number; fontSize: number }>
  >([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchStatus, setSearchStatus] = useState<string | null>(null);
  const [searchMatchPages, setSearchMatchPages] = useState<number[]>([]);
  const [searchIndex, setSearchIndex] = useState(0);
  const [outline, setOutline] = useState<Array<{ title: string; page: number | null }>>([]);
  const textCacheRef = useRef<Map<number, string>>(new Map());
  const renderTaskRef = useRef<{ cancel?: () => void } | null>(null);
  const loadingTaskRef = useRef<{ destroy?: () => Promise<void> } | null>(null);

  // Load PDF.js and open the document (optionally with a password).
  const openDocument = useCallback(
    async (passwordValue?: string) => {
      setLoading(true);
      setError(null);
      setPasswordError(null);
      try {
        const pdfjsModule = await loadPdfJs();
        setPdfjs(pdfjsModule);
        const bytes = base64ToBytes(dataBase64);
        if (loadingTaskRef.current?.destroy) {
          void loadingTaskRef.current.destroy().catch(() => {});
        }
        const loadingTask = pdfjsModule.getDocument({
          data: bytes,
          password: passwordValue,
          useSystemFonts: true,
        });
        loadingTaskRef.current = loadingTask;
        const loaded = await loadingTask.promise;
        if (renderTaskRef.current?.cancel) renderTaskRef.current.cancel();
        setDocumentProxy(loaded);
        setNumPages(loaded.numPages);
        setNeedsPassword(false);
        setPassword("");
        setPageNumber(1);
        textCacheRef.current = new Map();
        // Outline is best-effort (cheap; bounded item count).
        try {
          const rawOutline = await loaded.getOutline();
          if (rawOutline && rawOutline.length > 0) {
            const entries: Array<{ title: string; page: number | null }> = [];
            for (const item of rawOutline.slice(0, 40)) {
              let page: number | null = null;
              try {
                let dest = item.dest;
                if (typeof dest === "string") dest = await loaded.getDestination(dest);
                if (Array.isArray(dest) && dest[0]) {
                  const index = await loaded.getPageIndex(
                    dest[0] as Parameters<PdfDocument["getPageIndex"]>[0],
                  );
                  page = index + 1;
                }
              } catch {
                page = null;
              }
              entries.push({ title: item.title || "Untitled", page });
            }
            setOutline(entries);
          } else {
            setOutline([]);
          }
        } catch {
          setOutline([]);
        }
      } catch (reason) {
        if (isPasswordError(reason)) {
          const passwordException = reason as { code?: number };
          setNeedsPassword(true);
          setPasswordError(
            passwordException.code === 2
              ? t("preview.pdf.wrongPassword")
              : t("preview.pdf.passwordRequired"),
          );
        } else {
          const message = reason instanceof Error ? reason.message : String(reason);
          setError(message);
        }
        setDocumentProxy(null);
      } finally {
        setLoading(false);
      }
    },
    [dataBase64],
  );

  // Reset + open when the document payload changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: payload/encrypted flags reload; openDocument is intentionally not a trigger
  useEffect(() => {
    setDocumentProxy(null);
    setOutline([]);
    setSearchStatus(null);
    setPasswordError(null);
    setNeedsPassword(encrypted);
    userZoomedRef.current = false;
    setZoom(compact ? 0.9 : 1.25);
    if (!dataBase64) {
      setLoading(false);
      setError(t("preview.pdf.unavailable"));
      return;
    }
    void openDocument(undefined);
    return () => {
      if (renderTaskRef.current?.cancel) renderTaskRef.current.cancel();
    };
  }, [dataBase64, encrypted]);

  useEffect(
    () => () => {
      if (loadingTaskRef.current?.destroy) {
        void loadingTaskRef.current.destroy().catch(() => {});
      }
    },
    [],
  );

  // Render current page + text layer.
  useEffect(() => {
    if (!documentProxy || !pdfjs || !canvasRef.current || needsPassword) return;
    let cancelled = false;
    (async () => {
      try {
        const page: PdfPage = await documentProxy.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale: zoom });
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        if (renderTaskRef.current?.cancel) renderTaskRef.current.cancel();
        const task = page.render({ canvas, viewport });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;
        const content = await page.getTextContent();
        const items: Array<TextItemLike & { left: number; top: number; fontSize: number }> = [];
        let pageText = "";
        for (const raw of content.items) {
          const item = raw as TextItemLike;
          if (typeof item.str !== "string" || !item.transform) continue;
          pageText += `${item.str} `;
          const tx = pdfjs.Util.transform(viewport.transform, item.transform);
          const fontSize = Math.hypot(tx[2] ?? 0, tx[3] ?? 0) || zoom * 12;
          items.push({
            ...item,
            left: tx[4] ?? 0,
            top: (tx[5] ?? 0) - fontSize,
            fontSize,
          });
        }
        textCacheRef.current.set(pageNumber, pageText);
        if (!cancelled) setTextItems(items);
      } catch (reason) {
        if (cancelled) return;
        const name = (reason as { name?: string })?.name;
        if (name === "RenderingCancelledException") return;
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [documentProxy, pdfjs, pageNumber, zoom, needsPassword]);

  const fitToWidth = () => {
    if (!documentProxy || !containerRef.current) return;
    const width = containerRef.current.clientWidth;
    if (width <= 0) return;
    userZoomedRef.current = true;
    void documentProxy
      .getPage(pageNumber)
      .then((page) => {
        const unscaled = page.getViewport({ scale: 1 });
        const next = Math.max(0.25, Math.min(4, (width - 32) / unscaled.width));
        setZoom(Number(next.toFixed(2)));
      })
      .catch(() => {});
  };

  const fitCurrentPage = useCallback(() => {
    const container = containerRef.current;
    if (!documentProxy || !container) return;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width <= 0 || height <= 0) return;
    void documentProxy
      .getPage(pageNumber)
      .then((page) => {
        const unscaled = page.getViewport({ scale: 1 });
        const next = Math.max(
          0.25,
          Math.min(4, Math.min((width - 32) / unscaled.width, (height - 32) / unscaled.height)),
        );
        const rounded = Number(next.toFixed(2));
        setZoom((current) => (Math.abs(current - rounded) < 0.005 ? current : rounded));
      })
      .catch(() => {});
  }, [documentProxy, pageNumber]);

  // Default PDF preview fits the whole page into the preview window (no
  // vertical or horizontal scrolling) until the user chooses a manual zoom.
  useEffect(() => {
    if (loading || !documentProxy || userZoomedRef.current) return;
    fitCurrentPage();
  }, [documentProxy, loading, fitCurrentPage]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element || !documentProxy || loading || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (userZoomedRef.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitCurrentPage());
    });
    observer.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [documentProxy, loading, fitCurrentPage]);

  const runSearch = async () => {
    if (!documentProxy) return;
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      setSearchStatus(null);
      setSearchMatchPages([]);
      return;
    }
    const matches: number[] = [];
    let totalMatches = 0;
    for (let index = 1; index <= numPages; index += 1) {
      let text = textCacheRef.current.get(index);
      if (text === undefined) {
        try {
          const page = await documentProxy.getPage(index);
          const content = await page.getTextContent();
          text = content.items
            .map((item) =>
              typeof (item as TextItemLike).str === "string" ? (item as TextItemLike).str : "",
            )
            .join(" ");
          textCacheRef.current.set(index, text);
        } catch {
          text = "";
        }
      }
      const haystack = text.toLowerCase();
      let count = 0;
      let from = 0;
      while (from <= haystack.length) {
        const found = haystack.indexOf(query, from);
        if (found < 0) break;
        count += 1;
        from = found + query.length;
      }
      if (count > 0) {
        matches.push(index);
        totalMatches += count;
      }
    }
    setSearchMatchPages(matches);
    setSearchIndex(0);
    if (matches.length > 0) {
      setPageNumber(matches[0] ?? 1);
      setSearchStatus(
        t("preview.pdf.searchResults", { count: totalMatches, page: matches[0] ?? 1 }),
      );
    } else {
      setSearchStatus(t("preview.pdf.noMatches"));
    }
  };

  const nextMatchPage = () => {
    if (searchMatchPages.length === 0) return;
    const nextIndex = (searchIndex + 1) % searchMatchPages.length;
    setSearchIndex(nextIndex);
    const page = searchMatchPages[nextIndex];
    if (page) {
      setPageNumber(page);
      setSearchStatus(t("preview.pdf.matchPage", { page }));
    }
  };

  const zoomLabel = useMemo(() => `${Math.round(zoom * 100)}%`, [zoom]);

  if (error && !documentProxy) {
    return (
      <div
        data-testid="preview-pdf-error"
        className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {t("preview.pdf.failed")}
        </p>
        <p className="text-selectable max-w-[420px] break-words text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {error}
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
    <div
      data-testid="preview-pdf"
      className="flex h-full min-h-0 min-w-0 w-full flex-col bg-[var(--bg-subtle)]"
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <button
          type="button"
          aria-label={t("preview.pdf.previous")}
          title={t("preview.pdf.previous")}
          disabled={pageNumber <= 1}
          onClick={() => setPageNumber((page) => Math.max(1, page - 1))}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-40"
        >
          <ChevronLeftIcon size={14} />
        </button>
        <span
          data-testid="pdf-page-indicator"
          className="px-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
        >
          {pageNumber} / {numPages || pageCountHint || "?"}
        </span>
        <button
          type="button"
          aria-label={t("preview.pdf.next")}
          title={t("preview.pdf.next")}
          disabled={numPages > 0 && pageNumber >= numPages}
          onClick={() => setPageNumber((page) => Math.min(numPages || page, page + 1))}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-40"
        >
          <ChevronRightIcon size={14} />
        </button>
        <span className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
        <button
          type="button"
          aria-label={t("preview.pdf.zoomOut")}
          title={t("preview.pdf.zoomOut")}
          onClick={() => {
            userZoomedRef.current = true;
            setZoom((value) => Math.max(0.25, Number((value - 0.25).toFixed(2))));
          }}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          <ZoomOutIcon size={14} />
        </button>
        <span
          data-testid="pdf-zoom"
          className="w-11 text-center text-[length:var(--text-xs)] text-[var(--text-secondary)]"
        >
          {zoomLabel}
        </span>
        <button
          type="button"
          aria-label={t("preview.pdf.zoomIn")}
          title={t("preview.pdf.zoomIn")}
          onClick={() => {
            userZoomedRef.current = true;
            setZoom((value) => Math.min(4, Number((value + 0.25).toFixed(2))));
          }}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          <ZoomInIcon size={14} />
        </button>
        <Button size="sm" variant="ghost" onClick={fitToWidth} title={t("preview.pdf.fit")}>
          {t("preview.pdf.fit")}
        </Button>
        <div className="ml-auto flex items-center gap-1">
          <input
            data-testid="pdf-search"
            type="search"
            value={searchQuery}
            aria-label={t("preview.pdf.search")}
            placeholder={t("preview.pdf.search")}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void runSearch();
              }
            }}
            className="h-7 w-[140px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 text-[length:var(--text-xs)] text-[var(--text-primary)] focus:outline-none focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          />
          <button
            type="button"
            aria-label={t("preview.pdf.search")}
            title={t("preview.pdf.search")}
            onClick={() => void runSearch()}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <SearchIcon size={13} />
          </button>
          {searchMatchPages.length > 1 ? (
            <Button size="sm" variant="ghost" onClick={nextMatchPage}>
              {t("preview.pdf.nextMatch")}
            </Button>
          ) : null}
        </div>
      </div>

      {searchStatus ? (
        <p
          data-testid="pdf-search-status"
          className="px-3 py-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
        >
          {searchStatus}
        </p>
      ) : null}

      {outline.length > 0 ? (
        <details className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)]">
          <summary className="cursor-pointer select-none text-[var(--text-secondary)]">
            {t("preview.pdf.outline")}
          </summary>
          <ul className="mt-1 max-h-28 overflow-auto">
            {outline.map((item, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: duplicate outline titles are disambiguated by index
              <li key={`${item.title}:${index}`}>
                <button
                  type="button"
                  className="cursor-pointer text-left text-[var(--accent)] hover:underline disabled:text-[var(--text-tertiary)]"
                  disabled={!item.page}
                  onClick={() => item.page && setPageNumber(item.page)}
                >
                  {item.title}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {needsPassword && !documentProxy ? (
        <form
          data-testid="pdf-password-form"
          className="flex flex-col items-center justify-center gap-3 p-6"
          onSubmit={(event) => {
            event.preventDefault();
            void openDocument(password);
          }}
        >
          <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            {t("preview.pdf.passwordPrompt")}
          </p>
          <div className="flex items-end gap-2">
            <Input
              data-testid="pdf-password-input"
              type="password"
              label={t("preview.pdf.passwordLabel")}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoFocus
            />
            <Button type="submit" size="sm" variant="primary" data-testid="pdf-password-submit">
              {t("preview.pdf.unlock")}
            </Button>
          </div>
          {passwordError ? (
            <p
              data-testid="pdf-password-error"
              className="text-[length:var(--text-xs)] text-[var(--danger)]"
            >
              {passwordError}
            </p>
          ) : null}
        </form>
      ) : loading && !documentProxy ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          <Spinner size={14} />
          {t("common.loading")}
        </div>
      ) : (
        <div ref={containerRef} className="preview-scroll min-h-0 min-w-0 flex-1 p-4">
          <div className="relative mx-auto w-fit bg-white shadow-[var(--shadow-md)]">
            <canvas data-testid="pdf-canvas" ref={canvasRef} className="block" />
            <section
              data-testid="pdf-text-layer"
              aria-label={t("preview.pdf.textLayer")}
              className="pointer-events-auto absolute inset-0 select-text overflow-hidden"
              style={{ lineHeight: 1 }}
            >
              {textItems.map((item, index) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: text layer items are positional and re-rendered per page
                  key={index}
                  style={{
                    position: "absolute",
                    left: `${item.left}px`,
                    top: `${item.top}px`,
                    fontSize: `${item.fontSize}px`,
                    fontFamily: "sans-serif",
                    whiteSpace: "pre",
                    color: "transparent",
                    cursor: "text",
                  }}
                >
                  {item.str}
                </span>
              ))}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
