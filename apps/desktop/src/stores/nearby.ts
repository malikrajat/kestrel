// Phase 12.01/12.02 Nearby Transfer store: device discovery, sender pairing
// code entry, incoming accept/decline prompts and transfer job updates.

import { create } from "zustand";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import { subscribeIpcEvent } from "@/lib/ipc/events";
import type {
  DiscoveredDevice,
  ErrorEnvelope,
  IncomingOffer,
  NearbyEvent,
  NearbyStatus,
  SenderSession,
  TransferJob,
} from "@/lib/ipc/types";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";

interface NearbyState {
  status: NearbyStatus | null;
  devices: DiscoveredDevice[];
  discovering: boolean;
  discoverError: ErrorEnvelope | null;
  jobs: TransferJob[];
  offers: IncomingOffer[];
  senderSession: SenderSession | null;
  senderError: ErrorEnvelope | null;
  sendPaths: string[];
  panelOpen: boolean;
  openPanel: (paths?: string[]) => void;
  closePanel: () => void;
  setSendPaths: (paths: string[]) => void;
  refreshStatus: () => Promise<void>;
  loadJobs: () => Promise<void>;
  discover: () => Promise<void>;
  startSend: (device: DiscoveredDevice, paths: string[]) => Promise<boolean>;
  confirmCode: (code: string) => Promise<boolean>;
  cancelSender: () => Promise<void>;
  respondOffer: (
    offer: IncomingOffer,
    accept: boolean,
    destination?: string | null,
    alwaysAllow?: boolean,
  ) => Promise<boolean>;
  pauseJob: (jobId: string, paused: boolean) => Promise<void>;
  cancelJob: (jobId: string) => Promise<void>;
  forgetAllowedDevice: (deviceId: string) => Promise<void>;
  handleEvent: (event: NearbyEvent) => void;
}

function sortJobs(jobs: TransferJob[]): TransferJob[] {
  return [...jobs].sort((a, b) => b.createdMs - a.createdMs || a.id.localeCompare(b.id));
}

function upsertJob(jobs: TransferJob[], job: TransferJob): TransferJob[] {
  const index = jobs.findIndex((item) => item.id === job.id);
  if (index >= 0) {
    const next = [...jobs];
    next[index] = job;
    return sortJobs(next);
  }
  return sortJobs([job, ...jobs]);
}

const initialState = {
  status: null as NearbyStatus | null,
  devices: [] as DiscoveredDevice[],
  discovering: false,
  discoverError: null as ErrorEnvelope | null,
  jobs: [] as TransferJob[],
  offers: [] as IncomingOffer[],
  senderSession: null as SenderSession | null,
  senderError: null as ErrorEnvelope | null,
  sendPaths: [] as string[],
  panelOpen: false,
};

export const useNearbyStore = create<NearbyState>((set, get) => ({
  ...initialState,

  openPanel: (paths) => {
    set({ panelOpen: true, senderError: null, ...(paths ? { sendPaths: [...paths] } : {}) });
    void get().refreshStatus();
  },

  closePanel: () => set({ panelOpen: false }),

  setSendPaths: (paths) => set({ sendPaths: [...paths] }),

  refreshStatus: async () => {
    try {
      const status = await api.getNearbyStatus();
      set({ status });
    } catch {
      // Status stays at its previous value if the backend is unavailable.
    }
  },

  loadJobs: async () => {
    try {
      const jobs = await api.listNearbyTransfers();
      set({ jobs: sortJobs(jobs) });
    } catch {
      // ignore
    }
  },

  discover: async () => {
    set({ discovering: true, discoverError: null });
    try {
      const devices = await api.discoverNearbyDevices();
      set({ devices, discovering: false, discoverError: null });
    } catch (reason) {
      set({ discovering: false, discoverError: toErrorEnvelope(reason) });
    }
  },

  startSend: async (device, paths) => {
    if (device.deviceId === get().status?.deviceId) {
      set({
        senderError: {
          code: "INVALID_INPUT",
          message: t("nearby.errors.selfSend"),
          retryable: false,
        },
      });
      return false;
    }
    if (device.protocolVersion !== 1) {
      set({
        senderError: {
          code: "PROTOCOL_MISMATCH",
          message: t("nearby.errors.incompatibleVersion"),
          retryable: false,
        },
      });
      return false;
    }
    if (paths.length === 0) {
      set({
        senderError: {
          code: "INVALID_INPUT",
          message: t("nearby.errors.selectPaths"),
          retryable: false,
        },
      });
      return false;
    }
    set({ senderError: null });
    try {
      const session = await api.startNearbySend(device, paths);
      set({ senderSession: session, senderError: null, panelOpen: true });
      await get().loadJobs();
      return true;
    } catch (reason) {
      const envelope = toErrorEnvelope(reason);
      set({ senderError: envelope });
      useToastStore.getState().pushError(envelope);
      return false;
    }
  },

  confirmCode: async (code) => {
    const session = get().senderSession;
    if (!session) return false;
    try {
      await api.confirmNearbyPairing(session.id, code);
      set({ senderSession: null, senderError: null });
      await get().loadJobs();
      return true;
    } catch (reason) {
      const envelope = toErrorEnvelope(reason);
      // Wrong codes end the session on the backend; show the error inline.
      set({ senderSession: null, senderError: envelope });
      await get().loadJobs();
      return false;
    }
  },

  cancelSender: async () => {
    const session = get().senderSession;
    if (!session) return;
    try {
      await api.cancelNearbyTransfer(session.id);
      set({ senderSession: null });
      await get().loadJobs();
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  },

  respondOffer: async (offer, accept, destination, alwaysAllow) => {
    try {
      // "Always allow" is pinned to the sender's TLS certificate fingerprint
      // recorded by the backend, never to the self-declared device id.
      const pinnedFingerprint = offer.senderFingerprint;
      await api.respondNearbyOffer(
        offer.pairingId,
        { accept, destination },
        {
          alwaysAllow: Boolean(alwaysAllow),
          senderDeviceId: pinnedFingerprint,
        },
      );
      set((state) => ({
        offers: state.offers.filter((item) => item.pairingId !== offer.pairingId),
      }));
      if (alwaysAllow && accept) {
        await useSettingsStore.getState().mutate((current) => ({
          ...current,
          nearbyTransfer: {
            ...current.nearbyTransfer,
            allowedDevices: current.nearbyTransfer.allowedDevices.includes(pinnedFingerprint)
              ? current.nearbyTransfer.allowedDevices
              : [...current.nearbyTransfer.allowedDevices, pinnedFingerprint],
          },
        }));
        await get().refreshStatus();
      }
      await get().loadJobs();
      return true;
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
      return false;
    }
  },

  pauseJob: async (jobId, paused) => {
    try {
      await api.pauseNearbyTransfer(jobId, paused);
      await get().loadJobs();
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  },

  cancelJob: async (jobId) => {
    try {
      await api.cancelNearbyTransfer(jobId);
      await get().loadJobs();
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  },

  forgetAllowedDevice: async (deviceId) => {
    const settings = useSettingsStore.getState().settings;
    if (!settings) return;
    const ok = await useSettingsStore.getState().mutate((current) => ({
      ...current,
      nearbyTransfer: {
        ...current.nearbyTransfer,
        allowedDevices: current.nearbyTransfer.allowedDevices.filter((id) => id !== deviceId),
      },
    }));
    if (ok) await get().refreshStatus();
  },

  handleEvent: (event) => {
    if (event.kind === "jobUpdated") {
      set((state) => ({ jobs: upsertJob(state.jobs, event.job) }));
      return;
    }
    if (event.kind === "incomingOffer") {
      set((state) => ({
        offers: [
          ...state.offers.filter((item) => item.pairingId !== event.offer.pairingId),
          event.offer,
        ],
      }));
      return;
    }
    if (event.kind === "incomingResolved") {
      set((state) => ({
        offers: state.offers.filter((item) => item.pairingId !== event.pairingId),
      }));
      return;
    }
    if (event.kind === "alwaysAllow") {
      void get().refreshStatus();
    }
  },
}));

export function resetNearbyState(): void {
  useNearbyStore.setState({ ...initialState });
}

/** Subscribes to Nearby Transfer events (Tauri events in the app, a mock DOM
 * event in the browser test backend) and primes status/jobs once. */
export function initNearby(): () => void {
  void useNearbyStore.getState().refreshStatus();
  void useNearbyStore.getState().loadJobs();
  return subscribeIpcEvent<NearbyEvent>({
    tauriEvent: "nearby-event",
    mockEvent: "kestrel-nearby-event",
    onPayload: (event) => {
      if (event) useNearbyStore.getState().handleEvent(event);
    },
  });
}
