// Central event bridge for backend -> webview notifications.
// One place owns the Tauri listener vs browser/mock DOM event split and the
// synchronous unsubscribe contract, so stores/components never duplicate
// listener bookkeeping (or leak unlistened events on unmount).

import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "@/lib/ipc/client";

export type Unsubscribe = () => void;

export interface IpcEventOptions<T> {
  /** Tauri event name emitted by the Rust shell. */
  tauriEvent: string;
  /** Optional DOM CustomEvent name used by the browser/mock backend. */
  mockEvent?: string;
  /** Called with the event payload/detail. */
  onPayload: (payload: T) => void;
}

export function subscribeIpcEvent<T>({
  tauriEvent,
  mockEvent,
  onPayload,
}: IpcEventOptions<T>): Unsubscribe {
  if (isTauriRuntime()) {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<T>(tauriEvent, (event) => onPayload(event.payload))
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // Event bridge unavailable; callers still have command polling paths.
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }
  if (mockEvent && typeof window !== "undefined") {
    const listener = (event: Event) => onPayload((event as CustomEvent<T>).detail);
    window.addEventListener(mockEvent, listener);
    return () => window.removeEventListener(mockEvent, listener);
  }
  return () => {};
}
