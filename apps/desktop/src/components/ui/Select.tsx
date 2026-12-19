import * as SelectPrimitive from "@radix-ui/react-select";
import { useId } from "react";
import { CheckIcon, ChevronDownIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  id?: string;
  label?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  "data-testid"?: string;
}

export function Select({
  id,
  label,
  value,
  onValueChange,
  options,
  placeholder = "Select…",
  disabled,
  className,
  ariaLabel,
  "data-testid": dataTestId,
}: SelectProps) {
  const generated = useId();
  const selectId = id ?? generated;
  const selected = options.find((option) => option.value === value);
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      {label ? (
        <label
          htmlFor={selectId}
          className="text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]"
        >
          {label}
        </label>
      ) : null}
      <SelectPrimitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
        <SelectPrimitive.Trigger
          id={selectId}
          data-testid={dataTestId}
          aria-label={ariaLabel ?? (label ? undefined : placeholder)}
          className="flex h-[var(--control-height)] w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-left text-[length:var(--text-md)] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] focus-visible:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-[var(--text-tertiary)]"
        >
          <SelectPrimitive.Value placeholder={placeholder}>{selected?.label}</SelectPrimitive.Value>
          <SelectPrimitive.Icon className="text-[var(--text-tertiary)]">
            <ChevronDownIcon size={14} />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
        <SelectPrimitive.Portal>
          <SelectPrimitive.Content
            position="popper"
            sideOffset={4}
            className="surface-popover z-[310] max-h-[min(320px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden"
          >
            <SelectPrimitive.Viewport className="p-1">
              {options.map((option) => (
                <SelectPrimitive.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className="relative flex cursor-pointer select-none items-center gap-2 rounded-[var(--radius-sm)] py-1.5 pl-2 pr-7 text-[length:var(--text-md)] text-[var(--text-primary)] outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-[var(--bg-hover)]"
                >
                  <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator className="absolute right-2 flex items-center text-[var(--accent)]">
                    <CheckIcon size={14} strokeWidth={2} />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.Viewport>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
    </div>
  );
}
