// Repository context bar shown above local folder views when the tab is inside
// a Git working copy. It surfaces branch, in-progress merge/rebase operations,
// conflict counts and changed items using only the native read-only scan.

import { useEffect } from "react";
import { AlertTriangleIcon, GitBranchIcon, RefreshIcon } from "@/components/icons";
import { t } from "@/i18n";
import { vcsCountLabel, vcsOperationLabel } from "@/lib/vcs";
import type { TabState } from "@/stores/browser";
import { useBrowserStore } from "@/stores/browser";
import { useVcsStore, vcsCacheKey } from "@/stores/vcs";

const REFRESH_INTERVAL_MS = 15_000;

export function VcsContextBar({ tab }: { tab: TabState | null }) {
  const provider = tab?.location.provider ?? null;
  const path = tab?.location.path ?? "";
  const cacheKey = path ? vcsCacheKey(path) : "";
  const context = useVcsStore((state) => (cacheKey ? (state.contexts[cacheKey] ?? null) : null));
  const refresh = useVcsStore((state) => state.refresh);
  const lastLoadedAt = tab?.lastLoadedAt ?? 0;

  // Refresh after the folder loads (which also follows App-owned directory
  // change events), and keep Git state reasonably fresh while the window is
  // focused — commits, checkouts and conflict resolutions happen outside Kestrel.
  useEffect(() => {
    if (provider !== "local" || !path) return;
    void refresh(path, lastLoadedAt > 0);
  }, [provider, path, lastLoadedAt, refresh]);

  useEffect(() => {
    if (provider !== "local" || !path) return;
    const refreshIfVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refresh(path, true);
    };
    window.addEventListener("focus", refreshIfVisible);
    const timer = window.setInterval(refreshIfVisible, REFRESH_INTERVAL_MS);
    return () => {
      window.removeEventListener("focus", refreshIfVisible);
      window.clearInterval(timer);
    };
  }, [provider, path, refresh]);

  if (provider !== "local" || !tab || !context) return null;

  const operationLabel = vcsOperationLabel(context);
  const conflictLabel = context.indexReadable
    ? vcsCountLabel("conflicted", context.conflictCount)
    : null;
  const changedLabel = context.indexReadable
    ? vcsCountLabel("changed", context.changedCount)
    : null;

  const selectConflicts = () => {
    const conflictedNames = new Set(
      context.entries.filter((entry) => entry.status === "conflicted").map((entry) => entry.name),
    );
    const current = useBrowserStore.getState().tabs.find((item) => item.id === tab.id);
    if (!current) return;
    const ids = current.entries
      .filter((entry) => conflictedNames.has(entry.name))
      .map((entry) => entry.id);
    if (ids.length > 0) useBrowserStore.getState().setSelection(tab.id, ids);
  };

  return (
    <section
      data-testid="vcs-context-bar"
      aria-label={t("vcs.barLabel", { name: context.name })}
      className="flex h-8 shrink-0 items-center gap-2 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
    >
      <span
        data-testid="vcs-branch"
        title={t("vcs.repositoryTitle", { root: context.root })}
        className="inline-flex min-w-0 shrink items-center gap-1.5 font-medium text-[var(--text-primary)]"
      >
        <GitBranchIcon size={13} className="shrink-0 text-[var(--text-tertiary)]" />
        <span className="sr-only">{t("vcs.branchLabel", { branch: context.branch })}</span>
        <span aria-hidden="true" className="max-w-[220px] truncate">
          {context.branch}
        </span>
        {context.detached ? (
          <span
            data-testid="vcs-detached"
            className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] font-medium text-[var(--text-secondary)]"
          >
            {t("vcs.detachedShort")}
          </span>
        ) : null}
      </span>

      {operationLabel ? (
        <span
          data-testid="vcs-operation"
          data-operation={context.operation ?? undefined}
          className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[var(--warning-soft)] px-2 text-[length:11px] font-semibold text-[var(--warning)]"
        >
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]" />
          {operationLabel}
        </span>
      ) : null}

      <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" />

      {!context.indexPresent && !context.indexReadable ? (
        <span data-testid="vcs-index-note" className="truncate text-[var(--text-tertiary)]">
          {t("vcs.noIndex")}
        </span>
      ) : !context.indexReadable ? (
        <span data-testid="vcs-index-note" className="truncate text-[var(--text-tertiary)]">
          {t("vcs.indexUnreadable")}
        </span>
      ) : (
        <>
          {context.conflictCount > 0 ? (
            <span
              data-testid="vcs-conflicts"
              className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[var(--danger-soft)] px-2 text-[length:11px] font-semibold text-[var(--danger-soft-text)]"
            >
              <AlertTriangleIcon size={11} />
              {conflictLabel}
            </span>
          ) : null}
          {context.changedCount > 0 ? (
            <span
              data-testid="vcs-changed"
              className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[var(--warning-soft)] px-2 text-[length:11px] font-semibold text-[var(--warning)]"
            >
              {changedLabel}
            </span>
          ) : null}
          {context.conflictCount === 0 && context.changedCount === 0 ? (
            <span data-testid="vcs-clean" className="truncate text-[var(--text-tertiary)]">
              {t("vcs.clean")}
            </span>
          ) : null}
          {context.conflictCount > 0 ? (
            <button
              type="button"
              data-testid="vcs-show-conflicts"
              title={t("vcs.showConflictsHint")}
              onClick={selectConflicts}
              className="h-5 shrink-0 cursor-pointer rounded-[var(--radius-sm)] px-1.5 text-[length:11px] font-semibold text-[var(--danger-soft-text)] hover:bg-[var(--danger-soft)]"
            >
              {t("vcs.showConflicts")}
            </button>
          ) : null}
        </>
      )}

      <span className="min-w-0 flex-1" />
      <button
        type="button"
        data-testid="vcs-refresh"
        aria-label={t("vcs.refresh")}
        title={t("vcs.refresh")}
        onClick={() => void refresh(path, true)}
        className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        <RefreshIcon size={12} />
      </button>
    </section>
  );
}
