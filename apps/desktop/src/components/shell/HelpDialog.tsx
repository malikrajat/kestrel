// Phase 12.10 Help dialog (F1): keyboard shortcut cheat sheet, getting
// started/firewall/privacy guide, parity notes/known limitations, licenses and
// diagnostics actions.

import { useEffect, useMemo, useState } from "react";
import { ExternalLinkIcon, HeartIcon, InfoIcon } from "@/components/icons";
import { Banner, Button, Dialog, DialogContent, DialogFooter, Input } from "@/components/ui";
import { type MessageKey, t } from "@/i18n";
import { DEVELOPER_PROFILE } from "@/lib/developerProfile";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import { SHORTCUT_GROUPS } from "@/lib/shortcuts";
import { SPONSOR_URL } from "@/lib/sponsor";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

type HelpTab = "shortcuts" | "guide" | "parity";

export function HelpDialog() {
  const open = useUiStore((state) => state.helpOpen);
  const requestedTab = useUiStore((state) => state.helpTab);
  const closeHelp = useUiStore((state) => state.closeHelp);
  const openSettings = useUiStore((state) => state.openSettings);
  const appInfo = useSettingsStore((state) => state.appInfo);
  const settings = useSettingsStore((state) => state.settings);
  const [tab, setTab] = useState<HelpTab>("shortcuts");
  const [diagnosticsPath, setDiagnosticsPath] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) return;
    setDiagnosticsPath(null);
    setQuery("");
    setTab(requestedTab);
  }, [open, requestedTab]);

  const presetLabel =
    settings?.general.keyboardPreset === "macos-style"
      ? t("help.presetMac")
      : t("help.presetWindows");
  const overrideCount = settings?.extras?.keybindings?.length ?? 0;

  const filteredGroups = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return SHORTCUT_GROUPS;
    return SHORTCUT_GROUPS.map((group) => ({
      ...group,
      rows: group.rows.filter((row) => {
        const haystack = `${t(row.actionKey)} ${row.win} ${row.mac}`.toLowerCase();
        return haystack.includes(normalized);
      }),
    })).filter((group) => group.rows.length > 0);
  }, [query]);

  const copyDiagnostics = async () => {
    try {
      const result = await api.exportDiagnostics();
      setDiagnosticsPath(result.path);
      try {
        await navigator.clipboard?.writeText(result.path);
      } catch {
        // clipboard may be unavailable; the path is still shown
      }
      useToastStore.getState().push({
        title: t("help.diagnosticsCopied"),
        description: result.path,
        tone: "success",
        durationMs: 3000,
      });
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  };

  const openLogs = async () => {
    try {
      await api.openLogsFolder();
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  };

  const openDeveloperLink = async (url: string) => {
    try {
      await api.openExternalUrl(url);
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeHelp();
      }}
    >
      <DialogContent
        title={t("help.title")}
        description={t("help.description")}
        size="xl"
        className="h-[min(720px,90vh)]"
        tone="info"
        icon={<InfoIcon size={18} />}
        data-testid="help-dialog"
      >
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            role="tablist"
            aria-label={t("help.tabsLabel")}
            className="flex shrink-0 gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2"
            onKeyDown={(event) => {
              const order: HelpTab[] = ["shortcuts", "guide", "parity"];
              const current = order.indexOf(tab);
              let next = current;
              if (event.key === "ArrowRight") next = (current + 1) % order.length;
              else if (event.key === "ArrowLeft")
                next = (current - 1 + order.length) % order.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = order.length - 1;
              else return;
              event.preventDefault();
              const target = order[next] ?? "shortcuts";
              setTab(target);
              requestAnimationFrame(() => {
                document.getElementById(`help-tab-${target}`)?.focus();
              });
            }}
          >
            {(
              [
                ["shortcuts", "help.tabShortcuts"],
                ["guide", "help.tabGuide"],
                ["parity", "help.tabParity"],
              ] as [HelpTab, MessageKey][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`help-tab-${id}`}
                aria-selected={tab === id}
                aria-controls={`help-panel-${id}`}
                tabIndex={tab === id ? 0 : -1}
                data-testid={`help-tab-${id}`}
                onClick={() => setTab(id)}
                className={`h-[var(--control-height-sm)] cursor-pointer rounded-[var(--radius-md)] px-3 text-[length:var(--text-sm)] transition-colors ${
                  tab === id
                    ? "bg-[var(--accent-soft)] font-medium text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {t(label)}
              </button>
            ))}
          </div>

          <div
            className="scroll-area min-h-0 flex-1 overflow-auto px-5 py-4"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable view region owns keyboard navigation
            tabIndex={0}
            role="tabpanel"
            id={`help-panel-${tab}`}
            aria-labelledby={`help-tab-${tab}`}
          >
            {tab === "shortcuts" ? (
              <div data-testid="help-shortcuts" className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    aria-label={t("help.searchShortcuts")}
                    placeholder={t("help.searchShortcuts")}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    inputSize="sm"
                    className="min-w-[220px] flex-1"
                    data-testid="help-shortcuts-search"
                  />
                  <span
                    data-testid="help-current-preset"
                    className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                  >
                    {t("help.currentPreset", { preset: presetLabel })}
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="help-customize-shortcuts"
                    onClick={() => {
                      closeHelp();
                      openSettings("keybindings");
                    }}
                  >
                    {t("help.customizeShortcuts")}
                  </Button>
                </div>
                <Banner tone="info" title={t("help.systemShortcutsTitle")}>
                  {t("help.systemShortcutsNote")}
                </Banner>
                {overrideCount > 0 ? (
                  <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {t("help.overrideHint")}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ["F1", "help.shortcuts.thisHelp"],
                      ["Ctrl+,", "help.shortcuts.settings"],
                      ["Alt+P", "help.shortcuts.previewPane"],
                      ["Alt+Shift+P", "help.shortcuts.detailsPane"],
                      ["Alt+Shift+Space", "help.shortcuts.quickLookFullscreen"],
                      ["F11", "help.shortcuts.fullscreen"],
                    ] as [string, MessageKey][]
                  ).map(([keys, label]) => (
                    <span
                      key={keys}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                    >
                      <kbd className="font-[var(--font-mono)] text-[var(--text-primary)]">
                        {keys}
                      </kbd>
                      {t(label)}
                    </span>
                  ))}
                </div>
                {filteredGroups.length === 0 ? (
                  <p
                    data-testid="help-shortcuts-empty"
                    className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-center text-[length:var(--text-sm)] text-[var(--text-secondary)]"
                  >
                    {t("help.noShortcutMatches")}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    {filteredGroups.map((group) => (
                      <section
                        key={group.id}
                        data-testid={`help-shortcuts-group-${group.id}`}
                        className="flex flex-col gap-1.5"
                      >
                        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                          {t(group.headingKey)}
                        </h3>
                        <table className="w-full border-collapse text-[length:var(--text-xs)]">
                          <thead>
                            <tr className="text-left text-[var(--text-tertiary)]">
                              <th className="py-1 font-medium">{t("help.actionColumn")}</th>
                              <th className="py-1 font-medium">{t("help.windowsPreset")}</th>
                              <th className="py-1 font-medium">{t("help.macPreset")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {group.rows.map((row) => (
                              <tr
                                key={`${group.id}:${row.actionKey}:${row.win}`}
                                className="border-t border-[var(--border-subtle)] align-top"
                              >
                                <td className="py-1 pr-2 text-[var(--text-secondary)]">
                                  {t(row.actionKey)}
                                </td>
                                <td className="py-1 pr-2 font-[var(--font-mono)] text-[var(--text-primary)]">
                                  {row.win}
                                </td>
                                <td className="py-1 font-[var(--font-mono)] text-[var(--text-primary)]">
                                  {row.mac}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </section>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {tab === "guide" ? (
              <div data-testid="help-guide" className="flex max-w-[760px] flex-col gap-4">
                <section className="flex flex-col gap-1.5">
                  <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("help.guideGettingStartedTitle")}
                  </h3>
                  <ul className="list-disc space-y-1 pl-5 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                    <li>{t("help.guideGettingStarted1")}</li>
                    <li>{t("help.guideGettingStarted2")}</li>
                    <li>{t("help.guideGettingStarted3")}</li>
                    <li>{t("help.guideGettingStarted4")}</li>
                    <li>{t("help.guideGettingStarted5")}</li>
                  </ul>
                </section>
                <Banner tone="info" title={t("nearby.title")}>
                  {t("help.guideNearby")}
                </Banner>
                <section className="flex flex-col gap-1.5">
                  <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("help.guidePrivacyTitle")}
                  </h3>
                  <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                    {t("help.guidePrivacy")}
                  </p>
                </section>
                <section className="flex flex-col gap-1.5">
                  <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("help.guideActionsTitle")}
                  </h3>
                  <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                    {t("help.guideActions")}
                  </p>
                </section>
                <section className="flex flex-col gap-1.5">
                  <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("help.guideHomeTitle")}
                  </h3>
                  <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                    {t("help.guideHome")}
                  </p>
                </section>
                <section className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                      {t("help.diagnosticsTitle")}
                    </p>
                    <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                      {t("settings.advanced.diagnosticsHelp")}
                    </p>
                    {diagnosticsPath ? (
                      <p className="text-selectable break-all text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {diagnosticsPath}
                      </p>
                    ) : null}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="help-copy-diagnostics"
                    onClick={() => void copyDiagnostics()}
                  >
                    {t("help.copyDiagnostics")}
                  </Button>
                  <Button
                    size="sm"
                    variant="subtle"
                    data-testid="help-open-logs"
                    onClick={() => void openLogs()}
                  >
                    {t("help.openLogs")}
                  </Button>
                </section>
              </div>
            ) : null}

            {tab === "parity" ? (
              <div data-testid="help-parity" className="flex max-w-[760px] flex-col gap-4">
                <section className="flex flex-col gap-1.5">
                  <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("help.parityNotesTitle")}
                  </h3>
                  <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                    {t("help.parityNotesIntro")}
                  </p>
                  <ul className="list-disc space-y-1.5 pl-5 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                    <li>{t("help.parityItem1")}</li>
                    <li>{t("help.parityItem2")}</li>
                    <li>{t("help.parityItem3")}</li>
                    <li>{t("help.parityItem4")}</li>
                    <li>{t("help.parityItem5")}</li>
                    <li>{t("help.parityItem6")}</li>
                    <li>{t("help.parityItem7")}</li>
                    <li>{t("help.parityItem8")}</li>
                  </ul>
                </section>
                <section className="flex flex-col gap-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  <p className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("help.aboutTitle")}
                  </p>
                  <p>
                    {appInfo?.name ?? "Kestrel"} {appInfo?.version ?? ""} ·{" "}
                    {t("help.licenseLabel", { license: appInfo?.license ?? "MIT" })}
                  </p>
                  <p>{t("help.thirdPartyNote")}</p>
                  <p>
                    {t("help.developerLine", {
                      developer: appInfo?.developer ?? DEVELOPER_PROFILE.name,
                      portfolio: appInfo?.portfolioUrl ?? "https://rajatmalik.dev",
                    })}
                  </p>
                  <p className="mt-1">{DEVELOPER_PROFILE.summary}</p>
                  <p>
                    {t("help.websiteLine", {
                      website: appInfo?.websiteUrl ?? "https://kestrel.rajatmalik.dev",
                    })}
                  </p>
                  <p>{t("settings.about.sponsorNote")}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="help-website"
                      onClick={() =>
                        void openDeveloperLink(
                          appInfo?.websiteUrl ?? "https://kestrel.rajatmalik.dev",
                        )
                      }
                    >
                      kestrel.rajatmalik.dev
                    </Button>
                    <Button
                      size="sm"
                      variant="sponsor"
                      data-testid="help-sponsor"
                      onClick={() => void openDeveloperLink(SPONSOR_URL)}
                    >
                      <HeartIcon size={13} />
                      {t("settings.about.sponsorButton")}
                      <ExternalLinkIcon size={11} />
                    </Button>
                    {DEVELOPER_PROFILE.links.map((link) => (
                      <Button
                        key={link.id}
                        size="sm"
                        variant="secondary"
                        data-testid={`help-developer-${link.id}`}
                        onClick={() => void openDeveloperLink(link.url)}
                      >
                        {link.label}
                      </Button>
                    ))}
                  </div>
                </section>
              </div>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <Button variant="primary" size="sm" onClick={closeHelp}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
