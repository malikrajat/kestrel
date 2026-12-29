// Phase 12.04 custom actions catalog + execution store.

import { create } from "zustand";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { ActionResult, CustomActionCatalog, ErrorEnvelope } from "@/lib/ipc/types";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";

export interface PendingActionRun {
  actionId: string;
  actionName: string;
  paths: string[];
  shellMode: boolean;
}

interface ActionsState {
  catalog: CustomActionCatalog | null;
  loaded: boolean;
  loading: boolean;
  error: ErrorEnvelope | null;
  lastHashResult: ActionResult | null;
  pendingConfirm: PendingActionRun | null;
  loadCatalog: (force?: boolean) => Promise<void>;
  runAction: (actionId: string, paths: string[]) => Promise<ActionResult | null>;
  requestRunAction: (actionId: string, paths: string[]) => Promise<ActionResult | null>;
  confirmPending: () => Promise<ActionResult | null>;
  cancelPending: () => void;
  closeHashResult: () => void;
}

export const useActionsStore = create<ActionsState>((set, get) => ({
  catalog: null,
  loaded: false,
  loading: false,
  error: null,
  lastHashResult: null,
  pendingConfirm: null,

  loadCatalog: async (force = false) => {
    if (get().loading) return;
    if (get().loaded && !force) return;
    set({ loading: true, error: null });
    try {
      const catalog = await api.listCustomActions();
      set({ catalog, loaded: true, loading: false, error: null });
    } catch (reason) {
      set({ loading: false, error: toErrorEnvelope(reason), loaded: true });
    }
  },

  runAction: async (actionId, paths) => {
    try {
      const result = await api.runCustomAction(actionId, paths);
      if (result.kind === "hashes") {
        set({ lastHashResult: result });
      } else if (result.message) {
        useToastStore.getState().push({
          title: result.message,
          tone: "info",
          durationMs: 2500,
        });
      }
      return result;
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason), t("actions.errors.runFailed"));
      return null;
    }
  },

  requestRunAction: async (actionId, paths) => {
    if (paths.length === 0) {
      useToastStore.getState().push({
        title: t("actions.errors.selectItems"),
        tone: "info",
        durationMs: 2000,
      });
      return null;
    }
    if (actionId.startsWith("builtin:")) {
      return get().runAction(actionId, paths);
    }
    if (!get().catalog) await get().loadCatalog(true);
    const action = get().catalog?.actions.find((item) => item.id === actionId);
    const settings = useSettingsStore.getState().settings;
    const requiresConfirm = Boolean(
      action?.confirmBeforeRun || settings?.actions.confirmExternalActions !== false,
    );
    if (action && requiresConfirm) {
      set({
        pendingConfirm: {
          actionId,
          actionName: action.name,
          paths: [...paths],
          shellMode: action.shellMode,
        },
      });
      return null;
    }
    return get().runAction(actionId, paths);
  },

  confirmPending: async () => {
    const pending = get().pendingConfirm;
    if (!pending) return null;
    set({ pendingConfirm: null });
    return get().runAction(pending.actionId, pending.paths);
  },

  cancelPending: () => set({ pendingConfirm: null }),

  closeHashResult: () => set({ lastHashResult: null }),
}));

export function resetActionsState(): void {
  useActionsStore.setState({
    catalog: null,
    loaded: false,
    loading: false,
    error: null,
    lastHashResult: null,
    pendingConfirm: null,
  });
}
