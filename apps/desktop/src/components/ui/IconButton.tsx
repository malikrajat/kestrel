import { forwardRef, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Button, type ButtonProps } from "./Button";

export interface IconButtonProps extends Omit<ButtonProps, "children" | "aria-label"> {
  /** Required accessible name; also used as fallback tooltip. */
  label: string;
  tooltip?: string;
  active?: boolean;
  children: ReactNode;
}

/** Square icon-only button with a required accessible label. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, tooltip, active = false, className, variant, size = "md", children, ...props },
  ref,
) {
  const dimension =
    size === "sm"
      ? "h-[var(--control-height-sm)] w-[var(--control-height-sm)]"
      : "h-[var(--control-height)] w-[var(--control-height)]";
  return (
    <Button
      ref={ref}
      variant={variant ?? (active ? "subtle" : "ghost")}
      size={size}
      aria-label={label}
      aria-pressed={active || undefined}
      title={tooltip ?? label}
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
});
