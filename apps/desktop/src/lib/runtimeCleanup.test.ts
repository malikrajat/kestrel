import { afterEach, describe, expect, it, vi } from "vitest";
import { resetPreviewState, usePreviewStore } from "@/stores/preview";
import { resetResourceState, useResourceStore } from "@/stores/resources";
import { installRuntimeMemoryGuards, releaseWindowMemory } from "./runtimeCleanup";

describe("runtime memory cleanup", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetPreviewState();
    resetResourceState();
  });

  it("drops reloadable preview cache on the periodic idle sweep and stops with cleanup", () => {
    vi.useFakeTimers();
    const cleanup = installRuntimeMemoryGuards();
    usePreviewStore.setState({
      quickLookOpen: false,
      cache: { "a|0|0": { status: "ready" } as never },
    });
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(usePreviewStore.getState().cache).toEqual({});

    // While Quick Look is open, the periodic sweep keeps documents.
    usePreviewStore.setState({
      quickLookOpen: true,
      cache: { "b|0|0": { status: "ready" } as never },
    });
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(usePreviewStore.getState().cache).toHaveProperty("b|0|0");

    cleanup();
    usePreviewStore.setState({ quickLookOpen: false });
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(usePreviewStore.getState().cache).toHaveProperty("b|0|0");
  });

  it("releases preview and resource caches on explicit window release", () => {
    usePreviewStore.setState({
      quickLookOpen: false,
      cache: { "a|0|0": { status: "ready" } as never },
    });
    useResourceStore.setState({
      icons: { "32|a": "data:image/png;base64,AA==" },
      thumbnails: {},
      overlays: {},
    });
    releaseWindowMemory();
    expect(usePreviewStore.getState().cache).toEqual({});
    expect(useResourceStore.getState().icons).toEqual({});
  });
});
