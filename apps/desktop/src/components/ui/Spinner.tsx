import { cn } from "@/lib/cn";

export interface SpinnerIconProps {
  size?: number;
  className?: string;
}

/** Visual-only spinner glyph (accessible wrapper lives in Feedback.tsx). */
export function SpinnerIcon({ size = 16, className }: SpinnerIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={cn("animate-spin-slow", className)}
    >
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path
        d="M13.5 8A5.5 5.5 0 0 0 8 2.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
