import { describe, expect, it } from "vitest";
import type { OperationJob } from "@/lib/ipc/types";
import { formatJobPercent } from "@/stores/operations";

function jobWith(bytesTotal: number, bytesDone: number): OperationJob {
  return {
    id: "job-1",
    kind: "copy",
    origin: "user",
    status: "running",
    sources: ["D:\\archive.iso"],
    destination: "E:\\backup",
    createdAt: 1,
    items: [],
    totalItems: 1,
    completedItems: 0,
    skippedItems: 0,
    failedItems: 0,
    bytesTotal,
    bytesDone,
    bytesPerSec: 250 * 1024 * 1024,
    undoable: false,
    canRetryFailed: false,
  };
}

describe("operation progress at terabyte scale", () => {
  const ONE_TIB = 1024 ** 4;

  it("computes exact percentages for a 1 TiB transfer", () => {
    expect(formatJobPercent(jobWith(ONE_TIB, 0))).toBe(0);
    expect(formatJobPercent(jobWith(ONE_TIB, ONE_TIB / 2))).toBe(50);
    expect(formatJobPercent(jobWith(ONE_TIB, ONE_TIB - 1))).toBe(99);
    expect(formatJobPercent(jobWith(ONE_TIB, ONE_TIB))).toBe(100);
  });

  it("clamps over-reported progress and never returns NaN", () => {
    expect(formatJobPercent(jobWith(ONE_TIB, ONE_TIB * 2))).toBe(100);
    expect(formatJobPercent(jobWith(0, 100))).toBe(0);
    expect(formatJobPercent(jobWith(0, 0))).toBe(0);
  });
});
