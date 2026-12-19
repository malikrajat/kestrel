import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { useId } from "react";
import { cn } from "@/lib/cn";

export interface RadioOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface RadioGroupProps {
  label?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: RadioOption[];
  name?: string;
  orientation?: "vertical" | "horizontal";
  className?: string;
  disabled?: boolean;
}

export function RadioGroup({
  label,
  value,
  onValueChange,
  options,
  name,
  orientation = "vertical",
  className,
  disabled,
}: RadioGroupProps) {
  const generated = useId();
  const groupLabelId = `${generated}-label`;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {label ? (
        <span
          id={groupLabelId}
          className="text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]"
        >
          {label}
        </span>
      ) : null}
      <RadioGroupPrimitive.Root
        aria-labelledby={label ? groupLabelId : undefined}
        value={value}
        onValueChange={onValueChange}
        name={name}
        disabled={disabled}
        orientation={orientation}
        className={cn("flex gap-2", orientation === "vertical" ? "flex-col" : "flex-wrap")}
      >
        {options.map((option) => {
          const optionId = `${generated}-${option.value}`;
          return (
            <div key={option.value} className="flex items-start gap-2">
              <RadioGroupPrimitive.Item
                id={optionId}
                value={option.value}
                disabled={option.disabled}
                className="mt-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] transition-colors hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-[var(--accent)]"
              >
                <RadioGroupPrimitive.Indicator className="flex h-2 w-2 items-center justify-center rounded-full bg-[var(--accent)]" />
              </RadioGroupPrimitive.Item>
              <label htmlFor={optionId} className="min-w-0 cursor-pointer select-none">
                <span className="block text-[length:var(--text-md)] leading-5 text-[var(--text-primary)]">
                  {option.label}
                </span>
                {option.description ? (
                  <span className="mt-0.5 block text-[length:var(--text-xs)] leading-4 text-[var(--text-tertiary)]">
                    {option.description}
                  </span>
                ) : null}
              </label>
            </div>
          );
        })}
      </RadioGroupPrimitive.Root>
    </div>
  );
}
