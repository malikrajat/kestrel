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
import { t } from "@/i18n";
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
export type DialogTone = "neutral" | "info" | "success" | "warning" | "danger";

const SIZES: Record<DialogSize, string> = {
  sm: "w-[min(92vw,440px)]",
  md: "w-[min(92vw,600px)]",
  lg: "w-[min(94vw,760px)]",
  xl: "w-[min(96vw,960px)]",
};

const TONE_BADGES: Record<DialogTone, string> = {
  neutral: "bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
  info: "bg-[var(--accent-soft)] text-[var(--accent)]",
  success: "bg-[var(--success-soft)] text-[var(--success)]",
  warning: "bg-[var(--warning-soft)] text-[var(--warning)]",
  danger: "bg-[var(--danger-soft)] text-[var(--danger)]",
};

export interface DialogContentProps
  extends Omit<ComponentPropsWithoutRef<typeof DialogPrimitive.Content>, "title"> {
  title: ReactNode;
  description?: ReactNode;
  size?: DialogSize;
  showClose?: boolean;
  /** Optional leading icon badge that gives the dialog an instant visual cue. */
  icon?: ReactNode;
  /** Color tone for the leading icon badge (decorative only). */
  tone?: DialogTone;
  children?: ReactNode;
}

export const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(function DialogContent(
  {
    className,
    title,
    description,
    size = "md",
    showClose = true,
    icon,
    tone = "neutral",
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
  const contentRef = useRef<HTMLDivElement | null>(null);
  const assignRef = useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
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
      <DialogPrimitive.Overlay className="animate-fade-in fixed inset-0 z-[var(--z-overlay)] bg-[var(--bg-scrim)] backdrop-blur-[2px]" />
      <DialogPrimitive.Content
        ref={assignRef}
        tabIndex={-1}
        className={cn(
          "surface-dialog animate-dialog-in fixed left-1/2 top-1/2 z-[var(--z-modal)] flex max-h-[88vh] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden focus:outline-none",
          SIZES[size],
          className,
        )}
        {...props}
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event);
          if (event.defaultPrevented) return;
          // Focus the dialog surface itself (instead of the close button) so
          // screen readers announce the title/description and no control is
          // shown with a keyboard focus ring on pointer-open.
          const target = contentRef.current;
          if (target) {
            event.preventDefault();
            target.focus({ preventScroll: true });
          }
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          restoreOpener();
        }}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 pb-4 pt-5">
          <div className="flex min-w-0 items-start gap-3">
            {icon ? (
              <span
                aria-hidden="true"
                className={cn(
                  "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-lg)]",
                  TONE_BADGES[tone],
                )}
              >
                {icon}
              </span>
            ) : null}
            <div className="min-w-0">
              <DialogPrimitive.Title className="break-words text-[length:var(--text-lg)] font-semibold leading-6 tracking-[-0.01em] text-[var(--text-primary)]">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 break-words text-[length:var(--text-md)] leading-5 text-[var(--text-secondary)]">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </div>
          </div>
          {showClose ? (
            <DialogPrimitive.Close asChild>
              <IconButton
                label={t("common.closeDialog")}
                size="sm"
                className="h-8 w-8 rounded-full text-[var(--text-secondary)]"
              >
                <XIcon size={16} />
              </IconButton>
            </DialogPrimitive.Close>
          ) : null}
        </div>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
});

/** Shared dialog action bar: consistent spacing, surface and divider. */
export function DialogFooter({ className, children, ...props }: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3.5",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
