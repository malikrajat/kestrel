import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/ipc/client";
import { resetMockState } from "@/lib/ipc/mock";
import { mockFsHome } from "@/lib/ipc/mock_fs";
import type { PreviewDocument } from "@/lib/ipc/types";
import { previewKey, resetPreviewState, usePreviewStore } from "@/stores/preview";

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fakeDoc(path: string, text = "hello"): PreviewDocument {
  return {
    status: "ready",
    kind: "text",
    path,
    name: path.split(/[\\/]/).pop() ?? path,
    metadata: {},
    content: {
      type: "text",
      text,
      encoding: "UTF-8",
      language: "plaintext",
      lineCount: 1,
      totalBytes: text.length,
    },
    truncated: false,
    cacheHit: false,
  };
}

describe("Phase 7 preview store", () => {
  beforeEach(() => {
    resetMockState();
    resetPreviewState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetMockState();
    resetPreviewState();
  });

  it("debounces and cancels stale requests per slot", async () => {
    const spy = vi.spyOn(api, "getPreview");
    usePreviewStore.getState().requestPreview("pane", { path: "C:\\a.txt" }, { debounceMs: 25 });
    usePreviewStore.getState().requestPreview("pane", { path: "C:\\b.txt" }, { debounceMs: 25 });
    await wait(70);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toBe("C:\\b.txt");
    expect(usePreviewStore.getState().slots.pane?.target.path).toBe("C:\\b.txt");
    await vi.waitFor(() => expect(usePreviewStore.getState().slots.pane?.status).toBe("ready"));
    expect(usePreviewStore.getState().slots.pane?.document?.path).toBe("C:\\b.txt");
  });

  it("drops stale responses when selection changes rapidly", async () => {
    const resolvers: Array<{ path: string; resolve: (doc: PreviewDocument) => void }> = [];
    vi.spyOn(api, "getPreview").mockImplementation(
      (_requestId, path) =>
        new Promise<PreviewDocument>((resolve) => {
          resolvers.push({ path, resolve });
        }),
    );
    const cancelSpy = vi.spyOn(api, "cancelPreview").mockResolvedValue(true);
    usePreviewStore.getState().requestPreview("pane", { path: "C:\\one.txt" });
    usePreviewStore.getState().requestPreview("pane", { path: "C:\\two.txt" });
    expect(resolvers.map((item) => item.path)).toEqual(["C:\\one.txt", "C:\\two.txt"]);
    expect(cancelSpy).toHaveBeenCalled();
    resolvers[1]?.resolve(fakeDoc("C:\\two.txt", "two"));
    await vi.waitFor(() => expect(usePreviewStore.getState().slots.pane?.status).toBe("ready"));
    // Late stale result from the first request must be ignored.
    resolvers[0]?.resolve(fakeDoc("C:\\one.txt", "one"));
    await wait(10);
    expect(usePreviewStore.getState().slots.pane?.document?.path).toBe("C:\\two.txt");
    expect(usePreviewStore.getState().cache[previewKey({ path: "C:\\two.txt" })]).toBeTruthy();
    expect(usePreviewStore.getState().cache[previewKey({ path: "C:\\one.txt" })]).toBeUndefined();
  });

  it("serves cached documents, prefetches neighbors and invalidates by path", async () => {
    const spy = vi.spyOn(api, "getPreview");
    const target = { path: `${mockFsHome()}/Documents/notes.txt`, modifiedMs: 5, size: 10 };
    const first = await usePreviewStore.getState().loadPreview(target);
    const second = await usePreviewStore.getState().loadPreview(target);
    expect(first?.status).toBe("ready");
    expect(second?.content).toEqual(first?.content);
    expect(spy).toHaveBeenCalledTimes(1);

    const prefetched = { path: `${mockFsHome()}/Documents/photo2.png`, modifiedMs: 6, size: 11 };
    usePreviewStore.getState().prefetchPreview(prefetched);
    await vi.waitFor(() =>
      expect(usePreviewStore.getState().cache[previewKey(prefetched)]).toBeTruthy(),
    );
    usePreviewStore.getState().prefetchPreview(prefetched);
    await wait(10);
    expect(spy).toHaveBeenCalledTimes(2);

    usePreviewStore.getState().invalidatePath(target.path);
    expect(usePreviewStore.getState().cache[previewKey(target)]).toBeUndefined();
    await usePreviewStore.getState().loadPreview(target);
    expect(spy).toHaveBeenCalledTimes(3);
    usePreviewStore.getState().clearCache();
    expect(Object.keys(usePreviewStore.getState().cache)).toHaveLength(0);
  });

  it("bounds the preview cache by bytes as well as entry count", async () => {
    const payload = "x".repeat(2 * 1024 * 1024);
    vi.spyOn(api, "getPreview").mockImplementation((_requestId, path) =>
      Promise.resolve(fakeDoc(path, payload)),
    );
    const paths = Array.from({ length: 10 }, (_, index) => `C:\\big-${index}.txt`);
    for (const path of paths) {
      await usePreviewStore.getState().loadPreview({ path });
    }
    const cache = usePreviewStore.getState().cache;
    // 10 docs x ~4 MiB > 32 MiB budget: the oldest entries are evicted while
    // the newest ones stay cached.
    expect(Object.keys(cache).length).toBeLessThan(10);
    expect(cache[previewKey({ path: paths[0] ?? "" })]).toBeUndefined();
    expect(cache[previewKey({ path: paths[9] ?? "" })]).toBeTruthy();
  });

  it("skips neighbor prefetch while the window is hidden", () => {
    const spy = vi.spyOn(api, "getPreview");
    const original = document.visibilityState;
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    try {
      usePreviewStore.getState().prefetchPreview({ path: "C:\\hidden.png" });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: original });
    }
  });

  it("does not retain a single preview larger than the per-entry budget", async () => {
    const huge = "y".repeat(7 * 1024 * 1024);
    vi.spyOn(api, "getPreview").mockImplementation((_requestId, path) =>
      Promise.resolve(fakeDoc(path, huge)),
    );
    const loaded = await usePreviewStore.getState().loadPreview({ path: "C:\\huge.txt" });
    expect(loaded?.status).toBe("ready");
    expect(usePreviewStore.getState().cache[previewKey({ path: "C:\\huge.txt" })]).toBeUndefined();
  });

  it("rotates images with undo and refreshes active preview slots", async () => {
    const imagePath = `${mockFsHome()}/Documents/photo2.png`;
    const target = { path: imagePath, modifiedMs: 1, size: 1 };
    usePreviewStore.getState().requestPreview("pane", target);
    await vi.waitFor(() => expect(usePreviewStore.getState().slots.pane?.status).toBe("ready"));
    const before = usePreviewStore.getState().slots.pane?.document?.content;
    expect(before?.type).toBe("image");
    const beforeUrl = before?.type === "image" ? decodeURIComponent(before.dataUrl) : "";
    expect(beforeUrl).toContain("· 0°");

    const rotated = await usePreviewStore.getState().rotateImage(imagePath, "right", "overwrite");
    expect(rotated?.undoId).toBeTruthy();
    expect(usePreviewStore.getState().rotateUndoStack).toHaveLength(1);
    await vi.waitFor(() => {
      const content = usePreviewStore.getState().slots.pane?.document?.content;
      expect(content?.type).toBe("image");
      if (content?.type === "image") {
        expect(decodeURIComponent(content.dataUrl)).toContain("· 90°");
      }
    });

    // Save a copy creates a sibling and does not add an undo entry.
    const copy = await usePreviewStore.getState().rotateImage(imagePath, "left", "copy");
    expect(copy?.path).toContain(" - Rotated");
    expect(usePreviewStore.getState().rotateUndoStack).toHaveLength(1);

    expect(await usePreviewStore.getState().undoLastRotate()).toBe(true);
    expect(usePreviewStore.getState().rotateUndoStack).toHaveLength(0);
    await vi.waitFor(() => {
      const content = usePreviewStore.getState().slots.pane?.document?.content;
      expect(content?.type).toBe("image");
      if (content?.type === "image") {
        expect(decodeURIComponent(content.dataUrl)).toContain("· 0°");
      }
    });
  });
});
