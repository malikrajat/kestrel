import type { ReactNode } from "react";
import { InfoIcon } from "@/components/icons";
import { cn } from "@/lib/cn";
import { SpinnerIcon } from "./Spinner";

export interface SpinnerProps {
  size?: number;
  label?: string;
  className?: string;
}

export function Spinner({ size = 16, label = "Loading", className }: SpinnerProps) {
  return (
    <span role="status" aria-label={label} className={cn("inline-flex items-center", className)}>
      <SpinnerIcon size={size} />
    </span>
  );
}

export interface SkeletonProps {
  className?: string;
  width?: number | string;
  height?: number | string;
}

export function Skeleton({ className, width, height }: SkeletonProps) {
  return (
    <span
      aria-hidden="true"
      className={cn("skeleton-shimmer block rounded-[var(--radius-sm)]", className)}
      style={{ width, height: height ?? "1em" }}
    />
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2 px-6 py-8 text-center",
        className,
      )}
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
        {icon ?? <InfoIcon size={18} />}
      </span>
      <p className="text-[length:var(--text-base)] font-semibold text-[var(--text-primary)]">
        {title}
      </p>
      {description ? (
        <p className="max-w-[380px] text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
