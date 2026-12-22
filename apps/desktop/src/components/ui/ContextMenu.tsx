import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
import {
  type ComponentProps,
  type ComponentPropsWithoutRef,
  forwardRef,
  type ReactNode,
} from "react";
import { CheckIcon, ChevronRightIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

/** Non-modal by default so opening a context menu never aria-hides the app behind it. */
export function ContextMenu({
  modal = false,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root modal={modal} {...props} />;
}
export const ContextMenuTrigger = ContextMenuPrimitive.Trigger;
export const ContextMenuSub = ContextMenuPrimitive.Sub;
export const ContextMenuSubTrigger = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof ContextMenuPrimitive.SubTrigger> & { icon?: ReactNode }
>(function ContextMenuSubTrigger({ className, icon, children, ...props }, ref) {
  return (
    <ContextMenuPrimitive.SubTrigger
      ref={ref}
      className={cn(
        "relative flex cursor-pointer select-none items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[length:var(--text-md)] text-[var(--text-primary)] outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-[var(--bg-hover)] data-[state=open]:bg-[var(--bg-hover)]",
        className,
      )}
      {...props}
    >
      {icon ? (
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <ChevronRightIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" />
    </ContextMenuPrimitive.SubTrigger>
  );
});
export const ContextMenuSubContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof ContextMenuPrimitive.SubContent>
>(function ContextMenuSubContent({ className, ...props }, ref) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent
        ref={ref}
        className={cn(
          "surface-popover z-[var(--z-dropdown)] max-h-[var(--radix-context-menu-content-available-height)] min-w-[190px] overflow-y-auto overscroll-contain p-1",
          className,
        )}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
});

const ITEM_BASE =
  "relative flex cursor-pointer select-none items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[length:var(--text-md)] text-[var(--text-primary)] outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-[var(--bg-hover)]";

export const ContextMenuContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Content>
>(function ContextMenuContent({ className, ...props }, ref) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        ref={ref}
        className={cn(
          "surface-popover z-[var(--z-dropdown)] max-h-[var(--radix-context-menu-content-available-height)] min-w-[200px] overflow-y-auto overscroll-contain p-1",
          className,
        )}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
});

export interface ContextMenuItemProps
  extends ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Item> {
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
}

export const ContextMenuItem = forwardRef<HTMLDivElement, ContextMenuItemProps>(
  function ContextMenuItem({ className, icon, shortcut, danger, children, ...props }, ref) {
    return (
      <ContextMenuPrimitive.Item
        ref={ref}
        className={cn(ITEM_BASE, danger && "text-[var(--danger)]", className)}
        {...props}
      >
        {icon ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{children}</span>
        {shortcut ? <span className="kbd ml-3 shrink-0">{shortcut}</span> : null}
      </ContextMenuPrimitive.Item>
    );
  },
);

export const ContextMenuCheckboxItem = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof ContextMenuPrimitive.CheckboxItem>
>(function ContextMenuCheckboxItem({ className, children, ...props }, ref) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      ref={ref}
      className={cn(ITEM_BASE, "pl-7", className)}
      {...props}
    >
      <ContextMenuPrimitive.ItemIndicator className="absolute left-2 flex items-center text-[var(--accent)]">
        <CheckIcon size={13} strokeWidth={2.2} />
      </ContextMenuPrimitive.ItemIndicator>
      <span className="flex-1 truncate">{children}</span>
    </ContextMenuPrimitive.CheckboxItem>
  );
});

export const ContextMenuSeparator = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Separator>
>(function ContextMenuSeparator({ className, ...props }, ref) {
  return (
    <ContextMenuPrimitive.Separator
      ref={ref}
      className={cn("my-1 h-px bg-[var(--border-subtle)]", className)}
      {...props}
    />
  );
});

export const ContextMenuLabel = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Label>
>(function ContextMenuLabel({ className, ...props }, ref) {
  return (
    <ContextMenuPrimitive.Label
      ref={ref}
      className={cn(
        "px-2 py-1 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]",
        className,
      )}
      {...props}
    />
  );
});
