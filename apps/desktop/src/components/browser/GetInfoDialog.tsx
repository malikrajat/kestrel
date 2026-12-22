// Phase 6 Get Info / Properties dialog (single and multi-selection).
// Tabs: General, Name & Extension, Tags, Comments, Metadata, Permissions,
// Sharing, History, Open With, Preview and Customize. Native Windows property
// pages are bridged for Security/Details/Previous Versions/Sharing.

import { useEffect, useMemo, useRef, useState } from "react";
import { CloudStatusSection } from "@/components/browser/CloudActions";
import { EntryVisual } from "@/components/browser/EntryVisual";
import { TagChecklist } from "@/components/tags/TagChecklist";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { DEFAULT_FOLDER_COLOR } from "@/config/colors";
import { formatBytes, formatDate, t } from "@/i18n";
import { parentPath } from "@/lib/dragRules";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { Entry, FilePropertiesInfo, MetadataField, OpenWithApp } from "@/lib/ipc/types";
import { formatDuration } from "@/lib/viewFormat";
import { localLocation, samePath, useBrowserStore } from "@/stores/browser";
import { useLinksStore } from "@/stores/links";
import { useOperationsStore, waitForJobTerminal } from "@/stores/operations";
import { extensionChanged, validateEntryName } from "@/stores/rename";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useUiStore } from "@/stores/ui";

function formatTimestamp(ms: number | undefined): string {
  if (!ms) return "—";
  return formatDate(ms, undefined, { dateStyle: "medium", timeStyle: "medium" });
}

function commonValue<T>(values: T[]): T | undefined {
  if (values.length === 0) return undefined;
  const first = values[0];
  return values.every((value) => JSON.stringify(value) === JSON.stringify(first))
    ? first
    : undefined;
}

function InfoRow({
  label,
  value,
  testId,
}: {
  label: string;
  value: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="grid grid-cols-[160px_minmax(0,1fr)] items-start gap-3 py-1.5">
      <dt className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">{label}</dt>
      <dd
        data-testid={testId}
        className="text-selectable break-words text-[length:var(--text-sm)] text-[var(--text-primary)]"
      >
        {value}
      </dd>
    </div>
  );
}

export function GetInfoDialog() {
  const paths = useUiStore((state) => state.getInfoPaths);
  const close = useUiStore((state) => state.closeGetInfo);
  const openOpenWith = useUiStore((state) => state.openOpenWith);
  const openTagEditor = useUiStore((state) => state.openTagEditor);
  const platform = useBrowserStore((state) => state.platform);
  const settings = useSettingsStore((state) => state.settings);
  const mutateSettings = useSettingsStore((state) => state.mutate);
  const tagsStoreError = useTagsStore((state) => state.error);
  const setComments = useTagsStore((state) => state.setComments);
  const setFolderCustomization = useTagsStore((state) => state.setFolderCustomization);

  const [currentPaths, setCurrentPaths] = useState<string[]>([]);
  const [items, setItems] = useState<FilePropertiesInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState("general");

  const open = paths !== null;

  const loadInfo = async (targetPaths: string[]) => {
    if (targetPaths.length === 0) {
      setItems([]);
      return;
    }
    setLoading(true);
    try {
      const result = await api.getFileInfo(targetPaths);
      setItems(result);
      setError(null);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setLoading(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload only when the dialog target list changes
  useEffect(() => {
    if (!paths) return;
    setCurrentPaths([...paths]);
    setActiveTab("general");
    setError(null);
    void loadInfo(paths);
  }, [paths]);

  const currentPathsRef = useRef<string[]>([]);
  currentPathsRef.current = currentPaths;
  const refreshSignatureRef = useRef("");
  // Live updates from the filesystem watcher: when an open browser tab
  // containing one of these items finishes refreshing, reload the info.
  useEffect(() => {
    if (!open) return;
    refreshSignatureRef.current = "";
    const unsubscribe = useBrowserStore.subscribe((state) => {
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)
      ) {
        return;
      }
      const paths = currentPathsRef.current;
      if (paths.length === 0) return;
      const matching = state.tabs.filter(
        (tab) =>
          tab.location.provider === "local" &&
          paths.some((path) => {
            const parent = parentPath(path, state.platform);
            return parent && samePath(parent, tab.location.path, state.platform);
          }),
      );
      const signature = matching
        .map((tab) => `${tab.id}:${tab.lastLoadedAt}:${tab.loading}`)
        .join("|");
      if (!signature || signature === refreshSignatureRef.current) return;
      refreshSignatureRef.current = signature;
      void api
        .getFileInfo(paths)
        .then((result) => {
          setItems(result);
          setError(null);
        })
        .catch(() => {});
    });
    return unsubscribe;
  }, [open]);

  const multiple = items.length > 1;
  const first = items[0];
  const singleFolder = !multiple && first?.kind === "folder";

  // ---- Name & Extension tab state ----------------------------------------
  const [nameDraft, setNameDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameBusy, setNameBusy] = useState(false);
  const [extensionPrompt, setExtensionPrompt] = useState<string | null>(null);

  useEffect(() => {
    if (first) {
      setNameDraft(first.name);
      setNameError(null);
      setExtensionPrompt(null);
    }
  }, [first?.path, first?.name, first]);

  // ---- Comments tab state ------------------------------------------------
  const [commentsDraft, setCommentsDraft] = useState("");
  const [commentsBusy, setCommentsBusy] = useState(false);
  const commentsMixed = useMemo(() => {
    const values = items.map((item) => item.comments ?? "");
    return new Set(values).size > 1;
  }, [items]);
  useEffect(() => {
    if (items.length === 0) {
      setCommentsDraft("");
      return;
    }
    setCommentsDraft(commentsMixed ? "" : (first?.comments ?? ""));
  }, [items, commentsMixed, first?.comments]);

  // ---- Shortcut / alias target state -------------------------------------
  const [linkDraft, setLinkDraft] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  useEffect(() => {
    setLinkDraft(first?.link?.target ?? "");
    setLinkError(null);
    setLinkBusy(false);
  }, [first?.link?.target]);

  const applyLinkTarget = async () => {
    if (!first) return;
    const target = linkDraft.trim();
    if (!target) {
      setLinkError(t("links.targetRequired"));
      return;
    }
    setLinkBusy(true);
    setLinkError(null);
    try {
      await api.updateLinkTarget(first.path, target);
      await loadInfo(currentPathsRef.current);
    } catch (reason) {
      setLinkError(toErrorEnvelope(reason).message);
    } finally {
      setLinkBusy(false);
    }
  };

  const revealLinkTarget = async () => {
    if (!first) return;
    setLinkBusy(true);
    setLinkError(null);
    try {
      const item = await api.resolveLink(first.path);
      if (item.loopDetected || item.broken) {
        setLinkError(
          item.loopDetected ? t("getInfo.shortcutTargetLoop") : t("getInfo.shortcutTargetMissing"),
        );
        return;
      }
      if (item.targetKind === "url" && item.target) {
        useLinksStore.getState().openExternalLink({
          path: item.path,
          name: item.name,
          url: item.target,
        });
        return;
      }
      if (!item.target) return;
      const parent = await api.localParentLocation(localLocation(item.target));
      if (!parent) return;
      const browser = useBrowserStore.getState();
      const tabId = browser.activeTabId;
      if (tabId) {
        await browser.navigate(tabId, parent, {
          selectAfterLoad: item.target,
          recordRecent: false,
        });
      }
    } catch (reason) {
      setLinkError(toErrorEnvelope(reason).message);
    } finally {
      setLinkBusy(false);
    }
  };

  // ---- Permissions tab state --------------------------------------------
  const [permReadOnly, setPermReadOnly] = useState<boolean | "indeterminate">(false);
  const [permHidden, setPermHidden] = useState<boolean | "indeterminate">(false);
  const [permExecutable, setPermExecutable] = useState<boolean | "indeterminate">(false);
  const [modeDraft, setModeDraft] = useState("");
  const [permError, setPermError] = useState<string | null>(null);
  const [permBusy, setPermBusy] = useState(false);

  useEffect(() => {
    if (items.length === 0) return;
    const readOnlyVals = items.map((item) => item.attributes.readOnly);
    const hiddenVals = items.map((item) => item.attributes.hidden);
    const execVals = items.map((item) => item.attributes.executable);
    const ro = commonValue(readOnlyVals);
    const hi = commonValue(hiddenVals);
    const ex = commonValue(execVals);
    setPermReadOnly(ro === undefined ? "indeterminate" : ro);
    setPermHidden(hi === undefined ? "indeterminate" : hi);
    setPermExecutable(ex === undefined ? "indeterminate" : ex);
    const modes = items.map((item) => item.attributes.mode);
    const commonMode = commonValue(modes);
    setModeDraft(
      commonMode !== undefined && commonMode !== null
        ? commonMode.toString(8).padStart(4, "0")
        : "",
    );
    setPermError(null);
  }, [items]);

  // ---- Customize tab state ----------------------------------------------
  const [customColor, setCustomColor] = useState(DEFAULT_FOLDER_COLOR);
  const [customColorEnabled, setCustomColorEnabled] = useState(false);
  const [customLabel, setCustomLabel] = useState("");
  const [customBusy, setCustomBusy] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);
  const [desktopIniPath, setDesktopIniPath] = useState("");
  useEffect(() => {
    const custom = first?.folderCustomization;
    setCustomColor(custom?.color ?? DEFAULT_FOLDER_COLOR);
    setCustomColorEnabled(Boolean(custom?.color));
    setCustomLabel(custom?.label ?? "");
    setCustomError(null);
    setDesktopIniPath("");
  }, [first?.folderCustomization]);

  // ---- Open With tab state ----------------------------------------------
  const [openWithApps, setOpenWithApps] = useState<OpenWithApp[]>([]);
  const [openWithLoading, setOpenWithLoading] = useState(false);
  const [openWithError, setOpenWithError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || activeTab !== "openWith" || !first || first.kind !== "file") return;
    let cancelled = false;
    setOpenWithLoading(true);
    setOpenWithError(null);
    api
      .openWithApps(first.path)
      .then((apps) => {
        if (!cancelled) setOpenWithApps(apps);
      })
      .catch((reason) => {
        if (!cancelled) setOpenWithError(toErrorEnvelope(reason).message);
      })
      .finally(() => {
        if (!cancelled) setOpenWithLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeTab, first]);

  const performRename = async (rawName: string) => {
    if (!first) return;
    setNameBusy(true);
    setNameError(null);
    try {
      const result = await useOperationsStore.getState().startOperationResult({
        kind: "rename",
        sources: [first.path],
        name: rawName,
      });
      if (result.error || !result.job) {
        setNameError(result.error?.message ?? t("rename.errors.failed"));
        return;
      }
      let job = result.job;
      if (!["completed", "completedWithErrors", "cancelled", "failed"].includes(job.status)) {
        job = (await waitForJobTerminal(job.id)) ?? job;
      }
      if (job.status === "failed" || job.status === "completedWithErrors") {
        setNameError(job.summary?.errors[0]?.message ?? t("rename.errors.failed"));
        return;
      }
      const newPath = job.createdPaths?.[0] ?? rawName;
      setExtensionPrompt(null);
      setCurrentPaths([newPath]);
      await loadInfo([newPath]);
    } finally {
      setNameBusy(false);
    }
  };

  const submitRename = async (confirmExtension = false) => {
    if (!first) return;
    const tab = useBrowserStore
      .getState()
      .tabs.find(
        (item) =>
          item.location.provider === "local" &&
          item.entries.some((entry) => entry.id === first.path),
      );
    const entryLike: Entry = tab?.entries.find((entry) => entry.id === first.path) ?? {
      id: first.path,
      location: localLocation(first.location),
      name: first.name,
      kind: first.kind === "folder" ? "folder" : "file",
      size: first.size,
      modifiedMs: first.modifiedMs,
      createdMs: first.createdMs,
      hidden: first.attributes.hidden,
      readOnly: first.attributes.readOnly,
      isSystem: first.attributes.system,
      isSymlink: first.kind === "symlink",
      kindLabel: first.kindLabel,
      extension: first.name.includes(".") ? first.name.split(".").pop()?.toLowerCase() : undefined,
    };
    const entries = tab?.entries ?? [entryLike];
    const problem = validateEntryName(
      nameDraft,
      entryLike,
      entries,
      tab?.location.provider ?? "local",
      platform,
    );
    if (problem) {
      setNameError(problem);
      return;
    }
    if (nameDraft === first.name) return;
    const warn = settings?.views.warnExtensionChange !== false;
    if (
      first.kind !== "folder" &&
      warn &&
      !confirmExtension &&
      extensionChanged(first.name, nameDraft)
    ) {
      setExtensionPrompt(nameDraft);
      return;
    }
    await performRename(nameDraft);
  };

  const applyPermissions = async () => {
    if (items.length === 0) return;
    setPermBusy(true);
    setPermError(null);
    try {
      const patch: Record<string, unknown> = {};
      if (permReadOnly !== "indeterminate") patch.readOnly = permReadOnly;
      if (permHidden !== "indeterminate") patch.hidden = permHidden;
      if (platform !== "windows" && permExecutable !== "indeterminate") {
        patch.executable = permExecutable;
      }
      if (platform !== "windows" && modeDraft.trim().length > 0) {
        if (!/^[0-7]{3,4}$/.test(modeDraft.trim())) {
          setPermError("Mode must be octal 000–7777.");
          return;
        }
        patch.mode = Number.parseInt(modeDraft.trim(), 8);
      }
      for (const item of items) {
        await api.updateFileAttributes(item.path, patch);
      }
      await loadInfo(currentPaths);
    } catch (reason) {
      setPermError(toErrorEnvelope(reason).message);
    } finally {
      setPermBusy(false);
    }
  };

  const applyCustomization = async () => {
    if (!first) return;
    setCustomBusy(true);
    setCustomError(null);
    const color = customColorEnabled ? customColor : null;
    const label = customLabel.trim().length > 0 ? customLabel.trim() : null;
    const result = await setFolderCustomization(first.path, color, label, null);
    setCustomBusy(false);
    if (!result) {
      setCustomError(tagsStoreError?.message ?? "Could not update the folder customization.");
      return;
    }
    await loadInfo(currentPaths);
  };

  const resetCustomization = async () => {
    if (!first) return;
    setCustomBusy(true);
    setCustomError(null);
    const result = await setFolderCustomization(first.path, null, null, null);
    setCustomBusy(false);
    if (!result) {
      setCustomError(tagsStoreError?.message ?? "Could not reset the folder customization.");
      return;
    }
    await loadInfo(currentPaths);
  };

  const openNative = async (page?: string) => {
    if (!first) return;
    try {
      await api.openNativeProperties(first.path, page ?? null);
      setError(null);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    }
  };

  const previewEntry: Entry | null = first
    ? {
        id: first.path,
        location: localLocation(first.location),
        name: first.name,
        kind: first.kind === "folder" ? "folder" : "file",
        size: first.size,
        modifiedMs: first.modifiedMs,
        createdMs: first.createdMs,
        hidden: first.attributes.hidden,
        readOnly: first.attributes.readOnly,
        isSystem: first.attributes.system,
        isSymlink: first.kind === "symlink",
        kindLabel: first.kindLabel,
        mime: first.mime,
        extension: first.name.includes(".")
          ? first.name.split(".").pop()?.toLowerCase()
          : undefined,
      }
    : null;

  const metadataDetails: MetadataField[] = first?.metadata?.details ?? [];
  const title = multiple
    ? t("getInfo.multiTitle", { count: items.length })
    : first
      ? `Get Info — ${first.name}`
      : t("getInfo.title");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent title={title} size="xl" data-testid="get-info-dialog">
        <Tabs
          value={activeTab}
          onValueChange={setActiveTab}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="border-b border-[var(--border-subtle)] px-5 py-2.5">
            <TabsList className="flex flex-wrap gap-1">
              <TabsTrigger value="general">{t("getInfo.tabs.general")}</TabsTrigger>
              <TabsTrigger value="name">{t("getInfo.tabs.name")}</TabsTrigger>
              <TabsTrigger value="tags">{t("getInfo.tabs.tags")}</TabsTrigger>
              <TabsTrigger value="comments">{t("getInfo.tabs.comments")}</TabsTrigger>
              <TabsTrigger value="metadata">{t("getInfo.tabs.metadata")}</TabsTrigger>
              <TabsTrigger value="permissions">{t("getInfo.tabs.permissions")}</TabsTrigger>
              <TabsTrigger value="sharing">{t("getInfo.tabs.sharing")}</TabsTrigger>
              <TabsTrigger value="history">{t("getInfo.tabs.history")}</TabsTrigger>
              <TabsTrigger value="openWith">{t("getInfo.tabs.openWith")}</TabsTrigger>
              <TabsTrigger value="preview">{t("getInfo.tabs.preview")}</TabsTrigger>
              <TabsTrigger value="customize">{t("getInfo.tabs.customize")}</TabsTrigger>
            </TabsList>
          </div>

          <div className="scroll-area min-h-0 flex-1 overflow-auto px-5 py-4">
            {loading && items.length === 0 ? (
              <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                {t("common.loading")}
              </p>
            ) : error && items.length === 0 ? (
              <p role="alert" className="text-[length:var(--text-sm)] text-[var(--danger)]">
                {error}
              </p>
            ) : items.length === 0 ? null : (
              <>
                <TabsContent value="general">
                  <dl className="flex flex-col">
                    <InfoRow
                      label={t("getInfo.name")}
                      value={multiple ? `${items.length} selected` : first?.name}
                      testId="info-name"
                    />
                    <InfoRow
                      label={t("getInfo.kind")}
                      value={commonValue(items.map((item) => item.kindLabel)) ?? t("getInfo.mixed")}
                    />
                    <InfoRow
                      label={t("getInfo.location")}
                      value={commonValue(items.map((item) => item.location)) ?? t("getInfo.mixed")}
                    />
                    <InfoRow
                      label={t("getInfo.size")}
                      value={formatBytes(items.reduce((sum, item) => sum + item.size, 0))}
                    />
                    <InfoRow
                      label={t("getInfo.sizeOnDisk")}
                      value={formatBytes(items.reduce((sum, item) => sum + item.sizeOnDisk, 0))}
                    />
                    <InfoRow
                      label={t("getInfo.created")}
                      value={
                        commonValue(items.map((item) => item.createdMs)) !== undefined
                          ? formatTimestamp(first?.createdMs)
                          : t("getInfo.mixed")
                      }
                    />
                    <InfoRow
                      label={t("getInfo.modified")}
                      value={
                        commonValue(items.map((item) => item.modifiedMs)) !== undefined
                          ? formatTimestamp(first?.modifiedMs)
                          : t("getInfo.mixed")
                      }
                    />
                    <InfoRow
                      label={t("getInfo.accessed")}
                      value={
                        commonValue(items.map((item) => item.accessedMs)) !== undefined
                          ? formatTimestamp(first?.accessedMs)
                          : t("getInfo.mixed")
                      }
                    />
                    {items.some((item) => item.kind === "folder") ? (
                      <InfoRow
                        label={t("getInfo.items")}
                        value={
                          multiple
                            ? items
                                .filter((item) => item.kind === "folder")
                                .map((item) => `${item.name}: ${item.itemCount ?? 0}`)
                                .join(", ")
                            : t("getInfo.itemsCount", { count: first?.itemCount ?? 0 })
                        }
                      />
                    ) : null}
                    <InfoRow
                      label={t("getInfo.attributes")}
                      value={
                        [
                          items.every((item) => item.attributes.readOnly)
                            ? t("getInfo.readOnly")
                            : null,
                          items.every((item) => item.attributes.hidden)
                            ? t("getInfo.hidden")
                            : null,
                          items.every((item) => item.attributes.system)
                            ? t("getInfo.system")
                            : null,
                        ]
                          .filter(Boolean)
                          .join(", ") || "—"
                      }
                    />
                    {first?.kind === "file" && first.mime ? (
                      <InfoRow label="MIME" value={first.mime} />
                    ) : null}
                    {!multiple && first && (first.link || first.kind === "symlink") ? (
                      <InfoRow
                        label={t("getInfo.shortcutTarget")}
                        testId="info-link-section"
                        value={
                          first.link ? (
                            <div className="flex max-w-[520px] flex-col gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="break-all font-medium text-[var(--text-primary)]">
                                  {first.link.targetDisplay}
                                </span>
                                <span className="rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] uppercase tracking-wide text-[var(--text-secondary)]">
                                  {first.link.kind}
                                </span>
                                {first.link.broken || first.link.loopDetected ? (
                                  <span
                                    data-testid="info-link-broken"
                                    className="rounded-[var(--radius-xs)] bg-[var(--danger-soft)] px-1.5 py-0.5 text-[length:10px] font-medium text-[var(--danger)]"
                                  >
                                    {t("getInfo.shortcutBroken")}
                                  </span>
                                ) : null}
                              </div>
                              {first.link.broken || first.link.loopDetected ? (
                                <p className="text-[length:var(--text-xs)] text-[var(--danger)]">
                                  {first.link.loopDetected
                                    ? t("getInfo.shortcutTargetLoop")
                                    : t("getInfo.shortcutTargetMissing")}
                                </p>
                              ) : null}
                              {first.link.editable ? (
                                <div className="flex items-end gap-2">
                                  <Input
                                    aria-label={t("getInfo.shortcutTarget")}
                                    data-testid="info-link-target-input"
                                    value={linkDraft}
                                    disabled={linkBusy}
                                    placeholder={t("getInfo.shortcutTargetPlaceholder")}
                                    onChange={(event) => {
                                      setLinkDraft(event.target.value);
                                      if (linkError) setLinkError(null);
                                    }}
                                    className="min-w-0 flex-1"
                                  />
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    data-testid="info-link-change"
                                    disabled={linkBusy || linkDraft.trim().length === 0}
                                    onClick={() => void applyLinkTarget()}
                                  >
                                    {t("getInfo.shortcutChangeTarget")}
                                  </Button>
                                </div>
                              ) : null}
                              {linkError ? (
                                <p
                                  role="alert"
                                  data-testid="info-link-error"
                                  className="text-[length:var(--text-xs)] text-[var(--danger)]"
                                >
                                  {linkError}
                                </p>
                              ) : null}
                              <div>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  data-testid="info-link-show-original"
                                  disabled={linkBusy}
                                  onClick={() => void revealLinkTarget()}
                                >
                                  {t("getInfo.shortcutShowOriginal")}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            t("getInfo.shortcutTargetMissing")
                          )
                        }
                      />
                    ) : null}
                    {items.some((item) => item.kind === "folder") ? (
                      <InfoRow
                        label={t("getInfo.tabs.preview")}
                        value={
                          commonValue(items.map((item) => item.folderCustomization?.label ?? "")) ??
                          t("getInfo.mixed")
                        }
                      />
                    ) : null}
                  </dl>
                  {!multiple && currentPaths.length === 1 && currentPaths[0] ? (
                    <CloudStatusSection
                      paths={[currentPaths[0]]}
                      platform={platform}
                      className="mt-3"
                      onInvoked={() => void loadInfo(currentPaths)}
                    />
                  ) : null}
                </TabsContent>

                <TabsContent value="name">
                  {multiple ? (
                    <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                      {t("getInfo.mixed")}
                    </p>
                  ) : first ? (
                    <div className="flex max-w-[560px] flex-col gap-3">
                      <Input
                        label={t("getInfo.name")}
                        data-testid="info-name-input"
                        value={nameDraft}
                        error={nameError ?? undefined}
                        disabled={nameBusy}
                        onChange={(event) => {
                          setNameDraft(event.target.value);
                          setNameError(null);
                          setExtensionPrompt(null);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void submitRename();
                          }
                        }}
                      />
                      {extensionPrompt ? (
                        <div
                          role="alertdialog"
                          data-testid="info-extension-confirm"
                          className="rounded-[var(--radius-md)] border border-[var(--warning)] bg-[var(--bg-surface)] p-3 text-[length:var(--text-sm)]"
                        >
                          <p className="font-medium text-[var(--text-primary)]">
                            {t("rename.extensionTitle")}
                          </p>
                          <p className="mt-1 text-[var(--text-secondary)]">
                            {t("rename.extensionBody", {
                              from: first.name,
                              to: extensionPrompt,
                            })}
                          </p>
                          <div className="mt-2 flex gap-2">
                            <Button
                              size="sm"
                              variant="primary"
                              data-testid="info-extension-confirm-button"
                              onClick={() => void submitRename(true)}
                            >
                              {t("rename.changeExtension")}
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => setExtensionPrompt(null)}
                            >
                              {t("rename.keepEditing")}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                      <div className="flex items-center gap-2">
                        <Button
                          variant="primary"
                          size="sm"
                          data-testid="info-rename"
                          disabled={nameBusy || nameDraft === first.name}
                          onClick={() => void submitRename()}
                        >
                          {t("getInfo.saveName")}
                        </Button>
                        <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                          {t("getInfo.renameHint")}
                        </span>
                      </div>
                      <InfoRow
                        label={t("getInfo.extension")}
                        value={
                          first.name.includes(".")
                            ? `.${first.name.split(".").pop()}`
                            : t("getInfo.notAvailable")
                        }
                      />
                      <Switch
                        label={t("getInfo.showExtensions")}
                        checked={settings?.views.showExtensions ?? true}
                        onCheckedChange={(checked) =>
                          void mutateSettings((current) => ({
                            ...current,
                            views: { ...current.views, showExtensions: checked },
                          }))
                        }
                      />
                    </div>
                  ) : null}
                </TabsContent>

                <TabsContent value="tags">
                  <div className="flex max-w-[560px] flex-col gap-3">
                    <TagChecklist paths={currentPaths} />
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        data-testid="info-edit-tags"
                        onClick={() => openTagEditor(currentPaths)}
                      >
                        {t("tags.editTitle")}
                      </Button>
                      {first?.portableSyncEnabled ? (
                        <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                          {first.portableMetadataPresent
                            ? t("tags.portableSourceFile")
                            : t("tags.portableSourceDatabase")}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </TabsContent>

                <TabsContent value="comments">
                  <div className="flex max-w-[600px] flex-col gap-2">
                    {commentsMixed ? (
                      <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {t("getInfo.mixed")}
                      </p>
                    ) : null}
                    <textarea
                      aria-label={t("getInfo.tabs.comments")}
                      data-testid="info-comments"
                      value={commentsDraft}
                      rows={4}
                      placeholder={t("getInfo.commentsPlaceholder")}
                      onChange={(event) => setCommentsDraft(event.target.value)}
                      className="w-full resize-y rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[length:var(--text-md)] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--accent)]"
                    />
                    <div className="flex gap-2">
                      <Button
                        variant="primary"
                        size="sm"
                        data-testid="info-comments-save"
                        disabled={commentsBusy}
                        onClick={async () => {
                          setCommentsBusy(true);
                          const ok = await setComments(currentPaths, commentsDraft);
                          setCommentsBusy(false);
                          if (ok) await loadInfo(currentPaths);
                        }}
                      >
                        {t("getInfo.saveComments")}
                      </Button>
                      <Button
                        variant="subtle"
                        size="sm"
                        data-testid="info-comments-clear"
                        disabled={commentsBusy}
                        onClick={async () => {
                          setCommentsBusy(true);
                          const ok = await setComments(currentPaths, "");
                          setCommentsBusy(false);
                          if (ok) {
                            setCommentsDraft("");
                            await loadInfo(currentPaths);
                          }
                        }}
                      >
                        {t("getInfo.clearComments")}
                      </Button>
                    </div>
                    {tagsStoreError ? (
                      <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
                        {tagsStoreError.message}
                      </p>
                    ) : null}
                  </div>
                </TabsContent>

                <TabsContent value="metadata">
                  {multiple ? (
                    <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                      {items.length} items
                    </p>
                  ) : metadataDetails.length === 0 ? (
                    <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                      {t("getInfo.noMetadata")}
                    </p>
                  ) : (
                    <dl className="flex flex-col">
                      {metadataDetails.map((field) => (
                        <InfoRow key={field.label} label={field.label} value={field.value} />
                      ))}
                      {first?.metadata?.durationMs !== undefined ? (
                        <InfoRow
                          label="Duration"
                          value={formatDuration(first.metadata.durationMs)}
                        />
                      ) : null}
                    </dl>
                  )}
                </TabsContent>

                <TabsContent value="permissions">
                  <div className="flex max-w-[620px] flex-col gap-3">
                    <div className="flex flex-col gap-2">
                      <Checkbox
                        id="perm-readonly"
                        data-testid="perm-readonly"
                        label={t("getInfo.readOnly")}
                        checked={permReadOnly}
                        disabled={permBusy}
                        onCheckedChange={(value) => setPermReadOnly(value === true)}
                      />
                      <Checkbox
                        id="perm-hidden"
                        data-testid="perm-hidden"
                        label={t("getInfo.hidden")}
                        checked={permHidden}
                        disabled={permBusy || platform !== "windows"}
                        onCheckedChange={(value) => setPermHidden(value === true)}
                      />
                      {platform !== "windows" ? (
                        <Checkbox
                          id="perm-executable"
                          data-testid="perm-executable"
                          label={t("getInfo.permissionsExecutable")}
                          checked={permExecutable}
                          disabled={permBusy}
                          onCheckedChange={(value) => setPermExecutable(value === true)}
                        />
                      ) : null}
                    </div>
                    {platform !== "windows" ? (
                      <Input
                        label={t("getInfo.mode")}
                        data-testid="perm-mode"
                        inputSize="sm"
                        value={modeDraft}
                        placeholder={t("getInfo.modePlaceholder")}
                        onChange={(event) => setModeDraft(event.target.value)}
                      />
                    ) : null}
                    <dl className="flex flex-col">
                      <InfoRow
                        label={t("getInfo.owner")}
                        value={
                          commonValue(items.map((item) => item.attributes.owner)) ??
                          t("getInfo.mixed")
                        }
                      />
                      <InfoRow
                        label={t("getInfo.group")}
                        value={commonValue(items.map((item) => item.attributes.group)) ?? "—"}
                      />
                      {platform === "windows" ? (
                        <>
                          <InfoRow
                            label={t("getInfo.system")}
                            value={items.every((item) => item.attributes.system) ? "Yes" : "No"}
                          />
                          <InfoRow
                            label={t("getInfo.archive")}
                            value={items.every((item) => item.attributes.archive) ? "Yes" : "No"}
                          />
                        </>
                      ) : null}
                    </dl>
                    {permError ? (
                      <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
                        {permError}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="primary"
                        size="sm"
                        data-testid="perm-apply"
                        disabled={permBusy}
                        onClick={() => void applyPermissions()}
                      >
                        {t("getInfo.applyPermissions")}
                      </Button>
                      {platform === "windows" && !multiple ? (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            data-testid="native-properties"
                            onClick={() => void openNative()}
                          >
                            {t("getInfo.openNativeProperties")}
                          </Button>
                          <Button
                            variant="subtle"
                            size="sm"
                            data-testid="native-details"
                            onClick={() => void openNative("Details")}
                          >
                            {t("getInfo.openDetails")}
                          </Button>
                          <Button
                            variant="subtle"
                            size="sm"
                            data-testid="native-advanced-attributes"
                            onClick={() => void openNative("Advanced Attributes")}
                          >
                            {t("getInfo.openAdvancedAttributes")}
                          </Button>
                          <Button
                            variant="subtle"
                            size="sm"
                            data-testid="native-security"
                            onClick={() => void openNative("Security")}
                          >
                            {t("getInfo.openAdvancedPermissions")}
                          </Button>
                        </>
                      ) : null}
                    </div>
                    {platform === "windows" ? (
                      <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {t("getInfo.securitySummary")}
                      </p>
                    ) : null}
                  </div>
                </TabsContent>

                <TabsContent value="sharing">
                  <div className="flex max-w-[600px] flex-col gap-3">
                    <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                      {t("getInfo.sharingSummary")}
                    </p>
                    {platform === "windows" && !multiple ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="self-start"
                        onClick={() => void openNative("Sharing")}
                      >
                        {t("getInfo.openSharing")}
                      </Button>
                    ) : (
                      <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {t("getInfo.nativeWindowsOnly")}
                      </p>
                    )}
                  </div>
                </TabsContent>

                <TabsContent value="history">
                  <div className="flex max-w-[600px] flex-col gap-3">
                    <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                      {t("getInfo.historySummary")}
                    </p>
                    {platform === "windows" && !multiple ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="self-start"
                        onClick={() => void openNative("Previous Versions")}
                      >
                        {t("getInfo.openPreviousVersions")}
                      </Button>
                    ) : (
                      <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {t("getInfo.nativeWindowsOnly")}
                      </p>
                    )}
                  </div>
                </TabsContent>

                <TabsContent value="openWith">
                  {multiple || !first || first.kind !== "file" ? (
                    <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                      {t("getInfo.mixed")}
                    </p>
                  ) : (
                    <div className="flex max-w-[560px] flex-col gap-2">
                      {openWithLoading ? (
                        <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                          {t("common.loading")}
                        </p>
                      ) : openWithApps.length === 0 ? (
                        <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                          {t("openWith.noApps")}
                        </p>
                      ) : (
                        <div className="flex flex-col gap-1.5">
                          {openWithApps
                            .filter((app) => app.id !== "openas")
                            .map((app) => (
                              <button
                                key={app.id}
                                type="button"
                                data-testid={`info-open-with-${app.id}`}
                                onClick={async () => {
                                  try {
                                    await api.openWithApp(first.path, app.id);
                                    setOpenWithError(null);
                                  } catch (reason) {
                                    setOpenWithError(toErrorEnvelope(reason).message);
                                  }
                                }}
                                className="flex cursor-pointer items-center justify-between rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left text-[length:var(--text-md)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                              >
                                <span className="truncate-1">{app.name}</span>
                              </button>
                            ))}
                        </div>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        className="self-start"
                        data-testid="info-choose-app"
                        onClick={() => openOpenWith(first.path)}
                      >
                        {t("getInfo.openWithChoose")}
                      </Button>
                      {openWithError ? (
                        <p
                          role="alert"
                          className="text-[length:var(--text-xs)] text-[var(--danger)]"
                        >
                          {openWithError}
                        </p>
                      ) : null}
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="preview">
                  {multiple || !previewEntry ? (
                    <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                      {t("getInfo.mixed")}
                    </p>
                  ) : (
                    <div className="flex flex-col items-center gap-3">
                      <EntryVisual entry={previewEntry} sizePx={128} previewEnabled />
                      <p className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                        {first?.name}
                      </p>
                      <p className="text-center text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {t("getInfo.previewNote")}
                      </p>
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="customize">
                  {!singleFolder || !first ? (
                    <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                      {t("getInfo.notAvailable")}
                    </p>
                  ) : (
                    <div className="flex max-w-[560px] flex-col gap-3">
                      <div className="flex items-center gap-3">
                        <Checkbox
                          id="folder-color-enabled"
                          checked={customColorEnabled}
                          onCheckedChange={(value) => setCustomColorEnabled(value === true)}
                          label={t("getInfo.folderColor")}
                        />
                        <input
                          type="color"
                          aria-label={t("getInfo.folderColor")}
                          data-testid="folder-color"
                          value={customColor}
                          disabled={!customColorEnabled || customBusy}
                          onChange={(event) => setCustomColor(event.target.value)}
                          className="h-7 w-9 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-transparent p-0.5"
                        />
                      </div>
                      <Input
                        label={t("getInfo.folderLabel")}
                        data-testid="folder-label"
                        inputSize="sm"
                        value={customLabel}
                        maxLength={64}
                        disabled={customBusy}
                        onChange={(event) => setCustomLabel(event.target.value)}
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="primary"
                          size="sm"
                          data-testid="folder-customize-apply"
                          disabled={customBusy}
                          onClick={() => void applyCustomization()}
                        >
                          {t("getInfo.applyCustomization")}
                        </Button>
                        <Button
                          variant="subtle"
                          size="sm"
                          data-testid="folder-customize-reset"
                          disabled={customBusy}
                          onClick={() => void resetCustomization()}
                        >
                          {t("getInfo.resetCustomization")}
                        </Button>
                      </div>
                      {platform === "windows" ? (
                        <div className="mt-1 flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3">
                          <Input
                            label={t("getInfo.desktopIniIconPath")}
                            data-testid="desktop-ini-path"
                            inputSize="sm"
                            value={desktopIniPath}
                            placeholder={t("getInfo.iconPathPlaceholder")}
                            onChange={(event) => setDesktopIniPath(event.target.value)}
                          />
                          <div className="flex gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              data-testid="desktop-ini-apply"
                              disabled={customBusy || desktopIniPath.trim().length === 0}
                              onClick={async () => {
                                setCustomBusy(true);
                                try {
                                  await api.applyDesktopIniIcon(first.path, desktopIniPath.trim());
                                  setCustomError(null);
                                } catch (reason) {
                                  setCustomError(toErrorEnvelope(reason).message);
                                } finally {
                                  setCustomBusy(false);
                                }
                              }}
                            >
                              {t("getInfo.desktopIniApply")}
                            </Button>
                            <Button
                              variant="subtle"
                              size="sm"
                              data-testid="desktop-ini-remove"
                              disabled={customBusy}
                              onClick={async () => {
                                setCustomBusy(true);
                                try {
                                  await api.removeDesktopIniIcon(first.path);
                                  setCustomError(null);
                                } catch (reason) {
                                  setCustomError(toErrorEnvelope(reason).message);
                                } finally {
                                  setCustomBusy(false);
                                }
                              }}
                            >
                              {t("getInfo.desktopIniRemove")}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                      {customError ? (
                        <p
                          role="alert"
                          className="text-[length:var(--text-xs)] text-[var(--danger)]"
                        >
                          {customError}
                        </p>
                      ) : null}
                    </div>
                  )}
                </TabsContent>
              </>
            )}
          </div>
        </Tabs>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <div className="min-w-0">
            {error && items.length > 0 ? (
              <p
                role="alert"
                className="truncate text-[length:var(--text-xs)] text-[var(--danger)]"
              >
                {error}
              </p>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button
              variant="subtle"
              size="sm"
              disabled={loading}
              onClick={() => void loadInfo(currentPaths)}
            >
              {t("shell.refresh")}
            </Button>
            <Button variant="secondary" size="sm" onClick={close}>
              {t("getInfo.close")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
