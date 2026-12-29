import { useCallback, useEffect, useRef } from "react";

export interface WindowPointerDragHandlers {
  onMove: (event: PointerEvent) => void;
  onEnd: () => void;
}

/**
 * Imperative window-level pointer drag helper. Registers pointermove,
 * pointerup, pointercancel, blur and Escape handlers, always removes them on
 * end/cancel, and cleans up any active drag when the component unmounts.
 */
export function useWindowPointerDrag(): {
  start: (handlers: WindowPointerDragHandlers) => void;
  stop: () => void;
} {
  const cleanupRef = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const start = useCallback(
    (handlers: WindowPointerDragHandlers) => {
      stop();
      const finish = () => {
        stop();
        handlers.onEnd();
      };
      const handleMove = (event: PointerEvent) => handlers.onMove(event);
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") finish();
      };
      cleanupRef.current = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("blur", finish);
        window.removeEventListener("keydown", handleKeyDown);
      };
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      window.addEventListener("blur", finish);
      window.addEventListener("keydown", handleKeyDown);
    },
    [stop],
  );

  return { start, stop };
}
