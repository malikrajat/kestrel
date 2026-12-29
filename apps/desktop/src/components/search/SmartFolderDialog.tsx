// Phase 8 Smart Folder save/edit dialog: name, icon/color, criteria builder
// (query + All/Any + filter chips), scopes, default view/sort/group, pin.

import { useEffect, useMemo, useState } from "react";
import { Button, Dialog, DialogContent, Input, Switch } from "@/components/ui";
import { DEFAULT_SMART_FOLDER_COLOR } from "@/config/colors";
import { type MessageKey, t } from "@/i18n";
import type { SavedSearchInput, SmartFolder } from "@/lib/ipc/types";
import { buildFilterToken, validateQuery } from "@/lib/search/query";
import { useBrowserStore } from "@/stores/browser";
import { useSearchStore } from "@/stores/search";
import { useUiStore } from "@/stores/ui";

const VIEW_OPTIONS: { value: string; labelKey: MessageKey }[] = [
  { value: "", labelKey: "search.smart.inherit" },
  { value: "details", labelKey: "settings.views.viewDetails" },
  { value: "icons", labelKey: "settings.views.viewIcons" },
  { value: "list", labelKey: "settings.views.viewList" },
  { value: "columns", labelKey: "settings.views.viewColumns" },
  { value: "rows", labelKey: "settings.views.viewRows" },
  { value: "tiles", labelKey: "settings.views.viewTiles" },
  { value: "content", labelKey: "settings.views.viewContent" },
  { value: "gallery", labelKey: "settings.views.viewGallery" },
];

const SORT_OPTIONS: { value: string; labelKey: MessageKey }[] = [
  { value: "", labelKey: "search.smart.inherit" },
  { value: "name", labelKey: "browser.sort.name" },
  { value: "modified", labelKey: "browser.sort.modified" },
  { value: "created", labelKey: "browser.sort.created" },
  { value: "size", labelKey: "browser.sort.size" },
  { value: "kind", labelKey: "browser.sort.kind" },
  { value: "path", labelKey: "browser.sort.path" },
];

const GROUP_OPTIONS: { value: string; labelKey: MessageKey }[] = [
  { value: "", labelKey: "search.smart.inherit" },
  { value: "none", labelKey: "search.group.none" },
  { value: "kind", labelKey: "search.group.kind" },
  { value: "modified", labelKey: "browser.group.modified" },
  { value: "location", labelKey: "search.group.location" },
];

const ICON_OPTIONS = ["", "search", "image", "document", "folder", "video", "star", "tag"];

export function SmartFolderDialog() {
  const editor = useUiStore((state) => state.smartFolderEditor);
  const close = useUiStore((state) => state.closeSmartFolderEditor);
  const smartFolders = useSearchStore((state) => state.smartFolders);
  const saveSmartFolder = useSearchStore((state) => state.saveSmartFolder);
  const deleteSmartFolder = useSearchStore((state) => state.deleteSmartFolder);
  const indexStatus = useSearchStore((state) => state.indexStatus);
  const loadIndexStatus = useSearchStore((state) => state.loadIndexStatus);
  const editing: SmartFolder | null = useMemo(
    () => (editor?.id ? (smartFolders.find((folder) => folder.id === editor.id) ?? null) : null),
    [editor?.id, smartFolders],
  );
  const open = editor !== null;

  const [name, setName] = useState("");
  const [icon, setIcon] = useState("");
  const [color, setColor] = useState(DEFAULT_SMART_FOLDER_COLOR);
  const [query, setQuery] = useState("");
  const [matchMode, setMatchMode] = useState<"all" | "any">("all");
  const [allScopes, setAllScopes] = useState(true);
  const [scopesText, setScopesText] = useState("");
  const [viewMode, setViewMode] = useState("");
  const [sortKey, setSortKey] = useState("");
  const [sortDir, setSortDir] = useState("");
  const [groupBy, setGroupBy] = useState("");
  const [pinned, setPinned] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [addField, setAddField] = useState("kind");
  const [addValue, setAddValue] = useState("");

  // Initialize form whenever the editor opens.
  useEffect(() => {
    if (!editor) return;
    setError(null);
    setConfirmDelete(false);
    setBusy(false);
    setAddField("kind");
    setAddValue("");
    if (editing) {
      setName(editing.name);
      setIcon(editing.icon ?? "");
      setColor(editing.color ?? DEFAULT_SMART_FOLDER_COLOR);
      setQuery(editing.query);
      setMatchMode(editing.matchMode === "any" ? "any" : "all");
      setAllScopes(editing.scopes.length === 0);
      setScopesText(
        editing.scopes.filter((scope) => scope !== "*" && scope !== "all-indexed").join("\n"),
      );
      setViewMode(editing.viewMode ?? "");
      setSortKey(editing.sortKey ?? "");
      setSortDir(editing.sortDir ?? "");
      setGroupBy(editing.groupBy ?? "");
      setPinned(editing.pinned);
    } else {
      setName(editor.presetName ?? "");
      setIcon("");
      setColor(DEFAULT_SMART_FOLDER_COLOR);
      setQuery(editor.presetQuery ?? "");
      setMatchMode("all");
      const presetScopes = editor.presetScopes ?? [];
      setAllScopes(presetScopes.length === 0);
      setScopesText(presetScopes.join("\n"));
      setViewMode("");
      setSortKey("");
      setSortDir("");
      setGroupBy("");
      setPinned(true);
    }
  }, [editor, editing]);

  useEffect(() => {
    if (open) void loadIndexStatus();
  }, [open, loadIndexStatus]);

  const scopes = useMemo(
    () =>
      allScopes
        ? []
        : scopesText
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean),
    [allScopes, scopesText],
  );

  const handleSave = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("search.smart.nameRequired"));
      return;
    }
    const problem = validateQuery(query, matchMode === "any" ? "or" : "and");
    if (problem) {
      setError(`${t("search.smart.queryInvalid")} ${problem}`);
      return;
    }
    setBusy(true);
    const input: SavedSearchInput = {
      id: editing?.id ?? null,
      name: trimmedName,
      icon: icon || null,
      color: color || null,
      query: query.trim(),
      scopes,
      matchMode,
      viewMode: viewMode || null,
      sortKey: sortKey || null,
      sortDir: sortDir || null,
      groupBy: groupBy || null,
      pinned,
    };
    const saved = await saveSmartFolder(input);
    setBusy(false);
    if (!saved) {
      setError(t("search.errors.generic"));
      return;
    }
    close();
    void useBrowserStore.getState().refreshVirtualTabs();
  };

  const handleDelete = async () => {
    if (!editing) return;
    setBusy(true);
    const ok = await deleteSmartFolder(editing.id);
    setBusy(false);
    if (ok) {
      close();
      void useBrowserStore.getState().refreshVirtualTabs();
    }
  };

  const appendFilter = () => {
    const value = addValue.trim();
    if (!value) return;
    const token = buildFilterToken(addField, value);
    setQuery(query.trim() ? `${query.trim()} ${token}` : token);
    setAddValue("");
  };

  const indexedLocations = indexStatus?.locations ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={editing ? t("search.smart.editTitle") : t("search.smart.newTitle")}
        description={t("search.smart.criteria")}
        size="lg"
        data-testid="smart-folder-dialog"
      >
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-5 py-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_120px_120px]">
            <Input
              label={t("search.smart.name")}
              data-testid="smart-name"
              value={name}
              placeholder={t("search.smart.namePlaceholder")}
              onChange={(event) => setName(event.target.value)}
              inputSize="sm"
            />
            <label className="flex flex-col gap-1 text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]">
              {t("search.smart.icon")}
              <select
                data-testid="smart-icon"
                value={icon}
                onChange={(event) => setIcon(event.target.value)}
                className="h-[var(--control-height-sm)] cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
              >
                {ICON_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option || t("search.smart.inherit")}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]">
              {t("search.smart.color")}
              <input
                type="color"
                data-testid="smart-color"
                value={color}
                onChange={(event) => setColor(event.target.value)}
                className="h-[var(--control-height-sm)] w-full cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
              />
            </label>
          </div>

          <div className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
            <label className="flex flex-col gap-1 text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]">
              {t("search.smart.query")}
              <input
                data-testid="smart-query"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setError(null);
                }}
                placeholder={t("search.smart.queryPlaceholder")}
                className="h-[var(--control-height-sm)] rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[length:var(--text-md)] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus:outline-none"
              />
            </label>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {t("search.smart.matchMode")}
                <select
                  data-testid="smart-match"
                  value={matchMode}
                  onChange={(event) => setMatchMode(event.target.value === "any" ? "any" : "all")}
                  className="h-[var(--control-height-sm)] cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
                >
                  <option value="all">{t("search.smart.all")}</option>
                  <option value="any">{t("search.smart.any")}</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {t("search.chips.field")}
                <select
                  data-testid="smart-add-field"
                  value={addField}
                  onChange={(event) => setAddField(event.target.value)}
                  className="h-[var(--control-height-sm)] cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
                >
                  <option value="kind">{t("search.filters.kind")}</option>
                  <option value="ext">{t("search.filters.ext")}</option>
                  <option value="tag">{t("search.filters.tag")}</option>
                  <option value="size">{t("search.filters.size")}</option>
                  <option value="modified">{t("search.filters.modified")}</option>
                  <option value="created">{t("search.filters.created")}</option>
                  <option value="name">{t("search.filters.name")}</option>
                  <option value="content">{t("search.filters.content")}</option>
                  <option value="comment">{t("search.filters.comment")}</option>
                  <option value="folder">{t("search.filters.folder")}</option>
                </select>
              </label>
              <input
                data-testid="smart-add-value"
                aria-label={t("search.chips.value")}
                value={addValue}
                onChange={(event) => setAddValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    appendFilter();
                  }
                }}
                placeholder={t("search.chips.valuePlaceholder")}
                className="h-[var(--control-height-sm)] min-w-[120px] flex-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
              />
              <Button
                size="sm"
                variant="secondary"
                data-testid="smart-add-filter"
                onClick={appendFilter}
              >
                {t("search.chips.add")}
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
            <Switch
              label={t("search.smart.scopeAllIndexed")}
              checked={allScopes}
              onCheckedChange={setAllScopes}
            />
            {!allScopes ? (
              <div className="flex flex-col gap-1">
                <label className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  {t("search.smart.scopeCustom")}
                  <textarea
                    data-testid="smart-scopes"
                    value={scopesText}
                    onChange={(event) => setScopesText(event.target.value)}
                    rows={3}
                    className="mt-1 w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus:outline-none"
                  />
                </label>
                {indexedLocations.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {indexedLocations.map((location) => (
                      <Button
                        key={location.path}
                        size="sm"
                        variant="subtle"
                        onClick={() =>
                          setScopesText((current) =>
                            current.split(/\r?\n/).includes(location.path)
                              ? current
                              : `${current.trim() ? `${current.trim()}\n` : ""}${location.path}`,
                          )
                        }
                      >
                        + {location.label}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("search.smart.defaultView")}
              <select
                data-testid="smart-view"
                value={viewMode}
                onChange={(event) => setViewMode(event.target.value)}
                className="h-[var(--control-height-sm)] cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
              >
                {VIEW_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.labelKey)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("search.smart.sortKey")}
              <select
                data-testid="smart-sort"
                value={sortKey}
                onChange={(event) => setSortKey(event.target.value)}
                className="h-[var(--control-height-sm)] cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
              >
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.labelKey)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("search.smart.sortDir")}
              <select
                data-testid="smart-sort-dir"
                value={sortDir}
                onChange={(event) => setSortDir(event.target.value)}
                className="h-[var(--control-height-sm)] cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
              >
                <option value="">{t("search.smart.inherit")}</option>
                <option value="asc">A→Z</option>
                <option value="desc">Z→A</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("search.smart.groupBy")}
              <select
                data-testid="smart-group"
                value={groupBy}
                onChange={(event) => setGroupBy(event.target.value)}
                className="h-[var(--control-height-sm)] cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
              >
                {GROUP_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.labelKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <Switch label={t("search.smart.pin")} checked={pinned} onCheckedChange={setPinned} />

          {error ? (
            <p
              role="alert"
              data-testid="smart-error"
              className="text-[length:var(--text-sm)] text-[var(--danger)]"
            >
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          {editing ? (
            confirmDelete ? (
              <div className="flex items-center gap-1.5">
                <span className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  {t("search.smart.deleteConfirm", { name: editing.name })}
                </span>
                <Button
                  variant="danger"
                  size="sm"
                  data-testid="smart-delete-confirm"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                >
                  {t("search.smart.delete")}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(false)}>
                  {t("common.cancel")}
                </Button>
              </div>
            ) : (
              <Button
                variant="subtle"
                size="sm"
                data-testid="smart-delete"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
              >
                {t("search.smart.delete")}
              </Button>
            )
          ) : null}
          <span className="flex-1" />
          <Button variant="secondary" size="sm" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="smart-save"
            disabled={busy}
            onClick={() => void handleSave()}
          >
            {t("search.smart.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
