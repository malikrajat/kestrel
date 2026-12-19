import { forwardRef, type InputHTMLAttributes, useId } from "react";
import { cn } from "@/lib/cn";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
  inputSize?: "sm" | "md";
}

const INPUT_BASE =
  "w-full rounded-[var(--radius-md)] border bg-[var(--bg-surface)] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] transition-colors duration-150 hover:border-[var(--border-strong)] focus-visible:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-[var(--danger)]";

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, label, hint, error, id, inputSize = "md", ...props },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      {label ? (
        <label
          htmlFor={inputId}
          className="text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]"
        >
          {label}
        </label>
      ) : null}
      <input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          INPUT_BASE,
          "border-[var(--border-subtle)] px-2.5",
          inputSize === "sm"
            ? "h-[var(--control-height-sm)] text-[length:var(--text-sm)]"
            : "h-[var(--control-height)] text-[length:var(--text-md)]",
        )}
        {...props}
      />
      {error ? (
        <p
          id={`${inputId}-error`}
          role="alert"
          className="text-[length:var(--text-xs)] text-[var(--danger)]"
        >
          {error}
        </p>
      ) : hint ? (
        <p
          id={`${inputId}-hint`}
          className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
        >
          {hint}
        </p>
      ) : null}
    </div>
  );
});
