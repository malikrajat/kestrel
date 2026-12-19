import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { type ComponentPropsWithoutRef, forwardRef, useId } from "react";
import { CheckIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

export interface CheckboxProps
  extends Omit<ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>, "id"> {
  id?: string;
  label?: string;
  description?: string;
  className?: string;
}

export const Checkbox = forwardRef<HTMLButtonElement, CheckboxProps>(function Checkbox(
  { id, label, description, className, ...props },
  ref,
) {
  const generatedId = useId();
  const boxId = id ?? generatedId;
  return (
    <div className={cn("flex items-start gap-2.5", className)}>
      <CheckboxPrimitive.Root
        ref={ref}
        id={boxId}
        className="mt-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--accent-on)] transition-colors hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-[var(--accent)] data-[state=checked]:bg-[var(--accent)] data-[state=indeterminate]:border-[var(--accent)] data-[state=indeterminate]:bg-[var(--accent)]"
        {...props}
      >
        <CheckboxPrimitive.Indicator className="flex items-center justify-center">
          {props.checked === "indeterminate" ? (
            <span className="h-0.5 w-2.5 rounded-full bg-current" />
          ) : (
            <CheckIcon size={12} strokeWidth={2.2} />
          )}
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      {label || description ? (
        <label htmlFor={boxId} className="min-w-0 cursor-pointer select-none">
          {label ? (
            <span className="block text-[length:var(--text-md)] leading-5 text-[var(--text-primary)]">
              {label}
            </span>
          ) : null}
          {description ? (
            <span className="mt-0.5 block text-[length:var(--text-xs)] leading-4 text-[var(--text-tertiary)]">
              {description}
            </span>
          ) : null}
        </label>
      ) : null}
    </div>
  );
});
