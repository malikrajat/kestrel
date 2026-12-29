import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { createContext, type ReactElement, type ReactNode, useContext } from "react";
import { cn } from "@/lib/cn";

const TooltipScopeContext = createContext(false);

export interface TooltipProviderProps {
  children: ReactNode;
  delayDuration?: number;
}

export function TooltipProvider({ children, delayDuration = 400 }: TooltipProviderProps) {
  return (
    <TooltipScopeContext.Provider value={true}>
      <TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={200}>
        {children}
      </TooltipPrimitive.Provider>
    </TooltipScopeContext.Provider>
  );
}

export interface TooltipProps {
  content: ReactNode;
  children: ReactElement;
  side?: "top" | "right" | "bottom" | "left";
  shortcut?: string;
  className?: string;
}

export function Tooltip({ content, children, side = "bottom", shortcut, className }: TooltipProps) {
  const inProvider = useContext(TooltipScopeContext);
  const root = (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            "surface-popover z-[var(--z-tooltip)] flex max-w-[280px] animate-fade-in items-center gap-2 px-2 py-1 text-[length:var(--text-xs)] leading-4 text-[var(--text-primary)]",
            className,
          )}
        >
          <span>{content}</span>
          {shortcut ? <span className="kbd">{shortcut}</span> : null}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
  if (inProvider) return root;
  // Radix requires a provider ancestor; fall back to a local one so isolated
  // primitives (tests, dialogs rendered standalone) still work.
  return (
    <TooltipPrimitive.Provider delayDuration={400} skipDelayDuration={200}>
      {root}
    </TooltipPrimitive.Provider>
  );
}
