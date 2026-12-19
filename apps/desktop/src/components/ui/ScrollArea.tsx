import { forwardRef, type HTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export type ScrollAreaProps = HTMLAttributes<HTMLDivElement>;

/** Scroll container with consistent overscroll/scrollbar styling. */
export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(function ScrollArea(
  { className, ...props },
  ref,
) {
  return <div ref={ref} className={cn("scroll-area min-h-0 min-w-0", className)} {...props} />;
});
