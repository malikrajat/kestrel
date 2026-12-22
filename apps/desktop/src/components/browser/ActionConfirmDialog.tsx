// Phase 12.04 confirmation dialog for external custom actions (and shell-mode
// warning). Built-in safe actions run without confirmation.

import { PlayIcon } from "@/components/icons";
import { Banner, Button, Dialog, DialogContent, DialogFooter } from "@/components/ui";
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
        tone="warning"
        icon={<PlayIcon size={18} />}
        data-testid="action-confirm-dialog"
      >
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-[length:var(--text-sm)] leading-5 text-[var(--text-secondary)]">
            {t("actions.confirmBody")}
          </p>
          {pending.shellMode ? (
            <Banner tone="warning" title={t("actions.shellWarningTitle")}>
              {t("actions.shellWarning")}
            </Banner>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            variant="secondary"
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
            <PlayIcon size={14} />
            {t("actions.run")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
