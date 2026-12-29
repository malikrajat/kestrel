// The harness implements the WAI-ARIA grid pattern on purpose: one focusable
// scroll container owns keyboard navigation (roving focus/aria-selected) while
// virtualized rows/cells are rendered as lightweight divs for 100k-item perf.
import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GaugeIcon, PlayIcon, StopIcon } from "@/components/icons";
import { Button, ScrollArea } from "@/components/ui";
import { formatBytes, formatDate, formatNumber, t } from "@/i18n";

const ROW_COUNT = 100_000;
const TILE_COUNT = 10_000;
const ROW_HEIGHT = 28;
const TILE_SIZE = 108;
const TILE_GAP = 8;
const TILE_LABEL_HEIGHT = 22;

type HarnessMode = "rows" | "tiles";

interface SyntheticItem {
  id: number;
  name: string;
  kind: string;
  modifiedMs: number;
  size: number;
}

const KINDS = ["Document", "Image", "Folder", "Archive", "Video", "Audio"] as const;
const EXTENSIONS = [".txt", ".png", ".folder", ".zip", ".mp4", ".flac"] as const;
const BASE_TIME = 1_765_000_000_000;

function makeItems(count: number): SyntheticItem[] {
  const items = new Array<SyntheticItem>(count);
  for (let i = 0; i < count; i += 1) {
    const k = i % KINDS.length;
    items[i] = {
      id: i,
      name: `Item ${String(i + 1).padStart(6, "0")}${EXTENSIONS[k]}`,
      kind: KINDS[k] ?? "Document",
      modifiedMs: BASE_TIME - i * 61_000,
      size: (i + 1) * 4096,
    };
  }
  return items;
}

export interface BenchResult {
  mode: HarnessMode;
  items: number;
  durationMs: number;
  frames: number;
  avgFps: number;
  p95FrameMs: number;
  longFrames: number;
}

interface LiveMetrics {
  fps: number;
  p95Ms: number;
  longFrames: number;
  sampleCount: number;
}

const EMPTY_METRICS: LiveMetrics = { fps: 0, p95Ms: 0, longFrames: 0, sampleCount: 0 };

// Memoized virtual rows: their transform is derived from the stable item index,
// so scrolling only mounts/unmounts entering/leaving rows instead of re-rendering
// every visible row on each scroll frame.
const SyntheticRow = memo(function SyntheticRow({
  item,
  index,
  selected,
  onSelect,
}: {
  item: SyntheticItem;
  index: number;
  selected: boolean;
  onSelect: (index: number) => void;
}) {
  return (
    // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents lint/a11y/useSemanticElements: focusable container owns keyboard navigation; keyboard navigation lives on the container
    <div
      role="row"
      aria-rowindex={index + 1}
      aria-selected={selected}
      onClick={() => onSelect(index)}
      className={`absolute left-0 top-0 grid w-full cursor-default grid-cols-[minmax(220px,1fr)_120px_190px_100px] items-center px-3 text-[length:var(--text-sm)] ${
        selected
          ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
      }`}
      style={{
        height: ROW_HEIGHT,
        transform: `translateY(${index * ROW_HEIGHT + ROW_HEIGHT}px)`,
        contain: "layout paint style",
      }}
    >
      <span className="truncate-1 font-medium text-[var(--text-primary)]">{item.name}</span>
      <span className="truncate-1">{item.kind}</span>
      <span className="truncate-1">{formatDate(item.modifiedMs)}</span>
      <span className="text-right">{formatBytes(item.size)}</span>
    </div>
  );
});

const TILE_STRIDE = TILE_SIZE + TILE_LABEL_HEIGHT + TILE_GAP;

const SyntheticTileRow = memo(function SyntheticTileRow({
  tiles,
  rowIndex,
  startIndex,
  columns,
  selected,
  onSelect,
}: {
  tiles: SyntheticItem[];
  rowIndex: number;
  startIndex: number;
  columns: number;
  selected: number;
  onSelect: (index: number) => void;
}) {
  const rowItems = tiles.slice(startIndex, startIndex + columns);
  return (
    // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
    <div
      role="row"
      aria-rowindex={rowIndex + 1}
      className="absolute left-0 top-0 flex w-full px-2"
      style={{
        gap: TILE_GAP,
        height: TILE_STRIDE,
        transform: `translateY(${rowIndex * TILE_STRIDE}px)`,
        contain: "layout paint style",
      }}
    >
      {rowItems.map((item, columnIndex) => {
        const index = startIndex + columnIndex;
        const isSelected = index === selected;
        return (
          // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents lint/a11y/useSemanticElements: focusable container owns keyboard navigation; keyboard navigation lives on the container
          <div
            key={item.id}
            role="gridcell"
            aria-selected={isSelected}
            onClick={() => onSelect(index)}
            className={`flex shrink-0 cursor-default flex-col items-center rounded-[var(--radius-md)] p-1.5 ${
              isSelected
                ? "bg-[var(--accent-soft)] ring-2 ring-inset ring-[var(--accent)]"
                : "hover:bg-[var(--bg-hover)]"
            }`}
            style={{ width: TILE_SIZE }}
          >
            <div
              className="flex items-center justify-center rounded-[var(--radius-md)] border border-[var(--border-subtle)] text-[length:var(--text-sm)] font-semibold text-white"
              style={{
                width: TILE_SIZE - 12,
                height: TILE_SIZE - 12,
                background: `linear-gradient(135deg, hsl(${(item.id * 47) % 360} 62% 52%), hsl(${(item.id * 47 + 40) % 360} 62% 38%))`,
              }}
            >
              {item.kind.slice(0, 2).toUpperCase()}
            </div>
            <span className="mt-1 w-full truncate-1 text-center text-[length:var(--text-xs)] text-[var(--text-primary)]">
              {item.name}
            </span>
          </div>
        );
      })}
    </div>
  );
});

export function VirtualizationHarness() {
  const [mode, setMode] = useState<HarnessMode>("rows");
  const [selected, setSelected] = useState(0);
  const [metrics, setMetrics] = useState<LiveMetrics>(EMPTY_METRICS);
  const [benchRunning, setBenchRunning] = useState(false);
  const [benchResult, setBenchResult] = useState<BenchResult | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rows = useMemo(() => makeItems(ROW_COUNT), []);
  const tiles = useMemo(() => makeItems(TILE_COUNT), []);

  // Frame sampling loop (used for live FPS and benchmark capture).
  const frameTimesRef = useRef<number[]>([]);
  const benchRef = useRef<{
    active: boolean;
    start: number;
    frames: number;
    times: number[];
    scrollPerFrame: number;
    mode: HarnessMode;
  }>({ active: false, start: 0, frames: 0, times: [], scrollPerFrame: 0, mode: "rows" });
  const lastFrameRef = useRef(0);

  const finishBenchmark = useCallback(() => {
    const bench = benchRef.current;
    if (!bench.active) return;
    bench.active = false;
    const durationMs = performance.now() - bench.start;
    const sorted = [...bench.times].sort((a, b) => a - b);
    const p95 =
      sorted.length > 0
        ? (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0)
        : 0;
    const result: BenchResult = {
      mode: bench.mode,
      items: bench.mode === "rows" ? ROW_COUNT : TILE_COUNT,
      durationMs: Math.round(durationMs),
      frames: bench.frames,
      avgFps: durationMs > 0 ? Number(((bench.frames / durationMs) * 1000).toFixed(2)) : 0,
      p95FrameMs: Number(p95.toFixed(2)),
      longFrames: bench.times.filter((time) => time > 50).length,
    };
    setBenchResult(result);
    setBenchRunning(false);
  }, []);

  useEffect(() => {
    let raf = 0;
    let uiTimer: ReturnType<typeof setInterval> | undefined;
    lastFrameRef.current = performance.now();

    const tick = (now: number) => {
      const delta = now - lastFrameRef.current;
      lastFrameRef.current = now;
      if (delta > 0 && delta < 2000) {
        frameTimesRef.current.push(delta);
        if (frameTimesRef.current.length > 120) frameTimesRef.current.shift();
      }
      const bench = benchRef.current;
      if (bench.active) {
        bench.frames += 1;
        bench.times.push(delta);
        const el = scrollRef.current;
        if (el) el.scrollTop += bench.scrollPerFrame;
        if (now - bench.start >= 4000) {
          finishBenchmark();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    uiTimer = setInterval(() => {
      const samples = frameTimesRef.current;
      if (samples.length === 0) return;
      const sorted = [...samples].sort((a, b) => a - b);
      const sum = samples.reduce((acc, value) => acc + value, 0);
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
      setMetrics({
        fps: sum > 0 ? Number(((samples.length / sum) * 1000).toFixed(1)) : 0,
        p95Ms: Number(p95.toFixed(2)),
        longFrames: sorted.filter((value) => value > 50).length,
        sampleCount: samples.length,
      });
    }, 500);

    return () => {
      cancelAnimationFrame(raf);
      if (uiTimer) clearInterval(uiTimer);
    };
  }, [finishBenchmark]);

  // Measure viewport width for the responsive tile grid.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-observe after switching modes swaps the scroll container element
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewportWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [mode]);

  const columns = Math.max(
    1,
    Math.floor((Math.max(viewportWidth, TILE_SIZE) + TILE_GAP) / (TILE_SIZE + TILE_GAP)),
  );
  const activeCount = mode === "rows" ? rows.length : tiles.length;

  const rowVirtualizer = useVirtualizer({
    count: mode === "rows" ? rows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  const tileRowCount = Math.ceil(tiles.length / columns);
  const tileVirtualizer = useVirtualizer({
    count: mode === "tiles" ? tileRowCount : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => TILE_SIZE + TILE_LABEL_HEIGHT + TILE_GAP,
    overscan: 3,
  });

  const moveSelection = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(activeCount - 1, next));
      setSelected(clamped);
      if (mode === "rows") {
        rowVirtualizer.scrollToIndex(clamped, { align: "auto" });
      } else {
        tileVirtualizer.scrollToIndex(Math.floor(clamped / columns), { align: "auto" });
      }
    },
    [activeCount, columns, mode, rowVirtualizer, tileVirtualizer],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const page = 20;
    let next: number | null = null;
    if (event.key === "ArrowDown") next = selected + (mode === "rows" ? 1 : columns);
    else if (event.key === "ArrowUp") next = selected - (mode === "rows" ? 1 : columns);
    else if (event.key === "ArrowRight" && mode === "tiles") next = selected + 1;
    else if (event.key === "ArrowLeft" && mode === "tiles") next = selected - 1;
    else if (event.key === "PageDown") next = selected + page * (mode === "rows" ? 1 : columns);
    else if (event.key === "PageUp") next = selected - page * (mode === "rows" ? 1 : columns);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = activeCount - 1;
    if (next === null) return;
    event.preventDefault();
    moveSelection(next);
  };

  const startBenchmark = () => {
    if (benchRunning) return;
    setBenchResult(null);
    frameTimesRef.current = [];
    benchRef.current = {
      active: true,
      start: performance.now(),
      frames: 0,
      times: [],
      scrollPerFrame: mode === "rows" ? 24 : 14,
      mode,
    };
    setBenchRunning(true);
  };

  const stopBenchmark = () => {
    if (!benchRef.current.active) return;
    finishBenchmark();
  };

  const switchMode = (next: HarnessMode) => {
    if (next === mode || benchRunning) return;
    setMode(next);
    setSelected(0);
    setBenchResult(null);
    frameTimesRef.current = [];
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    });
  };

  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualTileRows = tileVirtualizer.getVirtualItems();
  const renderedItems =
    mode === "rows"
      ? virtualRows.length
      : virtualTileRows.reduce((count, row) => {
          const startIndex = row.index * columns;
          return count + Math.min(columns, Math.max(0, tiles.length - startIndex));
        }, 0);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="virtualization-harness">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <div className="mr-2 flex items-center gap-2">
          <GaugeIcon size={16} className="text-[var(--accent)]" />
          <h1 className="text-[length:var(--text-base)] font-semibold">{t("harness.title")}</h1>
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
        <div
          role="group"
          aria-label={t("harness.modeLabel")}
          className="flex items-center gap-1 rounded-[var(--radius-md)] bg-[var(--bg-subtle)] p-0.5"
        >
          <Button
            size="sm"
            variant={mode === "rows" ? "secondary" : "ghost"}
            onClick={() => switchMode("rows")}
            disabled={benchRunning}
            aria-pressed={mode === "rows"}
          >
            {t("harness.rowsMode")}
          </Button>
          <Button
            size="sm"
            variant={mode === "tiles" ? "secondary" : "ghost"}
            onClick={() => switchMode("tiles")}
            disabled={benchRunning}
            aria-pressed={mode === "tiles"}
          >
            {t("harness.tilesMode")}
          </Button>
        </div>
        {benchRunning ? (
          <Button size="sm" variant="secondary" onClick={stopBenchmark}>
            <StopIcon size={13} />
            {t("harness.benchmarking")}
          </Button>
        ) : (
          <Button size="sm" variant="primary" onClick={startBenchmark} data-testid="run-benchmark">
            <PlayIcon size={13} />
            {t("harness.runBenchmark")}
          </Button>
        )}
        <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("harness.note")}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        <span>
          {t("harness.fps")}:{" "}
          <strong className="font-semibold text-[var(--text-primary)]" data-testid="metric-fps">
            {metrics.fps.toFixed(1)}
          </strong>
        </span>
        <span>
          {t("harness.p95")}:{" "}
          <strong className="font-semibold text-[var(--text-primary)]" data-testid="metric-p95">
            {metrics.p95Ms.toFixed(2)} ms
          </strong>
        </span>
        <span>
          {t("harness.longFrames")}:{" "}
          <strong className="font-semibold text-[var(--text-primary)]">{metrics.longFrames}</strong>
        </span>
        <span>
          {t("harness.rendered")}:{" "}
          <strong
            className="font-semibold text-[var(--text-primary)]"
            data-testid="metric-rendered"
          >
            {formatNumber(renderedItems)}
          </strong>{" "}
          / {formatNumber(activeCount)}
        </span>
        <span>
          {t("harness.selected")}:{" "}
          <strong
            className="font-semibold text-[var(--text-primary)]"
            data-testid="metric-selected"
          >
            {formatNumber(selected + 1)}
          </strong>
        </span>
      </div>

      {benchResult ? (
        <div
          className="border-b border-[var(--border-subtle)] bg-[var(--accent-soft)] px-4 py-2 text-[length:var(--text-xs)] text-[var(--text-primary)]"
          data-testid="bench-result"
          data-json={JSON.stringify(benchResult)}
          role="status"
        >
          <strong>{t("harness.benchResult")}:</strong> avg {benchResult.avgFps} fps · p95{" "}
          {benchResult.p95FrameMs} ms · {benchResult.longFrames} frames &gt; 50 ms ·{" "}
          {benchResult.frames} frames over {benchResult.durationMs} ms ({benchResult.mode},{" "}
          {formatNumber(benchResult.items)} items)
        </div>
      ) : null}

      {mode === "rows" ? (
        <ScrollArea
          ref={scrollRef}
          data-testid="harness-rows"
          role="grid"
          aria-label="100,000 synthetic rows"
          aria-rowcount={rows.length}
          aria-colcount={4}
          tabIndex={0}
          onKeyDown={handleKeyDown}
          className="min-h-0 flex-1 bg-[var(--bg-content)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
          <div
            role="rowgroup"
            className="relative w-full"
            style={{ height: rowVirtualizer.getTotalSize() + ROW_HEIGHT }}
          >
            <div className="sticky top-0 z-10 grid h-7 grid-cols-[minmax(220px,1fr)_120px_190px_100px] items-center border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
              <span>{t("harness.nameColumn")}</span>
              <span>{t("harness.kindColumn")}</span>
              <span>{t("harness.modifiedColumn")}</span>
              <span className="text-right">{t("harness.sizeColumn")}</span>
            </div>
            {virtualRows.map((virtualRow) => {
              const item = rows[virtualRow.index];
              if (!item) return null;
              return (
                <SyntheticRow
                  key={virtualRow.index}
                  item={item}
                  index={virtualRow.index}
                  selected={virtualRow.index === selected}
                  onSelect={setSelected}
                />
              );
            })}
          </div>
        </ScrollArea>
      ) : (
        <ScrollArea
          ref={scrollRef}
          data-testid="harness-tiles"
          role="grid"
          aria-label="10,000 synthetic tiles"
          aria-rowcount={tileRowCount}
          tabIndex={0}
          onKeyDown={handleKeyDown}
          className="min-h-0 flex-1 bg-[var(--bg-content)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
          <div
            role="rowgroup"
            className="relative w-full"
            style={{ height: tileVirtualizer.getTotalSize() }}
          >
            {virtualTileRows.map((virtualRow) => (
              <SyntheticTileRow
                key={virtualRow.index}
                tiles={tiles}
                rowIndex={virtualRow.index}
                startIndex={virtualRow.index * columns}
                columns={columns}
                selected={selected}
                onSelect={setSelected}
              />
            ))}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
