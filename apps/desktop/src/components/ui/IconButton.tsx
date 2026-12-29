import { forwardRef, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { splitTooltipText } from "@/lib/tooltip";
import { Button, type ButtonProps } from "./Button";
import { Tooltip } from "./Tooltip";

export interface IconButtonProps extends Omit<ButtonProps, "children" | "aria-label"> {
  /** Required accessible name; also used as fallback tooltip. */
  label: string;
  tooltip?: string;
  active?: boolean;
  /** Classes applied to the tooltip wrapper (for responsive display utilities). */
  wrapperClassName?: string;
  children: ReactNode;
}

/** Square icon-only button with a required accessible label. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    tooltip,
    active = false,
    className,
    wrapperClassName,
    variant,
    size = "md",
    children,
    disabled,
    ...props
  },
  ref,
) {
  const dimension =
    size === "sm"
      ? "h-[var(--control-height-sm)] w-[var(--control-height-sm)]"
      : "h-[var(--control-height)] w-[var(--control-height)]";
  const button = (
    <Button
      ref={ref}
      variant={variant ?? (active ? "subtle" : "ghost")}
      size={size}
      aria-label={label}
      aria-pressed={active || undefined}
      disabled={disabled}
      className={cn(
        "shrink-0 px-0 font-medium",
        dimension,
        active && "bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent-soft)]",
        className,
      )}
      {...props}
    >
      {children}
    </Button>
  );
  const tip = splitTooltipText(tooltip ?? label);
  // Keep the button inside a stable wrapper: disabled buttons use
  // pointer-events:none, so the wrapper must own hover events, and the button
  // node must not be remounted when disabled toggles.
  return (
    <Tooltip content={tip.content} shortcut={tip.shortcut}>
      <span
        className={cn("inline-flex shrink-0", wrapperClassName)}
        data-disabled-tooltip={disabled ? "true" : undefined}
      >
        {button}
      </span>
    </Tooltip>
  );
});
