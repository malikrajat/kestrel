// Phase 12.04 built-in "Calculate SHA-256" result dialog.

import { Button, Dialog, DialogContent } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { useActionsStore } from "@/stores/actions";
import { useToastStore } from "@/stores/toast";

export function HashResultDialog() {
  const result = useActionsStore((state) => state.lastHashResult);
  const close = useActionsStore((state) => state.closeHashResult);
  if (!result) return null;
  const text = result.hashes.map((hash) => `${hash.sha256}  ${hash.path}`).join("\n");
  return (
    <Dialog
      open={result !== null}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("actions.hashDialogTitle")}
        description={t("actions.hashDialogDescription", { count: result.hashes.length })}
        size="lg"
        data-testid="hash-result-dialog"
      >
        <div className="scroll-area flex max-h-[min(480px,70vh)] flex-1 flex-col gap-2 overflow-auto px-5 py-4">
          {result.hashes.map((hash, index) => (
            <div
              key={`${hash.path}:${hash.sha256}`}
              data-testid={`hash-result-row-${index}`}
              className="flex flex-col gap-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
            >
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                  {hash.name}
                </span>
                <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {formatBytes(hash.size)}
                </span>
              </div>
              <p className="break-all text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {hash.path}
              </p>
              <code className="text-selectable break-all font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {hash.sha256}
              </code>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <Button
            size="sm"
            variant="secondary"
            data-testid="hash-result-copy"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(text)
                .then(() =>
                  useToastStore.getState().push({
                    title: t("actions.hashesCopied"),
                    tone: "info",
                    durationMs: 2000,
                  }),
                )
                .catch(() => {});
            }}
          >
            {t("actions.copyHashes")}
          </Button>
          <Button size="sm" variant="primary" data-testid="hash-result-close" onClick={close}>
            {t("common.close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
