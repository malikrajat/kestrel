import * as SwitchPrimitive from "@radix-ui/react-switch";
import { useId } from "react";
import { cn } from "@/lib/cn";

export interface SwitchProps {
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  disabled?: boolean;
  name?: string;
  className?: string;
}

export function Switch({
  id,
  checked,
  onCheckedChange,
  label,
  description,
  disabled,
  name,
  className,
}: SwitchProps) {
  const generated = useId();
  const switchId = id ?? generated;
  return (
    <div className={cn("flex items-start justify-between gap-4", className)}>
      {label || description ? (
        <label htmlFor={switchId} className="min-w-0 flex-1 cursor-pointer select-none">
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
      <SwitchPrimitive.Root
        id={switchId}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        name={name}
        className="relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent bg-[var(--border-strong)] transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-[var(--accent)]"
      >
        <SwitchPrimitive.Thumb className="pointer-events-none block h-4 w-4 translate-x-0.5 rounded-full bg-white shadow-[var(--shadow-sm)] transition-transform duration-150 data-[state=checked]:translate-x-[18px]" />
      </SwitchPrimitive.Root>
    </div>
  );
}
