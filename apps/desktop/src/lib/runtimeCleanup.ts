// Central memory guards for reloadable frontend caches.
// Preview documents contain base64 images/PDFs, so they are dropped whenever
// the window is hidden/minimized or torn down; when the user returns the
// visible slot reloads its preview on demand. Icon/thumbnail stores are only
// released on window teardown because mounted rows rely on them.

import { subscribeVisibility } from "@/lib/activity";
import { usePreviewStore } from "@/stores/preview";
import { resetResourceState } from "@/stores/resources";

/** Releases reloadable caches and cancels background prefetch work. */
export function releaseWindowMemory(): void {
  usePreviewStore.getState().suspendBackgroundWork();
  usePreviewStore.getState().clearCache();
  resetResourceState();
}

/** Installs visibility/pagehide memory guards for the current window. */
export function installRuntimeMemoryGuards(): () => void {
  if (typeof window === "undefined") return () => {};
  const unsubscribe = subscribeVisibility((visible) => {
    if (visible) return;
    const preview = usePreviewStore.getState();
    preview.suspendBackgroundWork();
    preview.clearCache();
  });
  const onPageHide = () => releaseWindowMemory();
  window.addEventListener("pagehide", onPageHide);
  return () => {
    unsubscribe();
    window.removeEventListener("pagehide", onPageHide);
  };
}
