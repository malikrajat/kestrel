import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { AboutPanel } from "@/components/shell/AboutPanel";
import {
  mockGetOpenedUrls,
  mockSetPlatformOverride,
  mockSetUpdateCheckResult,
  resetMockState,
} from "@/lib/ipc/mock";
import type { UpdateCheckResult } from "@/lib/ipc/types";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUpdatesStore } from "@/stores/updates";

const availableResult: UpdateCheckResult = {
  status: "update_available",
  currentVersion: "1.0.0",
  channel: "stable",
  repository: "malikrajat/kestrel",
  checkedAtMs: Date.UTC(2026, 11, 15, 12, 0),
  update: {
    version: "1.1.0",
    tag: "v1.1.0",
    name: "Kestrel 1.1.0",
    notes: "New columns polish and faster copies.",
    releaseUrl: "https://github.com/malikrajat/kestrel/releases/tag/v1.1.0",
    publishedAt: "2026-12-15T12:00:00Z",
    prerelease: false,
    asset: {
      name: "Kestrel_1.1.0.0_x64.msix",
      url: "https://github.com/malikrajat/kestrel/releases/download/v1.1.0/Kestrel_1.1.0.0_x64.msix",
      sizeBytes: 4 * 1024 * 1024,
      sha256: "a".repeat(64),
      kind: "msix",
      recommended: true,
    },
    assets: [],
  },
};

async function resetAll() {
  resetMockState();
  useToastStore.getState().clear();
  useUpdatesStore.getState().reset();
  useSettingsStore.setState({
    settings: null,
    appInfo: null,
    status: "idle",
    saving: false,
    loadError: null,
  });
  await useSettingsStore.getState().load();
}

describe("AboutPanel", () => {
  beforeEach(async () => {
    await resetAll();
  });

  it("shows version, developer portfolio and working external links", async () => {
    const user = userEvent.setup();
    render(<AboutPanel />);
    expect(screen.getByTestId("about-hero")).toHaveTextContent("Kestrel");
    expect(screen.getByTestId("about-hero")).toHaveTextContent("v2.1.0");
    expect(screen.getByTestId("about-hero")).toHaveTextContent("Built by Rajat Malik");
    expect(screen.getByTestId("about-hero")).toHaveTextContent("MIT");

    expect(screen.getByTestId("about-hero")).toHaveTextContent(
      "Windows power. Finder flow. Kestrel speed.",
    );

    await user.click(screen.getByTestId("about-website-link"));
    await waitFor(() => expect(mockGetOpenedUrls()).toContain("https://kestrel.rajatmalik.dev"));

    await user.click(screen.getByRole("button", { name: /View source on GitHub/i }));
    await waitFor(() =>
      expect(mockGetOpenedUrls()).toContain("https://github.com/malikrajat/kestrel"),
    );

    await user.click(screen.getByRole("button", { name: "Report a bug" }));
    await waitFor(() =>
      expect(mockGetOpenedUrls()).toContain(
        "https://github.com/malikrajat/kestrel/issues/new/choose",
      ),
    );
  });

  it("shows the GitHub Sponsors button in About and opens the sponsor page", async () => {
    const user = userEvent.setup();
    render(<AboutPanel />);
    const sponsor = screen.getByTestId("about-sponsor");
    expect(sponsor).toHaveTextContent("Sponsor Kestrel");
    expect(sponsor).toHaveTextContent("GitHub Sponsors");
    await user.click(screen.getByTestId("about-sponsor-button"));
    await waitFor(() =>
      expect(mockGetOpenedUrls()).toContain("https://github.com/sponsors/malikrajat"),
    );
  });

  it("shows the Windows global open shortcut in About", async () => {
    await resetAll();
    mockSetPlatformOverride("windows");
    try {
      await useSettingsStore.getState().load();
      render(<AboutPanel />);
      expect(screen.getByTestId("about-global-shortcut")).toHaveTextContent("Win+Shift+E");
    } finally {
      mockSetPlatformOverride(null);
    }
  });

  it("shows developer portfolio profile and contact channels from rajatmalik.dev", async () => {
    const user = userEvent.setup();
    render(<AboutPanel />);
    const card = screen.getByTestId("about-developer");
    expect(card).toHaveTextContent("Rajat Malik");
    expect(card).toHaveTextContent("Senior Lead Software Engineer at Siemens");
    expect(card).toHaveTextContent("15+ years");
    expect(card).toHaveTextContent("contact@rajatmalik.dev");
    expect(card).toHaveTextContent("linkedin.com/in/errajatmalik");

    await user.click(screen.getByTestId("about-developer-link-email"));
    await waitFor(() => expect(mockGetOpenedUrls()).toContain("mailto:contact@rajatmalik.dev"));
    await user.click(screen.getByTestId("about-developer-link-portfolio"));
    await waitFor(() => expect(mockGetOpenedUrls()).toContain("https://rajatmalik.dev"));
    await user.click(screen.getByTestId("about-developer-link-linkedin"));
    await waitFor(() =>
      expect(mockGetOpenedUrls()).toContain("https://www.linkedin.com/in/errajatmalik/"),
    );
    await user.click(screen.getByTestId("about-developer-link-github"));
    await waitFor(() => expect(mockGetOpenedUrls()).toContain("https://github.com/malikrajat"));
  });

  it("validates and saves the GitHub repository setting and updates links", async () => {
    const user = userEvent.setup();
    render(<AboutPanel />);
    const input = screen.getByLabelText("GitHub repository (owner/name)");
    expect(input).toHaveValue("malikrajat/kestrel");

    await user.clear(input);
    await user.type(input, "bad repo");
    expect(screen.getByText(/Use owner\/repository/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save repository" })).toBeDisabled();

    await user.clear(input);
    await user.type(input, "owner/new-repo");
    await user.click(screen.getByRole("button", { name: "Save repository" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.updates.repository).toBe("owner/new-repo"),
    );
    expect(useSettingsStore.getState().appInfo?.repositoryUrl).toBe(
      "https://github.com/owner/new-repo",
    );
    expect(await screen.findByText("Update repository saved")).toBeInTheDocument();
  });

  it("checks updates, exposes release notes and downloads/installs", async () => {
    const user = userEvent.setup();
    mockSetUpdateCheckResult(availableResult);
    render(<AboutPanel />);

    await user.click(screen.getByRole("button", { name: "Check for updates now" }));
    const available = await screen.findByTestId("about-update-available");
    expect(available).toHaveTextContent("Version 1.1.0 is available");
    expect(available).toHaveTextContent("New columns polish and faster copies.");
    expect(available).toHaveTextContent("Kestrel_1.1.0.0_x64.msix");
    // Download is not started until the user explicitly clicks it.
    expect(useUpdatesStore.getState().phase).toBe("available");
    expect(screen.getByRole("button", { name: "Download update" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /What's new/i }));
    await waitFor(() =>
      expect(mockGetOpenedUrls()).toContain(
        "https://github.com/malikrajat/kestrel/releases/tag/v1.1.0",
      ),
    );

    await user.click(screen.getByRole("button", { name: "Download update" }));
    expect(await screen.findByRole("button", { name: "Install & restart" })).toBeInTheDocument();
    expect(screen.getByTestId("about-update-available")).toHaveTextContent(
      /Downloaded and verified/,
    );
    await user.click(screen.getByRole("button", { name: "Install & restart" }));
    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((toast) => toast.title === "Update installer launched"),
      ).toBe(true),
    );
  });

  it("exports diagnostics and opens the logs folder", async () => {
    const user = userEvent.setup();
    render(<AboutPanel />);
    expect(screen.getByTestId("about-diagnostics")).toHaveTextContent("ui-errors.log");
    await user.click(screen.getByRole("button", { name: /Export diagnostics/i }));
    expect(await screen.findByText(/kestrel-diagnostics-mock\.zip/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Open logs folder/i }));
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });
});
