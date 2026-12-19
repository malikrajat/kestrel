import { beforeEach, describe, expect, it } from "vitest";
import { api } from "@/lib/ipc/client";
import { createDefaultSettings, resetMockState } from "@/lib/ipc/mock";
import { useSettingsStore } from "./settings";
import { useToastStore } from "./toast";

describe("settings store", () => {
  beforeEach(() => {
    resetMockState();
    useToastStore.getState().clear();
    useSettingsStore.setState({
      settings: null,
      appInfo: null,
      status: "idle",
      saving: false,
      loadError: null,
    });
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-density");
    document.documentElement.removeAttribute("style");
  });

  it("loads app info and settings, then applies theme", async () => {
    await useSettingsStore.getState().load();
    const state = useSettingsStore.getState();
    expect(state.status).toBe("ready");
    expect(state.appInfo?.name).toBe("Kestrel");
    expect(state.settings).toEqual(createDefaultSettings());
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.density).toBe("comfortable");
  });

  it("applies theme, density, accent and font scale live on update", async () => {
    await useSettingsStore.getState().load();
    const ok = await useSettingsStore.getState().update({
      ...createDefaultSettings(),
      appearance: {
        ...createDefaultSettings().appearance,
        theme: "dark",
        density: "compact",
        accent: "#ff5500",
        fontScale: 1.25,
        reducedMotion: "reduce",
      },
    });
    expect(ok).toBe(true);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.density).toBe("compact");
    expect(document.documentElement.dataset.reducedMotion).toBe("reduce");
    expect(document.documentElement.style.getPropertyValue("--accent-user")).toBe("#ff5500");
    expect(document.documentElement.style.getPropertyValue("--font-scale")).toBe("1.25");
    expect((await api.getSettings()).appearance.theme).toBe("dark");
  });

  it("mutate persists shell changes", async () => {
    await useSettingsStore.getState().load();
    const ok = await useSettingsStore.getState().mutate((current) => ({
      ...current,
      shell: { ...current.shell, previewPaneOpen: true, sidebarWidth: 300 },
    }));
    expect(ok).toBe(true);
    expect(useSettingsStore.getState().settings?.shell.previewPaneOpen).toBe(true);
    expect(useSettingsStore.getState().settings?.shell.sidebarWidth).toBe(300);
    expect((await api.getSettings()).shell.sidebarWidth).toBe(300);
  });

  it("reverts optimistic updates and shows a toast when validation fails", async () => {
    await useSettingsStore.getState().load();
    const before = useSettingsStore.getState().settings;
    if (!before) throw new Error("settings should be loaded");
    const bad = structuredClone(before);
    bad.shell.sidebarWidth = 1;
    const ok = await useSettingsStore.getState().update(bad);
    expect(ok).toBe(false);
    expect(useSettingsStore.getState().settings).toEqual(before);
    expect(useSettingsStore.getState().saving).toBe(false);
    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.tone).toBe("danger");
    expect(toasts[0]?.description).toContain("INVALID_INPUT");
  });

  it("resetSection resets only the requested section or everything", async () => {
    await useSettingsStore.getState().load();
    await useSettingsStore.getState().mutate((current) => ({
      ...current,
      appearance: { ...current.appearance, theme: "dark" },
      shell: { ...current.shell, sidebarWidth: 404 },
    }));
    await useSettingsStore.getState().resetSection("appearance");
    expect(useSettingsStore.getState().settings?.appearance.theme).toBe("system");
    expect(useSettingsStore.getState().settings?.shell.sidebarWidth).toBe(404);
    await useSettingsStore.getState().resetSection();
    expect(useSettingsStore.getState().settings).toEqual(createDefaultSettings());
  });
});
