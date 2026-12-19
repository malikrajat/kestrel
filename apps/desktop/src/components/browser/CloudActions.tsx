// Phase 10 shared cloud UI: status badge, provider icons and provider actions
// (Windows shell verbs, Linux open-folder/open-web fallback).

import { useCallback, useEffect, useState } from "react";
import { CloudIcon } from "@/components/icons";
import { Button, Spinner } from "@/components/ui";
import { CLOUD_PROVIDER_COLORS } from "@/config/colors";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { CloudFileStatus, CloudProviderAction } from "@/lib/ipc/types";
import { localLocation, useBrowserStore } from "@/stores/browser";
import { cloudRootForPath, cloudStatusLabel, useNetworkStore } from "@/stores/network";
import { useToastStore } from "@/stores/toast";

export function CloudProviderIcon({
  provider,
  icon,
  size = 16,
  className = "",
}: {
  provider?: string | null;
  icon?: string | null;
  size?: number;
  className?: string;
}) {
  const key = (provider || icon || "generic").toLowerCase();
  const color = CLOUD_PROVIDER_COLORS[key] ?? "var(--text-tertiary)";
  return (
    <span
      data-testid="cloud-provider-icon"
      data-provider={key}
      className={`inline-flex shrink-0 items-center justify-center ${className}`}
      style={{ color }}
      aria-hidden="true"
    >
      <CloudIcon size={size} />
    </span>
  );
}

export function CloudStatusBadge({
  status,
  showDetail = false,
}: {
  status: CloudFileStatus | null | undefined;
  showDetail?: boolean;
}) {
  if (!status?.cloud) return null;
  const label = cloudStatusLabel(status);
  const tone = status.onlineOnly
    ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]";
  return (
    <span
      data-testid="cloud-status-badge"
      data-cloud-availability={status.availability}
      data-cloud-online={status.onlineOnly ? "true" : "false"}
      role="status"
      aria-label={t("cloud.status.aria", { status: label })}
      title={status.detail ?? label}
      className={`inline-flex max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-[length:var(--text-xs)] ${tone}`}
    >
      <CloudIcon size={11} className="shrink-0" />
      <span className="truncate-1">{label}</span>
      {showDetail && status.detail ? (
        <span className="hidden truncate-1 text-[var(--text-tertiary)] lg:inline">
          · {status.detail}
        </span>
      ) : null}
    </span>
  );
}

/** Hook returning provider actions for the given selection. */
export function useCloudActions(paths: string[], enabled = true) {
  const [actions, setActions] = useState<CloudProviderAction[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const key = [...paths].sort().join("\u001f");

  // biome-ignore lint/correctness/useExhaustiveDependencies: key captures sorted paths; reloadTick forces a re-fetch
  useEffect(() => {
    if (!enabled || paths.length === 0) {
      setActions([]);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const requestPaths = enabled ? key.split("\u001f").filter(Boolean) : [];
    api
      .getCloudActions(requestPaths)
      .then((result) => {
        if (cancelled) return;
        setActions(result);
        setLoading(false);
      })
      .catch((reason) => {
        if (cancelled) return;
        setError(toErrorEnvelope(reason).message);
        setActions([]);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, key, reloadTick]);

  return { actions, loading, error, reload: () => setReloadTick((value) => value + 1) };
}

/** Runs a cloud provider action (shared by details/properties/context menu). */
export async function runCloudAction(
  paths: string[],
  action: CloudProviderAction,
): Promise<boolean> {
  try {
    if (action.kind === "shell" && action.commandId !== undefined && action.commandId !== null) {
      await api.invokeShellContextMenu(paths, null, action.commandId);
      await useNetworkStore.getState().loadCloudStatuses(paths);
      const activeTabId = useBrowserStore.getState().activeTabId;
      if (activeTabId) {
        window.setTimeout(() => {
          void useBrowserStore.getState().refresh(activeTabId);
        }, 250);
      }
    } else if (action.kind === "open-folder" && action.target) {
      const browser = useBrowserStore.getState();
      if (browser.activeTabId) {
        await browser.navigate(browser.activeTabId, localLocation(action.target), {
          recordRecent: true,
        });
      }
    } else if (action.kind === "open-web" && action.target) {
      await api.openExternalUrl(action.target);
    }
    return true;
  } catch (reason) {
    useToastStore.getState().pushError(toErrorEnvelope(reason));
    return false;
  }
}

export function CloudActionsList({
  paths,
  enabled = true,
  onInvoked,
  className = "",
}: {
  paths: string[];
  enabled?: boolean;
  onInvoked?: () => void;
  className?: string;
}) {
  const { actions, loading, error, reload } = useCloudActions(paths, enabled);
  const [busyId, setBusyId] = useState<string | null>(null);

  const invoke = useCallback(
    async (action: CloudProviderAction) => {
      setBusyId(action.id);
      const ok = await runCloudAction(paths, action);
      if (ok) {
        reload();
        onInvoked?.();
      }
      setBusyId(null);
    },
    [paths, reload, onInvoked],
  );

  if (!enabled) return null;
  if (loading && actions.length === 0) {
    return (
      <span
        data-testid="cloud-actions-loading"
        className="inline-flex items-center gap-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
      >
        <Spinner size={11} /> {t("common.loading")}
      </span>
    );
  }
  if (error) {
    return (
      <Button size="sm" variant="ghost" onClick={reload}>
        {t("common.retry")}
      </Button>
    );
  }
  if (actions.length === 0) return null;
  return (
    <div data-testid="cloud-actions" className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {actions.map((action) => (
        <Button
          key={action.id}
          size="sm"
          variant="secondary"
          data-testid={`cloud-action-${action.kind}`}
          data-action-id={action.id}
          disabled={busyId !== null}
          title={action.detail ?? action.label}
          onClick={() => void invoke(action)}
        >
          {busyId === action.id ? <Spinner size={11} /> : null}
          {action.label}
        </Button>
      ))}
    </div>
  );
}

/** Small inline cloud actions for the current path when it belongs to a root. */
export function CloudStatusSection({
  paths,
  platform,
  className = "",
  onInvoked,
}: {
  paths: string[];
  platform: string;
  className?: string;
  onInvoked?: () => void;
}) {
  const roots = useNetworkStore((state) => state.cloudRoots);
  const status = useNetworkStore((state) => (paths[0] ? state.cloudStatus[paths[0]] : undefined));
  const root = paths[0] ? cloudRootForPath(roots, paths[0], platform) : null;
  const pathsKey = paths.join("\u001f");
  useEffect(() => {
    if (!root || status) return;
    void useNetworkStore.getState().loadCloudStatuses(pathsKey.split("\u001f").filter(Boolean));
  }, [root, status, pathsKey]);
  if (paths.length === 0 || (!root && !status?.cloud)) return null;
  const displayStatus =
    status ??
    (root
      ? {
          path: paths[0] ?? "",
          cloud: true,
          provider: root.provider,
          rootId: root.id,
          onlineOnly: false,
          alwaysKeep: false,
          availability: "unknown",
          attributes: [],
          label: root.label,
          detail: root.detail,
        }
      : null);
  return (
    <section
      data-testid="cloud-status-section"
      className={`flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 ${className}`}
    >
      <div className="flex items-center gap-2">
        <CloudProviderIcon
          provider={displayStatus?.provider ?? root?.provider}
          icon={root?.icon}
          size={14}
        />
        <span className="text-[length:var(--text-xs)] font-semibold text-[var(--text-primary)]">
          {root?.label ?? t("cloud.status.heading")}
        </span>
        <CloudStatusBadge status={displayStatus} />
      </div>
      {displayStatus?.detail ? (
        <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {displayStatus.detail}
        </p>
      ) : null}
      {root ? <CloudActionsList paths={paths} onInvoked={onInvoked} /> : null}
    </section>
  );
}
