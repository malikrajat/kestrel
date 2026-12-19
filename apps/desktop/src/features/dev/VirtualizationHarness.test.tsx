import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { VirtualizationHarness } from "./VirtualizationHarness";

describe("VirtualizationHarness", () => {
  it("renders the 100k row harness with keyboard selection metrics", async () => {
    const user = userEvent.setup();
    render(<VirtualizationHarness />);
    expect(screen.getByTestId("virtualization-harness")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Virtualization harness" })).toBeInTheDocument();
    expect(screen.getByTestId("metric-selected")).toHaveTextContent("1");
    const grid = screen.getByTestId("harness-rows");
    expect(grid).toHaveAttribute("aria-rowcount", "100000");
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(screen.getByTestId("metric-selected")).toHaveTextContent("2");
    fireEvent.keyDown(grid, { key: "End" });
    expect(screen.getByTestId("metric-selected")).toHaveTextContent("100,000");
    fireEvent.keyDown(grid, { key: "Home" });
    expect(screen.getByTestId("metric-selected")).toHaveTextContent("1");

    await user.click(screen.getByRole("button", { name: "10k tiles" }));
    expect(await screen.findByTestId("harness-tiles")).toBeInTheDocument();
    expect(screen.getByTestId("metric-selected")).toHaveTextContent("1");
    fireEvent.keyDown(screen.getByTestId("harness-tiles"), { key: "ArrowRight" });
    expect(screen.getByTestId("metric-selected")).toHaveTextContent("2");
  });

  it("starts and stops the scroll benchmark", async () => {
    const user = userEvent.setup();
    render(<VirtualizationHarness />);
    await user.click(screen.getByTestId("run-benchmark"));
    expect(screen.getByRole("button", { name: "Benchmarking…" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Benchmarking…" }));
    const result = await screen.findByTestId("bench-result");
    expect(result).toHaveAttribute("data-json");
    const parsed = JSON.parse(result.getAttribute("data-json") ?? "{}") as {
      mode: string;
      items: number;
    };
    expect(parsed.mode).toBe("rows");
    expect(parsed.items).toBe(100000);
  });
});
