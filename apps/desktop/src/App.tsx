import { LiveRegionProvider } from "@/components/a11y/LiveRegion";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AppShell } from "@/components/shell/AppShell";
import { TooltipProvider } from "@/components/ui";

export function App() {
  return (
    <ErrorBoundary>
      <TooltipProvider>
        <LiveRegionProvider>
          <AppShell />
        </LiveRegionProvider>
      </TooltipProvider>
    </ErrorBoundary>
  );
}
