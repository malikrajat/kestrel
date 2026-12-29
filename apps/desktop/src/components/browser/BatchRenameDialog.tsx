// Phase 14.03 batch rename dialog: find/replace (plain + regex capture
// groups), template tokens, case options, extension handling, live preview,
// conflict/duplicate detection and undo.

import { useEffect, useMemo, useState } from "react";
import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Select,
  Spinner,
} from "@/components/ui";
import { type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { BatchRenameOptions, BatchRenamePlan } from "@/lib/ipc/types";
import { useBrowserStore } from "@/stores/browser";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

const BATCH_STATUS_KEYS: Record<string, MessageKey> = {
  ok: "phase14.batch.status.ok",
  unchanged: "phase14.batch.status.unchanged",
  invalid: "phase14.batch.status.invalid",
  conflict: "phase14.batch.status.conflict",
  duplicate: "phase14.batch.status.duplicate",
};

function batchStatusLabel(status: string): string {
  const key = BATCH_STATUS_KEYS[status];
  return key ? t(key) : status;
}

const DEFAULT_OPTIONS: BatchRenameOptions = {
  template: "",
  find: "",
  replace: "",
  useRegex: false,
  caseSensitive: true,
  includeExtension: false,
  caseMode: "preserve",
  startNumber: 1,
  step: 1,
};

export function BatchRenameDialog() {
  const paths = useUiStore((state) => state.batchRenamePaths);
  const close = useUiStore((state) => state.closeBatchRename);
  const [mode, setMode] = useState<"find" | "template">("find");
  const [options, setOptions] = useState<BatchRenameOptions>(DEFAULT_OPTIONS);
  const [plan, setPlan] = useState<BatchRenamePlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [lastUndoId, setLastUndoId] = useState<string | null>(null);
  const [resultMessage, setResultMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!paths) return;
    setMode("find");
    setOptions(DEFAULT_OPTIONS);
    setPlan(null);
    setPlanError(null);
    setLastUndoId(null);
    setResultMessage(null);
    setExecuting(false);
  }, [paths]);

  const effectiveOptions = useMemo<BatchRenameOptions>(
    () => ({
      ...options,
      template: mode === "template" ? options.template : "",
      find: mode === "find" ? options.find : "",
    }),
    [mode, options],
  );

  useEffect(() => {
    if (!paths || paths.length === 0) return;
    const ready =
      mode === "template"
        ? effectiveOptions.template.trim().length > 0
        : effectiveOptions.find.length > 0;
    if (!ready) {
      setPlan(null);
      setPlanError(null);
      setPlanning(false);
      return;
    }
    let cancelled = false;
    setPlanning(true);
    const timer = setTimeout(() => {
      void api
        .planBatchRename({ paths, options: effectiveOptions })
        .then((next) => {
          if (cancelled) return;
          setPlan(next);
          setPlanError(null);
          setPlanning(false);
        })
        .catch((error) => {
          if (cancelled) return;
          const envelope = toErrorEnvelope(error);
          setPlan(null);
          setPlanError(envelope.message);
          setPlanning(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [paths, effectiveOptions, mode]);

  if (!paths) return null;

  const execute = async () => {
    if (!plan || plan.renamable === 0) return;
    setExecuting(true);
    try {
      const result = await api.executeBatchRename(plan);
      setLastUndoId(result.undoId ?? null);
      setResultMessage(t("phase14.batch.renamed", { count: result.renamed }));
      useToastStore.getState().push({
        title: t("phase14.batch.renamed", { count: result.renamed }),
        tone: "success",
        durationMs: 2600,
      });
      setPlan(null);
      const browser = useBrowserStore.getState();
      const active = browser.tabs.find((tab) => tab.id === browser.activeTabId);
      if (active && active.location.provider === "local") {
        void browser.refresh(active.id);
      }
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      setPlanError(envelope.message);
      useToastStore.getState().pushError(envelope, t("phase14.batch.failed"));
    } finally {
      setExecuting(false);
    }
  };

  const undoLast = async () => {
    if (!lastUndoId) return;
    try {
      const result = await api.undoPowerAction(lastUndoId);
      setLastUndoId(null);
      setResultMessage(null);
      useToastStore.getState().push({
        title: result.message,
        tone: "success",
        durationMs: 2400,
      });
      const browser = useBrowserStore.getState();
      const active = browser.tabs.find((tab) => tab.id === browser.activeTabId);
      if (active && active.location.provider === "local") {
        void browser.refresh(active.id);
      }
      setOptions((current) => ({ ...current }));
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error), t("phase14.batch.failed"));
    }
  };

  return (
    <Dialog
      open={paths !== null}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("phase14.batch.title")}
        description={t("phase14.batch.description", { count: paths.length })}
        size="xl"
        data-testid="batch-rename-dialog"
      >
        <div className="scroll-area flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-5 py-4">
          {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("phase14.batch.mode")}>
            <Button
              size="sm"
              variant={mode === "find" ? "primary" : "secondary"}
              data-testid="batch-mode-find"
              onClick={() => setMode("find")}
            >
              {t("phase14.batch.modeFind")}
            </Button>
            <Button
              size="sm"
              variant={mode === "template" ? "primary" : "secondary"}
              data-testid="batch-mode-template"
              onClick={() => setMode("template")}
            >
              {t("phase14.batch.modeTemplate")}
            </Button>
          </div>

          {mode === "find" ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Input
                label={t("phase14.batch.find")}
                data-testid="batch-find-input"
                value={options.find}
                onChange={(event) =>
                  setOptions((current) => ({ ...current, find: event.target.value }))
                }
              />
              <Input
                label={t("phase14.batch.replace")}
                data-testid="batch-replace-input"
                value={options.replace}
                onChange={(event) =>
                  setOptions((current) => ({ ...current, replace: event.target.value }))
                }
              />
              <div className="flex flex-wrap items-center gap-4 md:col-span-2">
                <Checkbox
                  label={t("phase14.batch.useRegex")}
                  data-testid="batch-regex"
                  checked={options.useRegex}
                  onCheckedChange={(checked) =>
                    setOptions((current) => ({ ...current, useRegex: checked === true }))
                  }
                />
                <Checkbox
                  label={t("phase14.batch.caseSensitive")}
                  data-testid="batch-case-sensitive"
                  disabled={options.useRegex}
                  checked={options.caseSensitive}
                  onCheckedChange={(checked) =>
                    setOptions((current) => ({ ...current, caseSensitive: checked === true }))
                  }
                />
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <Input
                label={t("phase14.batch.template")}
                data-testid="batch-template-input"
                placeholder="{name}_{nn}"
                value={options.template}
                onChange={(event) =>
                  setOptions((current) => ({ ...current, template: event.target.value }))
                }
              />
              <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {t("phase14.batch.templateHelp")}
              </p>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                <Input
                  label={t("phase14.batch.startNumber")}
                  data-testid="batch-start-number"
                  type="number"
                  min={0}
                  value={options.startNumber}
                  onChange={(event) =>
                    setOptions((current) => ({
                      ...current,
                      startNumber: Math.max(0, Number(event.target.value) || 0),
                    }))
                  }
                />
                <Input
                  label={t("phase14.batch.step")}
                  data-testid="batch-step"
                  type="number"
                  min={1}
                  value={options.step}
                  onChange={(event) =>
                    setOptions((current) => ({
                      ...current,
                      step: Math.max(1, Number(event.target.value) || 1),
                    }))
                  }
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <Select
                label={t("phase14.batch.caseMode")}
                data-testid="batch-case-mode"
                value={options.caseMode}
                onValueChange={(value) =>
                  setOptions((current) => ({ ...current, caseMode: value }))
                }
                options={[
                  { value: "preserve", label: t("phase14.batch.casePreserve") },
                  { value: "lower", label: t("phase14.batch.caseLower") },
                  { value: "upper", label: t("phase14.batch.caseUpper") },
                  { value: "title", label: t("phase14.batch.caseTitle") },
                ]}
              />
            </div>
            <div className="flex items-end pb-1">
              <Checkbox
                label={t("phase14.batch.includeExtension")}
                data-testid="batch-include-ext"
                checked={options.includeExtension}
                onCheckedChange={(checked) =>
                  setOptions((current) => ({ ...current, includeExtension: checked === true }))
                }
              />
            </div>
          </div>

          {planError ? (
            <Banner tone="danger" title={t("phase14.batch.invalidOptions")}>
              {planError}
            </Banner>
          ) : null}
          {resultMessage ? (
            <Banner tone="success" title={resultMessage} data-testid="batch-result">
              <div className="mt-1">
                {lastUndoId ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="batch-undo"
                    onClick={() => void undoLast()}
                  >
                    {t("phase14.batch.undo")}
                  </Button>
                ) : null}
              </div>
            </Banner>
          ) : null}

          <div className="min-h-[120px] overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
            <table className="w-full border-collapse text-left text-[length:var(--text-xs)]">
              <thead className="sticky top-0 bg-[var(--bg-surface)] text-[var(--text-tertiary)]">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("phase14.batch.colOld")}</th>
                  <th className="px-3 py-2 font-medium">{t("phase14.batch.colNew")}</th>
                  <th className="px-3 py-2 font-medium">{t("phase14.batch.colStatus")}</th>
                </tr>
              </thead>
              <tbody>
                {planning && !plan ? (
                  <tr>
                    <td colSpan={3} className="px-3 py-6 text-center">
                      <Spinner size={14} />
                    </td>
                  </tr>
                ) : null}
                {!plan && !planning && !planError ? (
                  <tr>
                    <td colSpan={3} className="px-3 py-6 text-center text-[var(--text-tertiary)]">
                      {t("phase14.batch.previewEmpty")}
                    </td>
                  </tr>
                ) : null}
                {plan?.items.map((item, index) => (
                  <tr
                    key={item.path}
                    data-testid={`batch-row-${index}`}
                    data-status={item.status}
                    className="border-t border-[var(--border-subtle)]"
                  >
                    <td className="px-3 py-1.5 text-[var(--text-secondary)]">{item.oldName}</td>
                    <td className="px-3 py-1.5 font-medium text-[var(--text-primary)]">
                      {item.newName || "—"}
                    </td>
                    <td
                      className={`px-3 py-1.5 ${
                        item.status === "ok" || item.status === "unchanged"
                          ? "text-[var(--text-tertiary)]"
                          : "text-[var(--danger)]"
                      }`}
                    >
                      {item.error ?? batchStatusLabel(item.status)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {plan ? (
            <p
              data-testid="batch-summary"
              className="text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              {t("phase14.batch.summary", {
                renamable: plan.renamable,
                conflicts: plan.conflicts,
                errors: plan.errors,
                unchanged: plan.unchanged,
              })}
            </p>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <Button size="sm" variant="secondary" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            data-testid="batch-execute"
            disabled={!plan || plan.renamable === 0 || executing}
            onClick={() => void execute()}
          >
            {executing ? <Spinner size={12} /> : null}
            {t("phase14.batch.execute", { count: plan?.renamable ?? 0 })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
