// Phase 12.04 confirmation dialog for external custom actions (and shell-mode
// warning). Built-in safe actions run without confirmation.

import { Banner, Button, Dialog, DialogContent } from "@/components/ui";
import { t } from "@/i18n";
import { useActionsStore } from "@/stores/actions";

export function ActionConfirmDialog() {
  const pending = useActionsStore((state) => state.pendingConfirm);
  const confirmPending = useActionsStore((state) => state.confirmPending);
  const cancelPending = useActionsStore((state) => state.cancelPending);
  if (!pending) return null;
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(next) => {
        if (!next) cancelPending();
      }}
    >
      <DialogContent
        title={t("actions.confirmTitle")}
        description={t("actions.confirmDescription", {
          name: pending.actionName,
          count: pending.paths.length,
        })}
        size="sm"
        data-testid="action-confirm-dialog"
      >
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            {t("actions.confirmBody")}
          </p>
          {pending.shellMode ? (
            <Banner tone="warning" title={t("actions.shellWarningTitle")}>
              {t("actions.shellWarning")}
            </Banner>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <Button
            variant="ghost"
            size="sm"
            data-testid="action-confirm-cancel"
            onClick={cancelPending}
          >
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="action-confirm-run"
            onClick={() => void confirmPending()}
          >
            {t("actions.run")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
