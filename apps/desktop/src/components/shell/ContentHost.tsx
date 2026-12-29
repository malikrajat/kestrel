import { lazy, Suspense } from "react";
import { BrowserWorkspace } from "@/components/browser/BrowserWorkspace";
import { Spinner } from "@/components/ui";
import type { TabLocation } from "@/lib/ipc/types";
import { useUiStore } from "@/stores/ui";

// Development views are separate chunks: production users never download them
// unless they explicitly open the harness/spike URL for benchmarking or QA.
const VirtualizationHarness = lazy(() =>
  import("@/features/dev/VirtualizationHarness").then((module) => ({
    default: module.VirtualizationHarness,
  })),
);
const SpikePanel = lazy(() =>
  import("@/features/dev/SpikePanel").then((module) => ({ default: module.SpikePanel })),
);

function DevViewFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
    >
      <Spinner size={14} />
      <span>Loading development view…</span>
    </div>
  );
}

/** Main content region: Phase 2 browser workspace or a lazy development view. */
export function ContentHost({
  windowLabel,
  initialLocation,
}: {
  windowLabel: string;
  initialLocation?: TabLocation | null;
}) {
  const devView = useUiStore((state) => state.devView);
  if (devView === "harness") {
    return (
      <Suspense fallback={<DevViewFallback />}>
        <VirtualizationHarness />
      </Suspense>
    );
  }
  if (devView === "spike") {
    return (
      <Suspense fallback={<DevViewFallback />}>
        <SpikePanel />
      </Suspense>
    );
  }
  return <BrowserWorkspace windowLabel={windowLabel} initialLocation={initialLocation} />;
}
