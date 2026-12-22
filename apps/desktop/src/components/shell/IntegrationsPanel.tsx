import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangleIcon,
  CodeIcon,
  HardDriveIcon,
  RefreshIcon,
  TerminalIcon,
} from "@/components/icons";
import { Banner, Button, Input, Select, Spinner, Switch } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  DefaultFileManagerStatus,
  DesktopEntryStatus,
  MountInfo,
  ShellExtensionStatus,
} from "@/lib/ipc/types";
import { usePlatformStore } from "@/stores/platform";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";

const CUSTOM_TERMINAL = "__custom__";

export function IntegrationsPanel() {
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  const globalShortcut = useSettingsStore((state) => state.appInfo?.globalShortcut ?? "");
  const capabilities = usePlatformStore((state) => state.capabilities);
  const terminals = usePlatformStore((state) => state.terminals);
  const editors = usePlatformStore((state) => state.editors);
  const refreshTerminals = usePlatformStore((state) => state.refreshTerminals);
  const refreshEditors = usePlatformStore((state) => state.refreshEditors);
  const pushError = useToastStore((state) => state.pushError);
  const push = useToastStore((state) => state.push);

  const [shellExtension, setShellExtension] = useState<ShellExtensionStatus | null>(null);
  const [defaultFm, setDefaultFm] = useState<DefaultFileManagerStatus | null>(null);
  const [desktopEntry, setDesktopEntry] = useState<DesktopEntryStatus | null>(null);
  const [mounts, setMounts] = useState<MountInfo[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [customTerminal, setCustomTerminal] = useState(false);

  const loadStatuses = useCallback(async () => {
    setError(null);
    const caps = capabilities ?? (await api.getPlatformCapabilities().catch(() => null));
    const tasks: Promise<unknown>[] = [refreshTerminals(), refreshEditors()];
    if (caps?.supportsShellExtension) {
      tasks.push(
        api
          .getShellExtensionStatus()
          .then(setShellExtension)
          .catch(() => setShellExtension(null)),
      );
    }
    if (caps?.supportsDefaultFileManager) {
      tasks.push(
        api
          .getDefaultFileManagerStatus()
          .then(setDefaultFm)
          .catch((reason) => setError(toErrorEnvelope(reason).message)),
      );
    }
    if (caps?.supportsDesktopLauncher) {
      tasks.push(
        api
          .getDesktopEntryStatus()
          .then(setDesktopEntry)
          .catch(() => setDesktopEntry(null)),
      );
    }
    if (caps?.supportsMounts) {
      tasks.push(
        api
          .listMounts()
          .then(setMounts)
          .catch(() => setMounts([])),
      );
    }
    await Promise.allSettled(tasks);
  }, [capabilities, refreshTerminals, refreshEditors]);

  useEffect(() => {
    void loadStatuses();
  }, [loadStatuses]);

  if (!settings) return null;
  const integrations = settings.integrations;

  const terminalOverride = integrations.terminalOverride.trim();
  const overrideIsKnown =
    terminalOverride === "" || terminals.some((terminal) => terminal.id === terminalOverride);
  const terminalSelectValue =
    customTerminal || (!overrideIsKnown && terminalOverride !== "")
      ? CUSTOM_TERMINAL
      : terminalOverride;

  const installShellExtension = async () => {
    setBusy("shell-extension");
    try {
      const status = await api.installShellExtension();
      setShellExtension(status);
      push({ title: t("settings.integrations.shellExtensionInstalled"), tone: "success" });
    } catch (reason) {
      pushError(toErrorEnvelope(reason));
    } finally {
      setBusy(null);
    }
  };

  const uninstallShellExtension = async () => {
    setBusy("shell-extension");
    try {
      const status = await api.uninstallShellExtension();
      setShellExtension(status);
    } catch (reason) {
      pushError(toErrorEnvelope(reason));
    } finally {
      setBusy(null);
    }
  };

  const toggleDefaultFm = async (enabled: boolean) => {
    setBusy("default-fm");
    try {
      const status = await api.setDefaultFileManager(enabled);
      setDefaultFm(status);
      await mutate((current) => ({
        ...current,
        integrations: { ...current.integrations, defaultFileManager: status.active },
      }));
    } catch (reason) {
      pushError(toErrorEnvelope(reason));
    } finally {
      setBusy(null);
    }
  };

  const installDesktopEntry = async () => {
    setBusy("desktop-entry");
    try {
      setDesktopEntry(await api.installDesktopEntry());
    } catch (reason) {
      pushError(toErrorEnvelope(reason));
    } finally {
      setBusy(null);
    }
  };

  const uninstallDesktopEntry = async () => {
    setBusy("desktop-entry");
    try {
      setDesktopEntry(await api.uninstallDesktopEntry());
    } catch (reason) {
      pushError(toErrorEnvelope(reason));
    } finally {
      setBusy(null);
    }
  };

  const unmount = async (mount: MountInfo, eject: boolean) => {
    setBusy(`mount:${mount.id}`);
    try {
      if (eject) await api.ejectVolume(mount.id);
      else await api.unmountVolume(mount.id);
      setMounts(await api.listMounts());
    } catch (reason) {
      pushError(toErrorEnvelope(reason));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex max-w-[600px] flex-col gap-5" data-testid="settings-integrations-panel">
      {error ? (
        <Banner tone="warning" title={t("toasts.errorTitle")}>
          {error}
        </Banner>
      ) : null}

      <section className="flex flex-col gap-3" data-testid="settings-terminal-section">
        <h4 className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          <TerminalIcon size={14} />
          {t("settings.integrations.terminalHeading")}
        </h4>
        <Select
          label={t("settings.integrations.terminal")}
          value={terminalSelectValue}
          onValueChange={(value) => {
            if (value === CUSTOM_TERMINAL) {
              setCustomTerminal(true);
              return;
            }
            setCustomTerminal(false);
            void mutate((current) => ({
              ...current,
              integrations: { ...current.integrations, terminalOverride: value },
            }));
          }}
          options={[
            { value: "", label: t("settings.integrations.terminalAuto") },
            ...terminals
              .filter((terminal) => terminal.available)
              .map((terminal) => ({ value: terminal.id, label: terminal.name })),
            { value: CUSTOM_TERMINAL, label: t("settings.integrations.terminalCustomPlaceholder") },
          ]}
        />
        {terminalSelectValue === CUSTOM_TERMINAL ? (
          <Input
            data-testid="settings-terminal-custom"
            label={t("settings.integrations.terminalOverrideHint")}
            placeholder={t("settings.integrations.terminalCustomPlaceholder")}
            value={integrations.terminalOverride}
            onChange={(event) =>
              void mutate((current) => ({
                ...current,
                integrations: {
                  ...current.integrations,
                  terminalOverride: event.target.value,
                },
              }))
            }
          />
        ) : (
          <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {t("settings.integrations.terminalOverrideHint")}
          </p>
        )}
        <div className="flex flex-wrap gap-1.5" data-testid="settings-terminal-list">
          {terminals.length === 0 ? (
            <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("settings.integrations.terminalNone")}
            </span>
          ) : (
            terminals.map((terminal) => (
              <span
                key={terminal.id}
                data-testid={`settings-terminal-${terminal.id}`}
                className={`rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[length:var(--text-xs)] ${
                  terminal.available
                    ? "bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                    : "text-[var(--text-tertiary)] line-through"
                }`}
                title={terminal.path ?? undefined}
              >
                {terminal.name}
                {terminal.preferred ? " ★" : ""}
              </span>
            ))
          )}
        </div>
      </section>

      <section
        className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-4"
        data-testid="settings-editors-section"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            <CodeIcon size={14} />
            {t("settings.integrations.editorsHeading")}
          </h4>
          <Button
            size="sm"
            variant="subtle"
            data-testid="settings-editors-refresh"
            onClick={() => void refreshEditors()}
          >
            <RefreshIcon size={13} />
            {t("settings.integrations.editorsRefresh")}
          </Button>
        </div>
        <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {t("settings.integrations.editorsHint")}
        </p>
        <div className="flex flex-wrap gap-1.5" data-testid="settings-editor-list">
          {editors.filter((editor) => editor.available).length === 0 ? (
            <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("settings.integrations.editorsNone")}
            </span>
          ) : (
            editors
              .filter((editor) => editor.available)
              .map((editor) => (
                <span
                  key={editor.id}
                  data-testid={`settings-editor-${editor.id}`}
                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                  title={editor.path ?? editor.command}
                >
                  {editor.name}
                </span>
              ))
          )}
        </div>
      </section>

      {capabilities?.supportsShellMenu ? (
        <section
          className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-4"
          data-testid="settings-shell-section"
        >
          <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            {t("settings.integrations.shellHeading")}
          </h4>
          <Switch
            label={t("settings.integrations.shellVerbs")}
            description={t("settings.integrations.shellVerbsHint")}
            checked={integrations.shellVerbsEnabled}
            onCheckedChange={(checked) =>
              void mutate((current) => ({
                ...current,
                integrations: { ...current.integrations, shellVerbsEnabled: checked },
              }))
            }
          />
        </section>
      ) : null}

      {capabilities?.supportsOsNotifications || capabilities?.supportsTaskbarOverlay ? (
        <section
          className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-4"
          data-testid="settings-notifications-section"
        >
          <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            {t("settings.integrations.taskbarHeading")}
          </h4>
          {capabilities?.platform === "windows" && globalShortcut ? (
            <p
              data-testid="settings-global-shortcut"
              className="text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              {t("settings.integrations.globalShortcutNote", { shortcut: globalShortcut })}
            </p>
          ) : null}
          {capabilities.supportsTaskbarOverlay ? (
            <Switch
              label={t("settings.integrations.taskbarProgress")}
              checked={integrations.taskbarProgress}
              onCheckedChange={(checked) =>
                void mutate((current) => ({
                  ...current,
                  integrations: { ...current.integrations, taskbarProgress: checked },
                }))
              }
            />
          ) : null}
          {capabilities.supportsTaskbarOverlay ? (
            <Switch
              label={t("settings.integrations.flashTaskbar")}
              checked={integrations.flashTaskbarOnCompletion}
              onCheckedChange={(checked) =>
                void mutate((current) => ({
                  ...current,
                  integrations: { ...current.integrations, flashTaskbarOnCompletion: checked },
                }))
              }
            />
          ) : null}
          <Switch
            label={t("settings.integrations.osNotifications")}
            description={t("settings.integrations.notificationsQuietNote")}
            checked={settings.operations.osNotifications}
            onCheckedChange={(checked) =>
              void mutate((current) => ({
                ...current,
                operations: { ...current.operations, osNotifications: checked },
              }))
            }
          />
        </section>
      ) : null}

      {capabilities?.supportsShellExtension ? (
        <section
          className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4"
          data-testid="settings-shell-extension-section"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {t("settings.integrations.shellExtensionHeading")}
            </h4>
            <span
              data-testid="settings-shell-extension-status"
              className={`rounded-full px-2 py-0.5 text-[length:var(--text-xs)] ${
                shellExtension?.installed
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
              }`}
            >
              {shellExtension?.installed
                ? t("settings.integrations.shellExtensionInstalled")
                : t("settings.integrations.shellExtensionNotInstalled")}
            </span>
          </div>
          <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {t("settings.integrations.shellExtensionSupported")}
          </p>
          {shellExtension?.verbs.length ? (
            <ul className="list-disc pl-5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {shellExtension.verbs.map((verb) => (
                <li key={verb}>{verb}</li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {shellExtension?.installed ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="settings-shell-extension-uninstall"
                disabled={busy === "shell-extension"}
                onClick={() => void uninstallShellExtension()}
              >
                {busy === "shell-extension" ? <Spinner size={13} /> : null}
                {t("settings.integrations.shellExtensionUninstall")}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                data-testid="settings-shell-extension-install"
                disabled={busy === "shell-extension"}
                onClick={() => void installShellExtension()}
              >
                {busy === "shell-extension" ? <Spinner size={13} /> : null}
                {t("settings.integrations.shellExtensionInstall")}
              </Button>
            )}
          </div>
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("settings.integrations.shellExtensionPackagedNote")}
          </p>
        </section>
      ) : null}

      {capabilities?.supportsDefaultFileManager ? (
        <section
          className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4"
          data-testid="settings-default-fm-section"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {t("settings.integrations.defaultFileManagerHeading")}
            </h4>
            <span
              data-testid="settings-default-fm-status"
              className={`rounded-full px-2 py-0.5 text-[length:var(--text-xs)] ${
                defaultFm?.active
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
              }`}
            >
              {defaultFm?.active
                ? t("settings.integrations.defaultFileManagerActive")
                : t("settings.integrations.defaultFileManagerInactive")}
            </span>
          </div>
          <Switch
            label={capabilities.defaultFileManagerLabel}
            description={defaultFm?.explanation}
            checked={defaultFm?.active ?? false}
            disabled={busy === "default-fm" || !defaultFm?.supported}
            onCheckedChange={(checked) => void toggleDefaultFm(checked)}
          />
          <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {defaultFm?.currentHandler ? (
              <span data-testid="settings-default-fm-current">
                {t("settings.integrations.defaultFileManagerCurrent", {
                  handler: defaultFm.currentHandler,
                })}
              </span>
            ) : null}
            <span className="text-[var(--text-tertiary)]">
              {defaultFm?.backupAvailable
                ? t("settings.integrations.defaultFileManagerBackup")
                : t("settings.integrations.defaultFileManagerNoBackup")}
            </span>
          </div>
          {capabilities.supportsShellExtension ? (
            <div>
              <Button
                size="sm"
                variant="secondary"
                data-testid="settings-open-default-apps"
                onClick={() => {
                  void api.openDefaultAppsSettings().catch((reason) => {
                    pushError(toErrorEnvelope(reason));
                  });
                }}
              >
                {t("settings.integrations.defaultAppsButton")}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {capabilities?.supportsDesktopLauncher ? (
        <section
          className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4"
          data-testid="settings-desktop-entry-section"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {t("settings.integrations.desktopEntryHeading")}
            </h4>
            <span
              data-testid="settings-desktop-entry-status"
              className={`rounded-full px-2 py-0.5 text-[length:var(--text-xs)] ${
                desktopEntry?.installed
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
              }`}
            >
              {desktopEntry?.installed
                ? t("settings.integrations.desktopEntryInstalled")
                : t("settings.integrations.desktopEntryNotInstalled")}
            </span>
          </div>
          <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {t("settings.integrations.desktopEntryHint")}
          </p>
          <div className="flex flex-wrap gap-2">
            {desktopEntry?.installed ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="settings-desktop-entry-uninstall"
                disabled={busy === "desktop-entry"}
                onClick={() => void uninstallDesktopEntry()}
              >
                {t("settings.integrations.desktopEntryUninstall")}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                data-testid="settings-desktop-entry-install"
                disabled={busy === "desktop-entry"}
                onClick={() => void installDesktopEntry()}
              >
                {t("settings.integrations.desktopEntryInstall")}
              </Button>
            )}
          </div>
        </section>
      ) : null}

      {capabilities?.supportsMounts ? (
        <section
          className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4"
          data-testid="settings-mounts-section"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {t("settings.integrations.mountsHeading")}
            </h4>
            <Button
              size="sm"
              variant="subtle"
              data-testid="settings-mounts-refresh"
              onClick={() => void loadStatuses()}
            >
              <RefreshIcon size={13} />
              {t("settings.integrations.mountsRefresh")}
            </Button>
          </div>
          <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {t("settings.integrations.mountsHint")}
          </p>
          {mounts.length === 0 ? (
            <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("settings.integrations.mountsEmpty")}
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {mounts
                .filter((mount) => mount.removable || mount.optical)
                .map((mount) => (
                  <div
                    key={mount.id}
                    data-testid="settings-mount-row"
                    className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-2 text-[length:var(--text-xs)]"
                  >
                    <HardDriveIcon size={14} className="shrink-0 text-[var(--text-secondary)]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate-1 font-medium text-[var(--text-primary)]">
                        {mount.label}
                      </span>
                      <span className="block truncate-1 text-[var(--text-tertiary)]">
                        {mount.mountPoint} · {mount.fsType}
                        {mount.totalBytes
                          ? ` · ${formatBytes(mount.freeBytes ?? 0)} free of ${formatBytes(mount.totalBytes)}`
                          : ""}
                      </span>
                    </span>
                    <Button
                      size="sm"
                      variant="subtle"
                      data-testid="settings-mount-unmount"
                      disabled={busy === `mount:${mount.id}`}
                      onClick={() => void unmount(mount, false)}
                    >
                      {t("settings.integrations.unmount")}
                    </Button>
                    <Button
                      size="sm"
                      variant="subtle"
                      data-testid="settings-mount-eject"
                      disabled={busy === `mount:${mount.id}`}
                      onClick={() => void unmount(mount, true)}
                    >
                      {t("settings.integrations.eject")}
                    </Button>
                  </div>
                ))}
            </div>
          )}
        </section>
      ) : null}

      {capabilities && !capabilities.supportsKeyring && capabilities.platform === "linux" ? (
        <p className="flex items-start gap-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          <AlertTriangleIcon size={13} className="mt-0.5 shrink-0" />
          {t("settings.integrations.keyringNote")}
        </p>
      ) : null}
    </div>
  );
}
