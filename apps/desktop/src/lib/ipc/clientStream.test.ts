import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./client";
import type { DirEntryBatchEvent } from "./types";

const callbacks = new Map<number, (payload: unknown) => void>();
let nextCallbackId = 1;

function installTauriInvoke(invoke: (cmd: string, args: Record<string, unknown>) => unknown) {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {
      transformCallback: (callback: (payload: unknown) => void, once?: boolean) => {
        const id = nextCallbackId++;
        callbacks.set(id, (payload) => {
          if (once) callbacks.delete(id);
          callback(payload);
        });
        return id;
      },
      unregisterCallback: (id: number) => {
        callbacks.delete(id);
      },
      invoke,
      callbacks,
      runCallback: (id: number, payload: unknown) => callbacks.get(id)?.(payload),
    },
  });
}

const summary = {
  items: 15,
  batches: 1,
  cancelled: false,
  skippedErrors: 0,
  elapsedMs: 2,
  firstBatchMs: 1,
};

const makeEntry = (name: string) => ({
  id: name,
  location: { provider: "local", path: "C:\\tmp", display: "C:\\tmp" },
  name,
  kind: "file",
});

describe("listDirectoryStream channel delivery", () => {
  afterEach(() => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    callbacks.clear();
  });

  it("waits for a final batch delivered asynchronously after the command resolves", async () => {
    installTauriInvoke((cmd, args) => {
      if (cmd !== "list_directory_stream") return Promise.resolve(null);
      const channel = args.onBatch as { id: number };
      // Simulate Tauri 2.13's >8 KiB channel path where the fetch-based message
      // arrives after the command promise resolves (and the end marker can even
      // be delivered before the fetched batch).
      setTimeout(() => {
        const callback = callbacks.get(channel.id);
        callback?.({ end: true, index: 1 });
        callback?.({
          message: {
            requestId: "req-late",
            entries: [makeEntry("late.txt")],
            isFinal: true,
          },
          index: 0,
        });
      }, 15);
      return Promise.resolve(summary);
    });
    const batches: DirEntryBatchEvent[] = [];
    const result = await api.listDirectoryStream({
      path: "C:\\tmp",
      requestId: "req-late",
      batchSize: 256,
      onBatch: (event) => batches.push(event),
    });
    expect(result.items).toBe(15);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.isFinal).toBe(true);
    expect(batches[0]?.entries.map((entry) => entry.name)).toEqual(["late.txt"]);
  });

  it("does not wait when the summary has no items or was cancelled", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ ...summary, items: 0, batches: 0 })
      .mockResolvedValueOnce({ ...summary, cancelled: true });
    installTauriInvoke(invoke);
    const batches: DirEntryBatchEvent[] = [];
    const empty = await api.listDirectoryStream({
      path: "C:\\tmp",
      requestId: "req-empty",
      batchSize: 256,
      onBatch: (event) => batches.push(event),
    });
    expect(empty.items).toBe(0);
    expect(batches).toHaveLength(0);

    const cancelled = await api.listDirectoryStream({
      path: "C:\\tmp",
      requestId: "req-cancel",
      batchSize: 256,
      onBatch: (event) => batches.push(event),
    });
    expect(cancelled.cancelled).toBe(true);
    expect(batches).toHaveLength(0);
  });
});
