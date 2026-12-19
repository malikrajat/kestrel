// Phase 14.05 "Move to…" / "Copy to…" destination picker.

import { useEffect, useMemo, useState } from "react";
import { Button, Dialog, DialogContent, Input, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { toErrorEnvelope } from "@/lib/ipc/client";
import { useBrowserStore } from "@/stores/browser";
import { startOperation } from "@/stores/operations";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function parentFolder(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index > 0 ? trimmed.slice(0, index) : trimmed;
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

export function CopyMoveDialog() {
  const request = useUiStore((state) => state.copyMoveTo);
  const close = useUiStore((state) => state.closeCopyMoveTo);
  const favorites = useBrowserStore((state) => state.favorites);
  const standardLocations = useBrowserStore((state) => state.standardLocations);
  const settings = useSettingsStore((state) => state.settings);
  const [destination, setDestination] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!request) return;
    setDestination(request.paths[0] ? parentFolder(request.paths[0]) : "");
    setError(null);
    setBusy(false);
  }, [request]);

  const suggestions = useMemo(() => {
    const entries: { label: string; path: string }[] = [];
    for (const favorite of favorites) {
      if (favorite.kind === "folder") entries.push({ label: favorite.name, path: favorite.path });
    }
    for (const location of standardLocations) {
      entries.push({ label: location.label, path: location.path });
    }
    for (const bookmark of settings?.extras?.bookmarks ?? []) {
      if (bookmark.location.provider === "local") {
        entries.push({ label: bookmark.name, path: bookmark.location.path });
      }
    }
    const seen = new Set<string>();
    return entries.filter((entry) => {
      if (!entry.path || seen.has(entry.path)) return false;
      seen.add(entry.path);
      return true;
    });
  }, [favorites, standardLocations, settings?.extras?.bookmarks]);

  if (!request) return null;
  const isMove = request.mode === "move";

  const submit = async () => {
    const target = destination.trim();
    if (!target) {
      setError(t("phase14.copyMove.destinationRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const job = await startOperation({
        kind: isMove ? "move" : "copy",
        sources: request.paths,
        destination: target,
      });
      if (job) {
        useToastStore.getState().push({
          title: t(isMove ? "phase14.copyMove.moveStarted" : "phase14.copyMove.copyStarted", {
            count: request.paths.length,
            destination: target,
          }),
          tone: "success",
          durationMs: 2600,
        });
        close();
      }
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={isMove ? t("phase14.copyMove.moveTo") : t("phase14.copyMove.copyTo")}
        description={t("phase14.copyMove.description", {
          count: request.paths.length,
          name: baseName(request.paths[0] ?? ""),
        })}
        size="md"
        data-testid="copy-move-dialog"
      >
        <div className="flex flex-col gap-3 px-5 py-4">
          <Input
            label={t("phase14.copyMove.destination")}
            data-testid="copy-move-destination"
            value={destination}
            onChange={(event) => setDestination(event.target.value)}
          />
          {suggestions.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {suggestions.slice(0, 10).map((item) => (
                <button
                  key={item.path}
                  type="button"
                  data-testid={`copy-move-suggestion-${item.label}`}
                  onClick={() => setDestination(item.path)}
                  title={item.path}
                  className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : null}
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
            data-testid="copy-move-submit"
            disabled={busy}
            onClick={() => void submit()}
          >
            {busy ? <Spinner size={12} /> : null}
            {isMove ? t("phase14.copyMove.move") : t("phase14.copyMove.copy")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
