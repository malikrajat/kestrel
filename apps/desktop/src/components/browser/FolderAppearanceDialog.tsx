// Phase 14.08 folder icon/color palette dialog using the Phase 6
// folder-customization store.

import { useEffect, useState } from "react";
import { Button, Dialog, DialogContent, Input, Spinner } from "@/components/ui";
import { FOLDER_COLOR_OPTIONS } from "@/config/colors";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import { useBrowserStore } from "@/stores/browser";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

const COLORS = FOLDER_COLOR_OPTIONS;

const ICONS = ["", "★", "♥", "◆", "▲", "●", "✓", "!", "?", "⚑", "☁", "⌂"];

export function FolderAppearanceDialog() {
  const paths = useUiStore((state) => state.folderAppearancePaths);
  const close = useUiStore((state) => state.closeFolderAppearance);
  const [color, setColor] = useState("");
  const [icon, setIcon] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!paths) return;
    setColor("");
    setIcon("");
    setLabel("");
    setError(null);
    setBusy(false);
  }, [paths]);

  if (!paths) return null;

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const path of paths) {
        await api.setFolderCustomization(path, color || null, label.trim() || null, icon || null);
      }
      useToastStore.getState().push({
        title: t("phase14.appearance.applied", { count: paths.length }),
        tone: "success",
        durationMs: 2400,
      });
      const browser = useBrowserStore.getState();
      const active = browser.tabs.find((tab) => tab.id === browser.activeTabId);
      if (active && active.location.provider === "local") void browser.refresh(active.id);
      close();
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={paths !== null}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("phase14.appearance.title")}
        description={t("phase14.appearance.description", { count: paths.length })}
        size="md"
        data-testid="folder-appearance-dialog"
      >
        <div className="flex flex-col gap-4 px-5 py-4">
          <div>
            <p className="mb-1.5 text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]">
              {t("phase14.appearance.color")}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {COLORS.map((item) => (
                <button
                  key={item.value || "none"}
                  type="button"
                  data-testid={`folder-color-${item.value || "none"}`}
                  aria-label={t(item.labelKey)}
                  aria-pressed={color === item.value}
                  title={t(item.labelKey)}
                  onClick={() => setColor(item.value)}
                  className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-2 text-[length:10px] ${
                    color === item.value
                      ? "border-[var(--accent)] ring-2 ring-[var(--accent-soft)]"
                      : "border-[var(--border-subtle)]"
                  }`}
                  style={{ background: item.value || "var(--bg-subtle)" }}
                >
                  {item.value ? null : "∅"}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-1.5 text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]">
              {t("phase14.appearance.icon")}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {ICONS.map((glyph, index) => (
                <button
                  key={glyph || "none"}
                  type="button"
                  data-testid={`folder-icon-${index}`}
                  aria-label={
                    glyph
                      ? t("phase14.appearance.iconGlyph", { glyph })
                      : t("phase14.appearance.none")
                  }
                  aria-pressed={icon === glyph}
                  onClick={() => setIcon(glyph)}
                  className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border text-[length:var(--text-sm)] ${
                    icon === glyph
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {glyph || "∅"}
                </button>
              ))}
            </div>
          </div>
          <Input
            label={t("phase14.appearance.label")}
            data-testid="folder-label-input"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
          {error ? (
            <p className="text-[length:var(--text-xs)] text-[var(--danger)]">{error}</p>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <Button size="sm" variant="secondary" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            data-testid="folder-appearance-apply"
            disabled={busy}
            onClick={() => void apply()}
          >
            {busy ? <Spinner size={12} /> : null}
            {t("phase14.appearance.apply")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
