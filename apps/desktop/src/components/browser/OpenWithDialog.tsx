// Phase 6 Open With chooser: lists OS-registered apps for the file type and
// lets the user pick another executable as a fallback.

import { useEffect, useState } from "react";
import { Button, Dialog, DialogContent, Input } from "@/components/ui";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { OpenWithApp } from "@/lib/ipc/types";
import { useUiStore } from "@/stores/ui";

export function OpenWithDialog() {
  const path = useUiStore((state) => state.openWithPath);
  const close = useUiStore((state) => state.closeOpenWith);
  const [apps, setApps] = useState<OpenWithApp[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOther, setShowOther] = useState(false);
  const [program, setProgram] = useState("");
  const [resolvedPath, setResolvedPath] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setShowOther(false);
    setProgram("");
    setResolvedPath(null);
    setApps([]);
    void (async () => {
      try {
        let target = path;
        let name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
        if (path.startsWith("volume-entry:")) {
          const staged = await api.stageVolumeEntry(path);
          target = staged.path;
          name = staged.name;
        }
        if (!cancelled) {
          setDisplayName(name);
          setResolvedPath(target);
        }
        const list = await api.openWithApps(target);
        if (!cancelled) setApps(list);
      } catch (reason) {
        if (!cancelled) setError(toErrorEnvelope(reason).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path]);

  const name = displayName || (path ? (path.split(/[\\/]/).filter(Boolean).pop() ?? path) : "");

  const openApp = async (app: OpenWithApp) => {
    if (!path || !resolvedPath) return;
    if (app.id === "openas") {
      try {
        await api.openWithChooser(resolvedPath);
        close();
      } catch (reason) {
        setError(toErrorEnvelope(reason).message);
      }
      return;
    }
    try {
      await api.openWithApp(resolvedPath, app.id);
      close();
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    }
  };

  const openProgram = async () => {
    if (!resolvedPath || program.trim().length === 0) return;
    try {
      await api.openWithProgram(program.trim(), resolvedPath);
      close();
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    }
  };

  return (
    <Dialog
      open={path !== null}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("openWith.title")}
        description={t("openWith.description", { name })}
        size="sm"
        data-testid="open-with-dialog"
      >
        <div className="scroll-area flex max-h-[60vh] flex-col gap-2 overflow-auto px-5 py-4">
          {loading ? (
            <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
              {t("common.loading")}
            </p>
          ) : apps.length === 0 ? (
            <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
              {t("openWith.noApps")}
            </p>
          ) : (
            apps.map((app) => (
              <button
                key={app.id}
                type="button"
                data-testid={`open-with-app-${app.id}`}
                onClick={() => void openApp(app)}
                className="flex w-full cursor-pointer items-center justify-between rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left text-[length:var(--text-md)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="truncate-1">{app.name}</span>
                {app.isDefault ? (
                  <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    {t("getInfo.tabs.openWith")}
                  </span>
                ) : null}
              </button>
            ))
          )}
          {showOther ? (
            <div className="mt-2 flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3">
              <Input
                label={t("openWith.other")}
                data-testid="open-with-program"
                inputSize="sm"
                value={program}
                placeholder={t("openWith.programPlaceholder")}
                onChange={(event) => setProgram(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void openProgram();
                  }
                }}
              />
              <div className="flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setShowOther(false)}>
                  {t("common.cancel")}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="open-with-program-submit"
                  disabled={program.trim().length === 0}
                  onClick={() => void openProgram()}
                >
                  {t("openWith.open")}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="subtle"
              size="sm"
              className="mt-1 self-start"
              data-testid="open-with-other"
              onClick={() => setShowOther(true)}
            >
              {t("openWith.other")}
            </Button>
          )}
          {error ? (
            <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <Button variant="secondary" size="sm" onClick={close}>
            {t("common.close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
