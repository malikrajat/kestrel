// Phase 12.07 Toolbar customizer: keyboard-accessible checklist with show/hide,
// reorder up/down, label style and reset to defaults. Also embedded in
// Settings → Toolbar and opened from the command bar overflow menu.

import { ChevronDownIcon, ChevronUpIcon } from "@/components/icons";
import { Button, IconButton, Select } from "@/components/ui";
import { t } from "@/i18n";
import {
  DEFAULT_TOOLBAR_ITEMS,
  moveListItem,
  resolveToolbarItems,
  TOOLBAR_ITEM_IDS,
  TOOLBAR_ITEM_LABELS,
  type ToolbarItemId,
} from "@/lib/toolbar";
import { useSettingsStore } from "@/stores/settings";

export function ToolbarCustomizer() {
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  if (!settings) return null;
  const visible = resolveToolbarItems(settings.shell.toolbarItems);
  const hidden = TOOLBAR_ITEM_IDS.filter((id) => !visible.includes(id));

  const saveItems = (items: ToolbarItemId[]) =>
    void mutate((current) => ({
      ...current,
      shell: { ...current.shell, toolbarItems: items },
    }));

  const toggle = (id: ToolbarItemId, checked: boolean) => {
    if (checked) {
      if (!visible.includes(id)) saveItems([...visible, id]);
    } else {
      saveItems(visible.filter((item) => item !== id));
    }
  };

  const move = (id: ToolbarItemId, direction: -1 | 1) => {
    const index = visible.indexOf(id);
    if (index < 0) return;
    saveItems(moveListItem(visible, index, direction));
  };

  const renderRow = (id: ToolbarItemId, shown: boolean) => {
    const index = visible.indexOf(id);
    return (
      <li
        key={id}
        data-testid={`toolbar-customize-row-${id}`}
        className="flex min-h-10 items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 pl-3 pr-1.5 text-[length:var(--text-sm)]"
      >
        <input
          type="checkbox"
          data-testid={`toolbar-toggle-${id}`}
          aria-label={t("toolbar.toggleItem", { name: t(TOOLBAR_ITEM_LABELS[id]) })}
          checked={shown}
          className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
          onChange={(event) => toggle(id, event.target.checked)}
        />
        <span className="min-w-0 flex-1 truncate-1 font-medium text-[var(--text-primary)]">
          {t(TOOLBAR_ITEM_LABELS[id])}
        </span>
        {shown ? (
          <>
            <IconButton
              label={t("toolbar.moveUp", { name: t(TOOLBAR_ITEM_LABELS[id]) })}
              variant="secondary"
              size="sm"
              className="h-7 w-7"
              data-testid={`toolbar-up-${id}`}
              disabled={index <= 0}
              onClick={() => move(id, -1)}
            >
              <ChevronUpIcon size={15} />
            </IconButton>
            <IconButton
              label={t("toolbar.moveDown", { name: t(TOOLBAR_ITEM_LABELS[id]) })}
              variant="secondary"
              size="sm"
              className="h-7 w-7"
              data-testid={`toolbar-down-${id}`}
              disabled={index < 0 || index >= visible.length - 1}
              onClick={() => move(id, 1)}
            >
              <ChevronDownIcon size={15} />
            </IconButton>
          </>
        ) : (
          <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[length:var(--text-xs)] font-medium text-[var(--text-tertiary)]">
            {t("toolbar.hidden")}
          </span>
        )}
      </li>
    );
  };

  return (
    <div data-testid="toolbar-customizer" className="flex max-w-[600px] flex-col gap-4">
      <div data-testid="toolbar-labels-select">
        <Select
          label={t("settings.appearance.toolbarLabels")}
          value={settings.appearance.toolbarLabels}
          onValueChange={(value) =>
            void mutate((current) => ({
              ...current,
              appearance: {
                ...current.appearance,
                toolbarLabels: value as typeof current.appearance.toolbarLabels,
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
      <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        {t("toolbar.hint")}
      </p>
      <section className="flex flex-col gap-2">
        <h4 className="text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
          {t("toolbar.visibleHeading")}
        </h4>
        <ul className="flex flex-col gap-1.5">
          {visible.map((id) => renderRow(id, true))}
          {visible.length === 0 ? (
            <li className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] px-2 py-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("toolbar.noneVisible")}
            </li>
          ) : null}
        </ul>
      </section>
      {hidden.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h4 className="text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
            {t("toolbar.hiddenHeading")}
          </h4>
          <ul className="flex flex-col gap-1.5">{hidden.map((id) => renderRow(id, false))}</ul>
        </section>
      ) : null}
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          data-testid="toolbar-reset"
          onClick={() =>
            void mutate((current) => ({
              ...current,
              shell: { ...current.shell, toolbarItems: [...DEFAULT_TOOLBAR_ITEMS] },
              appearance: { ...current.appearance, toolbarLabels: "auto" },
            }))
          }
        >
          {t("toolbar.reset")}
        </Button>
      </div>
    </div>
  );
}
