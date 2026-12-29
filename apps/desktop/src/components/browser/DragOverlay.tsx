// Drag preview, right-button drag menu and Trash confirmation dialog
// (Phase 4, items 4.07/4.10/4.13/4.15).

import { type KeyboardEvent, useEffect, useRef } from "react";
import { FileIcon, FolderIcon, ScissorsIcon, TrashIcon } from "@/components/icons";
import { Button, Dialog, DialogContent, DialogFooter } from "@/components/ui";
import { t } from "@/i18n";
import {
  cancelPendingTrash,
  cancelRightDrop,
  chooseRightDrop,
  confirmPendingTrash,
  dragEffectLabel,
  useDragStore,
} from "@/stores/drag";

export function DragOverlay() {
  const active = useDragStore((state) => state.active);
  const external = useDragStore((state) => state.external);
  const x = useDragStore((state) => state.x);
  const y = useDragStore((state) => state.y);
  const previewName = useDragStore((state) => state.previewName);
  const previewKind = useDragStore((state) => state.previewKind);
  const previewCount = useDragStore((state) => state.previewCount);
  const target = useDragStore((state) => state.target);
  const effect = useDragStore((state) => state.effect);
  const springStack = useDragStore((state) => state.springStack);
  const rightDropMenu = useDragStore((state) => state.rightDropMenu);
  const pendingTrash = useDragStore((state) => state.pendingTrash);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!rightDropMenu) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button[role='menuitem']")?.focus();
  }, [rightDropMenu]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        "button[role='menuitem']:not(:disabled)",
      ) ?? [],
    );
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      cancelRightDrop();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next =
        current < 0
          ? delta > 0
            ? 0
            : items.length - 1
          : (current + delta + items.length) % items.length;
      items[next]?.focus();
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      items[event.key === "Home" ? 0 : items.length - 1]?.focus();
    }
  };

  return (
    <>
      {active ? (
        <div
          data-testid="drag-preview"
          data-external={external ? "true" : undefined}
          className="pointer-events-none fixed z-[var(--z-tooltip)] flex max-w-[260px] items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[length:var(--text-sm)] text-[var(--text-primary)] opacity-95 shadow-[var(--shadow-md)]"
          style={{ left: x + 14, top: y + 14 }}
        >
          <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--accent)]">
            {previewKind === "folder" ? <FolderIcon size={16} /> : <FileIcon size={16} />}
          </span>
          <span className="truncate-1 font-medium">{previewName}</span>
          {previewCount > 1 ? (
            <span
              data-testid="drag-count-badge"
              className="ml-1 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[length:10px] font-bold text-[var(--accent-on)]"
            >
              {previewCount}
            </span>
          ) : null}
          <span className="sr-only" data-testid="drag-tooltip">
            {dragEffectLabel(effect, target)}
          </span>
          {target ? (
            <span
              className={`ml-1 shrink-0 rounded-[var(--radius-xs)] px-1 text-[length:var(--text-xs)] ${
                effect === "none"
                  ? "bg-[var(--danger-soft)] text-[var(--danger)]"
                  : "bg-[var(--accent-soft)] text-[var(--accent)]"
              }`}
            >
              {dragEffectLabel(effect, target)}
            </span>
          ) : null}
          {springStack.length > 0 ? (
            <span
              data-testid="spring-stack-badge"
              className="ml-1 flex items-center gap-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
            >
              <ScissorsIcon size={11} />
              {springStack.length}
            </span>
          ) : null}
        </div>
      ) : null}

      {rightDropMenu ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label={t("browser.drag.menuLabel")}
          onKeyDown={handleMenuKeyDown}
          data-testid="right-drag-menu"
          className="surface-popover fixed z-[var(--z-dropdown)] min-w-[220px] animate-pop-in p-1"
          style={{ left: Math.min(rightDropMenu.x, window.innerWidth - 236), top: rightDropMenu.y }}
        >
          <button
            type="button"
            role="menuitem"
            data-testid="right-drag-copy"
            className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[length:var(--text-md)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            onClick={() => chooseRightDrop("copy")}
          >
            {t("browser.drag.copyTo", {
              name:
                rightDropMenu.target.label || rightDropMenu.target.path || t("browser.drag.here"),
            })}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="right-drag-move"
            className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[length:var(--text-md)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            onClick={() => chooseRightDrop("move")}
          >
            {t("browser.drag.moveTo", {
              name:
                rightDropMenu.target.label || rightDropMenu.target.path || t("browser.drag.here"),
            })}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="right-drag-shortcut"
            className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[length:var(--text-md)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            onClick={() => chooseRightDrop("link")}
          >
            {t("browser.drag.linkTo", {
              name:
                rightDropMenu.target.label || rightDropMenu.target.path || t("browser.drag.here"),
            })}
          </button>
          <div className="my-1 h-px bg-[var(--border-subtle)]" />
          <button
            type="button"
            role="menuitem"
            data-testid="right-drag-cancel"
            className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[length:var(--text-md)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            onClick={cancelRightDrop}
          >
            {t("common.cancel")}
          </button>
        </div>
      ) : null}

      <Dialog
        open={Boolean(pendingTrash)}
        onOpenChange={(open) => {
          if (!open) cancelPendingTrash();
        }}
      >
        {pendingTrash ? (
          <DialogContent
            size="sm"
            title={t("browser.trash.confirmTitle")}
            description={t("browser.trash.confirmBody", { count: pendingTrash.sources.length })}
            tone="danger"
            icon={<TrashIcon size={18} />}
            data-testid="trash-confirm"
          >
            <DialogFooter>
              <Button variant="secondary" size="sm" onClick={cancelPendingTrash}>
                {t("browser.trash.cancel")}
              </Button>
              <Button
                variant="danger"
                size="sm"
                data-testid="trash-confirm-button"
                onClick={confirmPendingTrash}
              >
                {t("browser.trash.confirm")}
              </Button>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
