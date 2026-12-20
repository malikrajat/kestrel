// Central memory guards for reloadable frontend caches.
// Preview documents contain base64 images/PDFs, so they are dropped whenever
// the window is hidden/minimized or torn down; when the user returns the
// visible slot reloads its preview on demand. Icon/thumbnail stores are only
// released on window teardown because mounted rows rely on them.

import { isAppVisible, subscribeVisibility } from "@/lib/activity";
import { usePreviewStore } from "@/stores/preview";
import { resetResourceState } from "@/stores/resources";

/** Periodic idle cache sweep (complements the webview's own JS garbage collector). */
const IDLE_CACHE_CLEANUP_INTERVAL_MS = 10 * 60 * 1000;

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
  // Automatic frontend cache sweep: every 10 minutes drop reloadable preview
  // documents (base64 payloads dominate the JS heap) unless Quick Look is
  // open. Visible preview slots keep their current document; switching files
  // simply refetches from the backend cache.
  const interval = window.setInterval(() => {
    if (!isAppVisible()) return;
    const preview = usePreviewStore.getState();
    if (preview.quickLookOpen) return;
    preview.clearCache();
  }, IDLE_CACHE_CLEANUP_INTERVAL_MS);
  return () => {
    window.clearInterval(interval);
    unsubscribe();
    window.removeEventListener("pagehide", onPageHide);
  };
}
