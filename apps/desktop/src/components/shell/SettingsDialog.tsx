import { type ReactNode, useEffect, useState } from "react";
import {
  AlertTriangleIcon,
  CloudIcon,
  DatabaseIcon,
  FolderIcon,
  GlobeIcon,
  ImageIcon,
  InfoIcon,
  LinkIcon,
  MonitorIcon,
  SearchIcon,
  SettingsIcon,
  ShareIcon,
  ShieldCheckIcon,
  SidebarIcon,
  SlidersIcon,
  StarIcon,
  TagIcon,
  TerminalIcon,
} from "@/components/icons";
import {
  Banner,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  Input,
  RadioGroup,
  Select,
  Spinner,
  Switch,
} from "@/components/ui";
import { DEFAULT_ACCENT_COLOR } from "@/config/colors";
import { formatBytes, formatNumber, formatRelativeTime, type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  DensitySetting,
  KeyboardPreset,
  LogLevel,
  PreviewCacheClearSummary,
  PreviewCacheStatus,
  ReducedMotionSetting,
  Settings,
  ThemeSetting,
  ToolbarLabelsSetting,
  ViewMode,
  ViewSettings,
} from "@/lib/ipc/types";
import {
  GRID_SPACING,
  GRID_SPACING_ORDER,
  ICON_SIZE_ORDER,
  ICON_SIZES,
  TEXT_SIZE_ORDER,
  TEXT_SIZES,
} from "@/lib/views";
import { useBrowserStore } from "@/stores/browser";
import { usePreviewStore } from "@/stores/preview";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";
import { AboutPanel } from "./AboutPanel";
import { CloudNetworkPanel } from "./CloudNetworkPanel";
import { IntegrationsPanel } from "./IntegrationsPanel";
import {
  SettingsExtrasPanel,
  SettingsKeybindingsPanel,
  SettingsPluginsPanel,
  SettingsProvidersPanel,
} from "./Phase14Panels";
import {
  SettingsActionsPanel,
  SettingsNearbyPanel,
  SettingsSidebarPanel,
  SettingsTagsPanel,
} from "./SettingsPanels";
import { ToolbarCustomizer } from "./ToolbarCustomizer";

type SectionId =
  | "appearance"
  | "general"
  | "views"
  | "sidebar"
  | "tags"
  | "preview"
  | "search"
  | "integrations"
  | "cloud"
  | "actions"
  | "nearby"
  | "toolbar"
  | "extras"
  | "keybindings"
  | "plugins"
  | "providers"
  | "advanced"
  | "about";

const INDEX_LOCATION_STATUS_KEYS: Record<string, MessageKey> = {
  indexed: "settings.search.locationStatus.indexed",
  paused: "settings.search.locationStatus.paused",
  offline: "settings.search.locationStatus.offline",
  disabled: "settings.search.locationStatus.disabled",
  scanning: "settings.search.locationStatus.scanning",
  never: "settings.search.locationStatus.never",
};

const SECTIONS: { id: SectionId; labelKey: MessageKey; icon: ReactNode; keywords: string }[] = [
  {
    id: "appearance",
    labelKey: "settings.sections.appearance",
    icon: <MonitorIcon size={15} />,
    keywords: "theme dark light color accent density font scale motion",
  },
  {
    id: "general",
    labelKey: "settings.sections.general",
    icon: <SettingsIcon size={15} />,
    keywords: "startup default location tabs windows session restore language preset",
  },
  {
    id: "views",
    labelKey: "settings.sections.views",
    icon: <FolderIcon size={15} />,
    keywords: "icons list details columns gallery rows tiles sorting columns hidden",
  },
  {
    id: "sidebar",
    labelKey: "settings.sections.sidebar",
    icon: <SidebarIcon size={15} />,
    keywords: "favorites locations sections order status bar path bar",
  },
  {
    id: "tags",
    labelKey: "settings.sections.tags",
    icon: <TagIcon size={15} />,
    keywords: "labels colors comments metadata",
  },
  {
    id: "preview",
    labelKey: "settings.sections.preview",
    icon: <ImageIcon size={15} />,
    keywords: "quick look thumbnails cache slideshow panes details",
  },
  {
    id: "search",
    labelKey: "settings.sections.search",
    icon: <SearchIcon size={15} />,
    keywords: "index smart folders content battery locations recent",
  },
  {
    id: "integrations",
    labelKey: "settings.sections.integrations",
    icon: <ShieldCheckIcon size={15} />,
    keywords: "shell context menu shortcuts taskbar notifications system",
  },
  {
    id: "cloud",
    labelKey: "settings.sections.cloud",
    icon: <CloudIcon size={15} />,
    keywords: "onedrive dropbox network shares servers drives mounts",
  },
  {
    id: "actions",
    labelKey: "settings.sections.actions",
    icon: <TerminalIcon size={15} />,
    keywords: "custom commands scripts terminal",
  },
  {
    id: "nearby",
    labelKey: "settings.sections.nearby",
    icon: <ShareIcon size={15} />,
    keywords: "transfer lan airplane share device pairing",
  },
  {
    id: "toolbar",
    labelKey: "settings.sections.toolbar",
    icon: <SlidersIcon size={15} />,
    keywords: "command bar buttons customize overflow labels",
  },
  {
    id: "extras",
    labelKey: "settings.sections.extras",
    icon: <StarIcon size={15} />,
    keywords: "dual pane icon theme power tools color",
  },
  {
    id: "keybindings",
    labelKey: "settings.sections.keybindings",
    icon: <SlidersIcon size={15} />,
    keywords: "keyboard shortcuts hotkeys rebind",
  },
  {
    id: "plugins",
    labelKey: "settings.sections.plugins",
    icon: <LinkIcon size={15} />,
    keywords: "extensions providers actions",
  },
  {
    id: "providers",
    labelKey: "settings.sections.providers",
    icon: <GlobeIcon size={15} />,
    keywords: "index connectors external search",
  },
  {
    id: "advanced",
    labelKey: "settings.sections.advanced",
    icon: <DatabaseIcon size={15} />,
    keywords: "diagnostics logs backup export import reset updates",
  },
  {
    id: "about",
    labelKey: "settings.sections.about",
    icon: <InfoIcon size={15} />,
    keywords: "version updates release channel repository developer license",
  },
];

const RESET_SECTION_MAP: Partial<Record<SectionId, string>> = {
  appearance: "appearance",
  general: "general",
  views: "views",
  sidebar: "sidebar",
  tags: "tags",
  preview: "preview",
  search: "search",
  integrations: "integrations",
  actions: "actions",
  nearby: "nearbyTransfer",
  toolbar: "shell",
  extras: "extras",
  keybindings: "extras",
  advanced: "advanced",
};

const numOrNull = (raw: string): number | null => {
  if (raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

export function SettingsDialog() {
  const open = useUiStore((state) => state.settingsOpen);
  const openSettings = useUiStore((state) => state.openSettings);
  const closeSettings = useUiStore((state) => state.closeSettings);
  const settingsSection = useUiStore((state) => state.settingsSection);
  const settings = useSettingsStore((state) => state.settings);
  const saving = useSettingsStore((state) => state.saving);
  const mutate = useSettingsStore((state) => state.mutate);
  const resetSection = useSettingsStore((state) => state.resetSection);
  const push = useToastStore((state) => state.push);
  const pushError = useToastStore((state) => state.pushError);

  const [active, setActive] = useState<SectionId>("appearance");
  const [sectionFilter, setSectionFilter] = useState("");
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);
  const [cacheStatus, setCacheStatus] = useState<PreviewCacheStatus | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheCleared, setCacheCleared] = useState<PreviewCacheClearSummary | null>(null);
  const [locationPath, setLocationPath] = useState("");
  const [exclusionInput, setExclusionInput] = useState("");
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [confirmClearIndex, setConfirmClearIndex] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const indexStatus = useSearchStore((state) => state.indexStatus);
  const indexProgress = useSearchStore((state) => state.indexProgress);
  const recentSearches = useSearchStore((state) => state.recentSearches);
  const loadIndexStatus = useSearchStore((state) => state.loadIndexStatus);
  const loadRecentSearches = useSearchStore((state) => state.loadRecentSearches);
  const addIndexLocation = useSearchStore((state) => state.addIndexLocation);
  const removeIndexLocation = useSearchStore((state) => state.removeIndexLocation);
  const setIndexLocationEnabled = useSearchStore((state) => state.setIndexLocationEnabled);
  const setIndexPaused = useSearchStore((state) => state.setIndexPaused);
  const rebuildIndex = useSearchStore((state) => state.rebuildIndex);
  const clearIndex = useSearchStore((state) => state.clearIndex);
  const clearRecentSearches = useSearchStore((state) => state.clearRecentSearches);

  useEffect(() => {
    if (!open || active !== "search") return;
    void loadIndexStatus();
    void loadRecentSearches();
  }, [open, active, loadIndexStatus, loadRecentSearches]);

  useEffect(() => {
    if (!open || !settingsSection) return;
    if (SECTIONS.some((section) => section.id === settingsSection)) {
      setActive(settingsSection as SectionId);
    }
  }, [open, settingsSection]);

  useEffect(() => {
    if (!open || active !== "preview") return;
    let cancelled = false;
    setCacheError(null);
    api
      .getPreviewCacheInfo()
      .then((status) => {
        if (!cancelled) setCacheStatus(status);
      })
      .catch((reason) => {
        if (!cancelled) setCacheError(toErrorEnvelope(reason).message);
      });
    return () => {
      cancelled = true;
    };
  }, [open, active]);

  if (!settings) return null;

  const clearCache = async () => {
    setCacheBusy(true);
    setCacheError(null);
    try {
      const summary = await api.clearPreviewCache();
      usePreviewStore.getState().clearCache();
      setCacheCleared(summary);
      setCacheStatus(await api.getPreviewCacheInfo());
    } catch (reason) {
      setCacheError(toErrorEnvelope(reason).message);
    } finally {
      setCacheBusy(false);
    }
  };

  const patch = (updater: (current: Settings) => Settings) => void mutate(updater);
  const filterQuery = sectionFilter.trim().toLowerCase();
  const filteredSections = filterQuery
    ? SECTIONS.filter((section) =>
        `${t(section.labelKey)} ${section.keywords}`.toLowerCase().includes(filterQuery),
      )
    : SECTIONS;
  const sectionTitle: MessageKey =
    SECTIONS.find((section) => section.id === active)?.labelKey ?? "settings.sections.general";

  const handleExportSettings = async () => {
    setSettingsBusy(true);
    try {
      const result = await api.exportSettings();
      setSettingsNotice(result.path);
      push({
        title: t("settings.advanced.settingsExported", { path: result.path }),
        tone: "success",
        durationMs: 3000,
      });
    } catch (error) {
      pushError(toErrorEnvelope(error));
    } finally {
      setSettingsBusy(false);
    }
  };

  const handleImportSettings = async () => {
    setSettingsBusy(true);
    try {
      await api.importSettings();
      await useSettingsStore.getState().refresh();
      setSettingsNotice(t("settings.advanced.settingsImported"));
      push({
        title: t("settings.advanced.settingsImported"),
        tone: "success",
        durationMs: 3000,
      });
    } catch (error) {
      pushError(toErrorEnvelope(error));
    } finally {
      setSettingsBusy(false);
    }
  };

  const handleExportDiagnostics = async () => {
    setExporting(true);
    try {
      const result = await api.exportDiagnostics();
      setLastExportPath(result.path);
      push({
        title: t("toasts.diagnostics", { path: result.path }),
        description: `${result.files} files · ${result.bytes} bytes`,
        tone: "success",
      });
    } catch (error) {
      pushError(toErrorEnvelope(error));
    } finally {
      setExporting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) openSettings();
        else {
          setConfirmResetAll(false);
          setSectionFilter("");
          closeSettings();
        }
      }}
    >
      <DialogContent
        title={t("settings.title")}
        description={t("settings.description")}
        size="xl"
        className="h-[min(680px,88vh)]"
        tone="info"
        icon={<SettingsIcon size={18} />}
        data-testid="settings-dialog"
      >
        <div className="flex min-h-0 flex-1">
          <nav
            aria-label={t("settings.sectionsLabel")}
            className="flex w-[208px] shrink-0 flex-col gap-0.5 overflow-auto border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2.5"
          >
            <div className="mb-1.5 px-0.5">
              <Input
                inputSize="sm"
                aria-label={t("settings.filterSections")}
                placeholder={t("settings.filterSections")}
                data-testid="settings-section-filter"
                value={sectionFilter}
                onChange={(event) => setSectionFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && sectionFilter) {
                    event.preventDefault();
                    event.stopPropagation();
                    setSectionFilter("");
                  }
                }}
              />
            </div>
            {filteredSections.map((section) => {
              const selected = active === section.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  aria-current={selected ? "page" : undefined}
                  onClick={() => setActive(section.id)}
                  className={`flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[var(--radius-md)] px-3 text-left text-[length:var(--text-md)] transition-colors ${
                    selected
                      ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="flex shrink-0 items-center justify-center">{section.icon}</span>
                  <span className="truncate-1">{t(section.labelKey)}</span>
                </button>
              );
            })}
            {filteredSections.length === 0 ? (
              <p className="px-2 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {t("settings.noSections")}
              </p>
            ) : null}
          </nav>

          <div className="scroll-area min-w-0 flex-1 px-6 py-5">
            <h3 className="mb-5 text-[length:var(--text-xl)] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
              {t(sectionTitle)}
            </h3>

            {active === "appearance" ? (
              <div className="flex max-w-[560px] flex-col gap-5">
                <RadioGroup
                  label={t("settings.appearance.theme")}
                  orientation="horizontal"
                  value={settings.appearance.theme}
                  onValueChange={(value) =>
                    patch((s) => ({
                      ...s,
                      appearance: { ...s.appearance, theme: value as ThemeSetting },
                    }))
                  }
                  options={[
                    { value: "light", label: t("settings.appearance.themeLight") },
                    { value: "dark", label: t("settings.appearance.themeDark") },
                    { value: "system", label: t("settings.appearance.themeSystem") },
                  ]}
                />

                <div className="flex flex-col gap-1.5">
                  <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]">
                    {t("settings.appearance.accent")}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="color"
                      aria-label={t("settings.appearance.accentPick")}
                      value={
                        settings.appearance.accent === "os"
                          ? DEFAULT_ACCENT_COLOR
                          : settings.appearance.accent
                      }
                      onChange={(event) =>
                        patch((s) => ({
                          ...s,
                          appearance: { ...s.appearance, accent: event.target.value },
                        }))
                      }
                      className="h-[var(--control-height)] w-12 cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
                    />
                    <span className="font-[var(--font-mono)] text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                      {settings.appearance.accent}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={settings.appearance.accent === "os"}
                      onClick={() =>
                        patch((s) => ({
                          ...s,
                          appearance: { ...s.appearance, accent: "os" },
                        }))
                      }
                    >
                      {t("settings.appearance.accentOs")}
                    </Button>
                  </div>
                </div>

                <RadioGroup
                  label={t("settings.appearance.density")}
                  orientation="horizontal"
                  value={settings.appearance.density}
                  onValueChange={(value) =>
                    patch((s) => ({
                      ...s,
                      appearance: { ...s.appearance, density: value as DensitySetting },
                    }))
                  }
                  options={[
                    { value: "comfortable", label: t("settings.appearance.densityComfortable") },
                    { value: "compact", label: t("settings.appearance.densityCompact") },
                  ]}
                />

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="settings-font-scale"
                    className="text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]"
                  >
                    {t("settings.appearance.fontScale")}:{" "}
                    {Math.round(settings.appearance.fontScale * 100)}%
                  </label>
                  <input
                    id="settings-font-scale"
                    type="range"
                    min={75}
                    max={150}
                    step={5}
                    value={Math.round(settings.appearance.fontScale * 100)}
                    onChange={(event) =>
                      patch((s) => ({
                        ...s,
                        appearance: {
                          ...s.appearance,
                          fontScale: Number(event.target.value) / 100,
                        },
                      }))
                    }
                    className="w-full cursor-pointer accent-[var(--accent)]"
                  />
                </div>

                <Select
                  label={t("settings.appearance.reducedMotion")}
                  value={settings.appearance.reducedMotion}
                  onValueChange={(value) =>
                    patch((s) => ({
                      ...s,
                      appearance: {
                        ...s.appearance,
                        reducedMotion: value as ReducedMotionSetting,
                      },
                    }))
                  }
                  options={[
                    { value: "system", label: t("settings.appearance.reducedMotionSystem") },
                    { value: "reduce", label: t("settings.appearance.reducedMotionReduce") },
                    { value: "allow", label: t("settings.appearance.reducedMotionAllow") },
                  ]}
                />

                <Select
                  label={t("settings.appearance.toolbarLabels")}
                  value={settings.appearance.toolbarLabels}
                  onValueChange={(value) =>
                    patch((s) => ({
                      ...s,
                      appearance: {
                        ...s.appearance,
                        toolbarLabels: value as ToolbarLabelsSetting,
                      },
                    }))
                  }
                  options={[
                    { value: "auto", label: t("settings.appearance.toolbarLabelsAuto") },
                    { value: "always", label: t("settings.appearance.toolbarLabelsAlways") },
                    { value: "never", label: t("settings.appearance.toolbarLabelsNever") },
                  ]}
                />
              </div>
            ) : null}

            {active === "general" ? (
              <div className="flex max-w-[560px] flex-col gap-4">
                <Select
                  label={t("settings.general.defaultLocation")}
                  value={settings.general.defaultLocation}
                  onValueChange={(value) =>
                    patch((s) => ({ ...s, general: { ...s.general, defaultLocation: value } }))
                  }
                  options={[
                    { value: "home", label: t("settings.general.locHome") },
                    { value: "desktop", label: t("settings.general.locDesktop") },
                    { value: "documents", label: t("settings.general.locDocuments") },
                    { value: "downloads", label: t("settings.general.locDownloads") },
                  ]}
                />
                <div data-testid="settings-new-tab-location">
                  <Select
                    label={t("settings.general.newTabLocation")}
                    value={settings.general.newTabLocation}
                    onValueChange={(value) =>
                      patch((s) => ({
                        ...s,
                        general: { ...s.general, newTabLocation: value },
                      }))
                    }
                    options={[
                      { value: "home", label: t("settings.general.locHome") },
                      { value: "desktop", label: t("settings.general.locDesktop") },
                      { value: "documents", label: t("settings.general.locDocuments") },
                      { value: "downloads", label: t("settings.general.locDownloads") },
                    ]}
                  />
                </div>
                <div data-testid="settings-new-window-location">
                  <Select
                    label={t("settings.general.newWindowLocation")}
                    value={settings.general.newWindowLocation}
                    onValueChange={(value) =>
                      patch((s) => ({
                        ...s,
                        general: { ...s.general, newWindowLocation: value },
                      }))
                    }
                    options={[
                      { value: "home", label: t("settings.general.locHome") },
                      { value: "desktop", label: t("settings.general.locDesktop") },
                      { value: "documents", label: t("settings.general.locDocuments") },
                      { value: "downloads", label: t("settings.general.locDownloads") },
                    ]}
                  />
                </div>
                <Switch
                  label={t("settings.general.openFoldersInTabs")}
                  description={t("settings.general.openFoldersInTabsHint")}
                  checked={settings.general.openFoldersInTabs}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      general: { ...s.general, openFoldersInTabs: checked },
                    }))
                  }
                />
                <Switch
                  label={t("settings.general.restoreSession")}
                  checked={settings.general.restoreSession}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, general: { ...s.general, restoreSession: checked } }))
                  }
                />
                <Switch
                  label={t("settings.general.singleInstance")}
                  checked={settings.general.singleInstance}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, general: { ...s.general, singleInstance: checked } }))
                  }
                />
                <Select
                  label={t("settings.general.keyboardPreset")}
                  value={settings.general.keyboardPreset}
                  onValueChange={(value) =>
                    patch((s) => ({
                      ...s,
                      general: { ...s.general, keyboardPreset: value as KeyboardPreset },
                    }))
                  }
                  options={[
                    { value: "windows", label: t("settings.general.presetWindows") },
                    { value: "macos-style", label: t("settings.general.presetMac") },
                  ]}
                />
                <Switch
                  label={t("settings.general.singleClickOpen")}
                  checked={settings.general.singleClickOpen}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, general: { ...s.general, singleClickOpen: checked } }))
                  }
                />
                <Switch
                  label={t("settings.general.springLoaded")}
                  checked={settings.general.springLoadedFolders}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      general: { ...s.general, springLoadedFolders: checked },
                    }))
                  }
                />
                <Input
                  label={t("settings.general.springDelay")}
                  type="number"
                  min={200}
                  max={2000}
                  step={50}
                  disabled={!settings.general.springLoadedFolders}
                  value={settings.general.springLoadDelayMs}
                  onChange={(event) => {
                    const value = numOrNull(event.target.value);
                    if (value === null) return;
                    patch((s) => ({
                      ...s,
                      general: { ...s.general, springLoadDelayMs: value },
                    }));
                  }}
                />
                <Switch
                  label={t("settings.general.confirmTrash")}
                  checked={settings.general.confirmTrash}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, general: { ...s.general, confirmTrash: checked } }))
                  }
                />
                <Switch
                  label={t("settings.general.confirmEmptyTrash")}
                  checked={settings.general.confirmEmptyTrash}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      general: { ...s.general, confirmEmptyTrash: checked },
                    }))
                  }
                />
                <Switch
                  label={t("settings.general.confirmPermanentDelete")}
                  checked={settings.general.confirmPermanentDelete}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      general: { ...s.general, confirmPermanentDelete: checked },
                    }))
                  }
                />
                <Input
                  label={t("settings.general.trashAutoPurge")}
                  type="number"
                  min={0}
                  max={3650}
                  value={settings.general.trashAutoPurgeDays}
                  onChange={(event) => {
                    const value = numOrNull(event.target.value);
                    if (value === null) return;
                    patch((s) => ({
                      ...s,
                      general: { ...s.general, trashAutoPurgeDays: value },
                    }));
                  }}
                />
                <div className="mt-2 flex flex-col gap-4 border-t border-[var(--border-subtle)] pt-4">
                  <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("settings.general.operationsHeading")}
                  </h4>
                  <Switch
                    label={t("settings.general.preserveTimestamps")}
                    checked={settings.operations.preserveTimestamps}
                    onCheckedChange={(checked) =>
                      patch((s) => ({
                        ...s,
                        operations: { ...s.operations, preserveTimestamps: checked },
                      }))
                    }
                  />
                  <Switch
                    label={t("settings.general.verifyCopy")}
                    checked={settings.operations.verifyCopy}
                    onCheckedChange={(checked) =>
                      patch((s) => ({
                        ...s,
                        operations: { ...s.operations, verifyCopy: checked },
                      }))
                    }
                  />
                </div>
                <div className="mt-4 flex flex-col gap-4 border-t border-[var(--border-subtle)] pt-4">
                  <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("settings.general.tagsHeading")}
                  </h4>
                  <Switch
                    label={t("settings.general.portableTagSync")}
                    description={t("settings.general.portableTagSyncHint")}
                    checked={settings.tags?.portableSync ?? false}
                    onCheckedChange={(checked) =>
                      patch((s) => ({
                        ...s,
                        tags: { ...s.tags, portableSync: checked },
                      }))
                    }
                  />
                </div>
              </div>
            ) : null}

            {active === "views" ? (
              <div className="flex max-w-[560px] flex-col gap-4">
                <Select
                  label={t("settings.views.defaultView")}
                  value={settings.views.defaultView}
                  onValueChange={(value) =>
                    patch((s) => ({ ...s, views: { ...s.views, defaultView: value as ViewMode } }))
                  }
                  options={[
                    { value: "icons", label: t("settings.views.viewIcons") },
                    { value: "tiles", label: t("settings.views.viewTiles") },
                    { value: "content", label: t("settings.views.viewContent") },
                    { value: "list", label: t("settings.views.viewList") },
                    { value: "details", label: t("settings.views.viewDetails") },
                    { value: "columns", label: t("settings.views.viewColumns") },
                    { value: "rows", label: t("settings.views.viewRows") },
                    { value: "gallery", label: t("settings.views.viewGallery") },
                  ]}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Select
                    label={t("settings.views.defaultIconSize")}
                    value={settings.views.defaultIconSize}
                    onValueChange={(value) =>
                      patch((s) => ({
                        ...s,
                        views: {
                          ...s.views,
                          defaultIconSize: value as ViewSettings["defaultIconSize"],
                        },
                      }))
                    }
                    options={ICON_SIZE_ORDER.map((key) => ({
                      value: key,
                      label: t(ICON_SIZES[key].labelKey),
                    }))}
                  />
                  <Select
                    label={t("settings.views.defaultTextSize")}
                    value={settings.views.defaultTextSize}
                    onValueChange={(value) =>
                      patch((s) => ({
                        ...s,
                        views: {
                          ...s.views,
                          defaultTextSize: value as ViewSettings["defaultTextSize"],
                        },
                      }))
                    }
                    options={TEXT_SIZE_ORDER.map((key) => ({
                      value: key,
                      label: t(TEXT_SIZES[key].labelKey),
                    }))}
                  />
                  <Select
                    label={t("settings.views.defaultGridSpacing")}
                    value={settings.views.defaultGridSpacing}
                    onValueChange={(value) =>
                      patch((s) => ({
                        ...s,
                        views: {
                          ...s.views,
                          defaultGridSpacing: value as ViewSettings["defaultGridSpacing"],
                        },
                      }))
                    }
                    options={GRID_SPACING_ORDER.map((key) => ({
                      value: key,
                      label: t(GRID_SPACING[key].labelKey),
                    }))}
                  />
                </div>
                <Switch
                  label={t("settings.views.navigationTree")}
                  description={t("settings.views.navigationTreeHint")}
                  checked={settings.sidebar.navigationTree}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      sidebar: { ...s.sidebar, navigationTree: checked },
                    }))
                  }
                />
                <Switch
                  label={t("settings.views.showPathBar")}
                  checked={settings.sidebar.pathBarEnabled}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      sidebar: { ...s.sidebar, pathBarEnabled: checked },
                    }))
                  }
                />
                <Switch
                  label={t("settings.views.keepFoldersOnTop")}
                  checked={settings.views.keepFoldersOnTop}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, views: { ...s.views, keepFoldersOnTop: checked } }))
                  }
                />
                <Switch
                  label={t("settings.views.showHidden")}
                  checked={settings.views.showHidden}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      views: {
                        ...s.views,
                        showHidden: checked,
                        showProtectedOsFiles: checked ? s.views.showProtectedOsFiles : false,
                      },
                    }))
                  }
                />
                <Switch
                  label={t("settings.views.showProtectedOs")}
                  description={t("settings.views.showProtectedOsHint")}
                  checked={settings.views.showProtectedOsFiles}
                  disabled={!settings.views.showHidden}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      views: { ...s.views, showProtectedOsFiles: checked },
                    }))
                  }
                />
                {settings.views.showHidden && !settings.views.showProtectedOsFiles ? (
                  <Banner tone="warning" title={t("settings.views.protectedOsWarningTitle")}>
                    {t("settings.views.protectedOsWarning")}
                  </Banner>
                ) : null}
                <Switch
                  label={t("settings.views.showExtensions")}
                  checked={settings.views.showExtensions}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, views: { ...s.views, showExtensions: checked } }))
                  }
                />
                <Switch
                  label={t("settings.views.warnExtensionChange")}
                  checked={settings.views.warnExtensionChange}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, views: { ...s.views, warnExtensionChange: checked } }))
                  }
                />
                <Switch
                  label={t("settings.views.showCheckboxes")}
                  checked={settings.views.showCheckboxes}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, views: { ...s.views, showCheckboxes: checked } }))
                  }
                />
                <Switch
                  label={t("settings.views.relativeDates")}
                  checked={settings.views.relativeDates}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, views: { ...s.views, relativeDates: checked } }))
                  }
                />
                <Switch
                  label={t("settings.views.showItemInfo")}
                  checked={settings.views.showItemInfo}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, views: { ...s.views, showItemInfo: checked } }))
                  }
                />
                <Switch
                  label={t("settings.views.showIconPreviews")}
                  checked={settings.views.showIconPreviews}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, views: { ...s.views, showIconPreviews: checked } }))
                  }
                />
                <Switch
                  label={t("settings.views.alwaysShowIcons")}
                  checked={settings.views.alwaysShowIcons}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, views: { ...s.views, alwaysShowIcons: checked } }))
                  }
                />
                <Switch
                  label={t("settings.views.showThumbnailOverlay")}
                  checked={settings.views.showThumbnailOverlay}
                  disabled={settings.views.alwaysShowIcons}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      views: { ...s.views, showThumbnailOverlay: checked },
                    }))
                  }
                />
                <Switch
                  label={t("settings.views.calculateFolderSizes")}
                  checked={settings.views.calculateFolderSizes}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      views: { ...s.views, calculateFolderSizes: checked },
                    }))
                  }
                />
                <Switch
                  label={t("settings.views.showSyncNotifications")}
                  checked={settings.views.showSyncNotifications}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      views: { ...s.views, showSyncNotifications: checked },
                    }))
                  }
                />
              </div>
            ) : null}

            {active === "preview" ? (
              <div className="flex max-w-[560px] flex-col gap-4">
                <Switch
                  label={t("settings.preview.quickLookEnabled")}
                  checked={settings.preview.quickLookEnabled}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, preview: { ...s.preview, quickLookEnabled: checked } }))
                  }
                />
                <Switch
                  label={t("settings.preview.autoplayVideos")}
                  checked={settings.preview.autoplayVideos}
                  onCheckedChange={(checked) =>
                    patch((s) => ({ ...s, preview: { ...s.preview, autoplayVideos: checked } }))
                  }
                />
                <Input
                  label={t("settings.preview.slideshowInterval")}
                  type="number"
                  min={500}
                  max={60000}
                  step={250}
                  value={settings.preview.slideshowIntervalMs}
                  onChange={(event) => {
                    const value = numOrNull(event.target.value);
                    if (value === null) return;
                    patch((s) => ({
                      ...s,
                      preview: { ...s.preview, slideshowIntervalMs: value },
                    }));
                  }}
                />
                <Input
                  label={t("settings.preview.thumbnailCacheLimit")}
                  type="number"
                  min={32}
                  max={10240}
                  step={64}
                  value={settings.preview.thumbnailCacheLimitMb}
                  onChange={(event) => {
                    const value = numOrNull(event.target.value);
                    if (value === null) return;
                    patch((s) => ({
                      ...s,
                      preview: { ...s.preview, thumbnailCacheLimitMb: value },
                    }));
                  }}
                />
                <Switch
                  label={t("settings.preview.officeBuiltin")}
                  checked={settings.preview.officeBuiltinExtraction}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      preview: { ...s.preview, officeBuiltinExtraction: checked },
                    }))
                  }
                />
                <Switch
                  label={t("settings.preview.officeAdapter")}
                  checked={settings.preview.officeLibreofficeAdapter}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      preview: { ...s.preview, officeLibreofficeAdapter: checked },
                    }))
                  }
                />
                <Input
                  label={t("settings.preview.libreofficePath")}
                  placeholder={t("settings.preview.libreofficePlaceholder")}
                  disabled={!settings.preview.officeLibreofficeAdapter}
                  value={settings.preview.libreofficePath}
                  onChange={(event) =>
                    patch((s) => ({
                      ...s,
                      preview: { ...s.preview, libreofficePath: event.target.value },
                    }))
                  }
                />
                <div className="mt-2 flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4">
                  <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("settings.preview.cacheHeading")}
                  </h4>
                  <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {t("settings.preview.cacheNote")}
                  </p>
                  {cacheStatus ? (
                    <dl
                      data-testid="preview-cache-status"
                      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[length:var(--text-xs)]"
                    >
                      <dt className="text-[var(--text-tertiary)]">
                        {t("settings.preview.cacheTotal")}
                      </dt>
                      <dd data-testid="preview-cache-total" className="text-[var(--text-primary)]">
                        {formatBytes(cacheStatus.totalBytes)} /{" "}
                        {formatBytes(cacheStatus.limitBytes)}
                      </dd>
                      <dt className="text-[var(--text-tertiary)]">
                        {t("settings.preview.cacheThumbnails")}
                      </dt>
                      <dd className="text-[var(--text-secondary)]">
                        {formatBytes(cacheStatus.thumbnailBytes)} ({cacheStatus.thumbnailFiles})
                      </dd>
                      <dt className="text-[var(--text-tertiary)]">
                        {t("settings.preview.cachePreviews")}
                      </dt>
                      <dd className="text-[var(--text-secondary)]">
                        {formatBytes(cacheStatus.previewBytes)} ({cacheStatus.previewEntries})
                      </dd>
                      <dt className="text-[var(--text-tertiary)]">
                        {t("settings.preview.cacheMemory")}
                      </dt>
                      <dd className="text-[var(--text-secondary)]">
                        {formatBytes(cacheStatus.memoryBytes)} /{" "}
                        {formatBytes(cacheStatus.memoryCapBytes)}
                      </dd>
                    </dl>
                  ) : (
                    <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                      {t("common.loading")}
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="preview-cache-clear"
                      disabled={cacheBusy}
                      onClick={() => void clearCache()}
                    >
                      {cacheBusy ? t("common.loading") : t("settings.preview.clearCache")}
                    </Button>
                    {cacheCleared ? (
                      <span
                        data-testid="preview-cache-cleared"
                        className="text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                      >
                        {t("settings.preview.cacheCleared", {
                          size: formatBytes(cacheCleared.removedBytes),
                          count: cacheCleared.removedFiles,
                        })}
                      </span>
                    ) : null}
                  </div>
                  {cacheError ? (
                    <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
                      {cacheError}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            {active === "search" ? (
              <div
                className="flex max-w-[680px] flex-col gap-4"
                data-testid="settings-search-panel"
              >
                {indexStatus?.corruptionRecovered ? (
                  <Banner tone="warning" title={t("settings.search.heading")}>
                    {t("settings.search.corruptionRecovered")}
                  </Banner>
                ) : null}
                {indexStatus && !indexStatus.ftsAvailable ? (
                  <Banner tone="warning" title={t("settings.search.heading")}>
                    {t("settings.search.ftsUnavailable")}
                  </Banner>
                ) : null}
                {indexProgress && !indexProgress.done ? (
                  <div
                    role="status"
                    data-testid="settings-index-progress"
                    className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                  >
                    <Spinner size={12} />
                    {t("settings.search.progress", {
                      location: indexProgress.location || "…",
                      scanned: formatNumber(indexProgress.scanned),
                      indexed: formatNumber(indexProgress.indexed),
                    })}
                  </div>
                ) : null}

                <Select
                  label={t("settings.search.defaultScope")}
                  value={settings.search.defaultScope}
                  onValueChange={(value) =>
                    patch((s) => ({ ...s, search: { ...s.search, defaultScope: value } }))
                  }
                  options={[
                    { value: "current", label: t("settings.search.scopeCurrent") },
                    {
                      value: "current-and-subfolders",
                      label: t("settings.search.scopeSubfolders"),
                    },
                    { value: "all-indexed", label: t("settings.search.scopeAllIndexed") },
                  ]}
                />

                <section className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                      {t("settings.search.heading")}
                    </h3>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="settings-index-pause"
                        onClick={() => void setIndexPaused(!(indexStatus?.paused ?? false))}
                      >
                        {indexStatus?.paused
                          ? t("settings.search.resume")
                          : t("settings.search.pause")}
                      </Button>
                    </div>
                  </div>
                  <Switch
                    label={t("settings.search.indexLocationsEnabled")}
                    description={t("settings.search.indexingEnabledHelp")}
                    checked={settings.search.indexLocationsEnabled}
                    onCheckedChange={(checked) =>
                      void mutate((s) => ({
                        ...s,
                        search: { ...s.search, indexLocationsEnabled: checked },
                      })).then(() => void loadIndexStatus())
                    }
                  />
                  <Switch
                    label={t("settings.search.battery")}
                    description={t("settings.search.batteryHelp")}
                    checked={settings.search.batteryAware}
                    onCheckedChange={(checked) =>
                      patch((s) => ({
                        ...s,
                        search: { ...s.search, batteryAware: checked },
                      }))
                    }
                  />
                  {indexStatus?.paused ? (
                    <p className="text-[length:var(--text-xs)] text-[var(--warning)]">
                      {t("settings.search.paused")}
                    </p>
                  ) : null}
                  <div
                    className="grid grid-cols-2 gap-2 text-[length:var(--text-xs)] sm:grid-cols-4"
                    data-testid="settings-index-stats"
                  >
                    <div className="rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2 py-1.5">
                      <p className="text-[var(--text-tertiary)]">{t("settings.search.files")}</p>
                      <p className="font-semibold text-[var(--text-primary)]">
                        {formatNumber(indexStatus?.fileCount ?? 0)}
                      </p>
                    </div>
                    <div className="rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2 py-1.5">
                      <p className="text-[var(--text-tertiary)]">
                        {t("settings.search.contentFiles")}
                      </p>
                      <p className="font-semibold text-[var(--text-primary)]">
                        {formatNumber(indexStatus?.contentCount ?? 0)}
                      </p>
                    </div>
                    <div className="rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2 py-1.5">
                      <p className="text-[var(--text-tertiary)]">{t("settings.search.dbSize")}</p>
                      <p className="font-semibold text-[var(--text-primary)]">
                        {formatBytes(indexStatus?.dbBytes ?? 0)}
                      </p>
                    </div>
                    <div className="rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2 py-1.5">
                      <p className="text-[var(--text-tertiary)]">
                        {t("settings.search.lastIndexed")}
                      </p>
                      <p className="font-semibold text-[var(--text-primary)]">
                        {indexStatus?.lastIndexedMs
                          ? formatRelativeTime(indexStatus.lastIndexedMs)
                          : t("settings.search.never")}
                      </p>
                    </div>
                  </div>
                  <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    {t("settings.search.contentEstimate", {
                      content: formatNumber(indexStatus?.contentCount ?? 0),
                      files: formatNumber(indexStatus?.fileCount ?? 0),
                    })}
                  </p>
                </section>

                <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
                  <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("settings.search.locations")}
                  </h3>
                  <div className="flex flex-col gap-1.5" data-testid="settings-index-locations">
                    {(indexStatus?.locations ?? []).length === 0 ? (
                      <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {t("search.empty.noIndexHint")}
                      </p>
                    ) : (
                      (indexStatus?.locations ?? []).map((location) => (
                        <div
                          key={location.path}
                          data-testid="settings-index-location-row"
                          className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[length:var(--text-xs)]"
                        >
                          <input
                            type="checkbox"
                            checked={location.enabled}
                            aria-label={location.path}
                            onChange={(event) =>
                              void setIndexLocationEnabled(location.path, event.target.checked)
                            }
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate-1 font-medium text-[var(--text-primary)]">
                              {location.label}
                            </span>
                            <span className="block truncate-1 text-[var(--text-tertiary)]">
                              {location.path}
                            </span>
                          </span>
                          <span
                            data-testid={`index-location-status-${location.status}`}
                            className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[var(--text-secondary)]"
                          >
                            {t(
                              INDEX_LOCATION_STATUS_KEYS[location.status] ??
                                "settings.search.locationStatus.never",
                            )}
                          </span>
                          <span className="text-[var(--text-tertiary)]">
                            {formatNumber(location.fileCount)}
                          </span>
                          <Button
                            size="sm"
                            variant="subtle"
                            data-testid="settings-index-location-remove"
                            onClick={() => void removeIndexLocation(location.path)}
                          >
                            {t("settings.search.remove")}
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      data-testid="settings-index-add-path"
                      value={locationPath}
                      onChange={(event) => setLocationPath(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          if (locationPath.trim()) {
                            void addIndexLocation(locationPath.trim()).then((ok) => {
                              if (ok) setLocationPath("");
                            });
                          }
                        }
                      }}
                      placeholder={t("settings.search.addLocationPlaceholder")}
                      aria-label={t("settings.search.addLocation")}
                      className="h-[var(--control-height-sm)] min-w-[200px] flex-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus:outline-none"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="settings-index-add-button"
                      disabled={!locationPath.trim()}
                      onClick={() =>
                        void addIndexLocation(locationPath.trim()).then((ok) => {
                          if (ok) setLocationPath("");
                        })
                      }
                    >
                      {t("settings.search.add")}
                    </Button>
                  </div>
                </section>

                <Switch
                  label={t("settings.search.contentIndexing")}
                  description={t("settings.search.contentPrivacy")}
                  checked={settings.search.contentIndexing}
                  onCheckedChange={(checked) =>
                    void mutate((s) => ({
                      ...s,
                      search: { ...s.search, contentIndexing: checked },
                    })).then(() => {
                      void loadIndexStatus();
                    })
                  }
                />

                <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
                  <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("settings.search.exclusions")}
                  </h3>
                  <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {t("settings.search.exclusionsHelp")}
                  </p>
                  <div className="flex flex-wrap gap-1.5" data-testid="settings-exclusion-list">
                    {settings.search.exclusionPatterns.map((pattern) => (
                      <span
                        key={pattern}
                        data-testid="settings-exclusion-chip"
                        className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                      >
                        {pattern}
                        <button
                          type="button"
                          aria-label={t("settings.search.exclusionRemove", { pattern })}
                          onClick={() =>
                            patch((s) => ({
                              ...s,
                              search: {
                                ...s.search,
                                exclusionPatterns: s.search.exclusionPatterns.filter(
                                  (item) => item !== pattern,
                                ),
                              },
                            }))
                          }
                          className="cursor-pointer text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      data-testid="settings-exclusion-input"
                      value={exclusionInput}
                      onChange={(event) => setExclusionInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          const value = exclusionInput.trim();
                          if (!value) return;
                          patch((s) => ({
                            ...s,
                            search: {
                              ...s.search,
                              exclusionPatterns: s.search.exclusionPatterns.includes(value)
                                ? s.search.exclusionPatterns
                                : [...s.search.exclusionPatterns, value],
                            },
                          }));
                          setExclusionInput("");
                        }
                      }}
                      placeholder={t("settings.search.exclusionPlaceholder")}
                      className="h-[var(--control-height-sm)] min-w-[180px] flex-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus:outline-none"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="settings-exclusion-add"
                      disabled={!exclusionInput.trim()}
                      onClick={() => {
                        const value = exclusionInput.trim();
                        if (!value) return;
                        patch((s) => ({
                          ...s,
                          search: {
                            ...s.search,
                            exclusionPatterns: s.search.exclusionPatterns.includes(value)
                              ? s.search.exclusionPatterns
                              : [...s.search.exclusionPatterns, value],
                          },
                        }));
                        setExclusionInput("");
                      }}
                    >
                      {t("settings.search.exclusionAdd")}
                    </Button>
                  </div>
                </section>

                <section className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
                  {confirmRebuild ? (
                    <div className="flex flex-1 flex-wrap items-center gap-2">
                      <span className="flex-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                        {t("settings.search.rebuildConfirm")}
                      </span>
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid="settings-index-rebuild-confirm"
                        onClick={() => {
                          setConfirmRebuild(false);
                          void rebuildIndex().then(() => loadIndexStatus());
                        }}
                      >
                        {t("settings.search.rebuild")}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setConfirmRebuild(false)}
                      >
                        {t("common.cancel")}
                      </Button>
                    </div>
                  ) : confirmClearIndex ? (
                    <div className="flex flex-1 flex-wrap items-center gap-2">
                      <span className="flex-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                        {t("settings.search.clearConfirm")}
                      </span>
                      <Button
                        size="sm"
                        variant="danger"
                        data-testid="settings-index-clear-confirm"
                        onClick={() => {
                          setConfirmClearIndex(false);
                          void clearIndex().then(() => loadIndexStatus());
                        }}
                      >
                        {t("settings.search.clear")}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setConfirmClearIndex(false)}
                      >
                        {t("common.cancel")}
                      </Button>
                    </div>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="settings-index-rebuild"
                        onClick={() => setConfirmRebuild(true)}
                      >
                        {t("settings.search.rebuild")}
                      </Button>
                      <Button
                        size="sm"
                        variant="subtle"
                        data-testid="settings-index-clear"
                        onClick={() => setConfirmClearIndex(true)}
                      >
                        {t("settings.search.clear")}
                      </Button>
                    </>
                  )}
                </section>

                <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
                  <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("settings.search.recentsTitle")}
                  </h3>
                  <Switch
                    label={t("settings.search.trackRecents")}
                    checked={settings.recents.trackRecentFiles}
                    onCheckedChange={(checked) =>
                      patch((s) => ({
                        ...s,
                        recents: { ...s.recents, trackRecentFiles: checked },
                      }))
                    }
                  />
                  <div>
                    <Button
                      size="sm"
                      variant="subtle"
                      data-testid="settings-clear-recents"
                      onClick={() => void useBrowserStore.getState().clearRecents()}
                    >
                      {t("settings.search.clearRecents")}
                    </Button>
                  </div>
                  <Switch
                    label={t("settings.search.keepRecentSearches")}
                    checked={settings.search.keepRecentSearches}
                    onCheckedChange={(checked) =>
                      patch((s) => ({
                        ...s,
                        search: { ...s.search, keepRecentSearches: checked },
                      }))
                    }
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="subtle"
                      data-testid="settings-clear-recent-searches"
                      onClick={() => {
                        void clearRecentSearches().then(() =>
                          push({
                            title: t("settings.search.clearRecentSearchesDone"),
                            tone: "info",
                            durationMs: 2500,
                          }),
                        );
                      }}
                    >
                      {t("settings.search.clearRecentSearches")}
                    </Button>
                    <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                      {recentSearches.length}
                    </span>
                  </div>
                </section>

                <Banner tone="info" title={t("settings.search.privacyTitle")}>
                  {t("settings.search.privacyNote")}
                </Banner>
              </div>
            ) : null}

            {active === "advanced" ? (
              <div className="flex max-w-[560px] flex-col gap-4">
                <Select
                  label={t("settings.advanced.logLevel")}
                  value={settings.advanced.logLevel}
                  onValueChange={(value) =>
                    patch((s) => ({
                      ...s,
                      advanced: { ...s.advanced, logLevel: value as LogLevel },
                    }))
                  }
                  options={[
                    { value: "error", label: t("settings.advanced.logError") },
                    { value: "info", label: t("settings.advanced.logInfo") },
                    { value: "debug", label: t("settings.advanced.logDebug") },
                  ]}
                />
                <Switch
                  label={t("settings.advanced.redactPaths")}
                  checked={settings.advanced.redactPaths}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      advanced: { ...s.advanced, redactPaths: checked },
                    }))
                  }
                />
                <Switch
                  label={t("settings.advanced.debugOverlay")}
                  checked={settings.advanced.debugOverlay}
                  onCheckedChange={(checked) =>
                    patch((s) => ({
                      ...s,
                      advanced: { ...s.advanced, debugOverlay: checked },
                    }))
                  }
                />
                <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
                  <p className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                    {t("settings.advanced.settingsTransfer")}
                  </p>
                  <p className="mt-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {t("settings.advanced.settingsTransferHelp")}
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      data-testid="settings-export"
                      disabled={settingsBusy}
                      onClick={() => void handleExportSettings()}
                    >
                      {t("settings.advanced.exportSettings")}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      data-testid="settings-import"
                      disabled={settingsBusy}
                      onClick={() => void handleImportSettings()}
                    >
                      {t("settings.advanced.importSettings")}
                    </Button>
                    {settingsNotice ? (
                      <span
                        data-testid="settings-transfer-notice"
                        className="text-selectable truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
                      >
                        {settingsNotice}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
                  <p className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                    {t("settings.advanced.diagnostics")}
                  </p>
                  <p className="mt-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {t("settings.advanced.diagnosticsHelp")}
                  </p>
                  <div className="mt-2.5 flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleExportDiagnostics()}
                      disabled={exporting}
                    >
                      {exporting ? <Spinner size={13} /> : <DatabaseIcon size={14} />}
                      {t("settings.advanced.exportDiagnostics")}
                    </Button>
                    {lastExportPath ? (
                      <span className="text-selectable truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {lastExportPath}
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            {active === "sidebar" ? <SettingsSidebarPanel /> : null}

            {active === "tags" ? <SettingsTagsPanel /> : null}

            {active === "actions" ? <SettingsActionsPanel /> : null}

            {active === "nearby" ? <SettingsNearbyPanel /> : null}

            {active === "toolbar" ? <ToolbarCustomizer /> : null}
            {active === "extras" ? <SettingsExtrasPanel /> : null}
            {active === "keybindings" ? <SettingsKeybindingsPanel /> : null}
            {active === "plugins" ? <SettingsPluginsPanel /> : null}
            {active === "providers" ? <SettingsProvidersPanel /> : null}

            {active === "integrations" ? <IntegrationsPanel /> : null}

            {active === "cloud" ? <CloudNetworkPanel /> : null}

            {active === "about" ? <AboutPanel /> : null}
          </div>
        </div>

        <DialogFooter>
          {confirmResetAll ? (
            <div className="flex flex-1 items-center gap-2">
              <AlertTriangleIcon size={15} className="shrink-0 text-[var(--warning)]" />
              <span className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                {t("settings.resetAllBody")}
              </span>
              <Button
                variant="danger"
                size="sm"
                className="ml-auto"
                onClick={() => {
                  setConfirmResetAll(false);
                  void resetSection();
                }}
              >
                {t("settings.resetAllConfirmAction")}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setConfirmResetAll(false)}>
                {t("common.cancel")}
              </Button>
            </div>
          ) : (
            <>
              <Button
                variant="subtle"
                size="sm"
                disabled={!RESET_SECTION_MAP[active] || saving}
                onClick={() => {
                  const section = RESET_SECTION_MAP[active];
                  if (section) void resetSection(section);
                }}
              >
                {t("settings.footer.resetSection")}
              </Button>
              <Button variant="subtle" size="sm" onClick={() => setConfirmResetAll(true)}>
                {t("settings.footer.resetAll")}
              </Button>
              <span className="flex-1" />
              <span
                className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
                aria-live="polite"
              >
                {saving ? t("status.saving") : t("status.saved")}
              </span>
              <DialogClose asChild>
                <Button variant="primary" size="sm">
                  {t("settings.footer.close")}
                </Button>
              </DialogClose>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
