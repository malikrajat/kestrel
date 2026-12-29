import { type ButtonHTMLAttributes, forwardRef } from "react";
import { cn } from "@/lib/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "subtle" | "danger" | "sponsor";
export type ButtonSize = "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const BASE =
  "inline-flex cursor-pointer select-none items-center justify-center gap-2 whitespace-nowrap rounded-[var(--radius-md)] font-semibold leading-none tracking-[-0.005em] transition-[background-color,border-color,color,box-shadow,transform] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 [&_svg]:shrink-0";

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "border border-transparent bg-[var(--accent)] text-[var(--accent-on)] shadow-[var(--shadow-control)] hover:bg-[var(--accent-hover)]",
  secondary:
    "border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-control)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]",
  ghost: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
  subtle:
    "border border-transparent bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-active)]",
  danger:
    "border border-transparent bg-[var(--danger-fill)] text-[var(--danger-on)] shadow-[var(--shadow-control)] hover:brightness-95",
  sponsor:
    "border border-transparent bg-[var(--sponsor)] text-[var(--sponsor-on)] shadow-[var(--shadow-control)] hover:bg-[var(--sponsor-hover)]",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-[var(--button-height-sm)] px-3.5 text-[length:var(--text-md)]",
  md: "h-[var(--button-height-md)] px-4 text-[length:var(--text-base)]",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = "secondary", size = "md", type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(BASE, VARIANTS[variant], SIZES[size], className)}
      {...props}
    />
  );
});
