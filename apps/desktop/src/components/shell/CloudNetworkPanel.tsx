// Phase 10 Settings → Cloud & Network: detected/custom cloud roots,
// sidebar location toggles, recent network servers and security copy.

import { useEffect, useState } from "react";
import { CloudProviderIcon } from "@/components/browser/CloudActions";
import { AlertTriangleIcon, CloudIcon, NetworkIcon, PlusIcon, TrashIcon } from "@/components/icons";
import { Banner, Button, Input, Spinner, Switch } from "@/components/ui";
import { formatRelativeTime, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import { useNetworkStore } from "@/stores/network";
import { usePlatformStore } from "@/stores/platform";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";

export function CloudNetworkPanel() {
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  const capabilities = usePlatformStore((state) => state.capabilities);
  const cloudRoots = useNetworkStore((state) => state.cloudRoots);
  const recentServers = useNetworkStore((state) => state.recentServers);
  const hideCloudRoot = useNetworkStore((state) => state.hideCloudRoot);
  const removeCustomCloudRoot = useNetworkStore((state) => state.removeCustomCloudRoot);
  const [path, setPath] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);

  useEffect(() => {
    void useNetworkStore.getState().initialize();
    void useNetworkStore.getState().refreshCloudRoots();
    void useNetworkStore.getState().loadRecentServers();
  }, []);

  if (!settings) return null;
  const sidebar = settings.sidebar;

  const submitCustom = async () => {
    const trimmed = path.trim();
    if (!trimmed) {
      setAddError(t("settings.cloud.pathRequired"));
      return;
    }
    setBusy("add");
    setAddError(null);
    try {
      const roots = await api.addCustomCloudRoot(trimmed, label.trim() || null);
      const store = useNetworkStore.getState();
      const { overview } = store;
      useNetworkStore.setState({
        cloudRoots: roots,
        overview: overview
          ? { ...overview, cloudRoots: roots.filter((root) => !root.hidden) }
          : overview,
      });
      setPath("");
      setLabel("");
    } catch (reason) {
      setAddError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(null);
    }
  };

  const removeServer = async (uri: string) => {
    setBusy(`server:${uri}`);
    try {
      const servers = await api.removeRecentServer(uri);
      useNetworkStore.setState({ recentServers: servers });
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    } finally {
      setBusy(null);
    }
  };

  const clearServers = async () => {
    setBusy("servers-clear");
    try {
      await api.clearRecentServers();
      useNetworkStore.setState({ recentServers: [] });
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex max-w-[680px] flex-col gap-5" data-testid="settings-cloud-panel">
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            <CloudIcon size={14} /> {t("settings.cloud.rootsHeading")}
          </h4>
          <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("settings.cloud.rootsCount", { count: cloudRoots.length })}
          </span>
        </div>
        <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {t("settings.cloud.rootsHint")}
        </p>
        {cloudRoots.length === 0 ? (
          <p
            data-testid="settings-cloud-empty"
            className="rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
          >
            {t("settings.cloud.noRoots")}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5" data-testid="settings-cloud-roots">
            {cloudRoots.map((root) => {
              const custom = root.source === "custom";
              return (
                <div
                  key={root.id}
                  data-testid={`settings-cloud-root-${root.provider}${custom ? "-custom" : ""}`}
                  className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                >
                  <CloudProviderIcon provider={root.provider} icon={root.icon} size={16} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                        {root.label}
                      </span>
                      {!root.exists ? (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 text-[length:10px] text-[var(--warning)]">
                          <AlertTriangleIcon size={10} /> {t("cloud.missingFolder")}
                        </span>
                      ) : null}
                      {root.hidden ? (
                        <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] text-[var(--text-tertiary)]">
                          {t("settings.cloud.hidden")}
                        </span>
                      ) : null}
                    </span>
                    <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                      {root.path}
                      {root.detail ? ` · ${root.detail}` : ""}
                    </span>
                  </span>
                  <Switch
                    label={t("settings.cloud.showRoot", { label: root.label })}
                    checked={!root.hidden}
                    onCheckedChange={(checked) => void hideCloudRoot(root.id, !checked)}
                  />
                  {custom ? (
                    <Button
                      size="sm"
                      variant="subtle"
                      data-testid="settings-cloud-remove-custom"
                      aria-label={t("settings.cloud.removeCustom", { label: root.label })}
                      onClick={() => void removeCustomCloudRoot(root.id)}
                    >
                      <TrashIcon size={13} />
                      {t("settings.cloud.remove")}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4">
        <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("settings.cloud.addCustomHeading")}
        </h4>
        <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {t("settings.cloud.addCustomHint")}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <Input
            className="min-w-[240px] flex-1"
            label={t("settings.cloud.folderPath")}
            data-testid="cloud-add-path"
            value={path}
            placeholder={t("settings.cloud.folderPathPlaceholder")}
            error={addError ?? undefined}
            disabled={busy === "add"}
            onChange={(event) => {
              setPath(event.target.value);
              setAddError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void submitCustom();
              }
            }}
          />
          <Input
            className="w-[180px]"
            label={t("settings.cloud.labelOptional")}
            data-testid="cloud-add-label"
            value={label}
            disabled={busy === "add"}
            onChange={(event) => setLabel(event.target.value)}
          />
          <Button
            size="sm"
            variant="secondary"
            data-testid="cloud-add-submit"
            disabled={busy === "add" || !path.trim()}
            onClick={() => void submitCustom()}
          >
            {busy === "add" ? <Spinner size={12} /> : <PlusIcon size={12} />}
            {t("settings.cloud.add")}
          </Button>
        </div>
      </section>

      <Banner tone="info" title={t("settings.cloud.icloudTitle")}>
        {t("settings.cloud.icloudNote")}
      </Banner>

      <section className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-4">
        <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("settings.cloud.sidebarHeading")}
        </h4>
        <Switch
          label={t("settings.cloud.showDrives")}
          checked={sidebar.showDrives !== false}
          onCheckedChange={(checked) =>
            void mutate((current) => ({
              ...current,
              sidebar: { ...current.sidebar, showDrives: checked },
            }))
          }
        />
        <Switch
          label={t("settings.cloud.showNetwork")}
          checked={sidebar.showNetwork !== false}
          onCheckedChange={(checked) =>
            void mutate((current) => ({
              ...current,
              sidebar: { ...current.sidebar, showNetwork: checked },
            }))
          }
        />
        <Switch
          label={t("settings.cloud.showCloud")}
          checked={sidebar.showCloud !== false}
          onCheckedChange={(checked) =>
            void mutate((current) => ({
              ...current,
              sidebar: { ...current.sidebar, showCloud: checked },
            }))
          }
        />
        {capabilities?.supportsWsl ? (
          <Switch
            label={t("settings.cloud.showWsl")}
            checked={sidebar.showWsl !== false}
            onCheckedChange={(checked) =>
              void mutate((current) => ({
                ...current,
                sidebar: { ...current.sidebar, showWsl: checked },
              }))
            }
          />
        ) : null}
      </section>

      <section className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            <NetworkIcon size={14} /> {t("settings.cloud.recentHeading")}
          </h4>
          {recentServers.length > 0 ? (
            <Button
              size="sm"
              variant="subtle"
              data-testid="settings-cloud-recent-clear"
              disabled={busy === "servers-clear"}
              onClick={() => void clearServers()}
            >
              {t("browser.clearAll")}
            </Button>
          ) : null}
        </div>
        <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {t("settings.cloud.recentHint")}
        </p>
        {recentServers.length === 0 ? (
          <p
            data-testid="settings-cloud-recent-empty"
            className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
          >
            {t("settings.cloud.noRecent")}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5" data-testid="settings-cloud-recent-list">
            {recentServers.map((server) => (
              <div
                key={server.uri}
                data-testid="settings-cloud-recent-row"
                className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)]"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate-1 font-medium text-[var(--text-primary)]">
                    {server.label || server.uri}
                  </span>
                  <span className="block truncate-1 text-[var(--text-tertiary)]">{server.uri}</span>
                </span>
                <span className="hidden text-[var(--text-tertiary)] sm:inline">
                  {formatRelativeTime(server.lastUsedMs)}
                </span>
                <Button
                  size="sm"
                  variant="subtle"
                  aria-label={t("network.removeRecent", { name: server.label || server.uri })}
                  data-testid="settings-cloud-recent-remove"
                  disabled={busy === `server:${server.uri}`}
                  onClick={() => void removeServer(server.uri)}
                >
                  <TrashIcon size={12} />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      <Banner tone="info" title={t("settings.cloud.credentialsTitle")}>
        {t("settings.cloud.credentialsNote")}
      </Banner>

      <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
        {t("settings.cloud.portableNote")}
      </p>
    </div>
  );
}
