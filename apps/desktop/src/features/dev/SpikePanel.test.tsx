import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetMockState } from "@/lib/ipc/mock";
import { SpikePanel } from "./SpikePanel";

describe("SpikePanel", () => {
  beforeEach(() => {
    resetMockState();
  });

  it("reports the runtime and renders all four spike cards", () => {
    render(<SpikePanel />);
    expect(screen.getByTestId("spike-runtime")).toHaveTextContent("Browser mock backend");
    expect(screen.getByTestId("spike-icon-card")).toBeInTheDocument();
    expect(screen.getByTestId("spike-menu-card")).toBeInTheDocument();
    expect(screen.getByTestId("spike-stream-card")).toBeInTheDocument();
    expect(screen.getByTestId("spike-drop-card")).toBeInTheDocument();
  });

  it("extracts a native icon through the IPC contract", async () => {
    const user = userEvent.setup();
    render(<SpikePanel />);
    await user.click(screen.getByRole("button", { name: "Extract icon" }));
    const result = await screen.findByTestId("spike-icon-result");
    expect(result).toHaveTextContent("Extracted 48×48 from mock");
    expect(screen.getByRole("img", { name: "Extracted native icon preview" })).toBeInTheDocument();
  });

  it("enumerates shell context menu verbs", async () => {
    const user = userEvent.setup();
    render(<SpikePanel />);
    await user.click(screen.getByRole("button", { name: "Enumerate verbs" }));
    const list = await screen.findByTestId("spike-menu-list");
    expect(list).toHaveTextContent("Open");
    expect(list).toHaveTextContent("Copy");
    expect(list).toHaveTextContent("separator");
  });

  it("explains that OS drag-out needs the desktop build in browser mode", async () => {
    const user = userEvent.setup();
    render(<SpikePanel />);
    await user.click(screen.getByTestId("spike-drag-out"));
    expect(await screen.findByTestId("spike-drag-out-log")).toHaveTextContent(
      "Drag-out requires the Tauri desktop build",
    );
  });

  it("streams directory batches to completion", async () => {
    const user = userEvent.setup();
    render(<SpikePanel />);
    await user.click(screen.getByRole("button", { name: "Start stream" }));
    await waitFor(
      () => {
        expect(screen.getByTestId("spike-stream-status")).toHaveTextContent("Stream complete");
      },
      { timeout: 4000 },
    );
    expect(screen.getByTestId("spike-stream-stats")).toHaveTextContent("Items: 600");
    expect(screen.getByTestId("spike-stream-summary")).toHaveTextContent("cancelled: false");
  });

  it("cancels a stream after the first batch", async () => {
    const user = userEvent.setup();
    render(<SpikePanel />);
    await user.click(screen.getByTestId("spike-stream-autocancel"));
    await waitFor(
      () => {
        expect(screen.getByTestId("spike-stream-status")).toHaveTextContent("Stream cancelled");
      },
      { timeout: 4000 },
    );
    expect(screen.getByTestId("spike-stream-summary")).toHaveTextContent("cancelled: true");
    expect(screen.getByTestId("spike-stream-stats")).not.toHaveTextContent("Items: 600");
  });
});
