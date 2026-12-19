// Central window-activity helpers: background prefetch/thumbnail work and CSS
// animations pause while the webview is hidden/minimized, keeping idle CPU,
// GPU and battery usage near zero.

export function isAppVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}

/** Subscribes to document visibility changes. Returns an unsubscribe function. */
export function subscribeVisibility(listener: (visible: boolean) => void): () => void {
  if (typeof document === "undefined") return () => {};
  const handler = () => listener(isAppVisible());
  document.addEventListener("visibilitychange", handler);
  return () => document.removeEventListener("visibilitychange", handler);
}

/**
 * Mirrors document visibility onto `<html data-window-state>` so global CSS can
 * pause animations while hidden, and invokes an optional handler on changes.
 * Returns a cleanup function (used by tests / hot reload).
 */
export function installActivityMonitor(onChange?: (visible: boolean) => void): () => void {
  if (typeof document === "undefined") return () => {};
  const apply = () => {
    const visible = isAppVisible();
    document.documentElement.dataset.windowState = visible ? "visible" : "hidden";
    onChange?.(visible);
  };
  apply();
  return subscribeVisibility(apply);
}
