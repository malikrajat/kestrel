import { beforeEach, describe, expect, it } from "vitest";
import { api, IpcError, isTauriRuntime, toErrorEnvelope } from "./client";
import { createDefaultSettings, resetMockState } from "./mock";
import type { DirBatchEvent, Settings } from "./types";

describe("ipc client (browser mock backend)", () => {
  beforeEach(() => {
    resetMockState();
  });

  it("detects a non-Tauri environment", () => {
    expect(isTauriRuntime()).toBe(false);
  });

  it("returns app info and default settings", async () => {
    const info = await api.getAppInfo();
    expect(info.name).toBe("Kestrel");
    expect(info.bundleId).toBe("app.kestrel.desktop");
    expect(info.schemaVersion).toBe(1);
    const settings = await api.getSettings();
    expect(settings).toEqual(createDefaultSettings());
  });

  it("persists settings updates and returns normalized envelope on validation failure", async () => {
    const settings = await api.getSettings();
    const next: Settings = {
      ...settings,
      appearance: { ...settings.appearance, theme: "dark" },
      shell: { ...settings.shell, sidebarWidth: 320 },
    };
    const saved = await api.updateSettings(next);
    expect(saved.appearance.theme).toBe("dark");
    expect((await api.getSettings()).shell.sidebarWidth).toBe(320);

    const invalid: Settings = {
      ...saved,
      shell: { ...saved.shell, sidebarWidth: 5 },
    };
    await expect(api.updateSettings(invalid)).rejects.toMatchObject({
      name: "IpcError",
      envelope: {
        code: "INVALID_INPUT",
        message: "Settings validation failed.",
      },
    });
    try {
      await api.updateSettings(invalid);
    } catch (error) {
      expect(error).toBeInstanceOf(IpcError);
      expect((error as IpcError).envelope.detail).toContain("sidebarWidth");
    }
    // Nothing invalid was persisted.
    expect((await api.getSettings()).shell.sidebarWidth).toBe(320);
  });

  it("resets a section and everything", async () => {
    const settings = await api.getSettings();
    await api.updateSettings({
      ...settings,
      appearance: { ...settings.appearance, theme: "dark" },
      shell: { ...settings.shell, sidebarWidth: 400 },
    });
    const afterSection = await api.resetSettings("appearance");
    expect(afterSection.appearance.theme).toBe("system");
    expect(afterSection.shell.sidebarWidth).toBe(400);
    const afterAll = await api.resetSettings();
    expect(afterAll).toEqual(createDefaultSettings());
    await expect(api.resetSettings("bogus")).rejects.toMatchObject({
      envelope: { code: "INVALID_INPUT" },
    });
  });

  it("supports diagnostics and spike commands", async () => {
    const diag = await api.exportDiagnostics();
    expect(diag.path).toContain("kestrel-diagnostics");
    expect(diag.files).toBeGreaterThan(0);

    const icon = await api.spikeExtractIcon("C:\\Windows\\System32\\notepad.exe", 32);
    expect(icon.width).toBe(32);
    expect(icon.height).toBe(32);
    expect(icon.rgba).toHaveLength(32 * 32 * 4);
    expect(icon.source).toBe("mock");

    const verbs = await api.spikeListContextMenu(["a.txt"]);
    expect(verbs.some((verb) => verb.label === "Open")).toBe(true);
    expect(verbs.some((verb) => verb.isSeparator)).toBe(true);
    await expect(api.spikeInvokeContextMenu(["a.txt"], 1)).resolves.toBeNull();
    await expect(api.spikeStartDragOut(["C:\\tmp\\a.txt"])).resolves.toBe("copy");
    await expect(api.spikeStartDragOut([])).rejects.toMatchObject({
      envelope: { code: "INVALID_INPUT" },
    });
  });

  it("streams directory batches and reports summary", async () => {
    const batches: DirBatchEvent[] = [];
    const summary = await api.spikeStreamDirectory({
      path: "C:\\tmp",
      requestId: "req-1",
      batchSize: 200,
      onBatch: (event) => batches.push(event),
    });
    expect(summary.cancelled).toBe(false);
    expect(summary.items).toBe(600);
    expect(summary.batches).toBe(3);
    expect(batches).toHaveLength(3);
    expect(batches.every((batch) => batch.requestId === "req-1")).toBe(true);
    expect(batches[2]?.isFinal).toBe(true);
    expect(batches[0]?.isFinal).toBe(false);
    expect(batches.flatMap((batch) => batch.items)).toHaveLength(600);
  });

  it("cancels a directory stream cooperatively", async () => {
    const batches: DirBatchEvent[] = [];
    let cancelled = false;
    const summary = await api.spikeStreamDirectory({
      path: "C:\\tmp",
      requestId: "req-cancel",
      batchSize: 100,
      onBatch: (event) => {
        batches.push(event);
        if (!cancelled) {
          cancelled = true;
          void api.spikeCancelStream(event.requestId);
        }
      },
    });
    expect(summary.cancelled).toBe(true);
    expect(summary.items).toBeLessThan(600);
  });

  it("normalizes unknown errors into the stable envelope", () => {
    expect(toErrorEnvelope("boom")).toEqual({
      code: "INTERNAL",
      message: "An unexpected error occurred.",
      detail: "boom",
      retryable: false,
    });
    expect(toErrorEnvelope(new Error("bad"))).toMatchObject({
      code: "INTERNAL",
      detail: "bad",
    });
    expect(
      toErrorEnvelope({
        code: "NOT_FOUND",
        message: "Missing",
        detail: "os error 2",
        retryable: false,
        location: "C:\\x",
      }),
    ).toEqual({
      code: "NOT_FOUND",
      message: "Missing",
      detail: "os error 2",
      retryable: false,
      location: "C:\\x",
    });
  });
});
