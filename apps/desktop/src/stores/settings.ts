import { create } from "zustand";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { AppInfo, ErrorEnvelope, Settings } from "@/lib/ipc/types";
import { applyTheme } from "@/lib/theme";
import { useToastStore } from "@/stores/toast";

interface SettingsState {
  settings: Settings | null;
  appInfo: AppInfo | null;
  status: "idle" | "loading" | "ready" | "error";
  saving: boolean;
  loadError: ErrorEnvelope | null;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  update: (next: Settings) => Promise<boolean>;
  mutate: (updater: (current: Settings) => Settings) => Promise<boolean>;
  resetSection: (section?: string) => Promise<boolean>;
  setAppInfo: (info: AppInfo) => void;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: null,
  appInfo: null,
  status: "idle",
  saving: false,
  loadError: null,

  load: async () => {
    set({ status: "loading", loadError: null });
    try {
      const [appInfo, settings] = await Promise.all([api.getAppInfo(), api.getSettings()]);
      applyTheme(settings);
      set({ appInfo, settings, status: "ready", saving: false, loadError: null });
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set({ status: "error", loadError: envelope, saving: false });
      useToastStore.getState().pushError(envelope, t("toasts.errorTitle"));
    }
  },

  refresh: async () => {
    try {
      const settings = await api.getSettings();
      set({ settings });
      applyTheme(settings);
    } catch {
      // Keep the current settings on refresh failures.
    }
  },

  update: async (next) => {
    const previous = get().settings;
    // Optimistic apply for instant visual feedback; revert on failure.
    set({ settings: next, saving: true });
    applyTheme(next);
    try {
      const saved = await api.updateSettings(next);
      set({ settings: saved, saving: false });
      applyTheme(saved);
      return true;
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set({ settings: previous, saving: false });
      if (previous) applyTheme(previous);
      useToastStore.getState().pushError(envelope);
      return false;
    }
  },

  mutate: async (updater) => {
    const current = get().settings;
    if (!current) return false;
    const next = updater(structuredClone(current));
    return get().update(next);
  },

  resetSection: async (section) => {
    set({ saving: true });
    try {
      const settings = await api.resetSettings(section ?? null);
      set({ settings, saving: false });
      applyTheme(settings);
      useToastStore.getState().push({
        title: section ? t("toasts.resetSection") : t("toasts.resetAll"),
        tone: "success",
      });
      return true;
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set({ saving: false });
      useToastStore.getState().pushError(envelope);
      return false;
    }
  },

  setAppInfo: (info) => set({ appInfo: info }),
}));
