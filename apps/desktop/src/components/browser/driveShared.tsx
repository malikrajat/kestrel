// Shared drive presentation helpers (capacity bars, type glyphs/labels).

import { HardDriveIcon, NetworkIcon } from "@/components/icons";
import { formatBytes, t } from "@/i18n";
import type { DriveInfo } from "@/lib/ipc/types";

export function driveUsedBytes(drive: DriveInfo): number {
  const total = drive.totalBytes ?? 0;
  if (total <= 0) return 0;
  const free = Math.min(total, Math.max(0, drive.freeBytes ?? 0));
  return Math.max(0, total - free);
}

export function driveUsedPercent(drive: DriveInfo): number {
  const total = drive.totalBytes ?? 0;
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((driveUsedBytes(drive) / total) * 100)));
}

export function driveMediaLabelKey(drive: DriveInfo): string {
  const key = drive.mediaType || drive.kind;
  const known = ["ssd", "hdd", "removable", "optical", "network", "root", "unknown"];
  return known.includes(key) ? `drive.type.${key}` : "drive.type.unknown";
}

export function driveKindLabelKey(drive: DriveInfo): string {
  const known = ["fixed", "removable", "optical", "network", "ramdisk", "root", "unknown"];
  const key = known.includes(drive.kind) ? drive.kind : "unknown";
  return `drive.kind.${key}`;
}

export function DriveGlyph({
  drive,
  size = 18,
  className = "",
}: {
  drive: DriveInfo;
  size?: number;
  className?: string;
}) {
  if (drive.network) {
    return <NetworkIcon size={size} className={className} />;
  }
  return <HardDriveIcon size={size} className={className} />;
}

export function DriveCapacityBar({
  drive,
  compact = false,
  testId,
}: {
  drive: DriveInfo;
  compact?: boolean;
  testId?: string;
}) {
  const total = drive.totalBytes ?? 0;
  if (total <= 0) {
    return drive.detail ? (
      <span className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
        {drive.detail}
      </span>
    ) : null;
  }
  const free = Math.max(0, Math.min(total, drive.freeBytes ?? 0));
  const used = Math.max(0, total - free);
  const percent = driveUsedPercent(drive);
  const ariaLabel = t("drive.capacityAria", {
    name: drive.label,
    used: formatBytes(used),
    total: formatBytes(total),
    free: formatBytes(free),
  });
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid={testId}>
      <div
        role="progressbar"
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={t("drive.capacityValue", {
          used: formatBytes(used),
          total: formatBytes(total),
        })}
        className={`${compact ? "h-1" : "h-2"} w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]`}
      >
        <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${percent}%` }} />
      </div>
      {!compact ? (
        <div className="flex items-center justify-between gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          <span>
            {t("drive.capacityUsed", { used: formatBytes(used), total: formatBytes(total) })}
          </span>
          <span className="text-[var(--text-tertiary)]">
            {t("drive.capacityFree", { free: formatBytes(free) })}
          </span>
        </div>
      ) : null}
    </div>
  );
}
