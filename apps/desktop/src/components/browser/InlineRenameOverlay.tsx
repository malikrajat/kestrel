// Phase 6 inline rename editor rendered over the active item in any view
// (Details, Icons, Tiles, Content, List, Columns, Gallery and Tag view).
// Anchors to `[data-entry-label]` inside the item row; operations are routed
// through the real operation engine so validation, conflicts and undo/redo
// behave identically everywhere.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Dialog, DialogContent } from "@/components/ui";
import { t } from "@/i18n";
import { useRenameStore } from "@/stores/rename";

interface AnchorRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function findAnchor(entryId: string, tabId: string): AnchorRect | null {
  const workspace = document.querySelector<HTMLElement>(
    `[data-testid="browser-workspace"] [data-tab-id="${CSS.escape(tabId)}"], [data-testid="browser-workspace"]`,
  );
  if (!workspace) return null;
  const candidates = Array.from(
    workspace.querySelectorAll<HTMLElement>(`[data-entry-id="${CSS.escape(entryId)}"]`),
  );
  const row =
    candidates.find((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1;
    }) ?? candidates[0];
  if (!row) return null;
  const label = row.querySelector<HTMLElement>("[data-entry-label]");
  const target = label ?? row;
  const rect = target.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  if (label) {
    return {
      left: rect.left - 2,
      top: rect.top - 1,
      width: Math.max(120, rect.width + 32),
      height: Math.max(22, rect.height + 2),
    };
  }
  const rowRect = row.getBoundingClientRect();
  const compactRow = rowRect.height <= 44;
  return {
    left: compactRow ? rowRect.left + 30 : rowRect.left + 2,
    top: compactRow ? rowRect.top + 2 : rowRect.top + rowRect.height - 26,
    width: compactRow ? Math.max(140, rowRect.width - 44) : Math.max(120, rowRect.width - 6),
    height: compactRow ? rowRect.height - 4 : 24,
  };
}

function baseSelectionEnd(name: string, isFolder: boolean): number {
  if (isFolder) return name.length;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? dot : name.length;
}

export function InlineRenameOverlay() {
  const session = useRenameStore((state) => state.session);
  const pendingExtension = useRenameStore((state) => state.pendingExtension);
  const commitRename = useRenameStore((state) => state.commitRename);
  const cancelRename = useRenameStore((state) => state.cancelRename);
  const confirmExtensionChange = useRenameStore((state) => state.confirmExtensionChange);
  const dismissExtensionConfirm = useRenameStore((state) => state.dismissExtensionConfirm);
  const setSessionError = useRenameStore((state) => state.setSessionError);
  const [value, setValue] = useState(() => session?.initialName ?? "");
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  // Reset local value + selection whenever a new rename session starts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only reset when the target session identity changes, not on every store update
  useEffect(() => {
    if (!session) {
      setValue("");
      setConfirmOpen(false);
      return;
    }
    setValue(session.initialName);
    valueRef.current = session.initialName;
    setConfirmOpen(false);
    const timer = window.setTimeout(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      const end = baseSelectionEnd(session.initialName, session.isFolder);
      input.setSelectionRange(0, end);
    }, 0);
    return () => window.clearTimeout(timer);
    // Only reset when the target session changes, not on every store update.
  }, [session?.tabId, session?.entryId, session?.isNew, session?.initialName, session?.isFolder]);

  // Keep the editor anchored to the item while the layout/scroll changes.
  useLayoutEffect(() => {
    if (!session) return;
    const update = () => {
      const next = findAnchor(session.entryId, session.tabId);
      setAnchor((previous) => {
        if (
          previous &&
          next &&
          previous.left === next.left &&
          previous.top === next.top &&
          previous.width === next.width &&
          previous.height === next.height
        ) {
          return previous;
        }
        return next;
      });
    };
    update();
    const raf = window.requestAnimationFrame(update);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const poll = window.setInterval(update, 250);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      window.clearInterval(poll);
    };
  }, [session]);

  // Focus the input after every commit attempt that keeps the editor open.
  useEffect(() => {
    if (session && !session.busy) {
      const input = inputRef.current;
      if (input && document.activeElement !== input) input.focus();
    }
  }, [session]);

  useEffect(() => {
    if (pendingExtension) setConfirmOpen(true);
  }, [pendingExtension]);

  // Click-away commits while editing (dialogs/menus excluded).
  useEffect(() => {
    if (!session) return;
    const handler = (event: PointerEvent) => {
      const state = useRenameStore.getState();
      if (!state.session || state.pendingExtension || state.session.busy) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest("[data-rename-overlay]") ||
        target?.closest("[data-testid='rename-extension-dialog']") ||
        target?.closest("[role='dialog']") ||
        target?.closest("[data-radix-popper-content-wrapper]")
      ) {
        return;
      }
      void state.commitRename(valueRef.current, { direction: null });
    };
    document.addEventListener("pointerdown", handler, true);
    return () => document.removeEventListener("pointerdown", handler, true);
  }, [session]);

  const submit = async (direction: "next" | "prev" | null) => {
    const active = sessionRef.current;
    if (!active || active.busy) return;
    if (composingRef.current) return;
    const raw = valueRef.current;
    const ok = await commitRename(raw, { direction });
    if (!ok) {
      const input = inputRef.current;
      if (input) input.focus();
    }
  };

  if (!session) return null;
  const position = anchor ?? { left: 120, top: 120, width: 220, height: 26 };

  return (
    <>
      {
        <div
          data-testid="inline-rename-overlay"
          data-rename-overlay="true"
          className="fixed z-[var(--z-tooltip)] flex flex-col"
          style={{
            left: position.left,
            top: position.top,
          }}
        >
          <input
            ref={inputRef}
            data-testid="inline-rename-input"
            aria-label={t("rename.label")}
            aria-invalid={session.error ? true : undefined}
            aria-describedby={session.error ? "inline-rename-error" : undefined}
            value={value}
            disabled={session.busy}
            spellCheck={false}
            autoComplete="off"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onChange={(event) => {
              setValue(event.target.value);
              if (session.error) setSessionError(null);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229) {
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                void submit(null);
              } else if (event.key === "Tab") {
                event.preventDefault();
                event.stopPropagation();
                void submit(event.shiftKey ? "prev" : "next");
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (session.busy) return;
                void cancelRename();
              } else if (event.key === "ContextMenu" || event.key === "F10") {
                event.stopPropagation();
              }
            }}
            style={{
              width: Math.max(140, position.width),
              height: Math.max(22, position.height),
            }}
            className="rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-elevated)] px-2 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-md)] outline-none disabled:opacity-60"
          />
          {session.error ? (
            <div
              id="inline-rename-error"
              role="alert"
              data-testid="inline-rename-error"
              className="mt-1 max-w-[320px] rounded-[var(--radius-xs)] border border-[var(--danger)] bg-[var(--bg-elevated)] px-2 py-1 text-[length:var(--text-xs)] text-[var(--danger)] shadow-[var(--shadow-md)]"
            >
              {session.error}
            </div>
          ) : null}
        </div>
      }

      <Dialog
        open={confirmOpen && pendingExtension !== null}
        onOpenChange={(open) => {
          if (!open) {
            setConfirmOpen(false);
            dismissExtensionConfirm();
          }
        }}
      >
        {pendingExtension ? (
          <DialogContent
            title={t("rename.extensionTitle")}
            description={t("rename.extensionBody", {
              from: session.initialName,
              to: pendingExtension.rawName,
            })}
            size="sm"
            data-testid="rename-extension-dialog"
          >
            <div className="flex justify-end gap-2 px-5 py-4">
              <Button
                variant="secondary"
                size="sm"
                data-testid="rename-extension-cancel"
                onClick={() => {
                  setConfirmOpen(false);
                  dismissExtensionConfirm();
                  window.setTimeout(() => inputRef.current?.focus(), 0);
                }}
              >
                {t("rename.keepEditing")}
              </Button>
              <Button
                variant="primary"
                size="sm"
                data-testid="rename-extension-confirm"
                onClick={() => {
                  setConfirmOpen(false);
                  void confirmExtensionChange();
                }}
              >
                {t("rename.changeExtension")}
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
