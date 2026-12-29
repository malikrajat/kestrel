// Phase 3 Show View Options dialog (item 3.15) + defaults/apply-all/reset.

import { Button, Dialog, DialogClose, DialogContent, Select, Switch } from "@/components/ui";
import { t } from "@/i18n";
import type {
  GridSpacingKey,
  GroupKey,
  IconSizeKey,
  LabelPosition,
  TextSizeKey,
  ViewMode,
} from "@/lib/ipc/types";
import {
  GRID_SPACING,
  GRID_SPACING_ORDER,
  GROUP_KEYS,
  ICON_SIZE_ORDER,
  ICON_SIZES,
  SORT_KEYS,
  type SortKey,
  TEXT_SIZE_ORDER,
  TEXT_SIZES,
  VIEW_DEFINITIONS,
  viewDefinition,
  viewPresetFields,
} from "@/lib/views";
import { useBrowserStore } from "@/stores/browser";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";

export function ViewOptionsDialog() {
  const open = useUiStore((state) => state.viewOptionsOpen);
  const close = useUiStore((state) => state.closeViewOptions);
  const tabs = useBrowserStore((state) => state.tabs);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const updateViewPrefs = useBrowserStore((state) => state.updateViewPrefs);
  const setStacks = useBrowserStore((state) => state.setStacks);
  const zoomView = useBrowserStore((state) => state.zoomView);
  const applyViewDefaults = useBrowserStore((state) => state.applyViewDefaults);
  const applyViewToAllFolders = useBrowserStore((state) => state.applyViewToAllFolders);
  const resetFolderView = useBrowserStore((state) => state.resetFolderView);
  const resetAllFolderViews = useBrowserStore((state) => state.resetAllFolderViews);
  const settings = useSettingsStore((state) => state.settings);
  const mutateSettings = useSettingsStore((state) => state.mutate);

  if (!activeTab || !settings) return null;
  const viewDef = viewDefinition(activeTab.viewMode);
  const update = (patch: Parameters<typeof updateViewPrefs>[1]) =>
    updateViewPrefs(activeTab.id, patch);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("browser.viewOptions.title")}
        description={t("browser.viewOptions.subtitle")}
        size="lg"
        className="h-[min(720px,90vh)]"
        data-testid="view-options-dialog"
      >
        <div className="scroll-area min-h-0 flex-1 overflow-auto px-5 py-4">
          <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
            <section className="flex flex-col gap-3">
              <h3 className="text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                {t("browser.viewOptions.thisFolder")}
              </h3>
              <Select
                label={t("browser.viewOptions.viewMode")}
                value={activeTab.viewMode}
                onValueChange={(value) => update({ viewMode: value as ViewMode })}
                options={VIEW_DEFINITIONS.map((view) => ({
                  value: view.id,
                  label: t(view.labelKey),
                }))}
              />
              <Select
                label={t("browser.viewOptions.iconSize")}
                value={activeTab.iconSize}
                onValueChange={(value) => update({ iconSize: value as IconSizeKey })}
                options={ICON_SIZE_ORDER.map((key) => ({
                  value: key,
                  label: t(ICON_SIZES[key].labelKey),
                }))}
              />
              <Select
                label={t("browser.viewOptions.textSize")}
                value={activeTab.textSize}
                onValueChange={(value) => update({ textSize: value as TextSizeKey })}
                options={TEXT_SIZE_ORDER.map((key) => ({
                  value: key,
                  label: t(TEXT_SIZES[key].labelKey),
                }))}
              />
              <Select
                label={t("browser.viewOptions.gridSpacing")}
                value={activeTab.gridSpacing}
                onValueChange={(value) => update({ gridSpacing: value as GridSpacingKey })}
                options={GRID_SPACING_ORDER.map((key) => ({
                  value: key,
                  label: t(GRID_SPACING[key].labelKey),
                }))}
              />
              <Select
                label={t("browser.viewOptions.labelPosition")}
                value={activeTab.labelPosition}
                onValueChange={(value) => update({ labelPosition: value as LabelPosition })}
                options={[
                  { value: "bottom", label: t("browser.labelPosition.bottom") },
                  { value: "right", label: t("browser.labelPosition.right") },
                ]}
              />
              {activeTab.viewMode === "columns" ? (
                <label className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  <span>
                    {t("browser.viewOptions.columnWidth")} ({activeTab.columnWidth}px)
                  </span>
                  <input
                    type="range"
                    data-testid="view-options-column-width"
                    min={140}
                    max={400}
                    step={10}
                    value={activeTab.columnWidth}
                    onChange={(event) => update({ columnWidth: Number(event.target.value) })}
                    className="h-1.5 cursor-pointer accent-[var(--accent)]"
                  />
                </label>
              ) : null}
              <Select
                label={t("browser.viewOptions.sortBy")}
                value={activeTab.sortKey}
                onValueChange={(value) => update({ sortKey: value as SortKey })}
                options={SORT_KEYS.map((item) => ({
                  value: item.key,
                  label: t(item.labelKey),
                }))}
              />
              <Switch
                label={t("browser.viewOptions.relativeDates")}
                checked={activeTab.relativeDates}
                onCheckedChange={(checked) => update({ relativeDates: checked })}
              />
            </section>

            <section className="flex flex-col gap-3">
              <h3 className="text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                {t("browser.viewOptions.defaults")}
              </h3>
              <Select
                label={t("browser.viewOptions.groupBy")}
                value={activeTab.groupBy}
                onValueChange={(value) => update({ groupBy: value as GroupKey })}
                options={GROUP_KEYS.map((item) => ({
                  value: item.key,
                  label: t(item.labelKey),
                }))}
              />
              <Switch
                label={t("browser.viewOptions.showItemInfo")}
                checked={activeTab.showItemInfo}
                onCheckedChange={(checked) => update({ showItemInfo: checked })}
              />
              <Switch
                label={t("browser.viewOptions.showIconPreview")}
                checked={activeTab.showIconPreview}
                onCheckedChange={(checked) => update({ showIconPreview: checked })}
              />
              <Switch
                label={t("browser.viewOptions.calculateAllSizes")}
                checked={activeTab.calculateAllSizes}
                onCheckedChange={(checked) => update({ calculateAllSizes: checked })}
              />
              <Switch
                label={t("browser.viewOptions.stacks")}
                checked={activeTab.stacks}
                disabled={!viewDef.supportsStacks}
                onCheckedChange={(checked) => setStacks(activeTab.id, checked)}
              />
              {activeTab.viewMode === "icons" ||
              activeTab.viewMode === "tiles" ||
              activeTab.viewMode === "gallery" ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={t("browser.viewMenu.zoomOut")}
                      onClick={() => zoomView(activeTab.id, "out")}
                    >
                      −
                    </Button>
                    <input
                      type="range"
                      data-testid="view-options-zoom"
                      aria-label={t("browser.status.zoom")}
                      min={activeTab.viewMode === "gallery" ? 50 : 0}
                      max={activeTab.viewMode === "gallery" ? 400 : ICON_SIZE_ORDER.length - 1}
                      step={activeTab.viewMode === "gallery" ? 10 : 1}
                      value={
                        activeTab.viewMode === "gallery"
                          ? Math.round(activeTab.galleryZoom * 100)
                          : Math.max(0, ICON_SIZE_ORDER.indexOf(activeTab.iconSize))
                      }
                      onChange={(event) => {
                        if (activeTab.viewMode === "gallery") {
                          update({ galleryZoom: Number(event.target.value) / 100 });
                        } else {
                          update({
                            iconSize:
                              ICON_SIZE_ORDER[Number(event.target.value)] ?? activeTab.iconSize,
                          });
                        }
                      }}
                      className="h-1.5 flex-1 cursor-pointer accent-[var(--accent)]"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={t("browser.viewMenu.zoomIn")}
                      onClick={() => zoomView(activeTab.id, "in")}
                    >
                      +
                    </Button>
                  </div>
                  <span className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {activeTab.viewMode === "gallery"
                      ? `${Math.round(activeTab.galleryZoom * 100)}%`
                      : t(ICON_SIZES[activeTab.iconSize].labelKey)}
                  </span>
                </div>
              ) : null}
              <div className="mt-2 border-t border-[var(--border-subtle)] pt-3">
                <Select
                  label={t("browser.viewOptions.defaultPreset")}
                  data-testid="view-options-default-preset"
                  value={activeTab.presetId ?? ""}
                  onValueChange={(value) => {
                    if (!value) {
                      update({ presetId: null });
                      return;
                    }
                    const preset = settings.extras.viewPresets.find((item) => item.id === value);
                    if (preset) update({ ...viewPresetFields(preset), presetId: preset.id });
                  }}
                  options={[
                    { value: "", label: t("browser.viewOptions.defaultPresetNone") },
                    ...settings.extras.viewPresets.map((preset) => ({
                      value: preset.id,
                      label: preset.name,
                    })),
                  ]}
                />
                <Switch
                  label={t("browser.viewOptions.showHidden")}
                  checked={settings.views.showHidden}
                  onCheckedChange={(checked) =>
                    void mutateSettings((current) => ({
                      ...current,
                      views: {
                        ...current.views,
                        showHidden: checked,
                        showProtectedOsFiles: checked ? current.views.showProtectedOsFiles : false,
                      },
                    }))
                  }
                />
                <Switch
                  label={t("browser.viewOptions.showExtensions")}
                  checked={settings.views.showExtensions}
                  onCheckedChange={(checked) =>
                    void mutateSettings((current) => ({
                      ...current,
                      views: { ...current.views, showExtensions: checked },
                    }))
                  }
                />
                <Switch
                  label={t("browser.viewOptions.showCheckboxes")}
                  checked={settings.views.showCheckboxes}
                  onCheckedChange={(checked) =>
                    void mutateSettings((current) => ({
                      ...current,
                      views: { ...current.views, showCheckboxes: checked },
                    }))
                  }
                />
              </div>
            </section>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          {settings.extras.viewPresets.map((preset) => (
            <Button
              key={preset.id}
              size="sm"
              variant="secondary"
              data-testid={`view-options-preset-${preset.id}`}
              title={t("phase14.extras.applyPresetNamed", { name: preset.name })}
              onClick={() => update(viewPresetFields(preset))}
            >
              {preset.name}
            </Button>
          ))}
          <Button
            size="sm"
            variant="secondary"
            data-testid="view-options-defaults"
            onClick={() => void applyViewDefaults(activeTab.id)}
          >
            {t("browser.viewOptions.useAsDefaults")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            data-testid="view-options-apply-all"
            onClick={() => void applyViewToAllFolders(activeTab.id)}
          >
            {t("browser.viewOptions.applyAllFolders")}
          </Button>
          <Button
            size="sm"
            variant="subtle"
            data-testid="view-options-reset-folder"
            onClick={() => void resetFolderView(activeTab.id)}
          >
            {t("browser.viewOptions.resetFolder")}
          </Button>
          <Button
            size="sm"
            variant="subtle"
            data-testid="view-options-reset-all"
            onClick={() => void resetAllFolderViews()}
          >
            {t("browser.viewOptions.resetAllFolders")}
          </Button>
          <DialogClose asChild>
            <Button size="sm" variant="primary" className="ml-auto">
              {t("browser.viewOptions.done")}
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
