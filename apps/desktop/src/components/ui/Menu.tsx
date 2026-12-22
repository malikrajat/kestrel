import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  type ComponentProps,
  type ComponentPropsWithoutRef,
  forwardRef,
  type ReactNode,
} from "react";
import { CheckIcon, ChevronRightIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

/** Non-modal by default: menus must not hide/freeze the whole app (axe aria-hidden-focus). */
export function Menu({ modal = false, ...props }: ComponentProps<typeof DropdownMenu.Root>) {
  return <DropdownMenu.Root modal={modal} {...props} />;
}
export const MenuTrigger = DropdownMenu.Trigger;

const ITEM_BASE =
  "relative flex cursor-pointer select-none items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[length:var(--text-md)] text-[var(--text-primary)] outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-[var(--bg-hover)]";

export const MenuContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof DropdownMenu.Content>
>(function MenuContent({ className, sideOffset = 4, align = "start", ...props }, ref) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        ref={ref}
        sideOffset={sideOffset}
        align={align}
        className={cn("surface-popover z-[var(--z-dropdown)] min-w-[190px] p-1", className)}
        {...props}
      />
    </DropdownMenu.Portal>
  );
});

export interface MenuItemProps extends ComponentPropsWithoutRef<typeof DropdownMenu.Item> {
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
}

export const MenuItem = forwardRef<HTMLDivElement, MenuItemProps>(function MenuItem(
  { className, icon, shortcut, danger, children, ...props },
  ref,
) {
  return (
    <DropdownMenu.Item
      ref={ref}
      className={cn(ITEM_BASE, danger && "text-[var(--danger)]", className)}
      {...props}
    >
      {icon ? (
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut ? (
        <span aria-hidden="true" className="kbd ml-3 shrink-0">
          {shortcut}
        </span>
      ) : null}
    </DropdownMenu.Item>
  );
});

export const MenuCheckboxItem = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof DropdownMenu.CheckboxItem> & { shortcut?: string }
>(function MenuCheckboxItem({ className, children, shortcut, ...props }, ref) {
  return (
    <DropdownMenu.CheckboxItem ref={ref} className={cn(ITEM_BASE, "pl-7", className)} {...props}>
      <DropdownMenu.ItemIndicator className="absolute left-2 flex items-center text-[var(--accent)]">
        <CheckIcon size={13} strokeWidth={2.2} />
      </DropdownMenu.ItemIndicator>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut ? (
        <span aria-hidden="true" className="kbd ml-3 shrink-0">
          {shortcut}
        </span>
      ) : null}
    </DropdownMenu.CheckboxItem>
  );
});

export const MenuSeparator = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof DropdownMenu.Separator>
>(function MenuSeparator({ className, ...props }, ref) {
  return (
    <DropdownMenu.Separator
      ref={ref}
      className={cn("my-1 h-px bg-[var(--border-subtle)]", className)}
      {...props}
    />
  );
});

export const MenuLabel = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof DropdownMenu.Label>
>(function MenuLabel({ className, ...props }, ref) {
  return (
    <DropdownMenu.Label
      ref={ref}
      className={cn(
        "px-2 py-1 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]",
        className,
      )}
      {...props}
    />
  );
});

export const MenuSub = DropdownMenu.Sub;

export const MenuSubTrigger = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof DropdownMenu.SubTrigger> & { icon?: ReactNode }
>(function MenuSubTrigger({ className, icon, children, ...props }, ref) {
  return (
    <DropdownMenu.SubTrigger ref={ref} className={cn(ITEM_BASE, className)} {...props}>
      {icon ? (
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <ChevronRightIcon size={13} className="shrink-0 text-[var(--text-tertiary)]" />
    </DropdownMenu.SubTrigger>
  );
});

export const MenuSubContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof DropdownMenu.SubContent>
>(function MenuSubContent({ className, ...props }, ref) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.SubContent
        ref={ref}
        sideOffset={6}
        className={cn("surface-popover z-[var(--z-dropdown)] min-w-[180px] p-1", className)}
        {...props}
      />
    </DropdownMenu.Portal>
  );
});
