// Pure presentation helpers for the read-only Git working-copy context.

import { type MessageKey, plural, t } from "@/i18n";
import type { VcsContext, VcsEntry, VcsEntryKind } from "@/lib/ipc/types";

export const VCS_KIND_KEYS: Record<VcsEntryKind, MessageKey> = {
  bothModified: "vcs.kind.bothModified",
  deletedByThem: "vcs.kind.deletedByThem",
  deletedByUs: "vcs.kind.deletedByUs",
  bothDeleted: "vcs.kind.bothDeleted",
  modified: "vcs.kind.modified",
  containsConflicts: "vcs.kind.containsConflicts",
  containsChanges: "vcs.kind.containsChanges",
};

/** Localized explanation of an entry's Git mark, with folder counts. */
export function vcsEntryDetail(entry: VcsEntry): string {
  const base = t(VCS_KIND_KEYS[entry.kind]);
  if (entry.status !== "conflicted" && entry.changes <= 1) return base;
  const counts: string[] = [];
  if (entry.conflicts > 0) {
    counts.push(
      plural(entry.conflicts, {
        one: "vcs.conflict_one",
        other: "vcs.conflict_other",
      }),
    );
  }
  if (entry.changes > 0) {
    counts.push(
      plural(entry.changes, {
        one: "vcs.changed_one",
        other: "vcs.changed_other",
      }),
    );
  }
  return counts.length > 0 ? `${base} (${counts.join(", ")})` : base;
}

export function vcsEntryBadgeLabel(entry: VcsEntry): string {
  const key = entry.status === "conflicted" ? "vcs.badgeConflict" : "vcs.badgeChanged";
  return t(key, { detail: vcsEntryDetail(entry) });
}

/** Localized in-progress operation label, including rebase/am step counts. */
export function vcsOperationLabel(
  context: Pick<VcsContext, "operation" | "operationStep" | "operationTotal">,
): string | null {
  if (!context.operation) return null;
  const step = context.operationStep;
  const total = context.operationTotal;
  if (context.operation === "rebase") {
    return step && total
      ? t("vcs.operation.rebaseStep", { step, total })
      : t("vcs.operation.rebase");
  }
  if (context.operation === "am") {
    return step && total ? t("vcs.operation.amStep", { step, total }) : t("vcs.operation.am");
  }
  switch (context.operation) {
    case "merge":
      return t("vcs.operation.merge");
    case "cherry-pick":
      return t("vcs.operation.cherry-pick");
    case "revert":
      return t("vcs.operation.revert");
    case "bisect":
      return t("vcs.operation.bisect");
    default:
      return context.operation;
  }
}

/** Short human label for a conflicted/changed count chip. */
export function vcsCountLabel(status: VcsEntry["status"], count: number): string {
  return status === "conflicted"
    ? plural(count, { one: "vcs.conflict_one", other: "vcs.conflict_other" })
    : plural(count, { one: "vcs.changed_one", other: "vcs.changed_other" });
}
