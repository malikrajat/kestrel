import type { ReactNode } from "react";
import { AlertCircleIcon, AlertTriangleIcon, CheckIcon, InfoIcon, XIcon } from "@/components/icons";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

export type BannerTone = "info" | "success" | "warning" | "danger";

const STYLES: Record<BannerTone, string> = {
  info: "border-[var(--info)]/35 bg-[var(--info-soft)] text-[var(--text-primary)]",
  success: "border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--text-primary)]",
  warning: "border-[var(--warning)]/40 bg-[var(--warning-soft)] text-[var(--text-primary)]",
  danger: "border-[var(--danger)]/40 bg-[var(--danger-soft)] text-[var(--text-primary)]",
};

const ICONS: Record<BannerTone, typeof InfoIcon> = {
  info: InfoIcon,
  success: CheckIcon,
  warning: AlertTriangleIcon,
  danger: AlertCircleIcon,
};

export interface BannerProps {
  tone?: BannerTone;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
  className?: string;
  "data-testid"?: string;
}

export function Banner({
  tone = "info",
  title,
  children,
  actions,
  onDismiss,
  className,
  "data-testid": dataTestId,
}: BannerProps) {
  const ToneIcon = ICONS[tone];
  return (
    <div
      data-testid={dataTestId}
      role={tone === "danger" || tone === "warning" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2.5 rounded-[var(--radius-md)] border px-3 py-2",
        STYLES[tone],
        className,
      )}
    >
      <span className="mt-0.5 shrink-0 text-[var(--text-secondary)]">
        <ToneIcon size={15} />
      </span>
      <div className="min-w-0 flex-1 text-[length:var(--text-sm)] leading-5">
        {title ? <p className="font-semibold text-[var(--text-primary)]">{title}</p> : null}
        {children ? <div className="text-[var(--text-secondary)]">{children}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      {onDismiss ? (
        <button
          type="button"
          aria-label={t("common.dismiss")}
          onClick={onDismiss}
          className="shrink-0 cursor-pointer rounded-[var(--radius-sm)] p-1 text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <XIcon size={13} />
        </button>
      ) : null}
    </div>
  );
}
