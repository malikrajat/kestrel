import { sendClientError } from "@/lib/ipc/client";

function describeUnknown(error: unknown): { message: string; detail?: string; stack?: string } {
  if (error instanceof Error) {
    return { message: error.message || error.name, stack: error.stack };
  }
  if (typeof error === "string") return { message: error };
  try {
    return { message: "Non-Error value thrown", detail: JSON.stringify(error) };
  } catch {
    return { message: String(error) };
  }
}

/** Reports any UI/global error to the backend log and console. */
export function reportClientError(
  source: string,
  error: unknown,
  context?: string,
  componentStack?: string,
): void {
  const described = describeUnknown(error);
  console.error(`[Kestrel][${source}] ${described.message}`, error);
  sendClientError({
    source,
    message: described.message,
    detail: described.detail,
    stack: described.stack,
    componentStack: componentStack?.slice(0, 8000),
    context,
  });
}

let installed = false;

/**
 * Installs window-level error and unhandled-rejection listeners so failures
 * outside React's error boundary are still captured in `ui-errors.log`.
 */
export function installGlobalErrorReporting(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (event) => {
    const target = event.target as HTMLElement | null;
    if (target && target !== (window as unknown as EventTarget) && "src" in target) {
      reportClientError(
        "resource-error",
        new Error(`Failed to load resource: ${String((target as HTMLImageElement).src ?? "")}`),
        target.tagName.toLowerCase(),
      );
      return;
    }
    reportClientError(
      "window-error",
      event.error ?? new Error(event.message || "Unknown window error"),
      event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined,
    );
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportClientError("unhandled-rejection", event.reason, "unhandled promise rejection");
  });
}
