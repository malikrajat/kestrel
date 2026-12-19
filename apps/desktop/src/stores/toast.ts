import { create } from "zustand";
import type { ErrorEnvelope } from "@/lib/ipc/types";

export type ToastTone = "info" | "success" | "warning" | "danger";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  detail?: string;
  tone: ToastTone;
  durationMs: number;
  actions?: ToastAction[];
}

export interface ToastInput {
  title: string;
  description?: string;
  detail?: string;
  tone?: ToastTone;
  durationMs?: number;
  actions?: ToastAction[];
  /**
   * Owner request: routine notifications stay quiet by default. Release/update
   * notifications and explicit manual-check results opt in with `force: true`.
   */
  force?: boolean;
}

interface ToastState {
  toasts: ToastItem[];
  push: (input: ToastInput) => string;
  dismiss: (id: string) => void;
  clear: () => void;
  pushError: (envelope: ErrorEnvelope, title?: string) => string;
}

let counter = 0;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  push: (input) => {
    counter += 1;
    const id = `toast-${counter}`;
    const tone = input.tone ?? "info";
    // Owner request: stay quiet — routine info/success/warning banners are not
    // shown as notifications. Only actionable errors surface as in-app alerts,
    // unless a caller explicitly forces a user-facing release notification.
    if (tone !== "danger" && !input.force) {
      return id;
    }
    const item: ToastItem = {
      id,
      title: input.title,
      description: input.description,
      detail: input.detail,
      tone,
      durationMs: input.durationMs ?? 8000,
      actions: input.actions,
    };
    set((state) => ({ toasts: [...state.toasts.slice(-4), item] }));
    if (item.durationMs > 0) {
      const timer = setTimeout(() => {
        timers.delete(id);
        get().dismiss(id);
      }, item.durationMs);
      timers.set(id, timer);
    }
    return id;
  },
  dismiss: (id) => {
    const timer = timers.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.delete(id);
    }
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },
  clear: () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    set({ toasts: [] });
  },
  pushError: (envelope, title) => {
    return get().push({
      title: title ?? "Something went wrong",
      description: `${envelope.message} (${envelope.code})`,
      detail: envelope.detail,
      tone: "danger",
      durationMs: 8000,
    });
  },
}));
