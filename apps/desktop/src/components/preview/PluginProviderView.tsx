// Phase 14.06 plugin providers rendered in Quick Look, Preview pane, Details
// columns and archive dialogs. Output is always rendered as plain text/data,
// never injected as HTML.

import { useEffect } from "react";
import { FolderIcon } from "@/components/icons";
import { Banner, Spinner } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import type { PluginProviderResult } from "@/lib/ipc/types";
import { pluginArchiveEntries, pluginColumnValue, pluginPreviewPayload } from "@/lib/plugins";
import { pluginProviderKey, usePluginsStore } from "@/stores/plugins";

export function PluginProviderView({
  kind,
  pluginId,
  providerId,
  providerName,
  path,
}: {
  kind: "preview" | "archive";
  pluginId: string;
  providerId: string;
  providerName: string;
  path: string;
}) {
  const key = pluginProviderKey(pluginId, kind, providerId, path);
  const entry = usePluginsStore((state) => state.providerCache[key]);
  const ensureProvider = usePluginsStore((state) => state.ensureProvider);

  useEffect(() => {
    void ensureProvider(pluginId, kind, providerId, path);
  }, [ensureProvider, pluginId, kind, providerId, path]);

  const status = entry?.status ?? "loading";
  const result = entry?.result ?? null;

  return (
    <div
      data-testid="plugin-provider-view"
      data-plugin-id={pluginId}
      data-provider-kind={kind}
      data-provider-id={providerId}
      className="flex h-full min-h-0 min-w-0 flex-col bg-[var(--bg-surface)]"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        <span className="font-medium text-[var(--text-primary)]">{providerName}</span>
        <span aria-hidden="true">-</span>
        <span className="truncate-1">{pluginId}</span>
        <span className="ml-auto rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[length:10px] text-[var(--text-tertiary)]">
          {t("phase14.plugins.providerBadge")}
        </span>
      </div>
      {status === "loading" ? (
        <div
          data-testid="plugin-provider-loading"
          className="flex flex-1 items-center justify-center gap-2 p-6 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
        >
          <Spinner size={14} />
          {t("common.loading")}
        </div>
      ) : status === "error" ? (
        <div className="p-4">
          <Banner tone="danger" title={t("phase14.plugins.providerFailed")}>
            {entry?.error ?? t("errors.UNKNOWN")}
          </Banner>
        </div>
      ) : kind === "archive" ? (
        <PluginArchiveOutput result={result} />
      ) : (
        <PluginPreviewOutput result={result} />
      )}
    </div>
  );
}

function PluginPreviewOutput({ result }: { result: PluginProviderResult | null }) {
  const payload = pluginPreviewPayload(result);
  if (!payload.preview) {
    return (
      <p
        data-testid="plugin-preview-empty"
        className="p-5 text-[length:var(--text-sm)] text-[var(--text-tertiary)]"
      >
        {t("phase14.plugins.providerEmpty")}
      </p>
    );
  }
  return (
    <div className="preview-scroll min-h-0 flex-1 overflow-auto p-4">
      {payload.title ? (
        <p className="mb-2 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {payload.title}
        </p>
      ) : null}
      <pre
        data-testid="plugin-preview-output"
        className="text-selectable whitespace-pre-wrap break-words font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-primary)]"
      >
        {payload.preview}
      </pre>
    </div>
  );
}

function PluginArchiveOutput({ result }: { result: PluginProviderResult | null }) {
  const entries = pluginArchiveEntries(result);
  if (entries.length === 0) {
    const raw = (result?.output ?? "").trim();
    if (!raw) {
      return (
        <p
          data-testid="plugin-archive-empty"
          className="p-5 text-[length:var(--text-sm)] text-[var(--text-tertiary)]"
        >
          {t("phase14.plugins.providerEmpty")}
        </p>
      );
    }
    return (
      <div className="preview-scroll min-h-0 flex-1 overflow-auto p-4">
        <pre
          data-testid="plugin-archive-raw"
          className="text-selectable whitespace-pre-wrap break-words font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-primary)]"
        >
          {raw}
        </pre>
      </div>
    );
  }
  return (
    <div className="preview-scroll min-h-0 flex-1 overflow-auto">
      <table
        data-testid="plugin-archive-table"
        className="w-full table-fixed border-collapse text-left text-[length:var(--text-xs)]"
      >
        <thead className="sticky top-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
          <tr>
            <th className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
              {t("preview.archive.name")}
            </th>
            <th className="w-[110px] border-b border-[var(--border-subtle)] px-3 py-1.5 font-medium">
              {t("preview.archive.size")}
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr
              key={`${entry.name}:${entry.size ?? "dir"}:${entry.isDir ? "dir" : "file"}`}
              className="odd:bg-[var(--bg-subtle)]/40"
            >
              <td className="max-w-[1px] truncate border-b border-[var(--border-subtle)] px-3 py-1 text-[var(--text-primary)]">
                {entry.isDir ? (
                  <FolderIcon size={12} className="mr-1 inline text-[var(--accent)]" />
                ) : null}
                {entry.name}
              </td>
              <td className="whitespace-nowrap border-b border-[var(--border-subtle)] px-3 py-1 text-[var(--text-secondary)]">
                {entry.isDir || entry.size == null ? "-" : formatBytes(entry.size)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PluginColumnCell({
  pluginId,
  providerId,
  path,
}: {
  pluginId: string;
  providerId: string;
  path: string;
}) {
  const key = pluginProviderKey(pluginId, "column", providerId, path);
  const entry = usePluginsStore((state) => state.providerCache[key]);
  const ensureProvider = usePluginsStore((state) => state.ensureProvider);

  useEffect(() => {
    if (!entry) void ensureProvider(pluginId, "column", providerId, path);
  }, [ensureProvider, entry, pluginId, providerId, path]);

  if (!entry || entry.status === "loading") {
    return (
      <span
        data-testid="plugin-column-loading"
        className="flex min-w-0 items-center px-1 text-[var(--text-tertiary)]"
      >
        ...
      </span>
    );
  }
  if (entry.status === "error") {
    return (
      <span
        data-testid="plugin-column-error"
        title={entry.error ?? t("phase14.plugins.providerFailed")}
        className="truncate-1 px-1 text-[var(--danger)]"
      >
        !
      </span>
    );
  }
  const value = pluginColumnValue(entry.result);
  return (
    <span data-testid="plugin-column-value" title={value} className="truncate-1 px-1 text-left">
      {value || "-"}
    </span>
  );
}
