// Small inline Git mark rendered beside entry names in every view. It adapts
// Arke's "state after the name" idea without touching icons or layout math.

import { AlertTriangleIcon, PencilIcon } from "@/components/icons";
import { t } from "@/i18n";
import { vcsEntryBadgeLabel, vcsEntryDetail } from "@/lib/vcs";
import { useVcsStore, vcsCacheKey } from "@/stores/vcs";

export interface VcsEntryMarkProps {
  /** Local folder currently shown in the view. */
  folderPath: string;
  entryName: string;
  /** Icon-only marks keep dense icon/gallery labels uncluttered. */
  iconOnly?: boolean;
  className?: string;
}

export function VcsEntryMark({
  folderPath,
  entryName,
  iconOnly = false,
  className = "",
}: VcsEntryMarkProps) {
  const context = useVcsStore((state) => state.contexts[vcsCacheKey(folderPath)]);
  const entry = context?.entries.find((item) => item.name === entryName);
  if (!entry) return null;
  const conflicted = entry.status === "conflicted";
  const label = vcsEntryBadgeLabel(entry);
  return (
    <span
      data-testid={`vcs-mark-${entry.status}`}
      data-vcs-status={entry.status}
      data-vcs-kind={entry.kind}
      role="img"
      aria-label={label}
      title={vcsEntryDetail(entry)}
      className={`inline-flex h-4 shrink-0 items-center gap-0.5 rounded-full px-1 text-[length:10px] font-semibold leading-none ${
        conflicted
          ? "bg-[var(--danger-soft)] text-[var(--danger-soft-text)]"
          : "bg-[var(--warning-soft)] text-[var(--warning)]"
      } ${iconOnly ? "w-4 justify-center px-0" : ""} ${className}`}
    >
      {conflicted ? <AlertTriangleIcon size={10} /> : <PencilIcon size={9} />}
      {iconOnly ? (
        <span className="sr-only">
          {t(conflicted ? "vcs.badgeConflictShort" : "vcs.badgeChangedShort")}
        </span>
      ) : (
        <span>{t(conflicted ? "vcs.badgeConflictShort" : "vcs.badgeChangedShort")}</span>
      )}
    </span>
  );
}
