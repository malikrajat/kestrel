import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime } from "@/lib/ipc/client";

/** Window-control helpers that safely no-op in browser/test environments. */

export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().minimize();
  } catch (error) {
    console.warn("minimize failed", error);
  }
}

export async function toggleMaximizeWindow(): Promise<boolean | null> {
  if (!isTauriRuntime()) return null;
  try {
    const win = getCurrentWindow();
    await win.toggleMaximize();
    return await win.isMaximized();
  } catch (error) {
    console.warn("toggleMaximize failed", error);
    return null;
  }
}

export async function closeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().close();
  } catch (error) {
    console.warn("close failed", error);
  }
}

/** Toggles fullscreen (F11). Falls back to the browser Fullscreen API outside Tauri. */
export async function toggleFullscreen(): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      const win = getCurrentWindow();
      const current = await win.isFullscreen();
      await win.setFullscreen(!current);
      return !current;
    } catch (error) {
      console.warn("setFullscreen failed", error);
      return false;
    }
  }
  try {
    if (typeof document !== "undefined" && document.fullscreenElement) {
      await document.exitFullscreen?.();
      return false;
    }
    await document.documentElement.requestFullscreen?.();
    return true;
  } catch {
    return false;
  }
}
