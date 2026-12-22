// Phase 12.05 Quick Actions v2 dialog: Create PDF from selected images and
// Convert image to PNG/JPEG/WebP (Save a Copy vs atomic Replace + undo).

import { useEffect, useState } from "react";
import { Banner, Button, Dialog, DialogContent, Input, Select, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { useQuickActionsStore } from "@/stores/quickActions";

function parentFolder(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const index = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  return index > 0 ? normalized.slice(0, index) : normalized;
}

export function QuickActionsDialog() {
  const dialog = useQuickActionsStore((state) => state.dialog);
  const busy = useQuickActionsStore((state) => state.busy);
  const error = useQuickActionsStore((state) => state.error);
  const closeDialog = useQuickActionsStore((state) => state.closeDialog);
  const convertImages = useQuickActionsStore((state) => state.convertImages);
  const createPdf = useQuickActionsStore((state) => state.createPdf);

  const [format, setFormat] = useState("jpeg");
  const [quality, setQuality] = useState(90);
  const [mode, setMode] = useState("copy");
  const [pageSize, setPageSize] = useState("fit");
  const [outputDir, setOutputDir] = useState("");
  const [pdfName, setPdfName] = useState("");

  useEffect(() => {
    if (!dialog) return;
    setFormat("jpeg");
    setQuality(90);
    setMode("copy");
    setPageSize("fit");
    setOutputDir(dialog.paths[0] ? parentFolder(dialog.paths[0]) : "");
    setPdfName("");
  }, [dialog]);

  if (!dialog) return null;
  const isPdf = dialog.kind === "pdf";
  const count = dialog.paths.length;

  const submitConversion = () => {
    void convertImages(dialog.paths, {
      format,
      quality: Math.max(1, Math.min(100, Math.round(quality) || 90)),
      mode: mode === "replace" ? "replace" : "copy",
    });
  };

  const submitPdf = () => {
    if (!outputDir.trim()) {
      useQuickActionsStore.getState().setError(t("quickActions.errors.outputDir"));
      return;
    }
    void createPdf({
      imagePaths: dialog.paths,
      outputDir: outputDir.trim(),
      name: pdfName,
      pageSize: pageSize === "a4" || pageSize === "letter" ? pageSize : "fit",
    });
  };

  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(next) => {
        if (!next) closeDialog();
      }}
    >
      <DialogContent
        title={isPdf ? t("quickActions.pdfTitle") : t("quickActions.convertTitle")}
        description={
          isPdf
            ? t("quickActions.pdfDescription", { count })
            : t("quickActions.convertDescription", { count })
        }
        size="md"
        data-testid="quick-actions-dialog"
      >
        <div className="scroll-area flex flex-1 flex-col gap-4 overflow-auto px-5 py-4">
          {isPdf ? (
            <>
              <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {t("quickActions.pageOrderNote", { count })}
              </div>
              <Input
                label={t("quickActions.outputFolder")}
                data-testid="quick-actions-output-dir"
                value={outputDir}
                onChange={(event) => setOutputDir(event.target.value)}
              />
              <Input
                label={t("quickActions.pdfName")}
                data-testid="quick-actions-name"
                value={pdfName}
                placeholder={count === 1 ? t("quickActions.pdfDefaultSingle") : "Images"}
                onChange={(event) => setPdfName(event.target.value)}
              />
              <div data-testid="quick-actions-page-size">
                <Select
                  label={t("quickActions.pageSize")}
                  value={pageSize}
                  onValueChange={setPageSize}
                  options={[
                    { value: "fit", label: t("quickActions.pageSizeFit") },
                    { value: "a4", label: t("quickActions.pageSizeA4") },
                    { value: "letter", label: t("quickActions.pageSizeLetter") },
                  ]}
                />
              </div>
            </>
          ) : (
            <>
              <div data-testid="quick-actions-format">
                <Select
                  label={t("quickActions.format")}
                  value={format}
                  onValueChange={setFormat}
                  options={[
                    { value: "png", label: "PNG" },
                    { value: "jpeg", label: "JPEG" },
                    { value: "webp", label: "WebP" },
                  ]}
                />
              </div>
              <Input
                label={t("quickActions.quality")}
                data-testid="quick-actions-quality"
                type="number"
                min={1}
                max={100}
                disabled={format === "png"}
                value={quality}
                onChange={(event) => setQuality(Number(event.target.value))}
              />
              <div data-testid="quick-actions-mode">
                <Select
                  label={t("quickActions.mode")}
                  value={mode}
                  onValueChange={setMode}
                  options={[
                    { value: "copy", label: t("quickActions.modeCopy") },
                    { value: "replace", label: t("quickActions.modeReplace") },
                  ]}
                />
              </div>
              {mode === "replace" ? (
                <Banner tone="warning" title={t("quickActions.replaceWarningTitle")}>
                  {t("quickActions.replaceWarning")}
                </Banner>
              ) : (
                <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  {t("quickActions.copyNote")}
                </p>
              )}
            </>
          )}
          {error ? (
            <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <Button
            variant="secondary"
            size="sm"
            data-testid="quick-actions-cancel"
            onClick={closeDialog}
          >
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="quick-actions-submit"
            disabled={busy || count === 0}
            onClick={isPdf ? submitPdf : submitConversion}
          >
            {busy ? <Spinner size={12} /> : null}
            {isPdf ? t("quickActions.createPdf") : t("quickActions.convert")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
