// Phase 14.06 confirmation dialog for plugin actions that declare confirm=true.

import { PlayIcon } from "@/components/icons";
import { Banner, Button, Dialog, DialogContent, DialogFooter } from "@/components/ui";
import { t } from "@/i18n";
import { usePluginsStore } from "@/stores/plugins";

export function PluginActionConfirmDialog() {
  const pending = usePluginsStore((state) => state.pendingConfirm);
  const confirmPending = usePluginsStore((state) => state.confirmPending);
  const cancelPending = usePluginsStore((state) => state.cancelPending);
  if (!pending) return null;
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(next) => {
        if (!next) cancelPending();
      }}
    >
      <DialogContent
        title={t("phase14.plugins.confirmTitle")}
        description={t("phase14.plugins.confirmDescription", {
          plugin: pending.pluginName,
          action: pending.actionName,
          count: pending.paths.length,
        })}
        size="md"
        tone="warning"
        icon={<PlayIcon size={18} />}
        data-testid="plugin-action-confirm-dialog"
      >
        <div className="flex flex-col gap-3 px-5 py-4">
          <Banner tone="warning" title={t("phase14.plugins.confirmWarningTitle")}>
            {t("phase14.plugins.confirmWarning")}
          </Banner>
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            <p className="font-medium text-[var(--text-primary)]">
              {t("phase14.plugins.confirmItem", { name: pending.pluginName })}
            </p>
            <p className="mt-1">
              {t("phase14.plugins.permissions", {
                list:
                  pending.permissions.length > 0
                    ? pending.permissions.join(", ")
                    : t("phase14.plugins.noPermissions"),
              })}
            </p>
            <ul className="mt-2 max-h-24 overflow-auto font-[var(--font-mono)]">
              {pending.paths.slice(0, 6).map((path) => (
                <li key={path} className="truncate-1" title={path}>
                  {path}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="secondary"
            size="sm"
            data-testid="plugin-action-confirm-cancel"
            onClick={cancelPending}
          >
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="plugin-action-confirm-run"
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
