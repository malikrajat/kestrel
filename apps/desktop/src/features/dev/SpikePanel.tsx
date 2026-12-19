import { type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  ImageIcon,
  PlayIcon,
  SlidersIcon,
  StopIcon,
  TerminalIcon,
} from "@/components/icons";
import { Banner, Button, Checkbox, Input, ScrollArea, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { api, isTauriRuntime, toErrorEnvelope } from "@/lib/ipc/client";
import type { ErrorEnvelope, IconImage, ShellVerb, StreamSummary } from "@/lib/ipc/types";

function defaultExePath(): string {
  return /Windows/i.test(navigator.userAgent) ? "C:\\Windows\\System32\\notepad.exe" : "/bin/sh";
}

function defaultStreamPath(): string {
  return /Windows/i.test(navigator.userAgent) ? "C:\\Windows\\System32" : "/usr/bin";
}

function defaultSecondPath(): string {
  return /Windows/i.test(navigator.userAgent) ? "C:\\Windows\\System32\\calc.exe" : "/bin/ls";
}

function errorText(envelope: ErrorEnvelope): string {
  return `${envelope.message} (${envelope.code})${envelope.detail ? ` — ${envelope.detail}` : ""}`;
}

export function SpikePanel() {
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="spike-panel">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <SlidersIcon size={16} className="text-[var(--accent)]" />
        <h1 className="text-[length:var(--text-base)] font-semibold">{t("spike.title")}</h1>
        <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("spike.description")}
        </span>
        <span
          className="ml-auto rounded-full bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          data-testid="spike-runtime"
        >
          {t("spike.ctxLabel")}: {isTauriRuntime() ? t("spike.tauri") : t("spike.browser")}
        </span>
      </div>

      <ScrollArea className="min-h-0 flex-1 bg-[var(--bg-app)] p-4">
        <div className="mx-auto grid max-w-[1200px] grid-cols-1 gap-4 xl:grid-cols-2">
          <IconSpikeCard />
          <ContextMenuSpikeCard />
          <StreamSpikeCard />
          <DragDropSpikeCard />
        </div>
      </ScrollArea>
    </div>
  );
}

function Card({
  title,
  icon,
  children,
  testId,
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section
      data-testid={testId}
      className="flex min-w-0 flex-col gap-3 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)]"
    >
      <h2 className="flex items-center gap-2 text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
        <span className="text-[var(--accent)]">{icon}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function IconSpikeCard() {
  const [path, setPath] = useState(defaultExePath);
  const [size, setSize] = useState(48);
  const [busy, setBusy] = useState(false);
  const [icon, setIcon] = useState<IconImage | null>(null);
  const [meta, setMeta] = useState<{ source: string; ms: number } | null>(null);
  const [error, setError] = useState<ErrorEnvelope | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !icon) return;
    canvas.width = icon.width;
    canvas.height = icon.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const data = new Uint8ClampedArray(icon.rgba);
    ctx.putImageData(new ImageData(data, icon.width, icon.height), 0, 0);
  }, [icon]);

  const extract = async () => {
    setBusy(true);
    setError(null);
    const started = performance.now();
    try {
      const result = await api.spikeExtractIcon(path, size);
      setIcon(result);
      setMeta({ source: result.source, ms: Math.round(performance.now() - started) });
    } catch (err) {
      setIcon(null);
      setMeta(null);
      setError(toErrorEnvelope(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t("spike.iconTitle")} icon={<ImageIcon size={16} />} testId="spike-icon-card">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_120px]">
        <Input
          label={t("spike.pathLabel")}
          value={path}
          onChange={(event) => setPath(event.target.value)}
          inputSize="sm"
        />
        <Input
          label={t("spike.sizeLabel")}
          type="number"
          min={16}
          max={512}
          value={size}
          onChange={(event) => {
            const value = Number(event.target.value);
            if (Number.isFinite(value)) setSize(value);
          }}
          inputSize="sm"
        />
      </div>
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          variant="primary"
          onClick={() => void extract()}
          disabled={busy || !path.trim()}
        >
          {busy ? <Spinner size={13} /> : <ImageIcon size={14} />}
          {t("spike.extractIcon")}
        </Button>
        {icon && meta ? (
          <div className="flex items-center gap-2.5" data-testid="spike-icon-result">
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={t("spike.iconPreviewLabel")}
              className="h-12 w-12 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]"
              style={{ imageRendering: "auto" }}
            />
            <span className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("spike.iconResult", {
                width: icon.width,
                height: icon.height,
                source: meta.source,
                ms: meta.ms,
              })}
            </span>
          </div>
        ) : null}
      </div>
      {error ? (
        <Banner tone="danger" title={error.code}>
          {errorText(error)}
        </Banner>
      ) : null}
    </Card>
  );
}

function ContextMenuSpikeCard() {
  const [path, setPath] = useState(defaultExePath);
  const [secondPath, setSecondPath] = useState(defaultSecondPath);
  const [multi, setMulti] = useState(false);
  const [background, setBackground] = useState(false);
  const [verbs, setVerbs] = useState<ShellVerb[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorEnvelope | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const selectedPaths = () => (multi && secondPath.trim() ? [path, secondPath] : [path]);

  const enumerate = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = background
        ? await api.spikeListContextMenu([], path)
        : await api.spikeListContextMenu(selectedPaths());
      setVerbs(result);
    } catch (err) {
      setVerbs(null);
      setError(toErrorEnvelope(err));
    } finally {
      setBusy(false);
    }
  };

  const invoke = async (verb: ShellVerb) => {
    const confirmed =
      typeof window.confirm === "function"
        ? window.confirm(`Invoke the real shell verb "${verb.label}" (id ${verb.id})?`)
        : true;
    if (!confirmed) return;
    setError(null);
    try {
      if (background) await api.spikeInvokeContextMenu([], verb.id, path);
      else await api.spikeInvokeContextMenu(selectedPaths(), verb.id);
      setMessage(`Invoked "${verb.label}" (id ${verb.id}).`);
    } catch (err) {
      setError(toErrorEnvelope(err));
    }
  };

  return (
    <Card title={t("spike.menuTitle")} icon={<TerminalIcon size={16} />} testId="spike-menu-card">
      <Input
        label={t("spike.pathLabel")}
        value={path}
        onChange={(event) => setPath(event.target.value)}
        inputSize="sm"
      />
      <div className="flex flex-wrap items-center gap-4">
        <Checkbox
          label={t("spike.menuBackground")}
          checked={background}
          onCheckedChange={(checked) => setBackground(checked === true)}
        />
        <Checkbox
          label={t("spike.menuMulti")}
          checked={multi}
          disabled={background}
          onCheckedChange={(checked) => setMulti(checked === true)}
        />
      </div>
      {multi && !background ? (
        <Input
          label="Second path"
          value={secondPath}
          onChange={(event) => setSecondPath(event.target.value)}
          inputSize="sm"
        />
      ) : null}
      <div>
        <Button
          size="sm"
          variant="primary"
          onClick={() => void enumerate()}
          disabled={busy || !path.trim()}
        >
          {busy ? <Spinner size={13} /> : <TerminalIcon size={14} />}
          {t("spike.enumerate")}
        </Button>
      </div>
      {error ? (
        <Banner tone="danger" title={error.code}>
          {errorText(error)}
        </Banner>
      ) : null}
      {message ? <Banner tone="success">{message}</Banner> : null}
      {verbs ? (
        verbs.length === 0 ? (
          <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            {t("spike.menuEmpty")}
          </p>
        ) : (
          <ul
            data-testid="spike-menu-list"
            className="max-h-56 divide-y divide-[var(--border-subtle)] overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] text-[length:var(--text-sm)]"
          >
            {verbs.map((verb) => (
              <li
                key={`${verb.id}-${verb.label}-${verb.isSeparator ? "sep" : verb.isSubmenu ? "sub" : "item"}`}
                className="flex min-h-8 items-center gap-2 px-2.5 py-1"
              >
                {verb.isSeparator ? (
                  <span className="w-full text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    — separator —
                  </span>
                ) : (
                  <>
                    <span className="flex-1 truncate">{verb.label || "(no label)"}</span>
                    {verb.isSubmenu ? (
                      <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        submenu
                      </span>
                    ) : (
                      <>
                        <span className="font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                          id {verb.id}
                        </span>
                        {verb.id !== 0 ? (
                          <Button size="sm" variant="ghost" onClick={() => void invoke(verb)}>
                            {t("spike.invoke")}
                          </Button>
                        ) : null}
                      </>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        )
      ) : null}
    </Card>
  );
}

interface StreamLiveStats {
  items: number;
  batches: number;
  firstBatchMs: number | null;
}

function StreamSpikeCard() {
  const [path, setPath] = useState(defaultStreamPath);
  const [batchSize, setBatchSize] = useState(256);
  const [autoCancel, setAutoCancel] = useState(false);
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<StreamSummary | null>(null);
  const [live, setLive] = useState<StreamLiveStats>({ items: 0, batches: 0, firstBatchMs: null });
  const [error, setError] = useState<ErrorEnvelope | null>(null);
  const requestIdRef = useRef<string | null>(null);
  const autoCancelRef = useRef(false);
  const startedAtRef = useRef(0);

  const start = async (cancelAfterFirstBatch: boolean) => {
    if (running) return;
    const requestId = `spike-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    requestIdRef.current = requestId;
    autoCancelRef.current = cancelAfterFirstBatch;
    startedAtRef.current = performance.now();
    setAutoCancel(cancelAfterFirstBatch);
    setRunning(true);
    setSummary(null);
    setError(null);
    setLive({ items: 0, batches: 0, firstBatchMs: null });
    try {
      const result = await api.spikeStreamDirectory({
        path: path.trim(),
        requestId,
        batchSize: Math.max(1, Math.min(5000, Math.floor(batchSize) || 256)),
        onBatch: (event) => {
          setLive((current) => ({
            items: current.items + event.items.length,
            batches: current.batches + 1,
            firstBatchMs: current.firstBatchMs ?? performance.now() - startedAtRef.current,
          }));
          if (autoCancelRef.current && event.requestId === requestId) {
            autoCancelRef.current = false;
            void api.spikeCancelStream(requestId);
          }
        },
      });
      setSummary(result);
    } catch (err) {
      setError(toErrorEnvelope(err));
    } finally {
      setRunning(false);
      requestIdRef.current = null;
    }
  };

  const cancel = () => {
    if (requestIdRef.current) void api.spikeCancelStream(requestIdRef.current);
  };

  const statusText = running
    ? t("spike.streamRunning")
    : summary
      ? summary.cancelled
        ? t("spike.streamCancelled")
        : t("spike.streamDone")
      : t("spike.streamIdle");

  return (
    <Card title={t("spike.streamTitle")} icon={<PlayIcon size={14} />} testId="spike-stream-card">
      <Input
        label={t("spike.pathLabel")}
        value={path}
        onChange={(event) => setPath(event.target.value)}
        inputSize="sm"
      />
      <div className="flex flex-wrap items-end gap-2">
        <Input
          label={t("spike.batchSize")}
          type="number"
          min={1}
          max={5000}
          value={batchSize}
          onChange={(event) => {
            const value = Number(event.target.value);
            if (Number.isFinite(value)) setBatchSize(value);
          }}
          inputSize="sm"
          className="w-[130px]"
        />
        <Button
          size="sm"
          variant="primary"
          onClick={() => void start(false)}
          disabled={running || !path.trim()}
        >
          {running ? <Spinner size={13} /> : <PlayIcon size={13} />}
          {t("spike.streamStart")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void start(true)}
          disabled={running || !path.trim()}
          data-testid="spike-stream-autocancel"
        >
          <StopIcon size={13} />
          {t("spike.streamStartAndCancel")}
        </Button>
        <Button size="sm" variant="ghost" onClick={cancel} disabled={!running}>
          {t("spike.streamCancel")}
        </Button>
      </div>
      <p
        className="text-[length:var(--text-xs)] text-[var(--text-secondary)]"
        data-testid="spike-stream-status"
      >
        <span className="font-medium text-[var(--text-primary)]">{statusText}</span>
        {autoCancel && running ? " · cancel requested after first batch" : ""}
      </p>
      <p
        className="text-[length:var(--text-xs)] text-[var(--text-secondary)]"
        data-testid="spike-stream-stats"
      >
        {t("spike.streamStats", {
          batches: summary?.batches ?? live.batches,
          items: summary?.items ?? live.items,
          first: Math.round((summary?.firstBatchMs ?? live.firstBatchMs ?? 0) * 10) / 10,
          elapsed: Math.round(summary?.elapsedMs ?? 0),
        })}
      </p>
      {summary ? (
        <div
          className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
          data-testid="spike-stream-summary"
          data-json={JSON.stringify(summary)}
        >
          cancelled: {String(summary.cancelled)} · skippedErrors: {summary.skippedErrors}
        </div>
      ) : null}
      {error ? (
        <Banner tone="danger" title={error.code}>
          {errorText(error)}
        </Banner>
      ) : null}
    </Card>
  );
}

function DragDropSpikeCard() {
  const [log, setLog] = useState<string>(t("spike.streamIdle"));
  const [paths, setPaths] = useState<string[]>([]);
  const [active, setActive] = useState(false);
  const [dragPath, setDragPath] = useState(defaultExePath);
  const [dragging, setDragging] = useState(false);
  const [dragLog, setDragLog] = useState<string>(t("spike.streamIdle"));

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload as
            | { type: "enter" | "over"; paths: string[]; position: { x: number; y: number } }
            | { type: "drop"; paths: string[]; position: { x: number; y: number } }
            | { type: "leave" };
          if (payload.type === "drop") {
            setActive(false);
            setPaths(payload.paths);
            setLog(`drop · ${payload.paths.length} path(s)`);
          } else if (payload.type === "enter" || payload.type === "over") {
            setActive(true);
            if (payload.type === "enter") setLog(`enter · ${payload.paths.length} path(s)`);
          } else {
            setActive(false);
            setLog("leave");
          }
        }),
      )
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch((err) => setLog(`drag listener error: ${String(err)}`));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const handleBrowserDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setActive(false);
    const names = Array.from(event.dataTransfer?.files ?? []).map((file) => file.name);
    setPaths(names);
    setLog(`drop (browser) · ${names.length} file(s)`);
  };

  const runningInTauri = isTauriRuntime();

  const startOsDrag = async () => {
    const path = dragPath.trim();
    if (!path) return;
    if (!runningInTauri) {
      setDragLog(t("spike.dragOutBrowserNote"));
      return;
    }
    setDragging(true);
    setDragLog(t("spike.streamRunning"));
    try {
      const result = await api.spikeStartDragOut([path]);
      setDragLog(t("spike.dragOutResult", { result }));
    } catch (error) {
      setDragLog(`drag error: ${errorText(toErrorEnvelope(error))}`);
    } finally {
      setDragging(false);
    }
  };

  return (
    <Card
      title={t("spike.dropTitle")}
      icon={<AlertTriangleIcon size={16} />}
      testId="spike-drop-card"
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: file drop zone accepts OS drag payloads; keyboard flows are covered by the icon/menu/stream controls and Phase 2 browsing actions */}
      <div
        data-testid="spike-drop-zone"
        onDragOver={(event) => {
          if (!runningInTauri) {
            event.preventDefault();
            setActive(true);
          }
        }}
        onDragLeave={() => setActive(false)}
        onDrop={runningInTauri ? undefined : handleBrowserDrop}
        className={`flex min-h-[96px] flex-col items-center justify-center gap-1 rounded-[var(--radius-lg)] border-2 border-dashed px-4 py-4 text-center transition-colors ${
          active
            ? "border-[var(--accent)] bg-[var(--accent-soft)]"
            : "border-[var(--border-strong)] bg-[var(--bg-subtle)]"
        }`}
      >
        <p className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
          {t("spike.dropHint")}
        </p>
        {!runningInTauri ? (
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("spike.dropBrowserNote")}
          </p>
        ) : null}
      </div>
      <div className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        <p>
          <span className="font-medium text-[var(--text-primary)]">{t("spike.dropLog")}:</span>{" "}
          <span data-testid="spike-drop-log">{log}</span>
        </p>
        {paths.length > 0 ? (
          <ul className="mt-1 max-h-24 list-disc overflow-auto pl-5 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {paths.slice(0, 20).map((path) => (
              <li key={path} className="break-all">
                {path}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="border-t border-[var(--border-subtle)] pt-2.5">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("spike.dragOutTitle")}
        </h3>
        <p className="mt-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {t("spike.dragOutBody")}
        </p>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <Input
            label={t("spike.dragOutPath")}
            value={dragPath}
            onChange={(event) => setDragPath(event.target.value)}
            inputSize="sm"
            className="min-w-[220px] flex-1"
          />
          <Button
            size="sm"
            variant="secondary"
            // The native drag must begin while the primary button is still down;
            // starting from click (after mouseup) makes OLE/GTK cancel immediately.
            onMouseDown={(event) => {
              if (event.button === 0 && !dragging && dragPath.trim()) {
                event.preventDefault();
                void startOsDrag();
              }
            }}
            onKeyDown={(event) => {
              if ((event.key === "Enter" || event.key === " ") && !dragging && dragPath.trim()) {
                event.preventDefault();
                void startOsDrag();
              }
            }}
            disabled={dragging || !dragPath.trim()}
            data-testid="spike-drag-out"
          >
            <PlayIcon size={13} />
            {t("spike.dragOutStart")}
          </Button>
        </div>
        <p
          className="mt-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          data-testid="spike-drag-out-log"
        >
          {dragLog}
        </p>
      </div>
    </Card>
  );
}
