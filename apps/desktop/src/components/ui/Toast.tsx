import { AlertCircleIcon, AlertTriangleIcon, CheckIcon, InfoIcon, XIcon } from "@/components/icons";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import { type ToastTone, useToastStore } from "@/stores/toast";

const TONE_STYLES: Record<ToastTone, string> = {
  info: "border-[var(--border-subtle)]",
  success: "border-[var(--success)]/35",
  warning: "border-[var(--warning)]/40",
  danger: "border-[var(--danger)]/40",
};

const TONE_BADGES: Record<ToastTone, string> = {
  info: "bg-[var(--info-soft)] text-[var(--info)]",
  success: "bg-[var(--success-soft)] text-[var(--success)]",
  warning: "bg-[var(--warning-soft)] text-[var(--warning)]",
  danger: "bg-[var(--danger-soft)] text-[var(--danger)]",
};

const TONE_ICONS: Record<ToastTone, typeof InfoIcon> = {
  info: InfoIcon,
  success: CheckIcon,
  warning: AlertTriangleIcon,
  danger: AlertCircleIcon,
};

export interface ToastViewportProps {
  className?: string;
}

/** Renders the global toast stack from `useToastStore`. */
export function ToastViewport({ className }: ToastViewportProps) {
  const toasts = useToastStore((state) => state.toasts);
  const dismiss = useToastStore((state) => state.dismiss);
  return (
    <section
      aria-label={t("common.notifications")}
      aria-live="polite"
      className={cn(
        "pointer-events-none fixed bottom-9 right-3 z-[var(--z-toast)] flex w-[min(400px,calc(100vw-24px))] flex-col gap-2",
        className,
      )}
    >
      {toasts.map((toast) => {
        const ToneIcon = TONE_ICONS[toast.tone];
        const role = toast.tone === "danger" || toast.tone === "warning" ? "alert" : "status";
        return (
          <div
            key={toast.id}
            role={role}
            data-testid="toast"
            data-tone={toast.tone}
            className={cn(
              "pointer-events-auto flex items-start gap-2.5 rounded-[var(--radius-lg)] border bg-[var(--bg-elevated)] p-2.5 shadow-[var(--shadow-md)]",
              TONE_STYLES[toast.tone],
            )}
          >
            <span
              className={cn(
                "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                TONE_BADGES[toast.tone],
              )}
            >
              <ToneIcon size={15} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[length:var(--text-md)] font-semibold leading-5 text-[var(--text-primary)]">
                {toast.title}
              </p>
              {toast.description ? (
                <p className="mt-0.5 break-words text-[length:var(--text-xs)] leading-4 text-[var(--text-secondary)]">
                  {toast.description}
                </p>
              ) : null}
              {toast.detail ? (
                <p className="text-selectable mt-1 max-h-20 overflow-auto break-words rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-1.5 py-1 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {toast.detail}
                </p>
              ) : null}
              {toast.actions && toast.actions.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {toast.actions.map((action, index) => (
                    <button
                      key={action.label}
                      type="button"
                      onClick={action.onClick}
                      className={cn(
                        "cursor-pointer rounded-[var(--radius-md)] border px-2.5 py-1 text-[length:var(--text-xs)] font-medium transition-colors",
                        index === 0
                          ? "border-transparent bg-[var(--accent)] text-[var(--accent-on)] hover:bg-[var(--accent-hover)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]",
                      )}
                    >
                      {action.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              aria-label={t("common.dismissNotification")}
              onClick={() => dismiss(toast.id)}
              className="shrink-0 cursor-pointer rounded-full p-1 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <XIcon size={13} />
            </button>
          </div>
        );
      })}
    </section>
  );
}
