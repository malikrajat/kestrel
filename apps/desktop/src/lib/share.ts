// Phase 12.03 consolidated Share helpers used by context menu, command bar
// and Quick Look. Nothing is uploaded implicitly; OS share and Nearby Transfer
// are always explicit user actions.

import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { CloudProviderAction } from "@/lib/ipc/types";
import { useNearbyStore } from "@/stores/nearby";
import { useToastStore } from "@/stores/toast";

/** Opens the Nearby Transfer panel with the given paths as the outgoing selection. */
export function sendViaNearby(paths: string[]): void {
  if (paths.length === 0) return;
  useNearbyStore.getState().openPanel(paths);
}

/** Invokes the OS share UI/verb (Windows Share UI, Linux portal/fallback). */
export async function shareWithOs(paths: string[]): Promise<boolean> {
  if (paths.length === 0) return false;
  try {
    const result = await api.shareItems(paths);
    if (!result.shared && result.detail) {
      useToastStore.getState().push({
        title: result.detail,
        tone: "info",
        durationMs: 3000,
      });
    }
    return result.shared;
  } catch (reason) {
    useToastStore.getState().pushError(toErrorEnvelope(reason));
    return false;
  }
}

/** Filters provider actions that expose a share or copy-link verb. */
export function cloudShareActions(actions: CloudProviderAction[]): CloudProviderAction[] {
  return actions.filter(
    (action) =>
      /share|copy\s*link|link/i.test(action.label) || /share|copy-link|link/i.test(action.id),
  );
}
