import type { Settings, ThemeSetting } from "@/lib/ipc/types";

let systemAccent: string | null = null;

export function setSystemAccent(color: string | null): void {
  systemAccent = color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : null;
}

export function getSystemAccent(): string | null {
  return systemAccent;
}

export function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
}

export function systemPrefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

export function resolveTheme(theme: ThemeSetting, prefersDark: boolean): "light" | "dark" {
  if (theme === "system") return prefersDark ? "dark" : "light";
  return theme;
}

/**
 * Applies theme, density, reduced-motion, accent and font-scale settings to the
 * document root. Called whenever settings change (live, without reload).
 */
export function applyTheme(settings: Settings, systemDark?: boolean, highContrast?: boolean): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const prefersDark = systemDark ?? systemPrefersDark();
  const effective = resolveTheme(settings.appearance.theme, prefersDark);
  root.dataset.theme = effective;
  root.style.colorScheme = effective;
  root.dataset.density = settings.appearance.density;
  if (highContrast !== undefined) {
    root.dataset.highContrast = String(highContrast);
  }

  const reduced =
    settings.appearance.reducedMotion === "reduce"
      ? "reduce"
      : settings.appearance.reducedMotion === "allow"
        ? "allow"
        : systemPrefersReducedMotion()
          ? "reduce"
          : "allow";
  root.dataset.reducedMotion = reduced;
  root.style.setProperty("--font-scale", String(settings.appearance.fontScale));

  if (settings.appearance.accent === "os") {
    if (systemAccent) root.style.setProperty("--accent-user", systemAccent);
    else root.style.removeProperty("--accent-user");
  } else {
    root.style.setProperty("--accent-user", settings.appearance.accent);
  }
}

/**
 * Subscribes to OS dark-mode changes; returns an unsubscribe function.
 * Only fires when the effective theme should be re-resolved.
 */
export function watchSystemTheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const listener = () => onChange();
  media.addEventListener?.("change", listener);
  return () => media.removeEventListener?.("change", listener);
}
