import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { useNetworkStore } from "@/stores/network";
import { resetPreviewState } from "@/stores/preview";

afterEach(() => {
  cleanup();
  resetPreviewState();
  useNetworkStore.getState().reset();
  try {
    localStorage.clear();
  } catch {
    // ignore
  }
});

if (typeof window !== "undefined") {
  // jsdom does not implement matchMedia, ResizeObserver, pointer capture or scrollIntoView.
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });

  if (!("ResizeObserver" in window)) {
    class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(window, "ResizeObserver", {
      writable: true,
      configurable: true,
      value: ResizeObserverMock,
    });
    Object.defineProperty(globalThis, "ResizeObserver", {
      writable: true,
      configurable: true,
      value: ResizeObserverMock,
    });
  }

  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
  const elementRecord = Element.prototype as unknown as Record<string, unknown>;
  // jsdom has no layout: back scroll offsets with real storage and make
  // scrollTo update them + emit scroll events so virtualizers behave like a browser.
  const scrollPositions = new WeakMap<Element, { top: number; left: number }>();
  const positionOf = (element: Element) => {
    let position = scrollPositions.get(element);
    if (!position) {
      position = { top: 0, left: 0 };
      scrollPositions.set(element, position);
    }
    return position;
  };
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get() {
      return positionOf(this).top;
    },
    set(value: number) {
      positionOf(this).top = Number.isFinite(value) ? Math.max(0, value) : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollLeft", {
    configurable: true,
    get() {
      return positionOf(this).left;
    },
    set(value: number) {
      positionOf(this).left = Number.isFinite(value) ? Math.max(0, value) : 0;
    },
  });
  elementRecord.scrollTo = function scrollTo(
    this: HTMLElement,
    options?: ScrollToOptions | number,
    y?: number,
  ) {
    const left = typeof options === "number" ? options : options?.left;
    const top = typeof options === "number" ? (y ?? 0) : options?.top;
    if (typeof left === "number") this.scrollLeft = left;
    if (typeof top === "number") this.scrollTop = top;
    this.dispatchEvent(new Event("scroll"));
  };
  // jsdom has no layout engine; give virtualizers a usable viewport size.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return 900;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return 600;
    },
  });
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = vi.fn();
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = vi.fn();
  }
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = vi.fn(() => false);
  }
  // jsdom does not implement canvas 2D; the spike panel tolerates a null context.
  if (typeof HTMLCanvasElement !== "undefined") {
    HTMLCanvasElement.prototype.getContext = vi.fn(
      () => null,
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  }
  const winRecord = window as unknown as Record<string, unknown>;
  if (typeof winRecord.requestAnimationFrame !== "function") {
    winRecord.requestAnimationFrame = (cb: FrameRequestCallback) =>
      setTimeout(() => cb(performance.now()), 16) as unknown as number;
    winRecord.cancelAnimationFrame = (id: number) => clearTimeout(id);
  }
}
