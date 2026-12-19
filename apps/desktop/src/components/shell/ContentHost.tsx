import { BrowserWorkspace } from "@/components/browser/BrowserWorkspace";
import { SpikePanel } from "@/features/dev/SpikePanel";
import { VirtualizationHarness } from "@/features/dev/VirtualizationHarness";
import type { TabLocation } from "@/lib/ipc/types";
import { useUiStore } from "@/stores/ui";

/** Main content region: Phase 2 browser workspace or a development view. */
export function ContentHost({
  windowLabel,
  initialLocation,
}: {
  windowLabel: string;
  initialLocation?: TabLocation | null;
}) {
  const devView = useUiStore((state) => state.devView);
  if (devView === "harness") return <VirtualizationHarness />;
  if (devView === "spike") return <SpikePanel />;
  return <BrowserWorkspace windowLabel={windowLabel} initialLocation={initialLocation} />;
}
