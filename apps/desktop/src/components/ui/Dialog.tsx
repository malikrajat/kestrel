import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  type ComponentProps,
  type ComponentPropsWithoutRef,
  createContext,
  forwardRef,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from "react";
import { XIcon } from "@/components/icons";
import { cn } from "@/lib/cn";
import { IconButton } from "./IconButton";

type OpenerRef = { current: HTMLElement | null };
const DialogOpenerContext = createContext<OpenerRef | null>(null);

/** Dialog root that remembers the keyboard focus owner for reliable restoration. */
export function Dialog({
  open,
  onOpenChange,
  children,
  ...props
}: ComponentProps<typeof DialogPrimitive.Root>) {
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open === true && !wasOpen.current && typeof document !== "undefined") {
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }
  wasOpen.current = open === true;
  return (
    <DialogOpenerContext.Provider value={openerRef}>
      <DialogPrimitive.Root
        {...props}
        open={open}
        onOpenChange={(next) => {
          if (next && !openerRef.current && typeof document !== "undefined") {
            const active = document.activeElement;
            if (active instanceof HTMLElement && active !== document.body) {
              openerRef.current = active;
            }
          }
          onOpenChange?.(next);
        }}
      >
        {children}
      </DialogPrimitive.Root>
    </DialogOpenerContext.Provider>
  );
}
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export type DialogSize = "sm" | "md" | "lg" | "xl";

const SIZES: Record<DialogSize, string> = {
  sm: "w-[min(92vw,420px)]",
  md: "w-[min(92vw,560px)]",
  lg: "w-[min(94vw,760px)]",
  xl: "w-[min(96vw,960px)]",
};

export interface DialogContentProps
  extends Omit<ComponentPropsWithoutRef<typeof DialogPrimitive.Content>, "title"> {
  title: ReactNode;
  description?: ReactNode;
  size?: DialogSize;
  showClose?: boolean;
  children?: ReactNode;
}

export const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(function DialogContent(
  {
    className,
    title,
    description,
    size = "md",
    showClose = true,
    children,
    onOpenAutoFocus,
    onCloseAutoFocus,
    ...props
  },
  ref,
) {
  // Restore the captured opener explicitly on close/unmount so keyboard focus
  // is never lost to <body> after Escape/Close.
  const openerRef = useContext(DialogOpenerContext);
  const restoreOpener = useCallback(() => {
    const opener = openerRef?.current;
    if (openerRef) openerRef.current = null;
    if (opener?.isConnected && !opener.hasAttribute("disabled")) {
      opener.focus({ preventScroll: true });
    }
  }, [openerRef]);
  useEffect(
    () => () => {
      if (
        typeof document !== "undefined" &&
        (document.activeElement === document.body || document.activeElement === null)
      ) {
        restoreOpener();
      }
    },
    [restoreOpener],
  );
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="animate-fade-in fixed inset-0 z-[var(--z-overlay)] bg-[var(--bg-scrim)]" />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          "surface-dialog fixed left-1/2 top-1/2 z-[var(--z-modal)] flex max-h-[88vh] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden focus:outline-none",
          SIZES[size],
          className,
        )}
        {...props}
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event);
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          restoreOpener();
        }}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="min-w-0">
            <DialogPrimitive.Title className="truncate text-[length:var(--text-lg)] font-semibold text-[var(--text-primary)]">
              {title}
            </DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="mt-0.5 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                {description}
              </DialogPrimitive.Description>
            ) : null}
          </div>
          {showClose ? (
            <DialogPrimitive.Close asChild>
              <IconButton label="Close dialog" size="sm">
                <XIcon size={14} />
              </IconButton>
            </DialogPrimitive.Close>
          ) : null}
        </div>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
});
