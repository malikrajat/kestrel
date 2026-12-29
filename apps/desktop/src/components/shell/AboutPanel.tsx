import { useEffect, useState } from "react";
import {
  AlertCircleIcon,
  CheckIcon,
  DatabaseIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderIcon,
  GitHubIcon,
  GlobeIcon,
  HeartIcon,
  KestrelLogo,
  MailIcon,
  RefreshIcon,
  StoreIcon,
} from "@/components/icons";
import { Banner, Button, Input, Select, Spinner, Switch } from "@/components/ui";
import { formatBytes, formatDate, t } from "@/i18n";
import { DEVELOPER_PROFILE } from "@/lib/developerProfile";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { AppInfo, Settings, UpdateInfo } from "@/lib/ipc/types";
import { openSponsorPage } from "@/lib/sponsor";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUpdatesStore } from "@/stores/updates";

function isValidRepository(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  if (trimmed !== value) return false;
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(trimmed)) return false;
  return !trimmed.split("/").some((part) => part === "." || part === "..");
}

function appInfoWithRepository(appInfo: AppInfo, repository: string): AppInfo {
  const githubRepo = repository.trim();
  const repositoryUrl = githubRepo ? `https://github.com/${githubRepo}` : null;
  return {
    ...appInfo,
    githubRepo,
    repositoryUrl,
    releasesUrl: repositoryUrl ? `${repositoryUrl}/releases` : null,
    issuesUrl: repositoryUrl ? `${repositoryUrl}/issues/new/choose` : null,
  };
}

function UpdateDetails({ update }: { update: UpdateInfo }) {
  const size =
    update.asset && update.asset.sizeBytes > 0 ? formatBytes(update.asset.sizeBytes) : "";
  return (
    <div className="space-y-1 text-[length:var(--text-xs)]">
      <p className="font-semibold text-[var(--text-primary)]">{update.name}</p>
      {update.asset ? (
        <p className="text-selectable break-all text-[var(--text-secondary)]">
          {t("updates.assetLine", {
            fileName: update.asset.name,
            size: size || `${update.asset.sizeBytes} B`,
          })}
        </p>
      ) : null}
      {update.notes ? (
        <pre className="text-selectable max-h-36 overflow-auto whitespace-pre-wrap rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-[family-name:var(--font-ui)] text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {update.notes}
        </pre>
      ) : null}
    </div>
  );
}

export function AboutPanel() {
  const settings = useSettingsStore((state) => state.settings);
  const appInfo = useSettingsStore((state) => state.appInfo);
  const saving = useSettingsStore((state) => state.saving);
  const mutate = useSettingsStore((state) => state.mutate);
  const setAppInfo = useSettingsStore((state) => state.setAppInfo);

  const phase = useUpdatesStore((state) => state.phase);
  const result = useUpdatesStore((state) => state.result);
  const error = useUpdatesStore((state) => state.error);
  const progress = useUpdatesStore((state) => state.progress);
  const downloadResult = useUpdatesStore((state) => state.downloadResult);
  const checkForUpdates = useUpdatesStore((state) => state.check);
  const downloadUpdate = useUpdatesStore((state) => state.downloadUpdate);
  const installUpdate = useUpdatesStore((state) => state.installUpdate);
  const openReleaseNotes = useUpdatesStore((state) => state.openReleaseNotes);
  const openStore = useUpdatesStore((state) => state.openStore);

  const pushError = useToastStore((state) => state.pushError);
  const [repoDraft, setRepoDraft] = useState(settings?.updates.repository ?? "");
  const [repoError, setRepoError] = useState<string | null>(null);
  const [repoSaved, setRepoSaved] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);

  const storedRepository = settings?.updates.repository ?? "";
  useEffect(() => {
    setRepoDraft(storedRepository);
    setRepoError(null);
    setRepoSaved(false);
  }, [storedRepository]);

  if (!settings || !appInfo) return null;

  const updates = settings.updates;
  const update = result?.update ?? null;
  const busy = phase === "checking" || phase === "downloading" || phase === "installing";
  const repoDirty = repoDraft !== updates.repository;
  const repoValid = isValidRepository(repoDraft);
  const lastCheckedMs = result?.checkedAtMs ?? updates.lastCheckedMs ?? null;

  const openLink = async (url: string) => {
    try {
      await api.openExternalUrl(url);
    } catch (err) {
      pushError(toErrorEnvelope(err));
    }
  };

  const saveRepository = async () => {
    const trimmed = repoDraft.trim();
    if (!isValidRepository(repoDraft)) {
      setRepoError(t("settings.about.repositoryInvalid"));
      return;
    }
    const ok = await mutate((current: Settings) => ({
      ...current,
      updates: { ...current.updates, repository: trimmed },
    }));
    if (ok) {
      setRepoError(null);
      setRepoSaved(true);
      setAppInfo(appInfoWithRepository(appInfo, trimmed));
    }
  };

  const exportDiagnostics = async () => {
    setExporting(true);
    try {
      const exportResult = await api.exportDiagnostics();
      setLastExportPath(exportResult.path);
    } catch (err) {
      pushError(toErrorEnvelope(err));
    } finally {
      setExporting(false);
    }
  };

  const openLogsFolder = async () => {
    try {
      await api.openLogsFolder();
    } catch (err) {
      pushError(toErrorEnvelope(err));
    }
  };

  const renderUpdateStatus = () => {
    if (phase === "checking") {
      return (
        <p className="flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          <Spinner size={12} /> {t("settings.about.checking")}
        </p>
      );
    }
    if (phase === "error" && error) {
      return (
        <Banner
          tone="danger"
          title={t("updates.checkFailedTitle")}
          actions={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void checkForUpdates({ manual: true })}
            >
              {t("common.retry")}
            </Button>
          }
        >
          {error.message} ({error.code})
          {error.detail ? (
            <span className="block break-words opacity-80">{error.detail}</span>
          ) : null}
        </Banner>
      );
    }
    if (phase === "not-configured") {
      return (
        <Banner tone="info" title={t("updates.notConfiguredTitle")}>
          {t("settings.about.notConfigured")}
        </Banner>
      );
    }
    if (
      (phase === "available" ||
        phase === "downloading" ||
        phase === "ready" ||
        phase === "installing") &&
      update
    ) {
      const percent = progress?.percent ?? null;
      return (
        <div
          data-testid="about-update-available"
          className="space-y-2 rounded-[var(--radius-md)] border border-[var(--accent)]/30 bg-[var(--accent-soft)] p-3"
        >
          <div className="flex items-start gap-2">
            <span className="mt-0.5 shrink-0 text-[var(--accent)]">
              {appInfo.packaged ? <StoreIcon size={16} /> : <DownloadIcon size={16} />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                {appInfo.packaged
                  ? t("settings.about.updateAvailableStore", { version: update.version })
                  : t("settings.about.updateAvailable", { version: update.version })}
              </p>
              <UpdateDetails update={update} />
            </div>
          </div>
          {phase === "downloading" ? (
            <div className="space-y-1">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-150"
                  style={{ width: `${percent ?? 15}%` }}
                />
              </div>
              <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {t("settings.about.downloading", {
                  fileName: progress?.fileName ?? update.asset?.name ?? update.name,
                })}
                {percent !== null ? ` · ${t("settings.about.downloadPercent", { percent })}` : ""}
              </p>
            </div>
          ) : null}
          {phase === "ready" && downloadResult ? (
            <p className="flex items-center gap-1.5 text-[length:var(--text-xs)] text-[var(--success)]">
              <CheckIcon size={13} />
              {t("settings.about.downloadReady", { size: formatBytes(downloadResult.bytes) })}
            </p>
          ) : null}
          {phase === "installing" ? (
            <p className="flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              <Spinner size={12} /> {t("settings.about.installing")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-1.5">
            {appInfo.packaged ? (
              <Button size="sm" variant="primary" onClick={() => void openStore()}>
                <StoreIcon size={13} /> {t("settings.about.openStore")}
              </Button>
            ) : phase === "ready" && downloadResult ? (
              <Button size="sm" variant="primary" onClick={() => void installUpdate()}>
                <DownloadIcon size={13} /> {t("settings.about.installUpdate")}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                disabled={!update.asset || phase === "downloading" || phase === "installing"}
                onClick={() => void downloadUpdate()}
              >
                {phase === "downloading" || phase === "installing" ? (
                  <Spinner size={12} />
                ) : (
                  <DownloadIcon size={13} />
                )}
                {phase === "installing"
                  ? t("settings.about.installing")
                  : t("settings.about.downloadUpdate")}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => void openReleaseNotes()}>
              <ExternalLinkIcon size={12} /> {t("settings.about.releaseNotes")}
            </Button>
          </div>
        </div>
      );
    }
    if (phase === "up-to-date" && result) {
      return (
        <Banner
          tone="success"
          title={t("settings.about.upToDate", { version: result.currentVersion })}
        >
          {t("settings.about.noTelemetry")}
        </Banner>
      );
    }
    return null;
  };

  return (
    <div className="flex max-w-[640px] flex-col gap-4 text-[length:var(--text-sm)]">
      <section
        data-testid="about-hero"
        className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
      >
        <div className="flex items-start gap-3">
          <KestrelLogo size={52} className="shrink-0 drop-shadow-sm" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[length:var(--text-lg)] font-semibold text-[var(--text-primary)]">
                {appInfo.name}
              </h3>
              <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[length:var(--text-xs)] font-medium text-[var(--accent)]">
                v{appInfo.version}
              </span>
              <span className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {appInfo.license}
              </span>
            </div>
            <p className="mt-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
              {t("settings.about.tagline")}
            </p>
            <p className="mt-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("settings.about.builtBy", { developer: appInfo.developer })}
            </p>
            {appInfo.globalShortcut ? (
              <p
                data-testid="about-global-shortcut"
                className="mt-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
              >
                {t("settings.about.globalShortcut", { shortcut: appInfo.globalShortcut })}
              </p>
            ) : null}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            data-testid="about-website-link"
            onClick={() => void openLink(appInfo.websiteUrl)}
          >
            <GlobeIcon size={13} />
            {t("settings.about.websiteLink")}
            <ExternalLinkIcon size={11} />
          </Button>
          {appInfo.repositoryUrl ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void openLink(appInfo.repositoryUrl ?? "")}
            >
              <GitHubIcon size={13} />
              {t("settings.about.repositoryLink")}
              <ExternalLinkIcon size={11} />
            </Button>
          ) : null}
          {appInfo.issuesUrl ? (
            <Button
              size="sm"
              variant="subtle"
              onClick={() => void openLink(appInfo.issuesUrl ?? "")}
            >
              {t("settings.about.reportBug")}
            </Button>
          ) : null}
        </div>
      </section>

      <section
        data-testid="about-sponsor"
        className="flex flex-wrap items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--sponsor-border)] bg-[var(--sponsor-soft)] p-4"
      >
        <span
          aria-hidden="true"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--sponsor-ink)] shadow-[var(--shadow-sm)]"
        >
          <HeartIcon size={17} />
        </span>
        <div className="min-w-[220px] flex-1">
          <h3 className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
            {t("settings.about.sponsorHeading")}
          </h3>
          <p className="mt-1 text-[length:var(--text-xs)] leading-4 text-[var(--text-secondary)]">
            {t("settings.about.sponsorNote")}
          </p>
          <div className="mt-2.5">
            <Button
              size="sm"
              variant="sponsor"
              data-testid="about-sponsor-button"
              onClick={() => void openSponsorPage()}
            >
              <HeartIcon size={13} />
              {t("settings.about.sponsorButton")}
              <ExternalLinkIcon size={11} />
            </Button>
          </div>
        </div>
      </section>

      <section
        data-testid="about-developer"
        className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
      >
        <div className="flex flex-wrap items-start gap-3">
          <div
            aria-hidden="true"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[length:var(--text-md)] font-semibold text-[var(--accent)]"
          >
            RM
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[length:var(--text-lg)] font-semibold text-[var(--text-primary)]">
                {DEVELOPER_PROFILE.name}
              </h3>
              <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[length:var(--text-xs)] font-medium text-[var(--accent)]">
                {t("settings.about.developer.badge")}
              </span>
            </div>
            <p className="mt-0.5 text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]">
              {DEVELOPER_PROFILE.role} · {DEVELOPER_PROFILE.headline}
            </p>
            <p className="mt-0.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("settings.about.developer.location")} · {DEVELOPER_PROFILE.availability}
            </p>
          </div>
        </div>
        <p className="mt-3 text-[length:var(--text-sm)] leading-5 text-[var(--text-secondary)]">
          {DEVELOPER_PROFILE.summary}
        </p>
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {DEVELOPER_PROFILE.highlights.map((highlight) => (
            <li
              key={highlight}
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              {highlight}
            </li>
          ))}
        </ul>
        <ul
          className="mt-3 flex flex-wrap gap-1.5"
          aria-label={t("settings.about.developer.heading")}
        >
          {DEVELOPER_PROFILE.coreStack.map((skill) => (
            <li
              key={skill}
              className="rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] font-medium text-[var(--text-tertiary)]"
            >
              {skill}
            </li>
          ))}
        </ul>
        <h4 className="mb-2 mt-4 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("settings.about.developer.reachOut")}
        </h4>
        <div className="flex flex-wrap gap-1.5">
          {DEVELOPER_PROFILE.links.map((link) => {
            const isMail = link.id === "email";
            const isGitHub = link.id === "github";
            const isWeb = link.id === "portfolio";
            return (
              <Button
                key={link.id}
                size="sm"
                variant={isWeb ? "primary" : "secondary"}
                data-testid={`about-developer-link-${link.id}`}
                title={t(link.descriptionKey)}
                onClick={() => void openLink(link.url)}
              >
                {isMail ? (
                  <MailIcon size={13} />
                ) : isGitHub ? (
                  <GitHubIcon size={13} />
                ) : (
                  <GlobeIcon size={13} />
                )}
                {link.label}
                {!isMail ? <ExternalLinkIcon size={11} /> : null}
              </Button>
            );
          })}
        </div>
      </section>

      <section
        data-testid="about-updates"
        className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
            {t("settings.about.updatesHeading")}
          </h3>
          <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("settings.about.noTelemetry")}
          </span>
        </div>
        {appInfo.packaged ? (
          <Banner tone="info" className="mb-3">
            {t("settings.about.storeManaged")}
          </Banner>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label={t("settings.about.updateChannel")}
            value={updates.channel}
            onValueChange={(value) =>
              void mutate((current) => ({
                ...current,
                updates: { ...current.updates, channel: value as "stable" | "beta" },
              }))
            }
            options={[
              { value: "stable", label: t("settings.about.channelStable") },
              { value: "beta", label: t("settings.about.channelBeta") },
            ]}
          />
          <div className="flex flex-col justify-end gap-1.5">
            <Switch
              label={t("settings.about.autoCheck")}
              checked={updates.autoCheck}
              onCheckedChange={(checked) =>
                void mutate((current) => ({
                  ...current,
                  updates: { ...current.updates, autoCheck: checked },
                }))
              }
            />
          </div>
        </div>
        <div className="mt-3 flex items-end gap-2">
          <Input
            label={t("settings.about.repositoryLabel")}
            value={repoDraft}
            onChange={(event) => {
              setRepoDraft(event.target.value);
              setRepoError(null);
              setRepoSaved(false);
            }}
            placeholder={t("about.repositoryPlaceholder")}
            hint={t("settings.about.repositoryHint")}
            error={
              repoError ??
              (repoDirty && !repoValid ? t("settings.about.repositoryInvalid") : undefined)
            }
            inputSize="sm"
            className="flex-1"
            spellCheck={false}
          />
          <Button
            size="sm"
            variant="secondary"
            className="mb-5"
            disabled={!repoDirty || !repoValid || saving}
            onClick={() => void saveRepository()}
          >
            {t("settings.about.saveRepository")}
          </Button>
        </div>
        {repoSaved ? (
          <p className="mb-1 flex items-center gap-1 text-[length:var(--text-xs)] text-[var(--success)]">
            <CheckIcon size={12} /> {t("settings.about.repositorySaved")}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => void checkForUpdates({ manual: true })}
          >
            {busy ? <Spinner size={12} /> : <RefreshIcon size={13} />}
            {t("settings.about.checkNow")}
          </Button>
          <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {lastCheckedMs
              ? t("settings.about.lastChecked", { time: formatDate(lastCheckedMs) })
              : t("settings.about.neverChecked")}
          </span>
        </div>
        <div className="mt-3 space-y-2">{renderUpdateStatus()}</div>
        <p className="mt-3 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("settings.about.updateNote")}
        </p>
      </section>

      <section
        data-testid="about-diagnostics"
        className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
      >
        <h3 className="mb-1.5 text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
          {t("settings.about.diagnosticsHeading")}
        </h3>
        <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {t("settings.about.errorLoggingNote")}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void exportDiagnostics()}
            disabled={exporting}
          >
            {exporting ? <Spinner size={12} /> : <DatabaseIcon size={13} />}
            {t("settings.advanced.exportDiagnostics")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void openLogsFolder()}>
            <FolderIcon size={13} />
            {t("settings.about.openLogsFolder")}
          </Button>
        </div>
        {lastExportPath ? (
          <p className="text-selectable mt-2 break-all text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("settings.about.lastExport")}: {lastExportPath}
          </p>
        ) : null}
        <p className="text-selectable mt-1 flex items-start gap-1 break-all text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          <AlertCircleIcon size={12} className="mt-0.5 shrink-0" />
          {t("settings.about.logsFolder")}: {appInfo.paths.logDir}
        </p>
      </section>

      <section
        data-testid="about-cloud-note"
        className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
      >
        <h3 className="mb-1.5 text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
          {t("settings.about.cloudHeading")}
        </h3>
        <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {t("settings.about.cloudNote")}
        </p>
        <p className="mt-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {t("settings.about.icloudNote")}
        </p>
      </section>

      <section className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <h3 className="mb-2 text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
          {t("settings.about.environment")}
        </h3>
        <dl className="grid grid-cols-[150px_1fr] gap-x-4 gap-y-1.5 text-[length:var(--text-xs)]">
          {[
            [
              t("settings.about.version"),
              `${appInfo.name} ${appInfo.version}${appInfo.buildSha ? ` (${appInfo.buildSha.slice(0, 8)})` : ""}`,
            ],
            [t("settings.about.bundleId"), appInfo.bundleId],
            [t("settings.about.platform"), `${appInfo.os} / ${appInfo.arch}`],
            [
              t("settings.about.installType"),
              appInfo.packaged ? t("settings.about.storeBuild") : t("settings.about.standardBuild"),
            ],
            [t("settings.about.portable"), String(appInfo.portable)],
            [t("settings.about.licenseLabel"), appInfo.license],
            [t("settings.about.dataFolder"), appInfo.paths.dataDir],
            [t("settings.about.configFolder"), appInfo.paths.configDir],
          ].map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-[var(--text-secondary)]">{label}</dt>
              <dd className="text-selectable break-all font-[var(--font-mono)] text-[var(--text-primary)]">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
