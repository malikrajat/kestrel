// Phase 14 Settings panels: Extras (icon theme, bookmarks, workspaces, view
// presets), Keybindings editor, Plugins manager and Providers (Libraries,
// portable devices, WSL management, external index connectors).

import { useEffect, useState } from "react";
import { Banner, Button, Input, Select, Spinner, Switch } from "@/components/ui";
import { formatBytes, type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  ExternalIndexConnector,
  ExternalIndexResult,
  LibraryInfo,
  PluginCatalog,
  PortableDeviceInfo,
  Settings,
  ViewPreset,
} from "@/lib/ipc/types";
import {
  comboFromEvent,
  extraActionLabel,
  isValidCombo,
  KEYBINDABLE_ACTIONS,
  KEYMAP_ACTION_LABELS,
  type KeymapAction,
  shortcutLabel,
} from "@/lib/keymap";
import { viewDefinition, viewPresetFields } from "@/lib/views";
import { localLocation, useBrowserStore } from "@/stores/browser";
import { usePlatformStore } from "@/stores/platform";
import { usePluginsStore } from "@/stores/plugins";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

// ---------------------------------------------------------------------------
// Extras: icon theme, bookmarks, workspaces, view presets
// ---------------------------------------------------------------------------

export function SettingsExtrasPanel() {
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const [workspaceName, setWorkspaceName] = useState("");
  const [presetName, setPresetName] = useState("");
  if (!settings) return null;
  const extras = settings.extras;

  const saveWorkspace = () => {
    const browser = useBrowserStore.getState();
    const tabs = browser.tabs
      .filter((tab) => tab.pane === "primary")
      .map((tab) => ({ location: tab.location, title: tab.title, viewMode: tab.viewMode }));
    if (tabs.length === 0) return;
    const activeIndex = Math.max(
      0,
      browser.tabs.findIndex((tab) => tab.id === browser.activeTabId),
    );
    const name =
      workspaceName.trim() ||
      t("phase14.workspaces.defaultName", {
        number: extras.workspaces.length + 1,
      });
    void mutate((current) => ({
      ...current,
      extras: {
        ...current.extras,
        workspaces: [
          ...current.extras.workspaces,
          {
            id: `ws-${Date.now()}`,
            name,
            tabs,
            activeIndex: Math.min(activeIndex, tabs.length - 1),
          },
        ],
      },
    })).then((ok) => {
      if (ok) setWorkspaceName("");
    });
  };

  const savePreset = () => {
    if (!activeTab) return;
    const name =
      presetName.trim() ||
      `${t("phase14.extras.presetDefaultName")} ${extras.viewPresets.length + 1}`;
    const preset: ViewPreset = {
      id: `vp-${Date.now()}`,
      name,
      viewMode: activeTab.viewMode,
      iconSize: activeTab.iconSize,
      textSize: activeTab.textSize,
      gridSpacing: activeTab.gridSpacing,
      sortKey: activeTab.sortKey,
      sortDir: activeTab.sortDir,
      groupBy: activeTab.groupBy,
      stacks: activeTab.stacks,
    };
    void mutate((current) => ({
      ...current,
      extras: { ...current.extras, viewPresets: [...current.extras.viewPresets, preset] },
    })).then((ok) => {
      if (ok) setPresetName("");
    });
  };

  const applyPreset = (preset: ViewPreset) => {
    if (!activeTab) return;
    useBrowserStore.getState().updateViewPrefs(activeTab.id, viewPresetFields(preset));
    useToastStore.getState().push({
      title: t("phase14.extras.presetApplied", { name: preset.name }),
      tone: "success",
      durationMs: 2200,
    });
  };

  const bindPreset = (preset: ViewPreset) => {
    if (!activeTab) return;
    useBrowserStore.getState().updateViewPrefs(activeTab.id, {
      ...viewPresetFields(preset),
      presetId: preset.id,
    });
    useToastStore.getState().push({
      title: t("phase14.extras.presetBound", { name: preset.name }),
      tone: "success",
      durationMs: 2400,
      force: true,
    });
  };

  return (
    <div className="flex max-w-[640px] flex-col gap-5" data-testid="settings-extras-panel">
      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.extras.iconTheme")}
        </h3>
        <Select
          label={t("phase14.extras.iconThemeLabel")}
          data-testid="extras-icon-theme"
          value={extras.iconTheme}
          onValueChange={(value) =>
            void mutate((current) => ({
              ...current,
              extras: { ...current.extras, iconTheme: value },
            }))
          }
          options={[
            { value: "system", label: t("phase14.extras.iconThemeSystem") },
            { value: "colorful", label: t("phase14.extras.iconThemeColorful") },
            { value: "monochrome", label: t("phase14.extras.iconThemeMonochrome") },
          ]}
        />
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("phase14.extras.iconThemeHint")}
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.workspaces.heading")}
        </h3>
        {extras.workspaces.length === 0 ? (
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("phase14.workspaces.empty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {extras.workspaces.map((workspace) => (
              <li
                key={workspace.id}
                data-testid={`workspace-row-${workspace.id}`}
                className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[length:var(--text-sm)]"
              >
                <span className="min-w-0 flex-1 truncate-1 text-[var(--text-primary)]">
                  {workspace.name}
                </span>
                <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {t("phase14.workspaces.tabCount", { count: workspace.tabs.length })}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid={`workspace-open-${workspace.id}`}
                  onClick={() => useBrowserStore.getState().openWorkspace(workspace)}
                >
                  {t("common.open")}
                </Button>
                <Button
                  size="sm"
                  variant="subtle"
                  data-testid={`workspace-delete-${workspace.id}`}
                  onClick={() =>
                    void mutate((current) => ({
                      ...current,
                      extras: {
                        ...current.extras,
                        workspaces: current.extras.workspaces.filter(
                          (item) => item.id !== workspace.id,
                        ),
                      },
                    }))
                  }
                >
                  {t("common.remove")}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end gap-2">
          <Input
            label={t("phase14.workspaces.nameLabel")}
            data-testid="workspace-name-input"
            value={workspaceName}
            onChange={(event) => setWorkspaceName(event.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            data-testid="workspace-save"
            disabled={!activeTab}
            onClick={saveWorkspace}
          >
            {t("phase14.workspaces.saveCurrent")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.extras.viewPresets")}
        </h3>
        {extras.viewPresets.length === 0 ? (
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("phase14.extras.viewPresetsEmpty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {extras.viewPresets.map((preset) => (
              <li
                key={preset.id}
                data-testid={`view-preset-${preset.id}`}
                className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[length:var(--text-sm)]"
              >
                <span className="min-w-0 flex-1 truncate-1 text-[var(--text-primary)]">
                  {preset.name}
                </span>
                <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {t(viewDefinition(preset.viewMode).labelKey)}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!activeTab}
                  data-testid={`view-preset-apply-${preset.id}`}
                  onClick={() => applyPreset(preset)}
                >
                  {t("phase14.extras.applyPreset")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!activeTab || activeTab.presetId === preset.id}
                  data-testid={`view-preset-bind-${preset.id}`}
                  onClick={() => bindPreset(preset)}
                >
                  {activeTab?.presetId === preset.id
                    ? t("phase14.extras.presetBoundBadge")
                    : t("phase14.extras.bindPreset")}
                </Button>
                <Button
                  size="sm"
                  variant="subtle"
                  onClick={() =>
                    void mutate((current) => ({
                      ...current,
                      extras: {
                        ...current.extras,
                        viewPresets: current.extras.viewPresets.filter(
                          (item) => item.id !== preset.id,
                        ),
                      },
                    }))
                  }
                >
                  {t("common.remove")}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end gap-2">
          <Input
            label={t("phase14.extras.presetName")}
            data-testid="view-preset-name"
            value={presetName}
            onChange={(event) => setPresetName(event.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            data-testid="view-preset-save"
            disabled={!activeTab}
            onClick={savePreset}
          >
            {t("phase14.extras.savePreset")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.bookmarks.heading")}
        </h3>
        {extras.bookmarks.length === 0 ? (
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("phase14.bookmarks.empty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {extras.bookmarks.map((bookmark) => (
              <li
                key={bookmark.id}
                data-testid={`settings-bookmark-${bookmark.id}`}
                className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[length:var(--text-sm)]"
              >
                <span className="min-w-0 flex-1 truncate-1 text-[var(--text-primary)]">
                  {bookmark.name}
                </span>
                <span className="max-w-[240px] truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {bookmark.location.path || bookmark.location.display}
                </span>
                <Button
                  size="sm"
                  variant="subtle"
                  data-testid={`settings-bookmark-remove-${bookmark.id}`}
                  onClick={() =>
                    void mutate((current) => ({
                      ...current,
                      extras: {
                        ...current.extras,
                        bookmarks: current.extras.bookmarks.filter(
                          (item) => item.id !== bookmark.id,
                        ),
                      },
                    }))
                  }
                >
                  {t("common.remove")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Keybindings editor
// ---------------------------------------------------------------------------

export function SettingsKeybindingsPanel() {
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  const [recording, setRecording] = useState<KeymapAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        return;
      }
      const combo = comboFromEvent({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
      });
      if (!isValidCombo(combo)) return;
      const action = recording;
      setRecording(null);
      void mutate((current) => ({
        ...current,
        extras: {
          ...current.extras,
          keybindings: [
            ...current.extras.keybindings.filter((item) => item.action !== action),
            { action, combo },
          ],
        },
      }));
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recording, mutate]);

  if (!settings) return null;
  const preset = settings.general.keyboardPreset;
  const overrides = new Map(settings.extras.keybindings.map((item) => [item.action, item.combo]));

  const setCombo = (action: KeymapAction, combo: string) => {
    const trimmed = combo.trim();
    if (trimmed && !isValidCombo(trimmed)) {
      setError(t("phase14.keybindings.invalidCombo"));
      return;
    }
    setError(null);
    void mutate((current) => ({
      ...current,
      extras: {
        ...current.extras,
        keybindings: trimmed
          ? [
              ...current.extras.keybindings.filter((item) => item.action !== action),
              { action, combo: trimmed },
            ]
          : current.extras.keybindings.filter((item) => item.action !== action),
      },
    }));
  };

  return (
    <div className="flex max-w-[720px] flex-col gap-3" data-testid="settings-keybindings-panel">
      <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        {t("phase14.keybindings.hint")}
      </p>
      {error ? <Banner tone="danger" title={error} /> : null}
      <div className="flex flex-col gap-1.5">
        {KEYBINDABLE_ACTIONS.map((action) => {
          const override = overrides.get(action);
          const defaultLabel =
            action === "commandPalette" ||
            action === "splitPane" ||
            action === "batchRename" ||
            action === "powerTools" ||
            action === "copyToOtherPane" ||
            action === "moveToOtherPane" ||
            action === "toggleSplitOrientation" ||
            action === "toggleLinkedNavigation" ||
            action === "pinTab"
              ? extraActionLabel(action, preset)
              : shortcutLabel(action, preset);
          return (
            <div
              key={action}
              data-testid={`keybinding-row-${action}`}
              className="flex items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate-1 text-[length:var(--text-md)] font-medium text-[var(--text-primary)]">
                  {t(KEYMAP_ACTION_LABELS[action])}
                </div>
                <div className="mt-0.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {t("phase14.keybindings.default", { combo: defaultLabel })}
                </div>
              </div>
              <input
                data-testid={`keybinding-combo-${action}`}
                aria-label={t("phase14.keybindings.comboFor", {
                  action: t(KEYMAP_ACTION_LABELS[action]),
                })}
                value={override ?? (defaultLabel === "—" ? "" : defaultLabel)}
                onChange={(event) => setCombo(action, event.target.value)}
                className="h-[var(--button-height-sm)] w-[150px] shrink-0 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-primary)] transition-colors focus-visible:border-[var(--accent)] focus-visible:outline-none"
              />
              <Button
                size="sm"
                variant={recording === action ? "primary" : "secondary"}
                data-testid={`keybinding-record-${action}`}
                onClick={() => setRecording(recording === action ? null : action)}
              >
                {recording === action
                  ? t("phase14.keybindings.pressKeys")
                  : t("phase14.keybindings.record")}
              </Button>
              <Button
                size="sm"
                variant="subtle"
                data-testid={`keybinding-reset-${action}`}
                disabled={!override}
                onClick={() => setCombo(action, "")}
              >
                {t("phase14.keybindings.reset")}
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Plugins manager
// ---------------------------------------------------------------------------

function selectionPathsForPlugin(): string[] {
  const browser = useBrowserStore.getState();
  const tab = browser.tabs.find((item) => item.id === browser.activeTabId);
  if (!tab) return [];
  if (tab.selection.length > 0) return [...tab.selection];
  if (tab.activeId) return [tab.activeId];
  return [];
}

export function SettingsPluginsPanel() {
  const [catalog, setCatalog] = useState<PluginCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setCatalog(await api.listPlugins());
      void usePluginsStore.getState().loadCatalog(true);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setLoading(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: plugin catalog loads once when the panel mounts
  useEffect(() => {
    void load();
  }, []);

  const installSamples = async () => {
    setLoading(true);
    setError(null);
    try {
      await api.installSamplePlugins();
      await load();
      useToastStore.getState().push({
        title: t("phase14.plugins.samplesInstalled"),
        tone: "success",
        durationMs: 2400,
      });
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
      setLoading(false);
    }
  };

  const toggle = async (pluginId: string, enabled: boolean) => {
    try {
      await api.setPluginEnabled(pluginId, enabled);
      await load();
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    }
  };

  const remove = async (pluginId: string) => {
    try {
      await api.removePlugin(pluginId);
      await load();
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    }
  };

  const runAction = async (pluginId: string, actionId: string) => {
    const paths = selectionPathsForPlugin();
    if (paths.length === 0) {
      setError(t("phase14.plugins.selectFirst"));
      return;
    }
    setBusyId(`${pluginId}:${actionId}`);
    setError(null);
    try {
      const result = await api.runPluginAction(pluginId, actionId, paths);
      setOutput(
        result.results
          .map((item) => `${item.path}\n${item.stdout}${item.stderr ? `\n${item.stderr}` : ""}`)
          .join("\n\n"),
      );
      useToastStore.getState().push({
        title: t("phase14.plugins.ranAction", { name: result.actionName }),
        tone: "success",
        durationMs: 2400,
      });
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusyId(null);
    }
  };

  const runProvider = async (
    pluginId: string,
    kind: "preview" | "column" | "archive",
    providerId: string,
  ) => {
    const paths = selectionPathsForPlugin();
    if (paths.length === 0) {
      setError(t("phase14.plugins.selectFirst"));
      return;
    }
    setBusyId(`${pluginId}:${kind}:${providerId}`);
    setError(null);
    try {
      const result = await api.runPluginProvider(pluginId, kind, providerId, paths);
      setOutput(result.output);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex max-w-[720px] flex-col gap-4" data-testid="settings-plugins-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          data-testid="plugins-install-samples"
          disabled={loading}
          onClick={() => void installSamples()}
        >
          {t("phase14.plugins.installSamples")}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          {t("common.refresh")}
        </Button>
        {catalog ? (
          <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("phase14.plugins.apiVersion", { version: catalog.apiVersion })} ·{" "}
            {catalog.pluginsDir}
          </span>
        ) : null}
      </div>
      <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        {t("phase14.plugins.description")}
      </p>
      {error ? <Banner tone="danger" title={error} /> : null}
      {loading && !catalog ? <Spinner size={14} /> : null}
      {catalog && catalog.plugins.length === 0 ? (
        <p
          data-testid="plugins-empty"
          className="text-[length:var(--text-sm)] text-[var(--text-tertiary)]"
        >
          {t("phase14.plugins.empty")}
        </p>
      ) : null}
      <div className="flex flex-col gap-2">
        {catalog?.plugins.map((plugin) => (
          <div
            key={plugin.manifest.id}
            data-testid={`plugin-card-${plugin.manifest.id}`}
            className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3"
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate-1 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {plugin.manifest.name}
                  </span>
                  <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    v{plugin.manifest.version} · {plugin.manifest.id}
                  </span>
                </div>
                {plugin.manifest.description ? (
                  <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {plugin.manifest.description}
                  </p>
                ) : null}
                <p className="mt-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {t("phase14.plugins.permissions", {
                    list:
                      plugin.manifest.permissions.length > 0
                        ? plugin.manifest.permissions.join(", ")
                        : t("phase14.plugins.noPermissions"),
                  })}
                </p>
                {!plugin.valid && plugin.error ? (
                  <p className="text-[length:var(--text-xs)] text-[var(--danger)]">
                    {plugin.error}
                  </p>
                ) : null}
              </div>
              <Switch
                label={t("phase14.plugins.enabled", { name: plugin.manifest.name })}
                checked={plugin.manifest.enabled}
                onCheckedChange={(checked) => void toggle(plugin.manifest.id, checked)}
              />
              <Button
                size="sm"
                variant="subtle"
                data-testid={`plugin-remove-${plugin.manifest.id}`}
                onClick={() => void remove(plugin.manifest.id)}
              >
                {t("common.remove")}
              </Button>
            </div>
            {plugin.manifest.actions.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {plugin.manifest.actions.map((action) => (
                  <div
                    key={action.id}
                    className="flex items-center gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
                  >
                    <span className="min-w-0 flex-1 truncate-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                      {action.name} ({action.runtime}: {action.entry})
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`plugin-action-${plugin.manifest.id}-${action.id}`}
                      disabled={!plugin.valid || !plugin.manifest.enabled || Boolean(busyId)}
                      onClick={() => void runAction(plugin.manifest.id, action.id)}
                    >
                      {busyId === `${plugin.manifest.id}:${action.id}` ? (
                        <Spinner size={12} />
                      ) : null}
                      {t("phase14.plugins.run")}
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
            {plugin.manifest.previewProviders.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {plugin.manifest.previewProviders.map((provider) => (
                  <div
                    key={provider.id}
                    className="flex items-center gap-2 rounded border border-[var(--border-subtle)] px-2 py-1"
                  >
                    <span className="min-w-0 flex-1 truncate-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                      {t("phase14.plugins.previewProvider", {
                        name: provider.name,
                        extensions: provider.extensions.join(", "),
                      })}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`plugin-preview-${plugin.manifest.id}-${provider.id}`}
                      disabled={!plugin.valid || !plugin.manifest.enabled || Boolean(busyId)}
                      onClick={() => void runProvider(plugin.manifest.id, "preview", provider.id)}
                    >
                      {t("phase14.plugins.test")}
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
            {plugin.manifest.columnProviders.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {plugin.manifest.columnProviders.map((provider) => (
                  <div
                    key={provider.id}
                    className="flex items-center gap-2 rounded border border-[var(--border-subtle)] px-2 py-1"
                  >
                    <span className="min-w-0 flex-1 truncate-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                      {t("phase14.plugins.columnProvider", { name: provider.name })}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`plugin-column-${plugin.manifest.id}-${provider.id}`}
                      disabled={!plugin.valid || !plugin.manifest.enabled || Boolean(busyId)}
                      onClick={() => void runProvider(plugin.manifest.id, "column", provider.id)}
                    >
                      {t("phase14.plugins.test")}
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
            {plugin.manifest.archiveProviders.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {plugin.manifest.archiveProviders.map((provider) => (
                  <div
                    key={provider.id}
                    className="flex items-center gap-2 rounded border border-[var(--border-subtle)] px-2 py-1"
                  >
                    <span className="min-w-0 flex-1 truncate-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                      {t("phase14.plugins.archiveProvider", {
                        name: provider.name,
                        extensions: provider.extensions.join(", "),
                      })}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`plugin-archive-${plugin.manifest.id}-${provider.id}`}
                      disabled={!plugin.valid || !plugin.manifest.enabled || Boolean(busyId)}
                      onClick={() => void runProvider(plugin.manifest.id, "archive", provider.id)}
                    >
                      {t("phase14.plugins.test")}
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {output ? (
        <pre
          data-testid="plugin-output"
          className="text-selectable max-h-[180px] overflow-auto whitespace-pre-wrap break-all rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]"
        >
          {output}
        </pre>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Providers: Libraries, portable devices, WSL management, external index
// ---------------------------------------------------------------------------

export function SettingsProvidersPanel() {
  const [libraries, setLibraries] = useState<LibraryInfo[]>([]);
  const [devices, setDevices] = useState<PortableDeviceInfo[]>([]);
  const [connectors, setConnectors] = useState<ExternalIndexConnector[]>([]);
  const [connector, setConnector] = useState("windows-search");
  const [query, setQuery] = useState("");
  const [searchResult, setSearchResult] = useState<ExternalIndexResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wsl = usePlatformStore((state) => state.wsl);
  const refreshWsl = usePlatformStore((state) => state.refreshWsl);
  const openNetworkDialog = useUiStore((state) => state.openNetworkDialog);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const navigate = useBrowserStore((state) => state.navigate);
  const createTab = useBrowserStore((state) => state.createTab);

  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      const [libs, devs, conns] = await Promise.all([
        api.listLibraries(),
        api.listPortableDevices(),
        api.listExternalIndexConnectors(),
      ]);
      setLibraries(libs);
      setDevices(devs);
      setConnectors(conns);
      const firstAvailable = conns.find((item) => item.available);
      if (firstAvailable) setConnector(firstAvailable.id);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: provider data loads once when the panel mounts
  useEffect(() => {
    void load();
    void refreshWsl();
  }, [refreshWsl]);

  const openPath = (path: string) => {
    if (activeTabId) void navigate(activeTabId, localLocation(path), { recordRecent: true });
    else createTab(localLocation(path), { activate: true });
  };

  const runSearch = async () => {
    if (!query.trim()) {
      setError(t("phase14.providers.queryRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setSearchResult(await api.searchExternalIndex(connector, query.trim(), 50));
    } catch (reason) {
      setSearchResult(null);
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const wslDistros = wsl?.distros ?? [];
  const [newDistro, setNewDistro] = useState("");
  const [importDistro, setImportDistro] = useState("");
  const [importLocation, setImportLocation] = useState("");
  const [importTar, setImportTar] = useState("");
  const [importVersion, setImportVersion] = useState("2");
  const [exportDistro, setExportDistro] = useState("");
  const [exportTar, setExportTar] = useState("");
  const [unregisterDistro, setUnregisterDistro] = useState("");
  const [confirmUnregister, setConfirmUnregister] = useState(false);
  const [wslBusy, setWslBusy] = useState(false);
  const [wslError, setWslError] = useState<string | null>(null);
  const [wslNotice, setWslNotice] = useState<string | null>(null);

  const runWslAction = async (
    action: () => Promise<null>,
    successKey: MessageKey,
    vars?: Record<string, string>,
  ) => {
    setWslBusy(true);
    setWslError(null);
    setWslNotice(null);
    try {
      await action();
      setWslNotice(t(successKey, vars));
      await refreshWsl();
    } catch (reason) {
      setWslError(toErrorEnvelope(reason).message);
    } finally {
      setWslBusy(false);
    }
  };

  const allDistroOptions = wslDistros.map((distro) => ({
    value: distro.name,
    label: distro.name,
  }));

  return (
    <div className="flex max-w-[720px] flex-col gap-5" data-testid="settings-providers-panel">
      {error ? <Banner tone="danger" title={error} /> : null}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          {t("common.refresh")}
        </Button>
        {busy ? <Spinner size={12} /> : null}
      </div>

      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.providers.librariesHeading")}
        </h3>
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("phase14.providers.librariesHint")}
        </p>
        {libraries.length === 0 ? (
          <p
            data-testid="providers-libraries-empty"
            className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
          >
            {t("phase14.providers.librariesEmpty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {libraries.map((library) => (
              <li
                key={library.id}
                data-testid={`provider-library-${library.id}`}
                className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-2.5 py-1.5"
              >
                <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                  {library.name}
                </span>
                {library.paths.map((path) => (
                  <Button
                    key={path}
                    size="sm"
                    variant="subtle"
                    onClick={() => openPath(path)}
                    title={path}
                  >
                    {path}
                  </Button>
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.providers.devicesHeading")}
        </h3>
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("phase14.providers.devicesHint")}
        </p>
        {devices.length === 0 ? (
          <p
            data-testid="providers-devices-empty"
            className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
          >
            {t("phase14.providers.devicesEmpty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {devices.map((device) => (
              <li
                key={device.id}
                data-testid={`provider-device-${device.id}`}
                className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-2.5 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate-1 text-[length:var(--text-sm)] text-[var(--text-primary)]">
                    {device.name}
                  </div>
                  <div className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    {device.detail} · {device.path}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid={`provider-device-open-${device.id}`}
                  onClick={() => {
                    void api
                      .openPortableDevice(device.path ?? "")
                      .then(() =>
                        useToastStore.getState().push({
                          title: t("phase14.providers.deviceOpened", { name: device.name }),
                          tone: "success",
                          durationMs: 2200,
                        }),
                      )
                      .catch((reason) =>
                        useToastStore.getState().pushError(toErrorEnvelope(reason)),
                      );
                  }}
                >
                  {t("phase14.providers.openInSystem")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.providers.networkHeading")}
        </h3>
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("phase14.providers.networkHint")}
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            data-testid="provider-connect-sftp"
            onClick={() => openNetworkDialog("connect", "sftp://")}
          >
            SFTP
          </Button>
          <Button
            size="sm"
            variant="secondary"
            data-testid="provider-connect-dav"
            onClick={() => openNetworkDialog("connect", "dav://")}
          >
            WebDAV
          </Button>
          <Button
            size="sm"
            variant="secondary"
            data-testid="provider-connect-nfs"
            onClick={() => openNetworkDialog("connect", "nfs://")}
          >
            NFS
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.providers.wslHeading")}
        </h3>
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("phase14.providers.wslHint")}
        </p>
        {wslDistros.length === 0 ? (
          <p
            data-testid="providers-wsl-empty"
            className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
          >
            {wsl?.message ?? t("phase14.providers.wslEmpty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {wslDistros.map((distro) => (
              <li
                key={distro.name}
                data-testid={`provider-wsl-${distro.name}`}
                className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-2.5 py-1.5"
              >
                <span className="min-w-0 flex-1 truncate-1 text-[length:var(--text-sm)] text-[var(--text-primary)]">
                  {distro.name} · {distro.state}
                  {distro.isDefault ? ` · ${t("sidebar.wslDefault")}` : ""}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid={`provider-wsl-default-${distro.name}`}
                  onClick={() =>
                    void api
                      .setWslDefaultDistro(distro.name)
                      .then(() => refreshWsl())
                      .catch((reason) =>
                        useToastStore.getState().pushError(toErrorEnvelope(reason)),
                      )
                  }
                >
                  {t("phase14.providers.wslSetDefault")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid={`provider-wsl-terminate-${distro.name}`}
                  onClick={() =>
                    void api
                      .terminateWslDistro(distro.name)
                      .then(() => refreshWsl())
                      .catch((reason) =>
                        useToastStore.getState().pushError(toErrorEnvelope(reason)),
                      )
                  }
                >
                  {t("phase14.providers.wslTerminate")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid={`provider-wsl-launch-${distro.name}`}
                  onClick={() =>
                    void api
                      .launchWslDistro(distro.name)
                      .catch((reason) =>
                        useToastStore.getState().pushError(toErrorEnvelope(reason)),
                      )
                  }
                >
                  {t("phase14.providers.wslLaunch")}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {wslError ? <Banner tone="danger" title={wslError} /> : null}
        {wslNotice ? <Banner tone="success" title={wslNotice} /> : null}
        <div className="flex flex-wrap items-end gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
          <div className="min-w-[180px] flex-1">
            <Input
              label={t("phase14.providers.wslCreateLabel")}
              data-testid="provider-wsl-create-name"
              value={newDistro}
              placeholder="Ubuntu-24.04"
              onChange={(event) => setNewDistro(event.target.value)}
            />
          </div>
          <Button
            size="sm"
            variant="secondary"
            data-testid="provider-wsl-create"
            disabled={wslBusy || !newDistro.trim()}
            onClick={() =>
              void runWslAction(
                () => api.createWslDistro(newDistro.trim()),
                "phase14.providers.wslCreated",
                { distro: newDistro.trim() },
              )
            }
          >
            {t("phase14.providers.wslCreate")}
          </Button>
        </div>
        <div className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
          <span className="text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
            {t("phase14.providers.wslImportHeading")}
          </span>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            <Input
              label={t("phase14.providers.wslDistroName")}
              data-testid="provider-wsl-import-name"
              value={importDistro}
              onChange={(event) => setImportDistro(event.target.value)}
            />
            <Input
              label={t("phase14.providers.wslImportLocation")}
              data-testid="provider-wsl-import-location"
              value={importLocation}
              onChange={(event) => setImportLocation(event.target.value)}
            />
            <Input
              label={t("phase14.providers.wslTarPath")}
              data-testid="provider-wsl-import-tar"
              value={importTar}
              onChange={(event) => setImportTar(event.target.value)}
            />
            <Select
              label={t("phase14.providers.wslVersion")}
              data-testid="provider-wsl-import-version"
              value={importVersion}
              onValueChange={setImportVersion}
              options={[
                { value: "2", label: "WSL 2" },
                { value: "1", label: "WSL 1" },
              ]}
            />
          </div>
          <div>
            <Button
              size="sm"
              variant="secondary"
              data-testid="provider-wsl-import"
              disabled={
                wslBusy || !importDistro.trim() || !importLocation.trim() || !importTar.trim()
              }
              onClick={() =>
                void runWslAction(
                  () =>
                    api.importWslDistro(
                      importDistro.trim(),
                      importLocation.trim(),
                      importTar.trim(),
                      Number(importVersion) || 2,
                    ),
                  "phase14.providers.wslImported",
                  { distro: importDistro.trim() },
                )
              }
            >
              {t("phase14.providers.wslImport")}
            </Button>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <span className="text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
              {t("phase14.providers.wslExportHeading")}
            </span>
            <Select
              label={t("phase14.providers.wslDistroName")}
              data-testid="provider-wsl-export-distro"
              value={exportDistro}
              onValueChange={setExportDistro}
              options={allDistroOptions}
              placeholder={t("phase14.providers.wslChooseDistro")}
            />
            <Input
              label={t("phase14.providers.wslTarPath")}
              data-testid="provider-wsl-export-tar"
              value={exportTar}
              onChange={(event) => setExportTar(event.target.value)}
            />
            <div>
              <Button
                size="sm"
                variant="secondary"
                data-testid="provider-wsl-export"
                disabled={wslBusy || !exportDistro || !exportTar.trim()}
                onClick={() =>
                  void runWslAction(
                    () => api.exportWslDistro(exportDistro, exportTar.trim()),
                    "phase14.providers.wslExported",
                    { distro: exportDistro },
                  )
                }
              >
                {t("phase14.providers.wslExport")}
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
              {t("phase14.providers.wslUnregisterHeading")}
            </span>
            <Select
              label={t("phase14.providers.wslDistroName")}
              data-testid="provider-wsl-unregister-distro"
              value={unregisterDistro}
              onValueChange={(value) => {
                setUnregisterDistro(value);
                setConfirmUnregister(false);
              }}
              options={allDistroOptions}
              placeholder={t("phase14.providers.wslChooseDistro")}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant={confirmUnregister ? "danger" : "secondary"}
                data-testid="provider-wsl-unregister"
                disabled={wslBusy || !unregisterDistro}
                onClick={() => {
                  if (!unregisterDistro) return;
                  if (!confirmUnregister) {
                    setConfirmUnregister(true);
                    return;
                  }
                  setConfirmUnregister(false);
                  void runWslAction(
                    () => api.unregisterWslDistro(unregisterDistro),
                    "phase14.providers.wslUnregistered",
                    { distro: unregisterDistro },
                  );
                }}
              >
                {confirmUnregister
                  ? t("phase14.providers.wslUnregisterConfirm", { distro: unregisterDistro })
                  : t("phase14.providers.wslUnregister")}
              </Button>
              {confirmUnregister ? (
                <Button
                  size="sm"
                  variant="subtle"
                  data-testid="provider-wsl-unregister-cancel"
                  onClick={() => setConfirmUnregister(false)}
                >
                  {t("common.cancel")}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.providers.externalIndexHeading")}
        </h3>
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("phase14.providers.externalIndexHint")}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-[190px]">
            <Select
              label={t("phase14.providers.connector")}
              data-testid="provider-index-connector"
              value={connector}
              onValueChange={setConnector}
              options={connectors.map((item) => ({
                value: item.id,
                label: `${item.name}${item.available ? "" : ` (${t("phase14.providers.unavailable")})`}`,
                disabled: !item.available,
              }))}
            />
          </div>
          <div className="min-w-[200px] flex-1">
            <Input
              label={t("phase14.providers.indexQuery")}
              data-testid="provider-index-query"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Button
            size="sm"
            variant="primary"
            data-testid="provider-index-search"
            disabled={busy}
            onClick={() => void runSearch()}
          >
            {t("search.action")}
          </Button>
        </div>
        <ul className="flex flex-col gap-0.5">
          {connectors.map((item) => (
            <li
              key={item.id}
              data-testid={`provider-connector-${item.id}`}
              className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
            >
              <span className="font-medium text-[var(--text-secondary)]">{item.name}</span> ·{" "}
              {item.available ? t("phase14.providers.available") : item.detail}
            </li>
          ))}
        </ul>
        {searchResult ? (
          <div data-testid="provider-index-results" className="flex flex-col gap-1">
            <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("phase14.providers.indexSummary", {
                count: searchResult.items.length,
                ms: searchResult.tookMs,
              })}
            </span>
            {searchResult.items.map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => {
                  const parent = item.path.replace(/[\\/][^\\/]+$/, "");
                  if (parent) openPath(parent);
                }}
                title={item.path}
                className="flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[length:var(--text-xs)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="truncate-1">{item.name}</span>
                <span className="shrink-0 text-[var(--text-tertiary)]">
                  {item.size != null ? formatBytes(item.size) : ""}
                </span>
              </button>
            ))}
          </div>
        ) : null}
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("phase14.providers.cloudOAuthNote")}
        </p>
      </section>
    </div>
  );
}

export type { Settings };
