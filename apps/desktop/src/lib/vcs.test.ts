import { describe, expect, it } from "vitest";
import type { VcsEntry } from "@/lib/ipc/types";
import { vcsCountLabel, vcsEntryDetail, vcsOperationLabel } from "@/lib/vcs";
import { vcsCacheKey } from "@/stores/vcs";

describe("Git context presentation helpers", () => {
  it("labels merge, rebase, step counts and fallback operations", () => {
    expect(
      vcsOperationLabel({ operation: "merge", operationStep: null, operationTotal: null }),
    ).toBe("Merge in progress");
    expect(vcsOperationLabel({ operation: "rebase", operationStep: 2, operationTotal: 5 })).toBe(
      "Rebase 2 of 5",
    );
    expect(
      vcsOperationLabel({ operation: "rebase", operationStep: null, operationTotal: null }),
    ).toBe("Rebase in progress");
    expect(vcsOperationLabel({ operation: "am", operationStep: 1, operationTotal: 3 })).toBe(
      "Patch 1 of 3",
    );
    expect(
      vcsOperationLabel({ operation: "cherry-pick", operationStep: null, operationTotal: null }),
    ).toBe("Cherry-pick in progress");
    expect(
      vcsOperationLabel({ operation: null, operationStep: null, operationTotal: null }),
    ).toBeNull();
  });

  it("explains direct and folder marks with aggregated counts", () => {
    const direct: VcsEntry = {
      name: "src",
      status: "conflicted",
      kind: "containsConflicts",
      conflicts: 2,
      changes: 3,
    };
    expect(vcsEntryDetail(direct)).toContain("contains conflicted files");
    expect(vcsEntryDetail(direct)).toContain("2 conflicts, 3 changed");
    const single: VcsEntry = {
      name: "a.txt",
      status: "changed",
      kind: "modified",
      conflicts: 0,
      changes: 1,
    };
    expect(vcsEntryDetail(single)).toBe("Modified since the index was last updated.");
    expect(vcsCountLabel("conflicted", 1)).toBe("1 conflict");
    expect(vcsCountLabel("conflicted", 3)).toBe("3 conflicts");
    expect(vcsCountLabel("changed", 1)).toBe("1 changed");
  });

  it("normalizes trailing separators for cache keys", () => {
    const key = vcsCacheKey("C:\\Users\\Mock\\Documents\\Projects\\/");
    expect(key.endsWith("/")).toBe(false);
    expect(vcsCacheKey("C:\\Users\\Mock\\Documents\\Projects")).toBe(
      vcsCacheKey("C:\\Users\\Mock\\Documents\\Projects"),
    );
  });
});
