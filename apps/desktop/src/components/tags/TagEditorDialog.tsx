// Phase 6 Edit Tags dialog and tag manager (create/rename/recolor/delete),
// with quiet undo of the last batch change, export/import and portable sync.

import { useEffect, useState } from "react";
import { TagIcon } from "@/components/icons";
import { TagChecklist } from "@/components/tags/TagChecklist";
import { Button, Dialog, DialogContent, DialogFooter, Input } from "@/components/ui";
import { DEFAULT_TAG_COLOR, TAG_COLORS } from "@/config/colors";
import { t } from "@/i18n";
import type { TagRecord } from "@/lib/ipc/types";
import { useTagsStore } from "@/stores/tags";
import { useUiStore } from "@/stores/ui";

function TagManageRow({ tag, onDeleted }: { tag: TagRecord; onDeleted: (id: string) => void }) {
  const updateTag = useTagsStore((state) => state.updateTag);
  const [name, setName] = useState(tag.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(tag.name);
  }, [tag.name]);

  const saveName = async () => {
    if (name.trim().length === 0 || name.trim() === tag.name) {
      setName(tag.name);
      return;
    }
    setBusy(true);
    await updateTag(tag.id, name.trim(), null);
    setBusy(false);
  };

  const saveColor = async (color: string) => {
    setBusy(true);
    await updateTag(tag.id, null, color);
    setBusy(false);
  };

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
      data-testid={`tag-manage-row-${tag.id}`}
    >
      <input
        type="color"
        aria-label={`${t("tags.tagColor")}: ${tag.name}`}
        data-testid={`tag-color-${tag.id}`}
        value={tag.color}
        disabled={busy}
        onChange={(event) => void saveColor(event.target.value)}
        className="h-[var(--control-height)] w-8 shrink-0 cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-transparent p-1"
      />
      <Input
        aria-label={`${t("tags.tagName")}: ${tag.name}`}
        data-testid={`tag-name-${tag.id}`}
        value={name}
        disabled={busy}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => void saveName()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void saveName();
          } else if (event.key === "Escape") {
            setName(tag.name);
          }
        }}
        className="min-w-[120px] flex-1"
      />
      <span className="min-w-6 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-center text-[length:var(--text-xs)] font-medium text-[var(--text-tertiary)]">
        {tag.count}
      </span>
      {confirmDelete ? (
        <div className="flex items-center gap-1.5">
          <Button
            variant="danger"
            size="sm"
            data-testid={`tag-delete-confirm-${tag.id}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const ok = await useTagsStore.getState().deleteTag(tag.id);
              setBusy(false);
              if (ok) onDeleted(tag.id);
            }}
          >
            {t("tags.deleteTag")}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(false)}>
            {t("common.cancel")}
          </Button>
        </div>
      ) : (
        <Button
          variant="subtle"
          size="sm"
          data-testid={`tag-delete-${tag.id}`}
          disabled={busy}
          onClick={() => setConfirmDelete(true)}
          title={t("tags.deleteTag")}
        >
          {t("tags.deleteTag")}
        </Button>
      )}
    </div>
  );
}

export function TagEditorDialog() {
  const paths = useUiStore((state) => state.tagEditorPaths);
  const close = useUiStore((state) => state.closeTagEditor);
  const tags = useTagsStore((state) => state.tags);
  const canUndo = useTagsStore((state) => state.canUndo);
  const error = useTagsStore((state) => state.error);
  const loadTags = useTagsStore((state) => state.loadTags);
  const createTag = useTagsStore((state) => state.createTag);
  const undoLast = useTagsStore((state) => state.undoLastTagChange);
  const exportTags = useTagsStore((state) => state.exportTags);
  const importTags = useTagsStore((state) => state.importTags);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<string>(DEFAULT_TAG_COLOR);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (paths !== null) {
      setNotice(null);
      void loadTags();
    }
  }, [paths, loadTags]);

  const open = paths !== null;
  const targetPaths = paths ?? [];
  const singleName = useUiStore((state) => {
    if (state.tagEditorPaths?.length !== 1) return null;
    const path = state.tagEditorPaths[0] ?? "";
    const parts = path.split(/[\\/]/);
    return parts[parts.length - 1] || path;
  });

  const create = async () => {
    if (newName.trim().length === 0) return;
    setBusy(true);
    const created = await createTag(newName.trim(), newColor);
    setBusy(false);
    if (created) setNewName("");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("tags.editTitle")}
        description={
          targetPaths.length === 0
            ? t("tags.manageDescription")
            : targetPaths.length === 1 && singleName
              ? t("tags.singleDescription", { name: singleName })
              : t("tags.editDescription", { count: targetPaths.length })
        }
        size="md"
        tone="info"
        icon={<TagIcon size={18} />}
        data-testid="tag-editor-dialog"
      >
        <div className="scroll-area flex max-h-[70vh] flex-col gap-4 overflow-auto px-5 py-4">
          {targetPaths.length > 0 ? (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                {t("sidebar.tags")}
              </h3>
              <TagChecklist paths={targetPaths} />
            </section>
          ) : null}

          <section className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3">
            <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {t("tags.newTagPlaceholder")}
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={t("tags.newTagPlaceholder")}
                data-testid="tag-new-name"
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
                variant="primary"
                size="sm"
                data-testid="tag-create"
                disabled={busy || newName.trim().length === 0}
                onClick={() => void create()}
              >
                {t("tags.createTag")}
              </Button>
            </div>
          </section>

          <section className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                {t("tags.tagName")}
              </h3>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="subtle"
                  size="sm"
                  data-testid="tag-undo"
                  disabled={!canUndo}
                  onClick={() => void undoLast()}
                >
                  {t("tags.undoLast")}
                </Button>
                <Button
                  variant="subtle"
                  size="sm"
                  data-testid="tag-export"
                  onClick={async () => {
                    const result = await exportTags();
                    setNotice(result?.path ?? null);
                  }}
                >
                  {t("tags.export")}
                </Button>
                <Button
                  variant="subtle"
                  size="sm"
                  data-testid="tag-import"
                  onClick={async () => {
                    const result = await importTags();
                    if (result) {
                      setNotice(result.path);
                      await loadTags();
                    }
                  }}
                >
                  {t("tags.import")}
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              {tags.map((tag) => (
                <TagManageRow key={tag.id} tag={tag} onDeleted={() => setNotice(null)} />
              ))}
            </div>
          </section>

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
        </div>
        <DialogFooter>
          <Button variant="primary" size="sm" onClick={close}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
