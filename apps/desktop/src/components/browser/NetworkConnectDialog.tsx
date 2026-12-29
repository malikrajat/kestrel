// Phase 10 Connect to Server / Map Network Drive dialog. Credentials stay in
// memory for the request only; optional persistence is delegated to the OS
// credential store / keyring by the backend.

import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  Input,
  Select,
  Spinner,
} from "@/components/ui";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import { useBrowserStore } from "@/stores/browser";
import { useNetworkStore } from "@/stores/network";
import { usePlatformStore } from "@/stores/platform";
import { useUiStore } from "@/stores/ui";

function chooseFreeLetter(used: Set<string>): string {
  for (const letter of "DEFGHIJKLMNOPQRSTUVWXYZ") {
    if (!used.has(letter)) return `${letter}:`;
  }
  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    if (!used.has(letter)) return `${letter}:`;
  }
  return "";
}

export function NetworkConnectDialog() {
  const dialog = useUiStore((state) => state.networkDialog);
  const close = useUiStore((state) => state.closeNetworkDialog);
  const capabilities = usePlatformStore((state) => state.capabilities);
  const drives = useNetworkStore((state) => state.drives);
  const [uri, setUri] = useState("");
  const [driveLetter, setDriveLetter] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [bookmark, setBookmark] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);

  const open = dialog !== null;
  const mode = dialog?.mode ?? "connect";
  const isWindows = capabilities?.platform === "windows";
  const isMac = capabilities?.platform === "macos";
  const mapMode = mode === "map" && capabilities?.supportsMapNetworkDrive === true;
  const showDriveLetter = capabilities?.supportsMapNetworkDrive === true && mode === "map";

  const usedLetters = useMemo(() => {
    const used = new Set<string>();
    for (const drive of drives) {
      const letter = /^([A-Za-z]):/.exec(drive.mountLabel || drive.mountPoint);
      if (letter?.[1]) used.add(letter[1].toUpperCase());
    }
    return used;
  }, [drives]);

  const letterOptions = useMemo(() => {
    const options = Array.from("DEFGHIJKLMNOPQRSTUVWXYZ")
      .filter((letter) => !usedLetters.has(letter))
      .map((letter) => ({ value: `${letter}:`, label: `${letter}:` }));
    return [{ value: "", label: t("network.noDriveLetter") }, ...options];
  }, [usedLetters]);

  useEffect(() => {
    if (!dialog) return;
    setUri(dialog.uri ?? "");
    setDriveLetter(dialog.mode === "map" ? chooseFreeLetter(usedLetters) : "");
    setUsername("");
    setPassword("");
    setRemember(false);
    setBookmark(true);
    setBusy(false);
    setError(null);
    setErrorDetail(null);
  }, [dialog, usedLetters]);

  if (!dialog) return null;

  const submit = async () => {
    const target = uri.trim();
    if (!target) {
      setError(t("network.uriRequired"));
      setErrorDetail(null);
      return;
    }
    if (mapMode && !driveLetter) {
      setError(t("network.driveLetterRequired"));
      setErrorDetail(null);
      return;
    }
    setBusy(true);
    setError(null);
    setErrorDetail(null);
    try {
      const connection = await useNetworkStore.getState().connectNetwork({
        uri: target,
        driveLetter: mapMode ? driveLetter : null,
        username: username.trim() || null,
        password: password || null,
        remember,
        bookmark,
      });
      setPassword("");
      if (bookmark) {
        const browser = useBrowserStore.getState();
        const existing = browser.favorites;
        if (!existing.some((favorite) => favorite.path === connection.localPath)) {
          const name =
            connection.uri.replace(/\/+$/, "").split(/[\\/]/).filter(Boolean).pop() ??
            connection.localPath;
          try {
            const saved = await api.setFavorites([
              {
                id: connection.localPath,
                path: connection.localPath,
                name,
                kind: "folder",
              },
              ...existing,
            ]);
            useBrowserStore.setState({ favorites: saved });
          } catch {
            // Bookmarking is best-effort; the connection itself succeeded.
          }
        }
      }
      const browser = useBrowserStore.getState();
      const location = {
        provider: "local" as const,
        path: connection.localPath,
        display: connection.display,
      };
      if (browser.activeTabId) {
        void browser.navigate(browser.activeTabId, location, { recordRecent: true });
      } else {
        browser.createTab(location, { activate: true });
      }
      close();
    } catch (reason) {
      const envelope = toErrorEnvelope(reason);
      setError(envelope.message);
      setErrorDetail(envelope.detail ?? null);
    } finally {
      setBusy(false);
    }
  };

  const title = mapMode ? t("network.mapDialogTitle") : t("network.connectDialogTitle");
  const description = mapMode ? t("network.mapDialogSubtitle") : t("network.connectDialogSubtitle");

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        title={title}
        description={description}
        size="md"
        data-testid="network-connect-dialog"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="scroll-area flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-5 py-4"
        >
          {error ? (
            <div
              role="alert"
              data-testid="network-connect-error"
              className="rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--bg-surface)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--danger)]"
            >
              <p className="font-medium">{error}</p>
              {errorDetail ? (
                <p className="mt-1 break-words text-[length:var(--text-xs)] opacity-80">
                  {errorDetail}
                </p>
              ) : null}
            </div>
          ) : null}

          <Input
            label={mapMode ? t("network.folderPath") : t("network.serverAddress")}
            data-testid="network-uri-input"
            placeholder={
              isWindows
                ? t("network.uriPlaceholderWindows")
                : t("phase14.providers.networkPlaceholder")
            }
            hint={mapMode ? t("network.folderPathHint") : t("network.addressHint")}
            value={uri}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              setUri(event.target.value);
              setError(null);
            }}
          />

          {showDriveLetter ? (
            <Select
              label={t("network.driveLetter")}
              value={driveLetter}
              onValueChange={(value) => {
                setDriveLetter(value);
                setError(null);
              }}
              options={letterOptions}
              disabled={busy}
            />
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label={t("network.username")}
              data-testid="network-username-input"
              value={username}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setUsername(event.target.value)}
            />
            <Input
              label={t("network.password")}
              data-testid="network-password-input"
              type="password"
              value={password}
              disabled={busy}
              autoComplete="off"
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-2.5">
            <Checkbox
              data-testid="network-remember"
              label={
                isWindows
                  ? t("network.rememberWindows")
                  : isMac
                    ? t("network.rememberMac")
                    : t("network.rememberLinux")
              }
              description={
                isWindows
                  ? t("network.rememberWindowsHint")
                  : isMac
                    ? t("network.rememberMacHint")
                    : t("network.rememberLinuxHint")
              }
              checked={remember}
              disabled={busy}
              onCheckedChange={(checked) => setRemember(checked === true)}
            />
            <Checkbox
              data-testid="network-bookmark"
              label={t("network.bookmark")}
              checked={bookmark}
              disabled={busy}
              onCheckedChange={(checked) => setBookmark(checked === true)}
            />
          </div>

          <p
            data-testid="network-security-note"
            className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          >
            {isWindows
              ? t("network.securityWindows")
              : isMac
                ? t("network.securityMac")
                : t("network.securityLinux")}
          </p>

          <div className="flex items-center justify-end gap-2 pt-1">
            <DialogClose asChild>
              <Button size="sm" variant="secondary" disabled={busy}>
                {t("common.cancel")}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              size="sm"
              variant="primary"
              data-testid="network-connect-submit"
              disabled={busy || !uri.trim() || (mapMode && !driveLetter)}
            >
              {busy ? <Spinner size={12} /> : null}
              {mapMode ? t("network.mapAction") : t("network.connectAction")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
