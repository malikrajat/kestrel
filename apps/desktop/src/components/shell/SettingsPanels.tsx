// Phase 12 settings panels: Sidebar visibility/order, Tags management, Custom
// Actions manager and Nearby Transfer preferences.

import { useEffect, useState } from "react";
import { ChevronDownIcon, ChevronUpIcon } from "@/components/icons";
import { Banner, Button, IconButton, Input, Select, Switch } from "@/components/ui";
import { DEFAULT_TAG_COLOR, TAG_COLORS } from "@/config/colors";
import { type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { CustomActionDefinition, Settings, TagRecord } from "@/lib/ipc/types";
import {
  formatPairingCode,
  moveListItem,
  resolveSidebarOrder,
  SIDEBAR_SECTION_LABELS,
  type SidebarSectionId,
} from "@/lib/toolbar";
import { useActionsStore } from "@/stores/actions";
import { useNearbyStore } from "@/stores/nearby";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";

type SidebarBooleanKey =
  | "showFavorites"
  | "showHome"
  | "showRecents"
  | "showGallery"
  | "showLocations"
  | "showTags"
  | "showSmartFolders"
  | "showTrash"
  | "showDrives"
  | "showNetwork"
  | "showCloud"
  | "showWsl"
  | "pathBarEnabled"
  | "showStatusBar"
  | "showTabBar";

const SIDEBAR_TOGGLES: { key: SidebarBooleanKey; labelKey: MessageKey }[] = [
  { key: "showFavorites", labelKey: "settings.sidebar.showFavorites" },
  { key: "showHome", labelKey: "settings.sidebar.showHome" },
  { key: "showRecents", labelKey: "settings.sidebar.showRecents" },
  { key: "showGallery", labelKey: "settings.sidebar.showGallery" },
  { key: "showLocations", labelKey: "settings.sidebar.showLocations" },
  { key: "showDrives", labelKey: "settings.sidebar.showDrives" },
  { key: "showNetwork", labelKey: "settings.sidebar.showNetwork" },
  { key: "showCloud", labelKey: "settings.sidebar.showCloud" },
  { key: "showWsl", labelKey: "settings.sidebar.showWsl" },
  { key: "showTags", labelKey: "settings.sidebar.showTags" },
  { key: "showSmartFolders", labelKey: "settings.sidebar.showSmartFolders" },
  { key: "showTrash", labelKey: "settings.sidebar.showTrash" },
  { key: "pathBarEnabled", labelKey: "settings.views.showPathBar" },
  { key: "showStatusBar", labelKey: "settings.sidebar.showStatusBar" },
  { key: "showTabBar", labelKey: "settings.sidebar.showTabBar" },
];

export function SettingsSidebarPanel() {
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  if (!settings) return null;
  const order = resolveSidebarOrder(settings.sidebar.sectionOrder);
  const patch = (updater: (current: Settings["sidebar"]) => Settings["sidebar"]) =>
    void mutate((current) => ({ ...current, sidebar: updater(current.sidebar) }));

  const moveSection = (id: SidebarSectionId, direction: -1 | 1) => {
    const index = order.indexOf(id);
    if (index < 0) return;
    patch((sidebar) => ({ ...sidebar, sectionOrder: moveListItem(order, index, direction) }));
  };

  return (
    <div data-testid="settings-sidebar-panel" className="flex max-w-[620px] flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("settings.sidebar.visibilityHeading")}
        </h3>
        {SIDEBAR_TOGGLES.map(({ key, labelKey }) => (
          <Switch
            key={key}
            label={t(labelKey)}
            checked={Boolean(settings.sidebar[key])}
            onCheckedChange={(checked) => patch((sidebar) => ({ ...sidebar, [key]: checked }))}
          />
        ))}
      </section>
      <section className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("settings.sidebar.orderHeading")}
        </h3>
        <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {t("settings.sidebar.orderHint")}
        </p>
        <ol className="flex flex-col gap-1.5" data-testid="sidebar-order-list">
          {order.map((id, index) => (
            <li
              key={id}
              data-testid={`sidebar-order-row-${id}`}
              className="flex min-h-10 items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 pl-3 pr-1.5 text-[length:var(--text-sm)]"
            >
              <span className="min-w-0 flex-1 truncate-1 font-medium text-[var(--text-primary)]">
                {t(SIDEBAR_SECTION_LABELS[id])}
              </span>
              <IconButton
                label={t("toolbar.moveUp", { name: t(SIDEBAR_SECTION_LABELS[id]) })}
                variant="secondary"
                size="sm"
                className="h-7 w-7"
                data-testid={`sidebar-up-${id}`}
                disabled={index === 0}
                onClick={() => moveSection(id, -1)}
              >
                <ChevronUpIcon size={15} />
              </IconButton>
              <IconButton
                label={t("toolbar.moveDown", { name: t(SIDEBAR_SECTION_LABELS[id]) })}
                variant="secondary"
                size="sm"
                className="h-7 w-7"
                data-testid={`sidebar-down-${id}`}
                disabled={index === order.length - 1}
                onClick={() => moveSection(id, 1)}
              >
                <ChevronDownIcon size={15} />
              </IconButton>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function TagRow({ tag }: { tag: TagRecord }) {
  const updateTag = useTagsStore((state) => state.updateTag);
  const deleteTag = useTagsStore((state) => state.deleteTag);
  const [name, setName] = useState(tag.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(tag.name), [tag.name]);

  const saveName = async () => {
    if (!name.trim() || name.trim() === tag.name) {
      setName(tag.name);
      return;
    }
    setBusy(true);
    await updateTag(tag.id, name.trim(), null);
    setBusy(false);
  };

  return (
    <div
      data-testid={`settings-tag-row-${tag.id}`}
      className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
    >
      <input
        type="color"
        aria-label={`${t("tags.tagColor")}: ${tag.name}`}
        value={tag.color}
        disabled={busy}
        onChange={(event) => {
          setBusy(true);
          void updateTag(tag.id, null, event.target.value).then(() => setBusy(false));
        }}
        className="h-[var(--control-height)] w-8 shrink-0 cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-transparent p-1"
      />
      <Input
        aria-label={`${t("tags.tagName")}: ${tag.name}`}
        data-testid={`settings-tag-name-${tag.id}`}
        value={name}
        disabled={busy}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => void saveName()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void saveName();
          }
        }}
        className="min-w-[140px] flex-1"
      />
      <span className="min-w-6 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-center text-[length:var(--text-xs)] font-medium text-[var(--text-tertiary)]">
        {tag.count}
      </span>
      {confirmDelete ? (
        <span className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="danger"
            data-testid={`settings-tag-delete-confirm-${tag.id}`}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void deleteTag(tag.id).then(() => setBusy(false));
            }}
          >
            {t("tags.deleteTag")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setConfirmDelete(false)}>
            {t("common.cancel")}
          </Button>
        </span>
      ) : (
        <Button
          size="sm"
          variant="subtle"
          data-testid={`settings-tag-delete-${tag.id}`}
          disabled={busy}
          onClick={() => setConfirmDelete(true)}
        >
          {t("tags.deleteTag")}
        </Button>
      )}
    </div>
  );
}

export function SettingsTagsPanel() {
  const tags = useTagsStore((state) => state.tags);
  const error = useTagsStore((state) => state.error);
  const loadTags = useTagsStore((state) => state.loadTags);
  const createTag = useTagsStore((state) => state.createTag);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<string>(DEFAULT_TAG_COLOR);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadTags();
  }, [loadTags]);

  const create = async () => {
    if (!newName.trim()) return;
    setBusy(true);
    const created = await createTag(newName.trim(), newColor);
    setBusy(false);
    if (created) setNewName("");
  };

  return (
    <div data-testid="settings-tags-panel" className="flex max-w-[620px] flex-col gap-4">
      <section className="flex flex-col gap-2">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("tags.newTagPlaceholder")}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={t("tags.newTagPlaceholder")}
            data-testid="settings-tag-new-name"
            value={newName}
            placeholder={t("tags.newTagPlaceholder")}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void create();
              }
            }}
            className="min-w-[160px] flex-1"
          />
          <fieldset
            className="m-0 flex h-[var(--control-height)] items-center gap-1.5 border-0 p-0"
            aria-label={t("tags.tagColor")}
          >
            {TAG_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`${t("tags.tagColor")} ${color}`}
                aria-pressed={newColor === color}
                onClick={() => setNewColor(color)}
                className={`h-5 w-5 cursor-pointer rounded-full border-2 shadow-[var(--shadow-sm)] transition-transform hover:scale-110 ${
                  newColor === color
                    ? "border-[var(--text-primary)] ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-elevated)]"
                    : "border-[var(--border-strong)]"
                }`}
                style={{ backgroundColor: color }}
              />
            ))}
          </fieldset>
          <Button
            size="sm"
            variant="primary"
            data-testid="settings-tag-create"
            disabled={busy || !newName.trim()}
            onClick={() => void create()}
          >
            {t("tags.createTag")}
          </Button>
        </div>
      </section>
      <section className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            {t("tags.tagName")}
          </h3>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              data-testid="settings-tag-export"
              onClick={() =>
                void useTagsStore
                  .getState()
                  .exportTags()
                  .then((result) => {
                    if (result) setNotice(result.path);
                  })
              }
            >
              {t("tags.export")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-testid="settings-tag-import"
              onClick={() =>
                void useTagsStore
                  .getState()
                  .importTags()
                  .then((result) => {
                    if (result) setNotice(result.path);
                  })
              }
            >
              {t("tags.import")}
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          {tags.map((tag) => (
            <TagRow key={tag.id} tag={tag} />
          ))}
        </div>
        {notice ? (
          <p className="text-selectable break-all text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
            {error.message}
          </p>
        ) : null}
      </section>
    </div>
  );
}

function newActionId(): string {
  return `action-${Date.now().toString(36)}-${Math.floor(Math.random() * 46656)
    .toString(36)
    .padStart(3, "0")}`;
}

function DraftEditor({
  draft,
  setDraft,
  error,
  onSave,
  onCancel,
  existing,
}: {
  draft: CustomActionDefinition;
  setDraft: (next: CustomActionDefinition) => void;
  error: string | null;
  onSave: () => void;
  onCancel: () => void;
  existing: boolean;
}) {
  const [argsText, setArgsText] = useState(draft.args.join("\n"));
  return (
    <div
      data-testid="action-editor"
      className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3"
    >
      <h4 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
        {existing ? t("actions.editHeading") : t("actions.newHeading")}
      </h4>
      <Input
        label={t("actions.name")}
        data-testid="action-name-input"
        value={draft.name}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
      />
      <Input
        label={t("actions.command")}
        data-testid="action-command-input"
        value={draft.command}
        placeholder={t("actions.commandPlaceholder")}
        onChange={(event) => setDraft({ ...draft, command: event.target.value })}
      />
      <label className="flex flex-col gap-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
        {t("actions.arguments")}
        <textarea
          data-testid="action-args-input"
          value={argsText}
          rows={4}
          placeholder={t("actions.argumentsPlaceholder")}
          onChange={(event) => {
            setArgsText(event.target.value);
            setDraft({
              ...draft,
              args: event.target.value.split("\n").filter((line) => line.length > 0),
            });
          }}
          className="w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 font-[var(--font-mono)] text-[length:var(--text-sm)] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus:outline-none"
        />
      </label>
      <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
        {t("actions.argumentsHint")}
      </p>
      <Input
        label={t("actions.workingDirectory")}
        data-testid="action-workdir-input"
        value={draft.workingDirectory}
        placeholder={t("actions.workingDirectoryPlaceholder")}
        onChange={(event) => setDraft({ ...draft, workingDirectory: event.target.value })}
      />
      <div className="flex flex-col gap-2.5">
        <label className="flex cursor-pointer items-center gap-2.5 text-[length:var(--text-sm)] text-[var(--text-primary)]">
          <input
            type="checkbox"
            data-testid="action-open-terminal"
            className="h-4 w-4 accent-[var(--accent)]"
            checked={draft.openTerminal}
            onChange={(event) => setDraft({ ...draft, openTerminal: event.target.checked })}
          />
          {t("actions.openTerminal")}
        </label>
        <label className="flex cursor-pointer items-center gap-2.5 text-[length:var(--text-sm)] text-[var(--text-primary)]">
          <input
            type="checkbox"
            data-testid="action-run-hidden"
            className="h-4 w-4 accent-[var(--accent)]"
            checked={draft.runHidden}
            onChange={(event) => setDraft({ ...draft, runHidden: event.target.checked })}
          />
          {t("actions.runHidden")}
        </label>
        <label className="flex cursor-pointer items-center gap-2.5 text-[length:var(--text-sm)] text-[var(--text-primary)]">
          <input
            type="checkbox"
            data-testid="action-confirm-run"
            className="h-4 w-4 accent-[var(--accent)]"
            checked={draft.confirmBeforeRun}
            onChange={(event) => setDraft({ ...draft, confirmBeforeRun: event.target.checked })}
          />
          {t("actions.confirmBeforeRun")}
        </label>
        <label className="flex cursor-pointer items-center gap-2.5 text-[length:var(--text-sm)] text-[var(--text-primary)]">
          <input
            type="checkbox"
            data-testid="action-shell-mode"
            className="h-4 w-4 accent-[var(--accent)]"
            checked={draft.shellMode}
            onChange={(event) => setDraft({ ...draft, shellMode: event.target.checked })}
          />
          {t("actions.shellMode")}
        </label>
      </div>
      {draft.shellMode ? (
        <Banner tone="warning" title={t("actions.shellWarningTitle")}>
          <span data-testid="action-shell-warning">{t("actions.shellWarning")}</span>
        </Banner>
      ) : null}
      {error ? (
        <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="secondary" data-testid="action-cancel" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" variant="primary" data-testid="action-save" onClick={onSave}>
          {t("actions.save")}
        </Button>
      </div>
    </div>
  );
}

export function SettingsActionsPanel() {
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  const refreshSettings = useSettingsStore((state) => state.refresh);
  const catalog = useActionsStore((state) => state.catalog);
  const loadCatalog = useActionsStore((state) => state.loadCatalog);
  const [draft, setDraft] = useState<CustomActionDefinition | null>(null);
  const [editingExisting, setEditingExisting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    void loadCatalog(true);
  }, [loadCatalog]);

  if (!settings) return null;
  const actions = settings.actions.customActions;

  const startNew = () => {
    setEditingExisting(false);
    setError(null);
    setDraft({
      id: newActionId(),
      name: "",
      icon: "",
      command: "",
      args: [],
      workingDirectory: "",
      openTerminal: false,
      runHidden: false,
      confirmBeforeRun: false,
      shellMode: false,
    });
  };

  const startEdit = (action: CustomActionDefinition) => {
    setEditingExisting(true);
    setError(null);
    setDraft({ ...action, args: [...action.args] });
  };

  const saveDraft = async () => {
    if (!draft) return;
    if (!draft.name.trim() || !draft.command.trim()) {
      setError(t("actions.errors.required"));
      return;
    }
    const cleaned: CustomActionDefinition = {
      ...draft,
      name: draft.name.trim(),
      command: draft.command.trim(),
      workingDirectory: draft.workingDirectory.trim(),
      args: draft.args,
    };
    const existingIds = new Set(
      actions.filter((item) => item.id !== cleaned.id).map((item) => item.id),
    );
    if (existingIds.has(cleaned.id)) {
      setError(t("actions.errors.duplicateId"));
      return;
    }
    const nextActions = editingExisting
      ? actions.map((item) => (item.id === cleaned.id ? cleaned : item))
      : [...actions, cleaned];
    const ok = await mutate((current) => ({
      ...current,
      actions: { ...current.actions, customActions: nextActions },
    }));
    if (!ok) {
      setError(t("actions.errors.saveFailed"));
      return;
    }
    setDraft(null);
    setError(null);
    await loadCatalog(true);
  };

  const removeAction = async (id: string) => {
    const ok = await mutate((current) => ({
      ...current,
      actions: {
        ...current.actions,
        customActions: current.actions.customActions.filter((item) => item.id !== id),
      },
    }));
    if (ok) {
      setConfirmDeleteId(null);
      await loadCatalog(true);
    }
  };

  const exportActions = async () => {
    try {
      const result = await api.exportCustomActions();
      setNotice(result.path);
      useToastStore.getState().push({
        title: t("actions.exported", { path: result.path }),
        tone: "success",
        durationMs: 2500,
      });
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  };

  const importActions = async () => {
    try {
      const result = await api.importCustomActions();
      await refreshSettings();
      await loadCatalog(true);
      setNotice(result.path);
      useToastStore.getState().push({
        title: t("actions.imported", {
          imported: result.imported,
          skipped: result.skipped,
        }),
        tone: "success",
        durationMs: 3000,
      });
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  };

  return (
    <div data-testid="settings-actions-panel" className="flex max-w-[680px] flex-col gap-4">
      <Switch
        label={t("settings.actions.confirmExternal")}
        description={t("settings.actions.confirmExternalHint")}
        checked={settings.actions.confirmExternalActions}
        onCheckedChange={(checked) =>
          void mutate((current) => ({
            ...current,
            actions: { ...current.actions, confirmExternalActions: checked },
          }))
        }
      />
      <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            {t("actions.userHeading")}
          </h3>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="primary" data-testid="action-new" onClick={startNew}>
              {t("actions.new")}
            </Button>
            <Button
              size="sm"
              variant="subtle"
              data-testid="action-export"
              onClick={() => void exportActions()}
            >
              {t("actions.export")}
            </Button>
            <Button
              size="sm"
              variant="subtle"
              data-testid="action-import"
              onClick={() => void importActions()}
            >
              {t("actions.import")}
            </Button>
          </div>
        </div>
        {actions.length === 0 ? (
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("actions.empty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {actions.map((action) => (
              <li
                key={action.id}
                data-testid={`action-row-${action.id}`}
                className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[length:var(--text-xs)]"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                    {action.name}
                  </span>
                  <span className="block truncate-1 font-[var(--font-mono)] text-[var(--text-tertiary)]">
                    {action.command} {action.args.join(" ")}
                  </span>
                </span>
                {action.shellMode ? (
                  <span className="rounded-full bg-[var(--warning)]/15 px-2 py-0.5 text-[var(--warning)]">
                    {t("actions.shellBadge")}
                  </span>
                ) : null}
                <Button
                  size="sm"
                  variant="subtle"
                  data-testid={`action-edit-${action.id}`}
                  onClick={() => startEdit(action)}
                >
                  {t("actions.edit")}
                </Button>
                {confirmDeleteId === action.id ? (
                  <span className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="danger"
                      data-testid={`action-delete-confirm-${action.id}`}
                      onClick={() => void removeAction(action.id)}
                    >
                      {t("actions.delete")}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setConfirmDeleteId(null)}>
                      {t("common.cancel")}
                    </Button>
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="subtle"
                    data-testid={`action-delete-${action.id}`}
                    onClick={() => setConfirmDeleteId(action.id)}
                  >
                    {t("actions.delete")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {draft ? (
          <DraftEditor
            draft={draft}
            setDraft={setDraft}
            error={error}
            onSave={() => void saveDraft()}
            onCancel={() => {
              setDraft(null);
              setError(null);
            }}
            existing={editingExisting}
          />
        ) : null}
        {notice ? (
          <p className="text-selectable break-all text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {notice}
          </p>
        ) : null}
      </section>
      <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("actions.builtinHeading")}
        </h3>
        <ul className="flex flex-col gap-1.5" data-testid="action-builtins">
          {(catalog?.builtins ?? []).map((builtin) => (
            <li
              key={builtin.id}
              data-testid={`action-builtin-${builtin.id}`}
              className="flex flex-col gap-1 rounded-[var(--radius-md)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-xs)]"
            >
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                  {builtin.name}
                </span>
                {!builtin.available ? (
                  <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 font-medium text-[var(--text-tertiary)]">
                    {builtin.unavailableReason ?? t("actions.builtinUnavailable")}
                  </span>
                ) : null}
              </span>
              <span className="leading-5 text-[var(--text-secondary)]">{builtin.description}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function SettingsNearbyPanel() {
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  const status = useNearbyStore((state) => state.status);
  const refreshStatus = useNearbyStore((state) => state.refreshStatus);
  const forgetAllowedDevice = useNearbyStore((state) => state.forgetAllowedDevice);
  const [nameDraft, setNameDraft] = useState("");

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);
  const storedName = settings?.nearbyTransfer.deviceName ?? "";
  useEffect(() => setNameDraft(storedName), [storedName]);
  if (!settings) return null;
  const nearby = settings.nearbyTransfer;

  const saveName = async () => {
    const ok = await mutate((current) => ({
      ...current,
      nearbyTransfer: { ...current.nearbyTransfer, deviceName: nameDraft.trim().slice(0, 80) },
    }));
    if (ok) await refreshStatus();
  };

  return (
    <div data-testid="settings-nearby-panel" className="flex max-w-[620px] flex-col gap-4">
      <Switch
        label={t("nearby.discoverable")}
        description={t("nearby.discoverableHint")}
        checked={nearby.discoverable}
        onCheckedChange={(checked) =>
          void mutate((current) => ({
            ...current,
            nearbyTransfer: { ...current.nearbyTransfer, discoverable: checked },
          })).then(() => refreshStatus())
        }
      />
      <div className="flex flex-wrap items-end gap-2">
        <Input
          label={t("nearby.deviceName")}
          data-testid="settings-nearby-device-name"
          value={nameDraft}
          maxLength={80}
          placeholder={status?.deviceName ?? t("nearby.deviceNamePlaceholder")}
          onChange={(event) => setNameDraft(event.target.value)}
          className="min-w-[200px] flex-1"
        />
        <Button
          size="sm"
          variant="secondary"
          data-testid="settings-nearby-save-name"
          disabled={nameDraft.trim() === storedName.trim()}
          onClick={() => void saveName()}
        >
          {t("nearby.saveDeviceName")}
        </Button>
      </div>
      <div data-testid="settings-nearby-save-to">
        <Select
          label={t("settings.nearby.saveTo")}
          value={nearby.saveTo}
          onValueChange={(value) =>
            void mutate((current) => ({
              ...current,
              nearbyTransfer: { ...current.nearbyTransfer, saveTo: value },
            })).then(() => refreshStatus())
          }
          options={[
            { value: "downloads", label: t("settings.nearby.saveDownloads") },
            { value: "documents", label: t("settings.nearby.saveDocuments") },
            { value: "desktop", label: t("settings.nearby.saveDesktop") },
            { value: "ask", label: t("settings.nearby.saveAsk") },
          ]}
        />
      </div>
      {nearby.discoverable ? (
        <>
          <div
            data-testid="settings-nearby-pairing-code"
            className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] bg-[var(--accent-soft)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
          >
            <span>{t("nearby.pairingCodeLabel")}</span>
            <strong className="font-[var(--font-mono)] text-[length:var(--text-lg)] tracking-widest text-[var(--accent)]">
              {formatPairingCode(status?.pairingCode ?? "------")}
            </strong>
          </div>
          <Banner tone="warning" title={t("nearby.listeningTitle")}>
            <span data-testid="settings-nearby-listening-status">
              {t("nearby.listeningNotice", {
                discovery: status?.discoveryPort ?? 47823,
                transfer: status?.transferPort ?? 47824,
              })}
            </span>
          </Banner>
        </>
      ) : null}
      <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
        {t("settings.nearby.deviceIdLabel", { id: nearby.deviceId || status?.deviceId || "—" })}
      </p>
      <Banner tone="info" title={t("nearby.privacyTitle")}>
        {t("nearby.firewallHelp")}
      </Banner>
      <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("nearby.allowedHeading")}
        </h3>
        {nearby.allowedDevices.length === 0 ? (
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("settings.nearby.noAllowedDevices")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {nearby.allowedDevices.map((deviceId) => (
              <li
                key={deviceId}
                className="flex items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[length:var(--text-xs)]"
              >
                <span className="min-w-0 flex-1 truncate-1 font-[var(--font-mono)] text-[var(--text-secondary)]">
                  {deviceId}
                </span>
                <Button
                  size="sm"
                  variant="subtle"
                  data-testid={`settings-nearby-forget-${deviceId}`}
                  onClick={() => void forgetAllowedDevice(deviceId)}
                >
                  {t("nearby.forget")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
