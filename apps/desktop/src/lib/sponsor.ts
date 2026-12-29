// Shared GitHub Sponsors link used by the README, title bar, Home hub, About
// panel, Help dialog and command palette. Opening it goes through the typed
// openExternalUrl IPC command, which only allows trusted HTTPS hosts
// (github.com is on the Rust allowlist).
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import { useToastStore } from "@/stores/toast";

export const SPONSOR_URL = "https://github.com/sponsors/malikrajat";

/** Opens the maintainer's GitHub Sponsors page in the default browser. */
export async function openSponsorPage(): Promise<void> {
  try {
    await api.openExternalUrl(SPONSOR_URL);
  } catch (reason) {
    useToastStore.getState().pushError(toErrorEnvelope(reason), t("settings.about.sponsorError"));
  }
}
