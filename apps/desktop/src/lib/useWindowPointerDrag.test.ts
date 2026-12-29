import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useWindowPointerDrag } from "./useWindowPointerDrag";

function dispatchPointer(type: string) {
  window.dispatchEvent(new Event(type));
}

describe("useWindowPointerDrag", () => {
  it("forwards pointer moves and ends once on pointercancel", () => {
    const { result } = renderHook(() => useWindowPointerDrag());
    const onMove = vi.fn();
    const onEnd = vi.fn();

    act(() => result.current.start({ onMove, onEnd }));
    dispatchPointer("pointermove");
    expect(onMove).toHaveBeenCalledTimes(1);

    act(() => dispatchPointer("pointercancel"));
    expect(onEnd).toHaveBeenCalledTimes(1);

    dispatchPointer("pointermove");
    dispatchPointer("pointerup");
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("ends on blur and Escape and cleans up on unmount", () => {
    const { result, unmount } = renderHook(() => useWindowPointerDrag());
    const onEnd = vi.fn();

    act(() => result.current.start({ onMove: vi.fn(), onEnd }));
    act(() => window.dispatchEvent(new Event("blur")));
    expect(onEnd).toHaveBeenCalledTimes(1);

    onEnd.mockClear();
    act(() => result.current.start({ onMove: vi.fn(), onEnd }));
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onEnd).toHaveBeenCalledTimes(1);

    onEnd.mockClear();
    act(() => result.current.start({ onMove: vi.fn(), onEnd }));
    unmount();
    dispatchPointer("pointerup");
    expect(onEnd).not.toHaveBeenCalled();
  });
});
