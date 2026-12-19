import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { installGlobalErrorReporting, reportClientError } from "@/lib/errorReporting";
import { sendClientError } from "@/lib/ipc/client";
import { mockGetFrontendErrors, mockGetOpenedUrls, resetMockState } from "@/lib/ipc/mock";
import { useSettingsStore } from "@/stores/settings";

function Boom(): never {
  throw new Error("render exploded");
}

async function resetAll() {
  resetMockState();
  useSettingsStore.setState({
    settings: null,
    appInfo: null,
    status: "idle",
    saving: false,
    loadError: null,
  });
  await useSettingsStore.getState().load();
}

describe("frontend error capture", () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await resetAll();
  });
  afterEach(() => {
    consoleSpy.mockRestore();
  });

  it("deduplicates and forwards client errors to the backend logger", async () => {
    sendClientError({ source: "unit-test", message: "boom", detail: "stack" });
    sendClientError({ source: "unit-test", message: "boom", detail: "stack" });
    await waitFor(() => expect(mockGetFrontendErrors().length).toBe(1));
    expect(mockGetFrontendErrors()[0]).toMatchObject({
      source: "unit-test",
      message: "boom",
      detail: "stack",
    });
  });

  it("reportClientError includes stack and context and logs to console", async () => {
    reportClientError("window-error", new Error("kaboom"), "app.tsx:1:2");
    await waitFor(() => {
      const errors = mockGetFrontendErrors();
      expect(errors.some((entry) => entry.source === "window-error")).toBe(true);
    });
    const entry = mockGetFrontendErrors().find((item) => item.source === "window-error");
    expect(entry?.message).toBe("kaboom");
    expect(entry?.context).toBe("app.tsx:1:2");
    expect(entry?.stack).toContain("kaboom");
    expect(consoleSpy).toHaveBeenCalled();
  });

  it("captures global window errors after installation", async () => {
    installGlobalErrorReporting();
    resetMockState();
    window.dispatchEvent(
      new ErrorEvent("error", { message: "window boom", error: new Error("window boom") }),
    );
    await waitFor(() => {
      expect(
        mockGetFrontendErrors().some(
          (entry) => entry.source === "window-error" && entry.message === "window boom",
        ),
      ).toBe(true);
    });
  });

  it("renders the recoverable error boundary with diagnostics and developer info", async () => {
    const user = userEvent.setup();
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(await screen.findByTestId("error-boundary")).toHaveTextContent(
      "Kestrel hit an unexpected UI error",
    );
    expect(screen.getByTestId("error-boundary")).toHaveTextContent("render exploded");
    expect(screen.getByTestId("error-boundary")).toHaveTextContent(
      "Developer: Rajat Malik · https://rajatmalik.dev",
    );
    await waitFor(() => {
      const entry = mockGetFrontendErrors().find((item) => item.source === "error-boundary");
      expect(entry?.message).toBe("render exploded");
      expect(entry?.componentStack).toContain("Boom");
    });

    await user.click(screen.getByRole("button", { name: "Export diagnostics" }));
    expect(await screen.findByText(/kestrel-diagnostics-mock\.zip/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Report a bug/i }));
    await waitFor(() =>
      expect(mockGetOpenedUrls()).toContain(
        "https://github.com/malikrajat/kestrel/issues/new/choose",
      ),
    );
  });
});
