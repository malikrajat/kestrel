import { Button, Dialog, DialogContent } from "@/components/ui";
import { t } from "@/i18n";
import { useUiStore } from "@/stores/ui";
import { ToolbarCustomizer } from "./ToolbarCustomizer";

export function ToolbarCustomizeDialog() {
  const open = useUiStore((state) => state.toolbarCustomizeOpen);
  const close = useUiStore((state) => state.closeToolbarCustomize);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("toolbar.dialogTitle")}
        description={t("toolbar.dialogDescription")}
        size="md"
        className="max-h-[min(720px,90vh)]"
        data-testid="toolbar-customize-dialog"
      >
        <div className="scroll-area max-h-[min(520px,64vh)] overflow-auto px-5 py-4">
          <ToolbarCustomizer />
        </div>
        <div className="flex justify-end border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <Button variant="primary" size="sm" onClick={close}>
            {t("common.close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
