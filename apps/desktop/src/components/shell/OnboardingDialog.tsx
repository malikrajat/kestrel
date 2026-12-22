// Phase 12.10 first-run onboarding: welcome, keymap preset, starting view,
// theme, optional local index root, optional Nearby Transfer discoverability,
// and What's new. Shown only when the backend created brand-new settings.

import { useEffect, useState } from "react";
import { KestrelLogo } from "@/components/icons";
import {
  Banner,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  RadioGroup,
  Select,
} from "@/components/ui";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { KeyboardPreset, ThemeSetting, ViewMode } from "@/lib/ipc/types";
import { useBrowserStore } from "@/stores/browser";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

export function OnboardingDialog() {
  const settings = useSettingsStore((state) => state.settings);
  const appInfo = useSettingsStore((state) => state.appInfo);
  const mutate = useSettingsStore((state) => state.mutate);
  const devView = useUiStore((state) => state.devView);
  const [preset, setPreset] = useState<KeyboardPreset>("windows");
  const [theme, setTheme] = useState<ThemeSetting>("system");
  const [startView, setStartView] = useState<ViewMode>("details");
  const [indexHome, setIndexHome] = useState(false);
  const [nearbyDiscoverable, setNearbyDiscoverable] = useState(false);
  const [busy, setBusy] = useState(false);

  const shouldShow = Boolean(
    appInfo?.firstRun && settings && !settings.general.onboardingCompleted && devView === "shell",
  );

  useEffect(() => {
    if (!shouldShow || !settings) return;
    setPreset(settings.general.keyboardPreset);
    setTheme(settings.appearance.theme);
    setStartView(settings.views.defaultView);
    setNearbyDiscoverable(settings.nearbyTransfer.discoverable);
    setIndexHome(settings.search.indexedLocations.length > 0);
  }, [shouldShow, settings]);

  if (!shouldShow || !settings) return null;

  const complete = async (saveChoices: boolean) => {
    setBusy(true);
    try {
      if (saveChoices && indexHome) {
        const home = useBrowserStore
          .getState()
          .standardLocations.find((location) => location.id === "home");
        if (home) {
          try {
            await api.addIndexLocation(home.path);
          } catch (reason) {
            useToastStore.getState().pushError(toErrorEnvelope(reason));
          }
        }
      }
      await mutate((current) => ({
        ...current,
        general: {
          ...current.general,
          keyboardPreset: saveChoices ? preset : current.general.keyboardPreset,
          onboardingCompleted: true,
        },
        appearance: {
          ...current.appearance,
          theme: saveChoices ? theme : current.appearance.theme,
        },
        views: {
          ...current.views,
          defaultView: saveChoices ? startView : current.views.defaultView,
        },
        nearbyTransfer: {
          ...current.nearbyTransfer,
          discoverable: saveChoices ? nearbyDiscoverable : current.nearbyTransfer.discoverable,
        },
      }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={shouldShow}
      onOpenChange={(next) => {
        if (!next) void complete(false);
      }}
    >
      <DialogContent
        title={t("onboarding.title")}
        description={t("onboarding.description")}
        size="lg"
        className="max-h-[min(720px,92vh)]"
        tone="info"
        icon={<KestrelLogo size={24} />}
        data-testid="onboarding-dialog"
      >
        <div className="scroll-area flex flex-1 flex-col gap-4 overflow-auto px-5 py-4">
          <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            {t("onboarding.welcome")}
          </p>

          <RadioGroup
            label={t("settings.general.keyboardPreset")}
            orientation="horizontal"
            value={preset}
            onValueChange={(value) => setPreset(value as KeyboardPreset)}
            options={[
              { value: "windows", label: t("settings.general.presetWindows") },
              { value: "macos-style", label: t("settings.general.presetMac") },
            ]}
          />

          <RadioGroup
            label={t("settings.appearance.theme")}
            orientation="horizontal"
            value={theme}
            onValueChange={(value) => setTheme(value as ThemeSetting)}
            options={[
              { value: "system", label: t("settings.appearance.themeSystem") },
              { value: "light", label: t("settings.appearance.themeLight") },
              { value: "dark", label: t("settings.appearance.themeDark") },
            ]}
          />

          <div data-testid="onboarding-start-view">
            <Select
              label={t("onboarding.startingView")}
              value={startView}
              onValueChange={(value) => setStartView(value as ViewMode)}
              options={[
                { value: "details", label: t("settings.views.viewDetails") },
                { value: "icons", label: t("settings.views.viewIcons") },
                { value: "columns", label: t("settings.views.viewColumns") },
                { value: "rows", label: t("settings.views.viewRows") },
                { value: "gallery", label: t("settings.views.viewGallery") },
                { value: "tiles", label: t("settings.views.viewTiles") },
                { value: "list", label: t("settings.views.viewList") },
                { value: "content", label: t("settings.views.viewContent") },
              ]}
            />
          </div>

          <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
            <label className="flex cursor-pointer items-start gap-2 text-[length:var(--text-sm)] text-[var(--text-primary)]">
              <input
                type="checkbox"
                data-testid="onboarding-index-home"
                className="mt-0.5"
                checked={indexHome}
                onChange={(event) => setIndexHome(event.target.checked)}
              />
              <span>
                {t("onboarding.indexHome")}
                <span className="mt-0.5 block text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  {t("onboarding.indexHomeHint")}
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2 text-[length:var(--text-sm)] text-[var(--text-primary)]">
              <input
                type="checkbox"
                data-testid="onboarding-nearby"
                className="mt-0.5"
                checked={nearbyDiscoverable}
                onChange={(event) => setNearbyDiscoverable(event.target.checked)}
              />
              <span>
                {t("onboarding.nearbyDiscoverable")}
                <span className="mt-0.5 block text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  {t("onboarding.nearbyHint")}
                </span>
              </span>
            </label>
          </section>

          <Banner
            tone="info"
            title={t("onboarding.whatsNewTitle", { version: appInfo?.version ?? "" })}
          >
            <ul className="list-disc space-y-1 pl-4">
              <li>{t("onboarding.whatsNew1")}</li>
              <li>{t("onboarding.whatsNew2")}</li>
              <li>{t("onboarding.whatsNew3")}</li>
              <li>{t("onboarding.whatsNew4")}</li>
            </ul>
          </Banner>

          <details
            className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
            data-testid="onboarding-tour"
          >
            <summary className="cursor-pointer font-medium text-[var(--text-primary)]">
              {t("onboarding.tourTitle")}
            </summary>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>{t("onboarding.tour1")}</li>
              <li>{t("onboarding.tour2")}</li>
              <li>{t("onboarding.tour3")}</li>
            </ul>
          </details>
        </div>
        <DialogFooter>
          <Button
            size="sm"
            variant="secondary"
            data-testid="onboarding-skip"
            disabled={busy}
            onClick={() => void complete(false)}
          >
            {t("onboarding.skip")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            data-testid="onboarding-finish"
            disabled={busy}
            onClick={() => void complete(true)}
          >
            {t("onboarding.finish")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
