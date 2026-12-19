import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef } from "react";
import { cn } from "@/lib/cn";

export interface ResizablePanelProps {
  /** Which side of the adjacent content the panel sits on. */
  side: "left" | "right";
  /** Current panel width in CSS pixels. */
  width: number;
  min: number;
  max: number;
  /** Called continuously while dragging or using arrow keys. */
  onResize: (width: number) => void;
  /** Called when a drag/keyboard resize ends (persist here). */
  onResizeEnd?: (width: number) => void;
  label: string;
  children: ReactNode;
  panelClassName?: string;
  className?: string;
}

const KEYBOARD_STEP = 16;
const KEYBOARD_STEP_LARGE = 48;

/**
 * Renders a resizable panel plus an accessible separator handle.
 * Layout: parent is a flex row; for `left` the panel+handle come first, for
 * `right` the handle+panel come last. Width is controlled by the parent.
 */
export function ResizablePanel({
  side,
  width,
  min,
  max,
  onResize,
  onResizeEnd,
  label,
  children,
  panelClassName,
  className,
}: ResizablePanelProps) {
  const draggingRef = useRef(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(width);
  const latestWidthRef = useRef(width);
  latestWidthRef.current = width;

  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    draggingRef.current = true;
    startXRef.current = event.clientX;
    startWidthRef.current = latestWidthRef.current;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const delta = event.clientX - startXRef.current;
    const next = clamp(
      side === "left" ? startWidthRef.current + delta : startWidthRef.current - delta,
    );
    latestWidthRef.current = next;
    onResize(next);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    onResizeEnd?.(latestWidthRef.current);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    const step = event.shiftKey ? KEYBOARD_STEP_LARGE : KEYBOARD_STEP;
    if (event.key === "ArrowLeft") next = latestWidthRef.current + (side === "left" ? -step : step);
    if (event.key === "ArrowRight")
      next = latestWidthRef.current + (side === "left" ? step : -step);
    if (event.key === "Home") next = min;
    if (event.key === "End") next = max;
    if (next === null) return;
    event.preventDefault();
    const clamped = clamp(next);
    latestWidthRef.current = clamped;
    onResize(clamped);
    onResizeEnd?.(clamped);
  };

  const handle = (
    // biome-ignore lint/a11y/useSemanticElements: focusable window-splitter separator pattern (WAI-ARIA window splitter) has no native HTML element equivalent
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onKeyDown={handleKeyDown}
      className="group relative w-1.5 shrink-0 cursor-col-resize touch-none bg-transparent focus-visible:outline-none"
    >
      <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[var(--border-subtle)] transition-colors group-hover:w-0.5 group-hover:bg-[var(--accent)] group-focus-visible:w-0.5 group-focus-visible:bg-[var(--accent)]" />
    </div>
  );

  const panel = (
    <div
      className={cn("flex min-h-0 shrink-0 flex-col overflow-hidden", panelClassName)}
      style={{ width }}
    >
      {children}
    </div>
  );

  return (
    <div className={cn("flex min-h-0 shrink-0", className)}>
      {side === "left" ? (
        <>
          {panel}
          {handle}
        </>
      ) : (
        <>
          {handle}
          {panel}
        </>
      )}
    </div>
  );
}
