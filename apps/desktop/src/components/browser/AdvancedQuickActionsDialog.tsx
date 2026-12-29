// Phase 14.04 Advanced Quick Actions: image crop/resize/rotate/markup with
// canvas annotation, PDF merge/split/extract/watermark and audio/video
// trim/convert (native PCM WAV + optional ffmpeg), all atomic with undo.

import { useEffect, useRef, useState } from "react";
import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Select,
  Spinner,
} from "@/components/ui";
import { DEFAULT_PEN_COLOR } from "@/config/colors";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { MediaToolsStatus, PdfOpResult } from "@/lib/ipc/types";
import { useBrowserStore } from "@/stores/browser";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function parentFolder(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index > 0 ? trimmed.slice(0, index) : trimmed;
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseRanges(text: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  for (const part of text.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(trimmed);
    if (!match) throw new Error(t("phase14.advanced.invalidRange", { value: trimmed }));
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (start === 0 || end < start)
      throw new Error(t("phase14.advanced.invalidRange", { value: trimmed }));
    ranges.push({ start, end });
  }
  return ranges;
}

function ResultBanner({
  message,
  undoId,
  onUndo,
}: {
  message: string;
  undoId?: string | null;
  onUndo?: () => void;
}) {
  return (
    <Banner tone="success" title={message} data-testid="advanced-result">
      {undoId && onUndo ? (
        <div className="mt-1">
          <Button size="sm" variant="secondary" data-testid="advanced-undo" onClick={onUndo}>
            {t("phase14.advanced.undo")}
          </Button>
        </div>
      ) : null}
    </Banner>
  );
}

function ImageAdvancedPanel({
  paths,
  onSuccess,
}: {
  paths: string[];
  onSuccess: (message: string, undoId?: string | null) => void;
}) {
  const [source, setSource] = useState(paths[0] ?? "");
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [format, setFormat] = useState("preserve");
  const [quality, setQuality] = useState(90);
  const [mode, setMode] = useState("copy");
  const [rotate, setRotate] = useState(0);
  const [resizeWidth, setResizeWidth] = useState("");
  const [resizeHeight, setResizeHeight] = useState("");
  const [resizeMode, setResizeMode] = useState("fit");
  const [cropX, setCropX] = useState("");
  const [cropY, setCropY] = useState("");
  const [cropW, setCropW] = useState("");
  const [cropH, setCropH] = useState("");
  const [penColor, setPenColor] = useState(DEFAULT_PEN_COLOR);
  const [brushSize, setBrushSize] = useState(4);
  const [dirtyMarkup, setDirtyMarkup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageElRef = useRef<HTMLImageElement | null>(null);
  const drawingRef = useRef(false);

  useEffect(() => {
    setSource(paths[0] ?? "");
  }, [paths]);

  useEffect(() => {
    if (!source.trim()) {
      setImageSrc(null);
      return;
    }
    let cancelled = false;
    setImageError(null);
    void api
      .getPreview(`adv-${Date.now()}`, source.trim())
      .then((doc) => {
        if (cancelled) return;
        if (doc.content && doc.content.type === "image") {
          setImageSrc(doc.content.dataUrl);
          setDirtyMarkup(false);
        } else if (doc.content && doc.content.type === "svg") {
          setImageSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(doc.content.svg)}`);
          setDirtyMarkup(false);
        } else if (doc.content && doc.content.type === "font") {
          setImageError(t("phase14.advanced.image.previewUnsupported"));
        } else {
          setImageError(t("phase14.advanced.image.previewUnsupported"));
        }
      })
      .catch((reason) => {
        if (cancelled) return;
        setImageError(toErrorEnvelope(reason).message);
      });
    return () => {
      cancelled = true;
    };
  }, [source]);

  const redrawBase = () => {
    const canvas = canvasRef.current;
    const img = imageElRef.current;
    if (!canvas || !img) return;
    const width = img.naturalWidth || 640;
    const height = img.naturalHeight || 480;
    const maxDisplay = 720;
    const scale = Math.min(1, maxDisplay / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  };

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    };
  };

  const applyTransform = async () => {
    if (!source.trim()) {
      setError(t("phase14.advanced.image.chooseImage"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.transformImage({
        inputPath: source.trim(),
        outputPath: "",
        format,
        quality: format === "png" ? null : quality,
        mode,
        rotate,
        resize:
          resizeWidth || resizeHeight
            ? {
                width: resizeWidth ? Number(resizeWidth) : null,
                height: resizeHeight ? Number(resizeHeight) : null,
                mode: resizeMode,
              }
            : null,
        crop:
          cropW && cropH
            ? {
                x: Number(cropX) || 0,
                y: Number(cropY) || 0,
                width: Number(cropW),
                height: Number(cropH),
              }
            : null,
      });
      onSuccess(
        t("phase14.advanced.image.saved", {
          path: result.path,
          width: result.width ?? 0,
          height: result.height ?? 0,
        }),
        result.undoId,
      );
      if (mode === "copy") {
        const browser = useBrowserStore.getState();
        const active = browser.tabs.find((tab) => tab.id === browser.activeTabId);
        if (active && active.location.provider === "local") void browser.refresh(active.id);
      }
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const saveMarkup = async () => {
    if (!source.trim()) {
      setError(t("phase14.advanced.image.chooseImage"));
      return;
    }
    const canvas = canvasRef.current;
    const dataUrl =
      canvas && dirtyMarkup && imageSrc ? canvas.toDataURL("image/png") : (imageSrc ?? "");
    if (!dataUrl) {
      setError(t("phase14.advanced.image.noImageData"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.saveImageData({
        sourcePath: source.trim(),
        outputPath: "",
        dataUrl,
        format,
        quality: format === "png" ? null : quality,
        mode,
        nameSuffix: "-annotated",
      });
      onSuccess(t("phase14.advanced.image.markupSaved", { path: result.path }), result.undoId);
      setDirtyMarkup(false);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="advanced-panel-image">
      <Input
        label={t("phase14.advanced.image.source")}
        data-testid="image-source-path"
        value={source}
        onChange={(event) => setSource(event.target.value)}
      />
      {error ? <Banner tone="danger" title={error} /> : null}
      {imageError ? (
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">{imageError}</p>
      ) : null}
      <div className="flex flex-wrap items-start gap-3">
        <div className="relative min-h-[180px] min-w-[240px] flex-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2">
          {imageSrc ? (
            <>
              <img
                ref={imageElRef}
                src={imageSrc}
                alt={t("phase14.advanced.image.previewAlt")}
                className="hidden"
                onLoad={redrawBase}
              />
              <canvas
                ref={canvasRef}
                data-testid="image-markup-canvas"
                onPointerDown={(event) => {
                  drawingRef.current = true;
                  setDirtyMarkup(true);
                  const ctx = canvasRef.current?.getContext("2d");
                  const start = point(event);
                  if (!ctx || !start) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  ctx.strokeStyle = penColor;
                  ctx.lineWidth = brushSize;
                  ctx.lineCap = "round";
                  ctx.lineJoin = "round";
                  ctx.beginPath();
                  ctx.moveTo(start.x, start.y);
                }}
                onPointerMove={(event) => {
                  if (!drawingRef.current) return;
                  const ctx = canvasRef.current?.getContext("2d");
                  const next = point(event);
                  if (!ctx || !next) return;
                  ctx.lineTo(next.x, next.y);
                  ctx.stroke();
                }}
                onPointerUp={(event) => {
                  drawingRef.current = false;
                  event.currentTarget.releasePointerCapture?.(event.pointerId);
                }}
                onPointerCancel={(event) => {
                  drawingRef.current = false;
                  event.currentTarget.releasePointerCapture?.(event.pointerId);
                }}
                onPointerLeave={() => {
                  drawingRef.current = false;
                }}
                className="block max-h-[260px] w-auto max-w-full cursor-crosshair touch-none rounded"
              />
            </>
          ) : (
            <div className="flex h-[180px] items-center justify-center text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("phase14.advanced.image.noPreview")}
            </div>
          )}
        </div>
        <div className="flex w-[260px] shrink-0 flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {[0, 90, 180, 270].map((angle) => (
              <Button
                key={angle}
                size="sm"
                variant={rotate === angle ? "primary" : "secondary"}
                data-testid={`image-rotate-${angle}`}
                onClick={() => setRotate(angle)}
              >
                {angle}°
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Input
              label={t("phase14.advanced.image.cropX")}
              data-testid="image-crop-x"
              type="number"
              min={0}
              value={cropX}
              onChange={(event) => setCropX(event.target.value)}
            />
            <Input
              label={t("phase14.advanced.image.cropY")}
              data-testid="image-crop-y"
              type="number"
              min={0}
              value={cropY}
              onChange={(event) => setCropY(event.target.value)}
            />
            <Input
              label={t("phase14.advanced.image.cropW")}
              data-testid="image-crop-w"
              type="number"
              min={0}
              value={cropW}
              onChange={(event) => setCropW(event.target.value)}
            />
            <Input
              label={t("phase14.advanced.image.cropH")}
              data-testid="image-crop-h"
              type="number"
              min={0}
              value={cropH}
              onChange={(event) => setCropH(event.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Input
              label={t("phase14.advanced.image.resizeW")}
              data-testid="image-resize-w"
              type="number"
              min={1}
              value={resizeWidth}
              onChange={(event) => setResizeWidth(event.target.value)}
            />
            <Input
              label={t("phase14.advanced.image.resizeH")}
              data-testid="image-resize-h"
              type="number"
              min={1}
              value={resizeHeight}
              onChange={(event) => setResizeHeight(event.target.value)}
            />
          </div>
          <Select
            label={t("phase14.advanced.image.resizeMode")}
            value={resizeMode}
            onValueChange={setResizeMode}
            options={[
              { value: "fit", label: t("phase14.advanced.image.resizeFit") },
              { value: "fill", label: t("phase14.advanced.image.resizeFill") },
            ]}
          />
          <div className="grid grid-cols-2 gap-2">
            <Select
              label={t("phase14.advanced.image.format")}
              data-testid="image-format"
              value={format}
              onValueChange={setFormat}
              options={[
                { value: "preserve", label: t("phase14.advanced.image.formatPreserve") },
                { value: "png", label: "PNG" },
                { value: "jpeg", label: "JPEG" },
                { value: "webp", label: "WebP" },
              ]}
            />
            <Select
              label={t("phase14.advanced.mode")}
              data-testid="image-mode"
              value={mode}
              onValueChange={setMode}
              options={[
                { value: "copy", label: t("phase14.advanced.modeCopy") },
                { value: "replace", label: t("phase14.advanced.modeReplace") },
              ]}
            />
          </div>
          <Input
            label={t("phase14.advanced.quality")}
            type="number"
            min={1}
            max={100}
            disabled={format === "png"}
            value={quality}
            onChange={(event) => setQuality(Number(event.target.value) || 90)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("phase14.advanced.image.pen")}
              <input
                type="color"
                value={penColor}
                aria-label={t("phase14.advanced.image.penColor")}
                onChange={(event) => setPenColor(event.target.value)}
                className="h-6 w-8 cursor-pointer rounded border border-[var(--border-strong)] bg-transparent"
              />
            </label>
            <Input
              label={t("phase14.advanced.image.brush")}
              type="number"
              min={1}
              max={40}
              value={brushSize}
              onChange={(event) => setBrushSize(Math.max(1, Number(event.target.value) || 1))}
            />
          </div>
          {mode === "replace" ? (
            <Banner tone="warning" title={t("phase14.advanced.replaceWarning")} />
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          data-testid="image-apply-transform"
          disabled={busy}
          onClick={() => void applyTransform()}
        >
          {busy ? <Spinner size={12} /> : null}
          {t("phase14.advanced.image.applyTransform")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          data-testid="image-save-markup"
          disabled={busy}
          onClick={() => void saveMarkup()}
        >
          {t("phase14.advanced.image.saveMarkup")}
        </Button>
        <Button
          size="sm"
          variant="subtle"
          data-testid="image-clear-markup"
          onClick={() => {
            redrawBase();
            setDirtyMarkup(false);
          }}
        >
          {t("phase14.advanced.image.clearMarkup")}
        </Button>
      </div>
    </div>
  );
}

function PdfAdvancedPanel({
  paths,
  onSuccess,
}: {
  paths: string[];
  onSuccess: (message: string, undoId?: string | null) => void;
}) {
  const pdfPaths = paths.filter((path) => path.toLowerCase().endsWith(".pdf"));
  const [operation, setOperation] = useState<"merge" | "split" | "extract" | "mark">("merge");
  const [mergeInputs, setMergeInputs] = useState(
    (pdfPaths.length > 0 ? pdfPaths : paths).join("\n"),
  );
  const [outputPath, setOutputPath] = useState(
    pdfPaths[0]
      ? `${parentFolder(pdfPaths[0])}/${baseName(pdfPaths[0]).replace(/\.pdf$/i, "")}-merged.pdf`
      : "",
  );
  const [splitInput, setSplitInput] = useState(pdfPaths[0] ?? "");
  const [splitDir, setSplitDir] = useState(pdfPaths[0] ? parentFolder(pdfPaths[0]) : "");
  const [splitRanges, setSplitRanges] = useState("");
  const [splitPrefix, setSplitPrefix] = useState("");
  const [extractInput, setExtractInput] = useState(pdfPaths[0] ?? "");
  const [extractPages, setExtractPages] = useState("1");
  const [extractOutput, setExtractOutput] = useState(
    pdfPaths[0]
      ? `${parentFolder(pdfPaths[0])}/${baseName(pdfPaths[0]).replace(/\.pdf$/i, "")}-pages.pdf`
      : "",
  );
  const [markInput, setMarkInput] = useState(pdfPaths[0] ?? "");
  const [markText, setMarkText] = useState("");
  const [markPageNumbers, setMarkPageNumbers] = useState(true);
  const [markDiagonal, setMarkDiagonal] = useState(true);
  const [markMode, setMarkMode] = useState("copy");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      let result: PdfOpResult;
      if (operation === "merge") {
        const inputs = splitLines(mergeInputs);
        result = await api.mergePdfs({ inputPaths: inputs, outputPath: outputPath.trim() });
      } else if (operation === "split") {
        const ranges = splitRanges.trim() ? parseRanges(splitRanges) : [];
        result = await api.splitPdf({
          inputPath: splitInput.trim(),
          outputDir: splitDir.trim(),
          namePrefix: splitPrefix.trim() || null,
          ranges,
          replace: false,
        });
      } else if (operation === "extract") {
        const pages = extractPages
          .split(",")
          .map((value) => Number(value.trim()))
          .filter((value) => Number.isInteger(value) && value > 0);
        result = await api.extractPdfPages({
          inputPath: extractInput.trim(),
          outputPath: extractOutput.trim(),
          pages,
          replace: false,
        });
      } else {
        result = await api.markPdf({
          inputPath: markInput.trim(),
          outputPath: "",
          text: markText,
          pageNumbers: markPageNumbers,
          mode: markMode,
          diagonal: markDiagonal,
        });
      }
      const summary =
        operation === "merge"
          ? t("phase14.advanced.pdf.merged", { path: result.paths[0] ?? "", pages: result.pages })
          : operation === "split"
            ? t("phase14.advanced.pdf.split", { count: result.paths.length, pages: result.pages })
            : operation === "extract"
              ? t("phase14.advanced.pdf.extracted", {
                  path: result.paths[0] ?? "",
                  pages: result.pages,
                })
              : t("phase14.advanced.pdf.marked", { path: result.paths[0] ?? "" });
      onSuccess(summary, result.undoIds[0] ?? null);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="advanced-panel-pdf">
      {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
      <div
        className="flex flex-wrap gap-1.5"
        role="group"
        aria-label={t("phase14.advanced.pdf.operation")}
      >
        {(["merge", "split", "extract", "mark"] as const).map((item) => (
          <Button
            key={item}
            size="sm"
            variant={operation === item ? "primary" : "secondary"}
            data-testid={`pdf-op-${item}`}
            onClick={() => setOperation(item)}
          >
            {t(`phase14.advanced.pdf.ops.${item}`)}
          </Button>
        ))}
      </div>
      {error ? <Banner tone="danger" title={error} /> : null}
      {operation === "merge" ? (
        <>
          <Input
            label={t("phase14.advanced.pdf.inputs")}
            data-testid="pdf-merge-inputs"
            value={mergeInputs}
            onChange={(event) => setMergeInputs(event.target.value)}
          />
          <Input
            label={t("phase14.advanced.pdf.output")}
            data-testid="pdf-merge-output"
            value={outputPath}
            onChange={(event) => setOutputPath(event.target.value)}
          />
        </>
      ) : null}
      {operation === "split" ? (
        <>
          <Input
            label={t("phase14.advanced.pdf.input")}
            data-testid="pdf-split-input"
            value={splitInput}
            onChange={(event) => setSplitInput(event.target.value)}
          />
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Input
              label={t("phase14.advanced.pdf.outputDir")}
              data-testid="pdf-split-dir"
              value={splitDir}
              onChange={(event) => setSplitDir(event.target.value)}
            />
            <Input
              label={t("phase14.advanced.pdf.namePrefix")}
              data-testid="pdf-split-prefix"
              value={splitPrefix}
              onChange={(event) => setSplitPrefix(event.target.value)}
            />
          </div>
          <Input
            label={t("phase14.advanced.pdf.ranges")}
            data-testid="pdf-split-ranges"
            placeholder="1-2, 3"
            value={splitRanges}
            onChange={(event) => setSplitRanges(event.target.value)}
          />
        </>
      ) : null}
      {operation === "extract" ? (
        <>
          <Input
            label={t("phase14.advanced.pdf.input")}
            data-testid="pdf-extract-input"
            value={extractInput}
            onChange={(event) => setExtractInput(event.target.value)}
          />
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Input
              label={t("phase14.advanced.pdf.pages")}
              data-testid="pdf-extract-pages"
              placeholder="1, 3"
              value={extractPages}
              onChange={(event) => setExtractPages(event.target.value)}
            />
            <Input
              label={t("phase14.advanced.pdf.output")}
              data-testid="pdf-extract-output"
              value={extractOutput}
              onChange={(event) => setExtractOutput(event.target.value)}
            />
          </div>
        </>
      ) : null}
      {operation === "mark" ? (
        <>
          <Input
            label={t("phase14.advanced.pdf.input")}
            data-testid="pdf-mark-input"
            value={markInput}
            onChange={(event) => setMarkInput(event.target.value)}
          />
          <Input
            label={t("phase14.advanced.pdf.watermarkText")}
            data-testid="pdf-mark-text"
            value={markText}
            onChange={(event) => setMarkText(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-4">
            <Checkbox
              label={t("phase14.advanced.pdf.pageNumbers")}
              data-testid="pdf-mark-page-numbers"
              checked={markPageNumbers}
              onCheckedChange={(checked) => setMarkPageNumbers(checked === true)}
            />
            <Checkbox
              label={t("phase14.advanced.pdf.diagonal")}
              checked={markDiagonal}
              onCheckedChange={(checked) => setMarkDiagonal(checked === true)}
            />
          </div>
          <Select
            label={t("phase14.advanced.mode")}
            data-testid="pdf-mark-mode"
            value={markMode}
            onValueChange={setMarkMode}
            options={[
              { value: "copy", label: t("phase14.advanced.modeCopy") },
              { value: "replace", label: t("phase14.advanced.modeReplace") },
            ]}
          />
          {markMode === "replace" ? (
            <Banner tone="warning" title={t("phase14.advanced.replaceWarning")} />
          ) : null}
        </>
      ) : null}
      <div>
        <Button
          size="sm"
          variant="primary"
          data-testid="pdf-run"
          disabled={busy}
          onClick={() => void run()}
        >
          {busy ? <Spinner size={12} /> : null}
          {t(`phase14.advanced.pdf.ops.${operation}`)}
        </Button>
      </div>
    </div>
  );
}

function MediaAdvancedPanel({
  paths,
  onSuccess,
}: {
  paths: string[];
  onSuccess: (message: string, undoId?: string | null) => void;
}) {
  const [inputPath, setInputPath] = useState(paths[0] ?? "");
  const [status, setStatus] = useState<MediaToolsStatus | null>(null);
  const [mode, setMode] = useState("copy");
  const [startMs, setStartMs] = useState(0);
  const [endMs, setEndMs] = useState(5000);
  const [reencode, setReencode] = useState(false);
  const [trimOutput, setTrimOutput] = useState("");
  const [targetFormat, setTargetFormat] = useState("mp3");
  const [convertOutput, setConvertOutput] = useState("");
  const [quality, setQuality] = useState(80);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api
      .mediaToolsStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  const runTrim = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.trimMedia({
        inputPath: inputPath.trim(),
        outputPath: trimOutput.trim(),
        startMs: Math.max(0, startMs),
        endMs: Math.max(0, endMs),
        mode,
        reencode,
        quality: null,
      });
      onSuccess(
        t("phase14.advanced.media.trimmed", { path: result.path, detail: result.detail ?? "" }),
        result.undoId,
      );
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const runConvert = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.convertMedia({
        inputPath: inputPath.trim(),
        outputPath: convertOutput.trim(),
        targetFormat: targetFormat.trim(),
        quality,
        mode,
      });
      onSuccess(
        t("phase14.advanced.media.converted", { path: result.path, format: targetFormat }),
        result.undoId,
      );
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="advanced-panel-media">
      <div
        data-testid="media-ffmpeg-status"
        className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
      >
        {status?.ffmpegAvailable
          ? t("phase14.advanced.media.ffmpegAvailable", { path: status.ffmpegPath ?? "ffmpeg" })
          : t("phase14.advanced.media.ffmpegMissing")}
      </div>
      <Input
        label={t("phase14.advanced.media.input")}
        data-testid="media-input"
        value={inputPath}
        onChange={(event) => setInputPath(event.target.value)}
      />
      <div className="grid grid-cols-2 gap-3">
        <Select
          label={t("phase14.advanced.mode")}
          data-testid="media-mode"
          value={mode}
          onValueChange={setMode}
          options={[
            { value: "copy", label: t("phase14.advanced.modeCopy") },
            { value: "replace", label: t("phase14.advanced.modeReplace") },
          ]}
        />
        <Input
          label={t("phase14.advanced.quality")}
          type="number"
          min={1}
          max={100}
          value={quality}
          onChange={(event) => setQuality(Number(event.target.value) || 80)}
        />
      </div>
      {error ? <Banner tone="danger" title={error} /> : null}
      {mode === "replace" ? (
        <Banner tone="warning" title={t("phase14.advanced.replaceWarning")} />
      ) : null}
      <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.advanced.media.trimHeading")}
        </h3>
        <div className="grid grid-cols-2 gap-3">
          <Input
            label={t("phase14.advanced.media.startMs")}
            data-testid="media-start-ms"
            type="number"
            min={0}
            value={startMs}
            onChange={(event) => setStartMs(Number(event.target.value) || 0)}
          />
          <Input
            label={t("phase14.advanced.media.endMs")}
            data-testid="media-end-ms"
            type="number"
            min={0}
            value={endMs}
            onChange={(event) => setEndMs(Number(event.target.value) || 0)}
          />
        </div>
        <Input
          label={t("phase14.advanced.media.outputOptional")}
          data-testid="media-trim-output"
          value={trimOutput}
          onChange={(event) => setTrimOutput(event.target.value)}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Checkbox
            label={t("phase14.advanced.media.reencode")}
            data-testid="media-reencode"
            checked={reencode}
            onCheckedChange={(checked) => setReencode(checked === true)}
          />
          <Button
            size="sm"
            variant="primary"
            data-testid="media-trim-run"
            disabled={busy}
            onClick={() => void runTrim()}
          >
            {busy ? <Spinner size={12} /> : null}
            {t("phase14.advanced.media.trim")}
          </Button>
        </div>
      </section>
      <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.advanced.media.convertHeading")}
        </h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Select
            label={t("phase14.advanced.media.targetFormat")}
            data-testid="media-target-format"
            value={targetFormat}
            onValueChange={setTargetFormat}
            options={["mp3", "wav", "ogg", "flac", "m4a", "mp4", "webm", "mkv", "gif"].map(
              (value) => ({ value, label: value.toUpperCase() }),
            )}
          />
          <Input
            label={t("phase14.advanced.media.outputOptional")}
            data-testid="media-convert-output"
            value={convertOutput}
            onChange={(event) => setConvertOutput(event.target.value)}
          />
        </div>
        <div>
          <Button
            size="sm"
            variant="primary"
            data-testid="media-convert-run"
            disabled={busy}
            onClick={() => void runConvert()}
          >
            {busy ? <Spinner size={12} /> : null}
            {t("phase14.advanced.media.convert")}
          </Button>
        </div>
      </section>
    </div>
  );
}

export function AdvancedQuickActionsDialog() {
  const action = useUiStore((state) => state.advancedAction);
  const close = useUiStore((state) => state.closeAdvancedAction);
  const [result, setResult] = useState<{ message: string; undoId?: string | null } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new action request clears the previous result
  useEffect(() => {
    setResult(null);
  }, [action]);

  if (!action) return null;
  const kind = action.kind === "markup" ? "image" : action.kind;
  const title =
    kind === "image"
      ? t("phase14.advanced.imageTitle")
      : kind === "pdf"
        ? t("phase14.advanced.pdfTitle")
        : t("phase14.advanced.mediaTitle");
  const description =
    kind === "image"
      ? t("phase14.advanced.imageDescription")
      : kind === "pdf"
        ? t("phase14.advanced.pdfDescription")
        : t("phase14.advanced.mediaDescription");

  const onSuccess = (message: string, undoId?: string | null) => {
    setResult({ message, undoId });
    useToastStore.getState().push({
      title: message,
      tone: "success",
      durationMs: 3000,
    });
    const browser = useBrowserStore.getState();
    const active = browser.tabs.find((item) => item.id === browser.activeTabId);
    if (active && active.location.provider === "local") void browser.refresh(active.id);
  };

  const undo = async () => {
    if (!result?.undoId) return;
    try {
      const undoResult = await api.undoPowerAction(result.undoId);
      setResult(null);
      useToastStore.getState().push({
        title: undoResult.message,
        tone: "success",
        durationMs: 2400,
      });
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  };

  return (
    <Dialog
      open={action !== null}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={title}
        description={description}
        size="xl"
        data-testid="advanced-actions-dialog"
      >
        <div className="scroll-area min-h-0 flex-1 overflow-auto px-5 py-4">
          {result ? (
            <div className="mb-3">
              <ResultBanner
                message={result.message}
                undoId={result.undoId}
                onUndo={() => void undo()}
              />
            </div>
          ) : null}
          {kind === "image" ? (
            <ImageAdvancedPanel paths={action.paths} onSuccess={onSuccess} />
          ) : null}
          {kind === "pdf" ? <PdfAdvancedPanel paths={action.paths} onSuccess={onSuccess} /> : null}
          {kind === "media" ? (
            <MediaAdvancedPanel paths={action.paths} onSuccess={onSuccess} />
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <Button size="sm" variant="secondary" onClick={close}>
            {t("common.close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
