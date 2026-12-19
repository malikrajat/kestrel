// Phase 9 platform integration state: normalized capabilities, OS appearance,
// WSL distributions and detected terminals. The UI reads feature flags from
// here instead of branching on the host operating system directly.

import { create } from "zustand";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  EditorInfo,
  PlatformCapabilities,
  SystemAppearance,
  TerminalInfo,
  WslDiscovery,
} from "@/lib/ipc/types";
import { setSystemAccent } from "@/lib/theme";

interface PlatformState {
  capabilities: PlatformCapabilities | null;
  appearance: SystemAppearance | null;
  terminals: TerminalInfo[];
  editors: EditorInfo[];
  wsl: WslDiscovery | null;
  wslLoading: boolean;
  loaded: boolean;
  load: () => Promise<void>;
  refreshAppearance: () => Promise<void>;
  refreshWsl: () => Promise<void>;
  refreshTerminals: () => Promise<void>;
  refreshEditors: () => Promise<void>;
}

export const usePlatformStore = create<PlatformState>((set, get) => ({
  capabilities: null,
  appearance: null,
  terminals: [],
  editors: [],
  wsl: null,
  wslLoading: false,
  loaded: false,

  load: async () => {
    try {
      const capabilities = await api.getPlatformCapabilities();
      const tasks: Promise<unknown>[] = [
        get().refreshAppearance(),
        get().refreshTerminals(),
        get().refreshEditors(),
      ];
      if (capabilities.supportsWsl) tasks.push(get().refreshWsl());
      await Promise.allSettled(tasks);
      set({ capabilities, loaded: true });
    } catch {
      set({ loaded: true });
    }
  },

  refreshAppearance: async () => {
    try {
      const appearance = await api.getSystemAppearance();
      setSystemAccent(appearance.accentColor ?? null);
      set({ appearance });
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      if (import.meta.env.MODE !== "test") {
        console.warn("Could not read system appearance", envelope.message);
      }
    }
  },

  refreshTerminals: async () => {
    try {
      const terminals = await api.listTerminals();
      set({ terminals });
    } catch {
      set({ terminals: [] });
    }
  },

  refreshEditors: async () => {
    try {
      const editors = await api.listEditors();
      set({ editors });
    } catch {
      set({ editors: [] });
    }
  },

  refreshWsl: async () => {
    set({ wslLoading: true });
    try {
      const wsl = await api.getWslDistros();
      set({ wsl, wslLoading: false });
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set({
        wsl: {
          available: false,
          distros: [],
          message: envelope.message,
          source: "unavailable",
        },
        wslLoading: false,
      });
    }
  },
}));

export function resetPlatformState(): void {
  setSystemAccent(null);
  usePlatformStore.setState({
    capabilities: null,
    appearance: null,
    terminals: [],
    editors: [],
    wsl: null,
    wslLoading: false,
    loaded: false,
  });
}
