// Shared view helpers for the Phase 3/4 view contract: context menu, click
// selection, type-ahead, element sizing, view scroll restoration, marquee
// selection, drag-source/drop-target attributes and keymap-aware actions.

import {
  type MouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { runCloudAction, useCloudActions } from "@/components/browser/CloudActions";
import { DeveloperMenus } from "@/components/browser/DeveloperMenus";
import {
  ArchiveIcon,
  CheckIcon,
  CloudIcon,
  CompressIcon,
  CopyIcon,
  ExtractIcon,
  EyeIcon,
  FileIcon,
  FolderIcon,
  ImageIcon,
  InfoIcon,
  LinkIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  RotateLeftIcon,
  RotateRightIcon,
  SaveIcon,
  ScissorsIcon,
  ShareIcon,
  SlidersIcon,
  StarIcon,
  TrashIcon,
} from "@/components/icons";
import { TagDot } from "@/components/tags/TagChecklist";
import {
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  Spinner,
} from "@/components/ui";
import { t } from "@/i18n";
import { getActionState } from "@/lib/actions";
import {
  archiveNameOf,
  buildArchivePath,
  defaultExtractFolderName,
  isArchiveFileName,
  parseArchiveEntryId,
  parseArchivePath,
} from "@/lib/archivePath";
import { parentPath } from "@/lib/dragRules";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  CompressScanResult,
  Entry,
  OpenWithApp,
  ShellMenuResponse,
  ShellVerb,
  ViewMode,
} from "@/lib/ipc/types";
import { isImeComposing, resolveKeymapAction, shortcutLabel } from "@/lib/keymap";
import { formatCopyPaths, type PathCopyFormat } from "@/lib/pathClipboard";
import { itemsInMarquee, type MarqueeRect, normalizeRect } from "@/lib/selection";
import { cloudShareActions, sendViaNearby, shareWithOs } from "@/lib/share";
import { filterShellMenuDelta, PROMOTED_SHELL_CANONICALS } from "@/lib/shellMenuDelta";
import { matchTypeAhead, TYPE_AHEAD_TIMEOUT_MS } from "@/lib/typeAhead";
import { isRotatableImageEntry } from "@/lib/viewFormat";
import { useActionsStore } from "@/stores/actions";
import { extractionParentForArchive, useArchivesStore } from "@/stores/archives";
import { localLocation, resolveTabEntry, type TabState, useBrowserStore } from "@/stores/browser";
import { useClipboardStore } from "@/stores/clipboard";
import { beginDragCandidate, requestTrashForPaths } from "@/stores/drag";
import { useLinksStore } from "@/stores/links";
import { cloudRootForPath, useNetworkStore } from "@/stores/network";
import { useOperationsStore } from "@/stores/operations";
import { usePlatformStore } from "@/stores/platform";
import { usePreviewStore } from "@/stores/preview";
import { useQuickActionsStore } from "@/stores/quickActions";
import { requestGetInfoForSelection, useRenameStore } from "@/stores/rename";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

/** Observes an element's content box, falling back to 900x600 before layout. */
export function useElementSize<T extends HTMLElement>(): [
  RefObject<T | null>,
  { width: number; height: number },
] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => {
      const width = element.clientWidth || 900;
      const height = element.clientHeight || 600;
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

export function useEntryContextMenu(tab: TabState, resolveEntry?: (id: string) => Entry | null) {
  const [contextTarget, setContextTarget] = useState<Entry | null>(null);
  const resolveRef = useRef(resolveEntry);
  resolveRef.current = resolveEntry;
  const handleContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const target = event.target as HTMLElement | null;
      const row = target?.closest<HTMLElement>("[data-entry-id]");
      const id = row?.dataset.entryId ?? null;
      if (!id) {
        setContextTarget(null);
        return;
      }
      const entry = resolveRef.current
        ? resolveRef.current(id)
        : (tab.entries.find((item) => item.id === id) ?? null);
      setContextTarget(entry);
      const store = useBrowserStore.getState();
      const current = store.tabs.find((item) => item.id === tab.id);
      if (entry && current && !current.selection.includes(id)) {
        store.selectOnly(tab.id, entry.id);
      }
    },
    [tab.entries, tab.id],
  );
  return { contextTarget, setContextTarget, handleContextMenu };
}

function ShellVerbItems({
  verbs,
  onInvoke,
  testIdPrefix,
}: {
  verbs: ShellVerb[];
  onInvoke: (verb: ShellVerb) => void;
  testIdPrefix: string;
}) {
  return (
    <>
      {verbs.map((verb, index) => {
        const key = `${verb.id}-${verb.isSeparator ? "sep" : verb.label}-${index}`;
        if (verb.isSeparator) {
          return <ContextMenuSeparator key={key} />;
        }
        if (verb.isSubmenu) {
          return (
            <ContextMenuSub key={key}>
              <ContextMenuSubTrigger
                disabled={verb.disabled}
                data-testid={`${testIdPrefix}-submenu-${verb.id}`}
              >
                <span className="flex items-center gap-1.5">
                  {verb.iconDataUrl ? (
                    <img src={verb.iconDataUrl} alt="" className="h-4 w-4 object-contain" />
                  ) : null}
                  {verb.label}
                </span>
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="min-w-[220px]">
                <ShellVerbItems
                  verbs={verb.children ?? []}
                  onInvoke={onInvoke}
                  testIdPrefix={`${testIdPrefix}-sub-${verb.id}`}
                />
              </ContextMenuSubContent>
            </ContextMenuSub>
          );
        }
        return (
          <ContextMenuItem
            key={key}
            disabled={verb.disabled}
            data-testid={`${testIdPrefix}-item-${verb.id}`}
            onSelect={() => onInvoke(verb)}
          >
            <span className="flex items-center gap-1.5">
              {verb.iconDataUrl ? (
                <img src={verb.iconDataUrl} alt="" className="h-4 w-4 object-contain" />
              ) : null}
              {verb.checked ? <CheckIcon size={13} /> : null}
              {verb.label}
            </span>
          </ContextMenuItem>
        );
      })}
    </>
  );
}

export function EntryMenuContent({
  tab,
  contextTarget,
}: {
  tab: TabState;
  contextTarget: Entry | null;
}) {
  const openEntry = useBrowserStore((state) => state.openEntry);
  const createTab = useBrowserStore((state) => state.createTab);
  const openLocationInNewWindow = useBrowserStore((state) => state.openLocationInNewWindow);
  const revealInFolder = useBrowserStore((state) => state.revealInFolder);
  const toggleFavorite = useBrowserStore((state) => state.toggleFavorite);
  const copyPaths = useBrowserStore((state) => state.copyPaths);
  const refresh = useBrowserStore((state) => state.refresh);
  const favorites = useBrowserStore((state) => state.favorites);
  const clipboard = useClipboardStore();
  const preset = useSettingsStore((state) => state.settings?.general.keyboardPreset ?? "windows");
  const quickLookEnabled = useSettingsStore(
    (state) => state.settings?.preview.quickLookEnabled !== false,
  );
  const tags = useTagsStore((state) => state.tags);
  const loadTags = useTagsStore((state) => state.loadTags);
  const templates = useRenameStore((state) => state.templates);
  const templatesLoaded = useRenameStore((state) => state.templatesLoaded);
  const loadTemplates = useRenameStore((state) => state.loadTemplates);
  const [openWithApps, setOpenWithApps] = useState<OpenWithApp[]>([]);
  const [shellMenu, setShellMenu] = useState<ShellMenuResponse | null>(null);
  const [shellMenuLoading, setShellMenuLoading] = useState(false);
  const [shellMenuError, setShellMenuError] = useState<string | null>(null);
  const [compressScan, setCompressScan] = useState<CompressScanResult | null>(null);
  const [compressScanError, setCompressScanError] = useState<string | null>(null);
  const [stateTick, setStateTick] = useState(0);
  void stateTick;
  const capabilities = usePlatformStore((state) => state.capabilities);
  const shellVerbsEnabled = useSettingsStore(
    (state) => state.settings?.integrations.shellVerbsEnabled !== false,
  );
  const platform = useBrowserStore((state) => state.platform);
  const cloudRoots = useNetworkStore((state) => state.cloudRoots);
  const contextCloudStatus = useNetworkStore((state) =>
    contextTarget ? state.cloudStatus[contextTarget.id] : undefined,
  );
  const isFavorite = contextTarget
    ? favorites.some((favorite) => favorite.path === contextTarget.id)
    : false;

  useEffect(() => {
    if (!templatesLoaded) void loadTemplates();
    void loadTags();
    void useActionsStore.getState().loadCatalog();
  }, [templatesLoaded, loadTemplates, loadTags]);

  useEffect(() => {
    let cancelled = false;
    if (contextTarget?.kind !== "file") {
      setOpenWithApps([]);
      return;
    }
    api
      .openWithApps(contextTarget.id)
      .then((apps) => {
        if (!cancelled) setOpenWithApps(apps);
      })
      .catch(() => {
        if (!cancelled) setOpenWithApps([]);
      });
    return () => {
      cancelled = true;
    };
  }, [contextTarget]);

  const currentTab = useBrowserStore(
    (state) => state.tabs.find((item) => item.id === tab.id) ?? tab,
  );
  const rootSelected = currentTab.entries.filter((entry) =>
    currentTab.selection.includes(entry.id),
  );
  const nestedSelected = currentTab.selection
    .filter((id) => !rootSelected.some((entry) => entry.id === id))
    .map((id) => resolveTabEntry(tab.id, id))
    .filter((entry): entry is Entry => entry !== null);
  const selectedEntries = [...rootSelected, ...nestedSelected];
  // Ancestor columns (Columns view) may not be part of the current folder's
  // entries yet are valid context-menu targets; fall back to the target itself
  // instead of treating the selection as empty and disabling item actions.
  const actionEntries = contextTarget
    ? selectedEntries.some((entry) => entry.id === contextTarget.id)
      ? selectedEntries
      : [contextTarget]
    : [];

  const realFileProvider = ["local", "search", "smart-folder", "gallery"].includes(
    currentTab.location.provider,
  );
  const ctx = {
    hasSelection: actionEntries.length > 0,
    selectionCount: actionEntries.length,
    contextTargetKind: contextTarget?.kind ?? null,
    provider: currentTab.location.provider,
    readOnly: contextTarget?.readOnly || !realFileProvider,
    clipboardHasFiles: clipboard.hasFiles,
    isFavorite,
    viewMode: currentTab.viewMode,
    locationPath: currentTab.location.path,
    historyIndex: currentTab.historyIndex,
    historyLength: currentTab.history.length,
    quickLookEnabled,
  };
  const rotatableTarget = contextTarget ? isRotatableImageEntry(contextTarget) : false;
  const quickImagePattern = /\.(png|jpe?g|webp|bmp|tiff?|gif)$/i;
  const quickImagePaths = actionEntries
    .filter((entry) => entry.kind === "file" && quickImagePattern.test(entry.id || entry.name))
    .map((entry) => entry.id);
  const quickFilePaths = actionEntries
    .filter((entry) => entry.kind === "file")
    .map((entry) => entry.id);
  const actionsCatalog = useActionsStore((state) => state.catalog);
  const customActions = actionsCatalog?.actions ?? [];
  const builtinActions = actionsCatalog?.builtins ?? [];
  const stateOf = (id: Parameters<typeof getActionState>[0]) => getActionState(id, ctx);
  const disabledProps = (id: Parameters<typeof getActionState>[0]) => {
    const state = stateOf(id);
    return {
      disabled: !state.enabled,
      title: !state.enabled && state.reason ? t(state.reason) : undefined,
    };
  };

  const copyEntries = () => {
    void clipboard.copy(tab.id, actionEntries);
  };
  const cutEntries = () => {
    void clipboard.cut(tab.id, actionEntries);
  };
  const pasteInto = (folder?: string | null) => {
    void clipboard.paste(tab.id, folder ?? null);
  };
  const copyNames = () => {
    void clipboard.copyNames(actionEntries);
  };
  const actionPaths = actionEntries.map((entry) => entry.id);
  const realFileSelection = realFileProvider && actionEntries.length > 0;
  const backgroundDir =
    !contextTarget && currentTab.location.provider === "local" ? currentTab.location.path : null;
  const copyTextToClipboard = async (text: string, title: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API can be unavailable in jsdom/headless contexts.
    }
    useToastStore.getState().push({ title, tone: "success", durationMs: 2500 });
  };
  const copyPathFormatOptions = {
    basePath: currentTab.location.path,
    platform: platform ?? "windows",
  };
  const canCopyPathFormat = (format: PathCopyFormat) =>
    realFileSelection &&
    formatCopyPaths(
      actionEntries.map((entry) => ({ id: entry.id, name: entry.name })),
      format,
      copyPathFormatOptions,
    ) !== null;
  const copyPathVariant = (format: PathCopyFormat) => {
    const text = formatCopyPaths(
      actionEntries.map((entry) => ({ id: entry.id, name: entry.name })),
      format,
      copyPathFormatOptions,
    );
    if (text === null) return;
    void copyTextToClipboard(text, t("browser.copiedPath"));
  };
  const copyBackgroundPathVariant = (format: PathCopyFormat) => {
    if (!backgroundDir) return;
    const text = formatCopyPaths([{ id: backgroundDir, name: currentTab.title }], format, {
      basePath: backgroundDir,
      platform: platform ?? "windows",
    });
    if (text === null) return;
    void copyTextToClipboard(text, t("browser.copiedPath"));
  };
  const copyFolderStructure = async (targetPath: string | null) => {
    if (!targetPath) return;
    try {
      const result = await api.getFolderStructure(targetPath);
      await copyTextToClipboard(result.text, t("developer.copiedFolderStructure"));
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  };
  const structureFolder =
    realFileSelection && actionEntries.length === 1 && actionEntries[0]?.kind === "folder"
      ? actionEntries[0].id
      : null;
  const newItemDisabled = currentTab.location.provider !== "local";
  const shellMenuSupported = capabilities?.supportsShellMenu === true;
  const shellMenuActive = shellMenuSupported && shellVerbsEnabled;
  const shellPaths = contextTarget ? actionPaths : [];
  const shellSelectionKey = `${contextTarget ? "items" : "background"}|${
    contextTarget ? [...shellPaths].sort().join("\u001f") : (backgroundDir ?? "")
  }`;

  useEffect(() => {
    let cancelled = false;
    if (!shellMenuActive) {
      setShellMenu(null);
      setShellMenuLoading(false);
      setShellMenuError(null);
      return;
    }
    const isItems = shellSelectionKey.startsWith("items|");
    const keyPaths = isItems
      ? shellSelectionKey.slice("items|".length).split("\u001f").filter(Boolean)
      : [];
    const keyBackground = isItems ? null : shellSelectionKey.slice("background|".length);
    if (isItems && keyPaths.length === 0) return;
    if (!isItems && !keyBackground) return;
    setShellMenuLoading(true);
    setShellMenuError(null);
    const timer = setTimeout(() => {
      api
        .getShellContextMenu(keyPaths, keyBackground, false)
        .then((response) => {
          if (cancelled) return;
          setShellMenu(response);
          setShellMenuLoading(false);
        })
        .catch((reason) => {
          if (cancelled) return;
          const envelope = toErrorEnvelope(reason);
          setShellMenuError(envelope.message);
          setShellMenu(null);
          setShellMenuLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [shellMenuActive, shellSelectionKey]);

  const invokeShellVerb = (verb: ShellVerb) => {
    const target = contextTarget?.id ?? backgroundDir;
    if (verb.canonical === "properties" && target) {
      void api.openNativeProperties(target, null).catch((reason) => {
        useToastStore.getState().pushError(toErrorEnvelope(reason));
      });
      return;
    }
    void api
      .invokeShellContextMenu(shellPaths, backgroundDir, verb.id)
      .then(() => {
        // External verbs may change items on disk; watchers refresh, and a short
        // delayed refresh covers shells that do not notify immediately.
        window.setTimeout(() => void refresh(tab.id), 450);
      })
      .catch((reason) => {
        useToastStore.getState().pushError(toErrorEnvelope(reason));
      });
  };

  const promotedCanonicals = new Set<string>(PROMOTED_SHELL_CANONICALS);
  const promotedVerbs: ShellVerb[] = [];
  if (shellMenu && !shellMenuLoading) {
    const seen = new Set<string>();
    for (const verb of shellMenu.verbs) {
      if (
        verb.isSeparator ||
        verb.isSubmenu ||
        verb.disabled ||
        !verb.canonical ||
        !promotedCanonicals.has(verb.canonical) ||
        seen.has(verb.canonical)
      ) {
        continue;
      }
      seen.add(verb.canonical);
      promotedVerbs.push(verb);
    }
  }
  const shellDeltaVerbs =
    shellMenu && !shellMenuLoading
      ? filterShellMenuDelta(shellMenu.verbs, contextTarget ? "item" : "background")
      : [];

  const shellMenuSection = shellMenuActive ? (
    <>
      {promotedVerbs.map((verb) => (
        <ContextMenuItem
          key={`promoted-${verb.canonical}-${verb.id}`}
          data-testid={`context-shell-promoted-${verb.canonical}`}
          icon={verb.iconDataUrl ? undefined : <SlidersIcon size={14} />}
          onSelect={() => invokeShellVerb(verb)}
        >
          {verb.label}
        </ContextMenuItem>
      ))}
      <ContextMenuSub>
        <ContextMenuSubTrigger
          icon={<SlidersIcon size={14} />}
          data-testid="context-show-more-options"
        >
          {t("browser.menuExtra.showMoreOptions")}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent
          className="max-h-[420px] min-w-[240px] overflow-y-auto"
          data-testid="shell-menu-content"
        >
          {shellMenuLoading ? (
            <div
              className="flex items-center gap-2 px-2 py-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
              data-testid="shell-menu-loading"
            >
              <Spinner size={13} />
              {t("browser.shellMenu.loading")}
            </div>
          ) : null}
          {shellMenuError ? (
            <div
              className="px-2 py-2 text-[length:var(--text-xs)] text-[var(--danger)]"
              data-testid="shell-menu-error"
            >
              {shellMenuError}
            </div>
          ) : null}
          {shellMenu?.warning ? (
            <div
              className="max-w-[280px] px-2 py-2 text-[length:var(--text-xs)] text-[var(--warning)]"
              data-testid="shell-menu-warning"
            >
              {shellMenu.warning}
            </div>
          ) : null}
          {!shellMenuLoading &&
          !shellMenuError &&
          shellMenu &&
          shellMenu.verbs.length > 0 &&
          shellDeltaVerbs.length === 0 ? (
            <ContextMenuLabel data-testid="shell-menu-empty">
              {t("browser.shellMenu.empty")}
            </ContextMenuLabel>
          ) : null}
          {!shellMenuLoading && shellDeltaVerbs.length > 0 ? (
            <ShellVerbItems
              verbs={shellDeltaVerbs}
              onInvoke={invokeShellVerb}
              testIdPrefix="shell-menu"
            />
          ) : null}
        </ContextMenuSubContent>
      </ContextMenuSub>
    </>
  ) : null;

  const isArchiveProvider = currentTab.location.provider === "archive";
  const parsedArchiveLocation = isArchiveProvider
    ? parseArchivePath(currentTab.location.path)
    : null;
  const compressTargets = !contextTarget
    ? currentTab.location.provider === "local"
      ? currentTab.entries.filter((entry) => !entry.hidden).map((entry) => entry.id)
      : []
    : realFileProvider
      ? actionEntries.map((entry) => entry.id)
      : [];
  const compressTargetsKey = compressTargets.join("\u001f");
  // biome-ignore lint/correctness/useExhaustiveDependencies: compressTargetsKey intentionally re-runs the scan when the selection changes
  useEffect(() => {
    let cancelled = false;
    if (compressTargets.length === 0) {
      setCompressScan(null);
      setCompressScanError(null);
      return;
    }
    setCompressScan(null);
    setCompressScanError(null);
    api
      .scanCompressPaths(compressTargets)
      .then((result) => {
        if (!cancelled) setCompressScan(result);
      })
      .catch((reason) => {
        if (!cancelled) {
          setCompressScan(null);
          setCompressScanError(toErrorEnvelope(reason).message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [compressTargetsKey]);

  const compressDirectory = (() => {
    if (currentTab.location.provider === "local") return currentTab.location.path;
    const first = compressTargets[0];
    if (!first) return "";
    return parentPath(first, platform) ?? "";
  })();
  const compressEnabled = Boolean(compressScan && compressScan.files > 0);
  const compressReason = !compressScan
    ? compressScanError
    : compressScan.files === 0
      ? t("browser.menu.compressEmptyFolder")
      : null;

  const openCompressDialog = (sources: string[]) => {
    if (!compressDirectory || sources.length === 0) return;
    void useArchivesStore.getState().openCompressDialog({
      tabId: tab.id,
      directory: compressDirectory,
      sources,
    });
  };
  const compressQuick = (format: "zip" | "7z" | "tar.gz") => {
    if (!compressDirectory || compressTargets.length === 0) return;
    void useArchivesStore.getState().compressQuick({
      directory: compressDirectory,
      sources: compressTargets,
      format,
    });
  };

  const archiveContext = (() => {
    if (isArchiveProvider && parsedArchiveLocation) {
      const outerFile = parsedArchiveLocation.archives[0] ?? "";
      return {
        archivePath: currentTab.location.path,
        archiveName: archiveNameOf(parsedArchiveLocation),
        parentFolder: extractionParentForArchive(outerFile, platform),
        password: currentTab.archivePassword,
        selectedInnerPaths: actionPaths
          .map((id) => parseArchiveEntryId(id)?.inner ?? null)
          .filter((inner): inner is string => inner !== null),
      };
    }
    if (contextTarget && realFileProvider && isArchiveFileName(contextTarget.name)) {
      const parent = parentPath(contextTarget.id, platform) ?? currentTab.location.path;
      return {
        archivePath: buildArchivePath({ archives: [contextTarget.id], inner: "" }),
        archiveName: contextTarget.name,
        parentFolder: parent,
        password: null as string | null,
        selectedInnerPaths: [] as string[],
      };
    }
    return null;
  })();

  const openExtractDialog = (selectedOnly: boolean) => {
    if (!archiveContext) return;
    useArchivesStore.getState().openExtractDialog({
      archivePath: archiveContext.archivePath,
      archiveName: archiveContext.archiveName,
      entries: selectedOnly ? archiveContext.selectedInnerPaths : [],
      parentFolder: archiveContext.parentFolder,
      tabId: tab.id,
      password: archiveContext.password,
    });
  };
  const extractHere = () => {
    if (!archiveContext) return;
    void useArchivesStore.getState().extractHere({
      archivePath: archiveContext.archivePath,
      entries: archiveContext.selectedInnerPaths,
      destination: archiveContext.parentFolder,
      password: archiveContext.password,
      tabId: tab.id,
    });
  };
  const extractToFolder = () => {
    if (!archiveContext) return;
    const destination = `${archiveContext.parentFolder}${platform === "windows" ? "\\" : "/"}${defaultExtractFolderName(archiveContext.archiveName)}`;
    void useArchivesStore.getState().extractToFolder({
      archivePath: archiveContext.archivePath,
      entries: archiveContext.selectedInnerPaths,
      destination,
      password: archiveContext.password,
      tabId: tab.id,
    });
  };
  const showArchiveInFolder = () => {
    const outer =
      parsedArchiveLocation?.archives[0] ??
      (contextTarget && isArchiveFileName(contextTarget.name) ? contextTarget.id : "");
    if (!outer) return;
    void (async () => {
      try {
        const parent = await api.localParentLocation(localLocation(outer));
        if (!parent) return;
        await useBrowserStore.getState().navigate(tab.id, parent, {
          selectAfterLoad: outer,
          recordRecent: false,
        });
      } catch (reason) {
        useToastStore.getState().pushError(toErrorEnvelope(reason));
      }
    })();
  };
  const makeAliasForSelection = async (mode: "default" | "link" | "symlink" = "default") => {
    await useLinksStore.getState().makeAlias(
      tab.id,
      actionEntries.map((entry) => entry.id),
      mode,
    );
  };
  const showOriginalForTarget = async () => {
    if (!contextTarget) return;
    await useLinksStore.getState().showOriginal(tab.id, contextTarget);
  };
  const pasteShortcutInto = async (folder?: string | null) => {
    await useLinksStore.getState().pasteShortcut(tab.id, folder ?? null);
  };
  const contextIsLinkLike = Boolean(
    contextTarget &&
      (contextTarget.kind === "alias" ||
        contextTarget.kind === "symlink" ||
        contextTarget.isSymlink ||
        contextTarget.extension === "lnk" ||
        contextTarget.extension === "desktop" ||
        contextTarget.extension === "url"),
  );

  const compressSubmenu = (
    <ContextMenuSub>
      <ContextMenuSubTrigger
        icon={<CompressIcon size={14} />}
        data-testid="context-compress-submenu"
        disabled={!compressEnabled}
        title={!compressEnabled ? (compressReason ?? undefined) : undefined}
      >
        {t("browser.menu.compress")}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="min-w-[220px]">
        <ContextMenuItem
          icon={<CompressIcon size={14} />}
          data-testid="context-compress"
          disabled={!compressEnabled}
          onSelect={() => openCompressDialog(compressTargets)}
        >
          {t("browser.menu.compressDialog")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          data-testid="context-compress-zip"
          disabled={!compressEnabled}
          onSelect={() => compressQuick("zip")}
        >
          {t("browser.menu.compressToZip")}
        </ContextMenuItem>
        <ContextMenuItem
          data-testid="context-compress-7z"
          disabled={!compressEnabled}
          onSelect={() => compressQuick("7z")}
        >
          {t("browser.menu.compressTo7z")}
        </ContextMenuItem>
        <ContextMenuItem
          data-testid="context-compress-targz"
          disabled={!compressEnabled}
          onSelect={() => compressQuick("tar.gz")}
        >
          {t("browser.menu.compressToTarGz")}
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  );

  const newMenuItems = (
    <>
      <ContextMenuItem
        icon={<FolderIcon size={14} />}
        shortcut={shortcutLabel("newFolder", preset)}
        data-testid="menu-new-folder"
        disabled={newItemDisabled}
        onSelect={() => void useRenameStore.getState().createNewItem(tab.id, "folder")}
      >
        {t("newMenu.folder")}
      </ContextMenuItem>
      <ContextMenuItem
        icon={<LinkIcon size={14} />}
        data-testid="menu-new-shortcut"
        disabled={newItemDisabled}
        onSelect={() => {
          useLinksStore.getState().openNewShortcut(currentTab.location.path, tab.id);
        }}
      >
        {t("newMenu.shortcut")}
      </ContextMenuItem>
      <ContextMenuItem
        icon={<ImageIcon size={14} />}
        data-testid="menu-new-bitmap-image"
        disabled={newItemDisabled}
        onSelect={() => void useRenameStore.getState().createNewItem(tab.id, "bitmapImage")}
      >
        {t("newMenu.bitmapImage")}
      </ContextMenuItem>
      <ContextMenuItem
        icon={<FileIcon size={14} />}
        data-testid="menu-new-word-document"
        disabled={newItemDisabled}
        onSelect={() => void useRenameStore.getState().createNewItem(tab.id, "wordDocument")}
      >
        {t("newMenu.wordDocument")}
      </ContextMenuItem>
      <ContextMenuItem
        icon={<FileIcon size={14} />}
        data-testid="menu-new-powerpoint"
        disabled={newItemDisabled}
        onSelect={() => void useRenameStore.getState().createNewItem(tab.id, "powerPoint")}
      >
        {t("newMenu.powerPoint")}
      </ContextMenuItem>
      <ContextMenuItem
        icon={<FileIcon size={14} />}
        data-testid="menu-new-text-document"
        disabled={newItemDisabled}
        onSelect={() => void useRenameStore.getState().createNewItem(tab.id, "textDocument")}
      >
        {t("newMenu.textDocument")}
      </ContextMenuItem>
      <ContextMenuItem
        icon={<FileIcon size={14} />}
        data-testid="menu-new-excel-worksheet"
        disabled={newItemDisabled}
        onSelect={() => void useRenameStore.getState().createNewItem(tab.id, "excelWorksheet")}
      >
        {t("newMenu.excelWorksheet")}
      </ContextMenuItem>
      <ContextMenuItem
        icon={<CompressIcon size={14} />}
        data-testid="menu-new-zip-folder"
        disabled={newItemDisabled}
        onSelect={() => void useRenameStore.getState().createNewItem(tab.id, "zipFolder")}
      >
        {t("newMenu.zipFolder")}
      </ContextMenuItem>
      {templates.length > 0 ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuLabel>{t("newMenu.templates")}</ContextMenuLabel>
          {templates.map((template) => (
            <ContextMenuItem
              key={template.id}
              icon={<FileIcon size={14} />}
              data-testid={`menu-new-template-${template.id}`}
              disabled={newItemDisabled}
              onSelect={() => void useRenameStore.getState().createNewItem(tab.id, template.id)}
            >
              {template.label}
            </ContextMenuItem>
          ))}
        </>
      ) : null}
    </>
  );

  const contextIsCloud = Boolean(
    contextTarget &&
      (contextCloudStatus?.cloud || cloudRootForPath(cloudRoots, contextTarget.id, platform)),
  );
  const cloudPathList = contextTarget ? actionPaths : [];
  const {
    actions: cloudActions,
    loading: cloudActionsLoading,
    error: cloudActionsError,
    reload: reloadCloudActions,
  } = useCloudActions(cloudPathList, contextIsCloud);
  const shareableCloudActions = cloudShareActions(cloudActions);
  const cloudSubmenu = contextIsCloud ? (
    <ContextMenuSub
      onOpenChange={(open) => {
        if (open) reloadCloudActions();
      }}
    >
      <ContextMenuSubTrigger icon={<CloudIcon size={14} />} data-testid="context-cloud-actions">
        {t("cloud.actions.menu")}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="min-w-[240px]" data-testid="context-cloud-actions-content">
        {cloudActionsLoading ? (
          <ContextMenuLabel data-testid="context-cloud-actions-loading">
            {t("common.loading")}
          </ContextMenuLabel>
        ) : cloudActionsError ? (
          <ContextMenuItem onSelect={reloadCloudActions}>{t("common.retry")}</ContextMenuItem>
        ) : cloudActions.length === 0 ? (
          <ContextMenuLabel data-testid="context-cloud-actions-empty">
            {t("cloud.actions.empty")}
          </ContextMenuLabel>
        ) : (
          cloudActions.map((action) => (
            <ContextMenuItem
              key={action.id}
              data-testid={`context-cloud-action-${action.id}`}
              title={action.detail ?? action.label}
              onSelect={() => {
                void runCloudAction(cloudPathList, action).then((ok) => {
                  if (ok) reloadCloudActions();
                });
              }}
            >
              {action.label}
            </ContextMenuItem>
          ))
        )}
      </ContextMenuSubContent>
    </ContextMenuSub>
  ) : null;

  const tagsSubmenu = (
    <ContextMenuSub
      onOpenChange={(open) => {
        if (open) void loadTags();
      }}
    >
      <ContextMenuSubTrigger
        icon={<CheckIcon size={14} />}
        data-testid="context-tags-submenu"
        {...disabledProps("tag")}
      >
        {t("browser.menuExtra.tags")}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="min-w-[220px]">
        {tags.length === 0 ? (
          <ContextMenuLabel>{t("browser.menuExtra.noTags")}</ContextMenuLabel>
        ) : (
          tags.map((tag) => {
            const assignedCount = actionEntries.filter((entry) =>
              (entry.tags ?? []).includes(tag.name),
            ).length;
            const all = actionEntries.length > 0 && assignedCount === actionEntries.length;
            const some = assignedCount > 0 && !all;
            return (
              <ContextMenuCheckboxItem
                key={tag.id}
                data-testid={`context-tag-${tag.id}`}
                checked={all ? true : some ? "indeterminate" : false}
                onCheckedChange={(checked) => {
                  if (actionPaths.length === 0) return;
                  void useTagsStore
                    .getState()
                    .setTagsForPaths(
                      actionPaths,
                      checked === true ? [tag.id] : [],
                      checked === true ? [] : [tag.id],
                    );
                  setStateTick((value) => value + 1);
                }}
              >
                <span className="inline-flex items-center gap-2">
                  <TagDot color={tag.color} />
                  {tag.name}
                </span>
              </ContextMenuCheckboxItem>
            );
          })
        )}
        <ContextMenuSeparator />
        <ContextMenuItem
          icon={<PlusIcon size={14} />}
          data-testid="context-edit-tags"
          disabled={actionPaths.length === 0}
          onSelect={() => useUiStore.getState().openTagEditor(actionPaths)}
        >
          {t("browser.menuExtra.editTags")}
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  );

  return (
    <ContextMenuContent data-testid="item-context-menu" className="min-w-[240px]">
      {contextTarget ? (
        <>
          <ContextMenuLabel className="truncate max-w-[280px]">
            {contextTarget.name}
          </ContextMenuLabel>
          <ContextMenuItem
            icon={<FolderIcon size={14} />}
            shortcut={shortcutLabel("open", preset)}
            {...disabledProps("open")}
            onSelect={() => void openEntry(tab.id, contextTarget)}
          >
            {t("browser.menu.open")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<EyeIcon size={14} />}
            shortcut={shortcutLabel("quickLook", preset)}
            data-testid="context-quick-look"
            {...disabledProps("quickLook")}
            onSelect={() => usePreviewStore.getState().openQuickLook(tab.id)}
          >
            {t("browser.menuExtra.quickLook")}
          </ContextMenuItem>
          {["search", "smart-folder", "gallery"].includes(currentTab.location.provider) ? (
            <ContextMenuItem
              icon={<FolderIcon size={14} />}
              data-testid="context-show-in-folder"
              onSelect={() => void revealInFolder(contextTarget.id)}
            >
              {t("search.actions.showInFolder")}
            </ContextMenuItem>
          ) : null}
          {contextIsLinkLike ? (
            <ContextMenuItem
              icon={<LinkIcon size={14} />}
              data-testid="context-show-original"
              onSelect={() => void showOriginalForTarget()}
            >
              {t("browser.menu.showOriginal")}
            </ContextMenuItem>
          ) : null}
          {archiveContext && !isArchiveProvider ? (
            <>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-open-archive"
                onSelect={() => void openEntry(tab.id, contextTarget)}
              >
                {t("browser.menu.openArchive")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-all"
                onSelect={() => openExtractDialog(false)}
              >
                {t("browser.menu.extractAll")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-here"
                onSelect={extractHere}
              >
                {t("browser.menu.extractHere")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-to-folder"
                onSelect={extractToFolder}
              >
                {t("browser.menu.extractToFolder", {
                  name: defaultExtractFolderName(contextTarget.name),
                })}
              </ContextMenuItem>
            </>
          ) : null}
          {isArchiveProvider && archiveContext ? (
            <>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-selected"
                disabled={archiveContext.selectedInnerPaths.length === 0}
                onSelect={() => openExtractDialog(true)}
              >
                {t("browser.menu.extractSelected")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-all"
                onSelect={() => openExtractDialog(false)}
              >
                {t("browser.menu.extractAll")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-here"
                onSelect={extractHere}
              >
                {t("browser.menu.extractHere")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-to-folder"
                onSelect={extractToFolder}
              >
                {t("browser.menu.extractToFolder", {
                  name: defaultExtractFolderName(archiveContext.archiveName),
                })}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ArchiveIcon size={14} />}
                data-testid="context-archive-show-in-folder"
                onSelect={showArchiveInFolder}
              >
                {t("browser.menu.showArchiveInFolder")}
              </ContextMenuItem>
            </>
          ) : null}
          {contextTarget.kind === "folder" ? (
            <>
              <ContextMenuItem
                icon={<PlusIcon size={14} />}
                shortcut="Ctrl+Enter"
                {...disabledProps("openInNewTab")}
                onSelect={() => {
                  createTab(localLocation(contextTarget.id), { activate: true });
                }}
              >
                {t("browser.menu.openInNewTab")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<PlusIcon size={14} />}
                {...disabledProps("openInNewWindow")}
                onSelect={() => void openLocationInNewWindow(localLocation(contextTarget.id))}
              >
                {t("browser.menu.openInNewWindow")}
              </ContextMenuItem>
            </>
          ) : null}
          {contextTarget.kind === "file" ? (
            <ContextMenuSub>
              <ContextMenuSubTrigger
                icon={<FolderIcon size={14} />}
                data-testid="context-open-with"
              >
                {t("browser.menuExtra.openWith")}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="min-w-[220px]">
                {openWithApps
                  .filter((app) => app.id !== "openas")
                  .map((app) => (
                    <ContextMenuItem
                      key={app.id}
                      data-testid={`context-open-with-${app.id}`}
                      onSelect={() => {
                        void api.openWithApp(contextTarget.id, app.id).catch(() => {
                          useUiStore.getState().openOpenWith(contextTarget.id);
                        });
                      }}
                    >
                      {app.name}
                      {app.isDefault ? " ✓" : ""}
                    </ContextMenuItem>
                  ))}
                <ContextMenuSeparator />
                <ContextMenuItem
                  data-testid="context-open-with-choose"
                  onSelect={() => useUiStore.getState().openOpenWith(contextTarget.id)}
                >
                  {t("browser.menuExtra.chooseApp")}
                </ContextMenuItem>
              </ContextMenuSubContent>
            </ContextMenuSub>
          ) : null}
          {realFileProvider ? (
            <>
              <DeveloperMenus
                variant="context"
                path={contextTarget.id}
                paths={actionPaths}
                terminalTriggerTestId="context-open-terminal"
                editorTriggerTestId="context-open-editor"
                terminalItemPrefix="context-terminal"
                editorItemPrefix="context-editor"
              />
              <ContextMenuSub>
                <ContextMenuSubTrigger
                  icon={<ShareIcon size={14} />}
                  data-testid="context-share"
                  disabled={!realFileSelection}
                >
                  {t("browser.menuExtra.share")}
                </ContextMenuSubTrigger>
                <ContextMenuSubContent className="min-w-[240px]">
                  <ContextMenuItem
                    data-testid="context-share-nearby"
                    disabled={!realFileSelection}
                    onSelect={() => sendViaNearby(actionPaths)}
                  >
                    {t("share.sendNearby")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    data-testid="context-share-os"
                    disabled={!realFileSelection}
                    onSelect={() => void shareWithOs(actionPaths)}
                  >
                    {t("share.shareWithOs")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    data-testid="context-share-copy-path"
                    onSelect={() => void copyPaths(tab.id, actionPaths)}
                  >
                    {t("share.copyPath")}
                  </ContextMenuItem>
                  {contextIsCloud ? (
                    <>
                      <ContextMenuSeparator />
                      <ContextMenuLabel>{t("share.cloudHeading")}</ContextMenuLabel>
                      {cloudActionsLoading ? (
                        <ContextMenuLabel>{t("common.loading")}</ContextMenuLabel>
                      ) : shareableCloudActions.length === 0 ? (
                        <ContextMenuItem disabled data-testid="context-share-cloud-none">
                          {t("share.cloudUnavailable")}
                        </ContextMenuItem>
                      ) : (
                        shareableCloudActions.map((action) => (
                          <ContextMenuItem
                            key={action.id}
                            data-testid={`context-share-cloud-${action.id}`}
                            onSelect={() => {
                              void runCloudAction(cloudPathList, action).then((ok) => {
                                if (ok) reloadCloudActions();
                              });
                            }}
                          >
                            {action.label}
                          </ContextMenuItem>
                        ))
                      )}
                    </>
                  ) : null}
                </ContextMenuSubContent>
              </ContextMenuSub>
              {contextTarget.extension === "lnk" ||
              contextTarget.kind === "alias" ||
              contextTarget.kind === "symlink" ? (
                <ContextMenuItem
                  icon={<FolderIcon size={14} />}
                  data-testid="context-open-file-location"
                  onSelect={() => {
                    void api.openShortcutLocation(contextTarget.id).catch((reason) => {
                      useToastStore.getState().pushError(toErrorEnvelope(reason));
                    });
                  }}
                >
                  {t("browser.menuExtra.openFileLocation")}
                </ContextMenuItem>
              ) : null}
              {/^\\\\wsl(\.localhost|\$)\\/i.test(contextTarget.id) ? (
                <ContextMenuItem
                  icon={<CopyIcon size={14} />}
                  data-testid="context-copy-linux-path"
                  onSelect={() => {
                    void api
                      .resolveWslPath(contextTarget.id)
                      .then((mapped) => {
                        if (mapped) return navigator.clipboard.writeText(mapped.linuxPath);
                        return undefined;
                      })
                      .catch((reason) => {
                        useToastStore.getState().pushError(toErrorEnvelope(reason));
                      });
                  }}
                >
                  {t("browser.menuExtra.copyLinuxPath")}
                </ContextMenuItem>
              ) : null}
            </>
          ) : null}
          <ContextMenuSeparator />
          {realFileSelection ? (
            platform === "linux" ? (
              <ContextMenuSub>
                <ContextMenuSubTrigger
                  icon={<LinkIcon size={14} />}
                  data-testid="context-make-alias"
                  {...disabledProps("makeAlias")}
                >
                  {t("browser.menu.makeAliasLinux")}
                </ContextMenuSubTrigger>
                <ContextMenuSubContent className="min-w-[220px]">
                  <ContextMenuItem
                    data-testid="context-make-alias-link"
                    onSelect={() => void makeAliasForSelection("default")}
                  >
                    {t("browser.menu.makeAliasLink")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    data-testid="context-make-symlink"
                    onSelect={() => void makeAliasForSelection("symlink")}
                  >
                    {t("browser.menu.makeSymbolicLink")}
                  </ContextMenuItem>
                </ContextMenuSubContent>
              </ContextMenuSub>
            ) : (
              <ContextMenuItem
                icon={<LinkIcon size={14} />}
                data-testid="context-make-alias"
                {...disabledProps("makeAlias")}
                onSelect={() => void makeAliasForSelection("default")}
              >
                {t("browser.menu.makeAlias")}
              </ContextMenuItem>
            )
          ) : null}
          <ContextMenuItem
            icon={<ScissorsIcon size={14} />}
            shortcut={shortcutLabel("cut", preset)}
            {...disabledProps("cut")}
            onSelect={cutEntries}
          >
            {t("browser.menu.cut")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<CopyIcon size={14} />}
            shortcut={shortcutLabel("copy", preset)}
            {...disabledProps("copy")}
            onSelect={copyEntries}
          >
            {t("browser.menu.copy")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<CopyIcon size={14} />}
            shortcut={shortcutLabel("paste", preset)}
            {...disabledProps("paste")}
            onSelect={() => pasteInto(contextTarget.kind === "folder" ? contextTarget.id : null)}
          >
            {t("browser.menu.paste")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<CopyIcon size={14} />}
            {...disabledProps("copyName")}
            onSelect={copyNames}
          >
            {t("browser.menu.copyName")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<CopyIcon size={14} />}
            shortcut={shortcutLabel("copyPath", preset)}
            {...disabledProps("copyPath")}
            onSelect={() =>
              void copyPaths(
                tab.id,
                actionEntries.length > 0 ? actionEntries.map((entry) => entry.id) : undefined,
              )
            }
          >
            {t("browser.menu.copyPath")}
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger
              icon={<CopyIcon size={14} />}
              data-testid="context-copy-path-as"
              disabled={!realFileSelection}
            >
              {t("developer.copyPathAs")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="min-w-[230px]">
              <ContextMenuItem
                data-testid="context-copy-absolute-path"
                onSelect={() => copyPathVariant("absolute")}
              >
                {t("developer.copyAbsolutePath")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-copy-relative-path"
                disabled={!canCopyPathFormat("relative")}
                onSelect={() => copyPathVariant("relative")}
              >
                {t("developer.copyRelativePath")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-copy-parent-path"
                disabled={!canCopyPathFormat("parent")}
                onSelect={() => copyPathVariant("parent")}
              >
                {t("developer.copyParentFolderPath")}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                data-testid="context-copy-quoted-path"
                onSelect={() => copyPathVariant("quoted")}
              >
                {t("developer.copyQuotedPath")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-copy-unix-path"
                onSelect={() => copyPathVariant("unix")}
              >
                {t("developer.copyUnixPath")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-copy-quoted-unix-path"
                onSelect={() => copyPathVariant("quotedUnix")}
              >
                {t("developer.copyQuotedUnixPath")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-copy-file-url"
                onSelect={() => copyPathVariant("fileUrl")}
              >
                {t("developer.copyFileUrl")}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                data-testid="context-copy-markdown-link"
                onSelect={() => copyPathVariant("markdown")}
              >
                {t("developer.copyMarkdownLink")}
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuItem
            icon={<FolderIcon size={14} />}
            data-testid="context-copy-folder-structure"
            disabled={!structureFolder}
            title={!structureFolder ? t("developer.copyFolderStructureHint") : undefined}
            onSelect={() => void copyFolderStructure(structureFolder)}
          >
            {t("developer.copyFolderStructure")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={isFavorite ? <CheckIcon size={14} /> : <StarIcon size={14} />}
            onSelect={() =>
              void toggleFavorite({
                path: contextTarget.id,
                name: contextTarget.name,
                kind: contextTarget.kind === "folder" ? "folder" : "file",
              })
            }
          >
            {isFavorite ? t("browser.menu.unpinFavorite") : t("browser.menu.pinFavorite")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={<PencilIcon size={14} />}
            shortcut={shortcutLabel("rename", preset)}
            data-testid="context-rename"
            {...disabledProps("rename")}
            onSelect={() => useRenameStore.getState().startRename(tab.id, contextTarget.id)}
          >
            {t("browser.menu.rename")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<CopyIcon size={14} />}
            shortcut={shortcutLabel("duplicate", preset)}
            data-testid="context-duplicate"
            {...disabledProps("duplicate")}
            onSelect={() => void useRenameStore.getState().duplicateSelection(tab.id)}
          >
            {t("browser.menuExtra.duplicate")}
          </ContextMenuItem>
          {actionEntries.length > 0 ? (
            <>
              <ContextMenuItem
                icon={<PencilIcon size={14} />}
                data-testid="context-batch-rename"
                onSelect={() =>
                  useUiStore.getState().openBatchRename(actionEntries.map((entry) => entry.id))
                }
              >
                {t("phase14.batch.open")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<StarIcon size={14} />}
                data-testid="context-folder-appearance"
                onSelect={() =>
                  useUiStore.getState().openFolderAppearance(actionEntries.map((entry) => entry.id))
                }
              >
                {t("phase14.appearance.title")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-copy-to"
                onSelect={() =>
                  useUiStore.getState().openCopyMoveTo(
                    actionEntries.map((entry) => entry.id),
                    "copy",
                  )
                }
              >
                {t("phase14.copyMove.copyTo")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-move-to"
                onSelect={() =>
                  useUiStore.getState().openCopyMoveTo(
                    actionEntries.map((entry) => entry.id),
                    "move",
                  )
                }
              >
                {t("phase14.copyMove.moveTo")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-power-tools"
                onSelect={() => useUiStore.getState().openPowerTools()}
              >
                {t("phase14.tools.open")}
              </ContextMenuItem>
            </>
          ) : null}
          {quickFilePaths.length > 0 ? (
            <ContextMenuSub>
              <ContextMenuSubTrigger
                icon={<RotateRightIcon size={14} />}
                data-testid="context-quick-actions"
              >
                {t("browser.menuExtra.quickActions")}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="min-w-[230px]">
                {rotatableTarget ? (
                  <>
                    <ContextMenuItem
                      icon={<RotateLeftIcon size={14} />}
                      data-testid="context-rotate-left"
                      {...disabledProps("rotateLeft")}
                      onSelect={() =>
                        void usePreviewStore
                          .getState()
                          .rotateImage(contextTarget.id, "left", "overwrite")
                      }
                    >
                      {t("preview.actions.rotateLeft")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      icon={<RotateRightIcon size={14} />}
                      data-testid="context-rotate-right"
                      {...disabledProps("rotateRight")}
                      onSelect={() =>
                        void usePreviewStore
                          .getState()
                          .rotateImage(contextTarget.id, "right", "overwrite")
                      }
                    >
                      {t("preview.actions.rotateRight")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      icon={<SaveIcon size={14} />}
                      data-testid="context-rotate-copy"
                      {...disabledProps("saveRotatedCopy")}
                      onSelect={() =>
                        void usePreviewStore
                          .getState()
                          .rotateImage(contextTarget.id, "right", "copy")
                      }
                    >
                      {t("preview.actions.saveCopy")}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                  </>
                ) : null}
                <ContextMenuItem
                  data-testid="context-create-pdf"
                  disabled={quickImagePaths.length === 0}
                  title={
                    quickImagePaths.length === 0 ? t("quickActions.errors.selectImages") : undefined
                  }
                  onSelect={() => useQuickActionsStore.getState().openPdf(quickImagePaths)}
                >
                  {t("quickActions.contextCreatePdf")}
                </ContextMenuItem>
                <ContextMenuItem
                  data-testid="context-convert-image"
                  disabled={quickImagePaths.length === 0}
                  title={
                    quickImagePaths.length === 0 ? t("quickActions.errors.selectImages") : undefined
                  }
                  onSelect={() => useQuickActionsStore.getState().openConvert(quickImagePaths)}
                >
                  {t("quickActions.contextConvert")}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem
                  data-testid="context-advanced-image"
                  disabled={quickImagePaths.length === 0}
                  onSelect={() =>
                    useUiStore
                      .getState()
                      .openAdvancedAction(
                        "image",
                        quickImagePaths.length > 0
                          ? quickImagePaths
                          : actionEntries.map((entry) => entry.id),
                      )
                  }
                >
                  {t("phase14.advanced.imageTitle")}
                </ContextMenuItem>
                <ContextMenuItem
                  data-testid="context-advanced-pdf"
                  onSelect={() =>
                    useUiStore.getState().openAdvancedAction(
                      "pdf",
                      actionEntries.map((entry) => entry.id),
                    )
                  }
                >
                  {t("phase14.advanced.pdfTitle")}
                </ContextMenuItem>
                <ContextMenuItem
                  data-testid="context-advanced-media"
                  onSelect={() =>
                    useUiStore.getState().openAdvancedAction(
                      "media",
                      actionEntries.map((entry) => entry.id),
                    )
                  }
                >
                  {t("phase14.advanced.mediaTitle")}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem disabled title={t("preview.actions.desktopBackgroundPhase9")}>
                  {t("preview.actions.setDesktopBackground")}
                </ContextMenuItem>
              </ContextMenuSubContent>
            </ContextMenuSub>
          ) : null}
          {realFileSelection ? (
            <ContextMenuSub
              onOpenChange={(open) => {
                if (open) void useActionsStore.getState().loadCatalog();
              }}
            >
              <ContextMenuSubTrigger
                icon={<SlidersIcon size={14} />}
                data-testid="context-actions-submenu"
              >
                {t("actions.menu")}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="min-w-[230px]">
                <ContextMenuLabel>{t("actions.builtinHeading")}</ContextMenuLabel>
                {builtinActions.map((builtin) => (
                  <ContextMenuItem
                    key={builtin.id}
                    data-testid={`context-action-${builtin.id}`}
                    disabled={!builtin.available}
                    title={
                      !builtin.available ? (builtin.unavailableReason ?? undefined) : undefined
                    }
                    onSelect={() =>
                      void useActionsStore.getState().requestRunAction(builtin.id, actionPaths)
                    }
                  >
                    {builtin.name}
                  </ContextMenuItem>
                ))}
                <ContextMenuSeparator />
                <ContextMenuLabel>{t("actions.userHeading")}</ContextMenuLabel>
                {customActions.length === 0 ? (
                  <ContextMenuItem disabled>{t("actions.empty")}</ContextMenuItem>
                ) : (
                  customActions.map((action) => (
                    <ContextMenuItem
                      key={action.id}
                      data-testid={`context-action-${action.id}`}
                      onSelect={() =>
                        void useActionsStore.getState().requestRunAction(action.id, actionPaths)
                      }
                    >
                      {action.name}
                    </ContextMenuItem>
                  ))
                )}
              </ContextMenuSubContent>
            </ContextMenuSub>
          ) : null}
          <ContextMenuItem
            icon={<InfoIcon size={14} />}
            shortcut={shortcutLabel("properties", preset)}
            data-testid="context-get-info"
            {...disabledProps("properties")}
            onSelect={() => useUiStore.getState().openGetInfo(actionPaths)}
          >
            {t("browser.menu.properties")}
          </ContextMenuItem>
          {cloudSubmenu}
          {tagsSubmenu}
          {realFileSelection || (currentTab.location.provider === "local" && !contextTarget)
            ? compressSubmenu
            : null}
          <ContextMenuItem
            icon={<PlusIcon size={14} />}
            data-testid="context-new-folder-with-items"
            {...disabledProps("newFolderWithItems")}
            onSelect={() => void useRenameStore.getState().createFolderWithSelection(tab.id)}
          >
            {t("browser.menuExtra.newFolderWithItems")}
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger icon={<PlusIcon size={14} />} data-testid="context-new-submenu">
              {t("browser.menuExtra.new")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="min-w-[210px]">{newMenuItems}</ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={<TrashIcon size={14} />}
            shortcut={shortcutLabel("delete", preset)}
            data-testid="context-delete"
            {...disabledProps("moveToTrash")}
            onSelect={() => requestTrashForPaths(actionEntries.map((entry) => entry.id))}
          >
            {t("browser.menu.moveToTrash")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<TrashIcon size={14} />}
            shortcut={shortcutLabel("permanentDelete", preset)}
            danger
            {...disabledProps("permanentDelete")}
            onSelect={() =>
              void useOperationsStore
                .getState()
                .requestPermanentDelete(actionEntries.map((entry) => entry.id))
            }
          >
            {t("browser.menu.deletePermanently")}
          </ContextMenuItem>
          {shellMenuActive ? (
            <>
              <ContextMenuSeparator />
              {shellMenuSection}
            </>
          ) : null}
        </>
      ) : (
        <>
          <ContextMenuLabel>{t("browser.menu.folderBackground")}</ContextMenuLabel>
          <ContextMenuItem
            icon={<RefreshIcon size={14} />}
            shortcut="F5"
            onSelect={() => void refresh(tab.id)}
          >
            {t("browser.menu.refresh")}
          </ContextMenuItem>
          {currentTab.location.provider === "local" ? (
            <DeveloperMenus
              variant="context"
              path={backgroundDir}
              paths={backgroundDir ? [backgroundDir] : []}
              terminalTriggerTestId="context-background-open-terminal"
              editorTriggerTestId="context-background-open-editor"
              terminalItemPrefix="context-background-terminal"
              editorItemPrefix="context-background-editor"
            />
          ) : null}
          {isArchiveProvider && archiveContext ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-all"
                onSelect={() => openExtractDialog(false)}
              >
                {t("browser.menu.extractAll")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-here"
                onSelect={extractHere}
              >
                {t("browser.menu.extractHere")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ExtractIcon size={14} />}
                data-testid="context-extract-to-folder"
                onSelect={extractToFolder}
              >
                {t("browser.menu.extractToFolder", {
                  name: defaultExtractFolderName(archiveContext.archiveName),
                })}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<ArchiveIcon size={14} />}
                data-testid="context-archive-show-in-folder"
                onSelect={showArchiveInFolder}
              >
                {t("browser.menu.showArchiveInFolder")}
              </ContextMenuItem>
              <ContextMenuSeparator />
            </>
          ) : (
            <>
              <ContextMenuSeparator />
              <ContextMenuSub>
                <ContextMenuSubTrigger
                  icon={<PlusIcon size={14} />}
                  data-testid="context-new-submenu"
                >
                  {t("browser.menuExtra.new")}
                </ContextMenuSubTrigger>
                <ContextMenuSubContent className="min-w-[210px]">
                  {newMenuItems}
                </ContextMenuSubContent>
              </ContextMenuSub>
              {currentTab.location.provider === "local" ? (
                <>
                  <ContextMenuItem
                    icon={<PlusIcon size={14} />}
                    data-testid="context-new-folder-with-items"
                    {...disabledProps("newFolderWithItems")}
                    onSelect={() =>
                      void useRenameStore.getState().createFolderWithSelection(tab.id)
                    }
                  >
                    {t("browser.menuExtra.newFolderWithItems")}
                  </ContextMenuItem>
                  {compressSubmenu}
                </>
              ) : null}
              <ContextMenuSeparator />
            </>
          )}
          <ContextMenuItem
            icon={<CopyIcon size={14} />}
            {...disabledProps("paste")}
            onSelect={() => pasteInto(null)}
          >
            {t("browser.menu.paste")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<LinkIcon size={14} />}
            shortcut="Ctrl+Shift+V"
            data-testid="context-paste-shortcut"
            {...disabledProps("pasteShortcut")}
            onSelect={() => void pasteShortcutInto(null)}
          >
            {t("browser.menu.pasteShortcut")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<CopyIcon size={14} />}
            {...disabledProps("copyFolderPath")}
            onSelect={() => void copyPaths(tab.id, [])}
          >
            {t("browser.menu.copyFolderPath")}
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger
              icon={<CopyIcon size={14} />}
              data-testid="context-background-copy-path-as"
              disabled={!backgroundDir}
            >
              {t("developer.copyFolderPathAs")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="min-w-[230px]">
              <ContextMenuItem
                data-testid="context-background-copy-absolute-path"
                onSelect={() => copyBackgroundPathVariant("absolute")}
              >
                {t("developer.copyAbsolutePath")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-background-copy-quoted-path"
                onSelect={() => copyBackgroundPathVariant("quoted")}
              >
                {t("developer.copyQuotedPath")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-background-copy-unix-path"
                onSelect={() => copyBackgroundPathVariant("unix")}
              >
                {t("developer.copyUnixPath")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-background-copy-quoted-unix-path"
                onSelect={() => copyBackgroundPathVariant("quotedUnix")}
              >
                {t("developer.copyQuotedUnixPath")}
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="context-background-copy-file-url"
                onSelect={() => copyBackgroundPathVariant("fileUrl")}
              >
                {t("developer.copyFileUrl")}
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuItem
            icon={<FolderIcon size={14} />}
            data-testid="context-background-copy-folder-structure"
            disabled={!backgroundDir}
            onSelect={() => void copyFolderStructure(backgroundDir)}
          >
            {t("developer.copyFolderStructure")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={<CheckIcon size={14} />}
            shortcut={shortcutLabel("selectAll", preset)}
            onSelect={() => useBrowserStore.getState().selectAll(tab.id)}
          >
            {t("browser.menu.selectAll")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<CheckIcon size={14} />}
            shortcut="Ctrl+Shift+I"
            {...disabledProps("invertSelection")}
            onSelect={() => useBrowserStore.getState().invertSelection(tab.id)}
          >
            {t("browser.menu.invertSelection")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<CheckIcon size={14} />}
            {...disabledProps("selectNone")}
            onSelect={() => useBrowserStore.getState().clearSelection(tab.id)}
          >
            {t("browser.menu.selectNone")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={<InfoIcon size={14} />}
            data-testid="context-background-get-info"
            {...disabledProps("properties")}
            onSelect={() => {
              if (currentTab.location.provider === "local" && currentTab.location.path) {
                useUiStore.getState().openGetInfo([currentTab.location.path]);
              }
            }}
          >
            {t("browser.menu.properties")}
          </ContextMenuItem>
          {shellMenuActive ? (
            <>
              <ContextMenuSeparator />
              {shellMenuSection}
            </>
          ) : null}
        </>
      )}
    </ContextMenuContent>
  );
}

/** Dispatches a synthetic contextmenu event at the active/selected item. */
export function openKeyboardContextMenu(
  container: HTMLElement | null,
  activeId: string | null,
): void {
  if (!container) return;
  let target: HTMLElement = container;
  if (activeId) {
    const items = container.querySelectorAll<HTMLElement>("[data-entry-id]");
    for (const item of items) {
      if (item.dataset.entryId === activeId) {
        target = item;
        break;
      }
    }
  }
  const rect = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: rect.left + 24,
      clientY: target === container ? rect.top + 48 : rect.bottom,
    }),
  );
}

export function handleEntryClick(
  event: MouseEvent<HTMLElement>,
  entry: Entry,
  tabId: string,
  singleClickOpen: boolean,
): void {
  const store = useBrowserStore.getState();
  if (event.shiftKey) {
    // Shift+Click extends from the anchor; Ctrl+Shift+Click adds that range to
    // the existing selection like Windows Explorer.
    store.selectRange(tabId, entry.id, event.ctrlKey || event.metaKey);
    return;
  }
  if (event.ctrlKey || event.metaKey) {
    store.toggleSelect(tabId, entry.id);
    return;
  }
  store.selectOnly(tabId, entry.id);
  if (singleClickOpen) void store.openEntry(tabId, entry);
}

export function handleEntryDoubleClick(
  entry: Entry,
  tabId: string,
  singleClickOpen: boolean,
): void {
  if (!singleClickOpen) void useBrowserStore.getState().openEntry(tabId, entry);
}

/** Middle-click a folder opens it in a new active tab (item 4.14). */
export function handleEntryAuxClick(
  event: MouseEvent<HTMLElement>,
  entry: Entry,
  openInNewWindow: boolean,
): void {
  if (event.button !== 1) return;
  if (entry.kind !== "folder") return;
  event.preventDefault();
  event.stopPropagation();
  const store = useBrowserStore.getState();
  if (openInNewWindow) {
    void store.openLocationInNewWindow(localLocation(entry.id));
  } else {
    store.createTab(localLocation(entry.id), { activate: true });
  }
}

export function entryDropTargetProps(entry: Entry): Record<string, string> {
  if (entry.kind !== "folder") return {};
  return {
    "data-drop-kind": "folder",
    "data-drop-path": entry.id,
    "data-drop-label": entry.name,
  };
}

export function currentDropTargetProps(tab: TabState): Record<string, string> {
  if (tab.location.provider !== "local") return {};
  return {
    "data-drop-kind": "current",
    "data-drop-path": tab.location.path,
    "data-drop-label": tab.title,
  };
}

/** Buffered type-ahead selection with cycling and IME composition safety. */
export function useTypeAhead(
  entries: Entry[],
  onMatch: (entry: Entry) => void,
  getLabel?: (entry: Entry) => string,
): { typeAheadText: string; handleTypeAhead: (key: string) => boolean; clear: () => void } {
  const bufferRef = useRef("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousIndexRef = useRef(-1);
  const [typeAheadText, setTypeAheadText] = useState("");
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const matchRef = useRef(onMatch);
  matchRef.current = onMatch;
  const labelRef = useRef(getLabel);
  labelRef.current = getLabel;

  const clear = useCallback(() => {
    bufferRef.current = "";
    previousIndexRef.current = -1;
    setTypeAheadText("");
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => clear, [clear]);

  const handleTypeAhead = useCallback((key: string) => {
    if (key.length !== 1) return false;
    if (timerRef.current) clearTimeout(timerRef.current);
    bufferRef.current += key;
    const query = bufferRef.current;
    setTypeAheadText(query);
    const labels = entriesRef.current.map((entry) =>
      labelRef.current ? labelRef.current(entry) : entry.name,
    );
    const result = matchTypeAhead(labels, query, previousIndexRef.current);
    if (result.index >= 0) {
      previousIndexRef.current = result.index;
      const found = entriesRef.current[result.index];
      if (found) matchRef.current(found);
    }
    timerRef.current = setTimeout(() => {
      bufferRef.current = "";
      previousIndexRef.current = -1;
      setTypeAheadText("");
      timerRef.current = null;
    }, TYPE_AHEAD_TIMEOUT_MS);
    return result.index >= 0;
  }, []);

  return { typeAheadText, handleTypeAhead, clear };
}

/** Resolves preset-dependent Enter/Space/F2/etc actions inside a focused view. */
export function handleSemanticViewKey(
  event: ReactKeyboardEvent<HTMLElement>,
  tabId: string,
): boolean {
  if (isImeComposing(event)) return false;
  const store = useBrowserStore.getState();
  // Windows Explorer selection shortcut: Ctrl+Space toggles the focused item
  // without moving focus or clearing the rest of a multi-selection.
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === " ") {
    event.preventDefault();
    const tab = store.tabs.find((item) => item.id === tabId);
    const targetId = tab?.activeId ?? tab?.selection[tab.selection.length - 1];
    if (targetId) store.toggleSelect(tabId, targetId);
    return true;
  }
  const preset = useSettingsStore.getState().settings?.general.keyboardPreset ?? "windows";
  const action = resolveKeymapAction(preset, {
    key: event.key,
    code: event.code,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
  });
  if (!action) return false;
  switch (action) {
    case "open":
      event.preventDefault();
      void store.openSelected(tabId);
      return true;
    case "rename": {
      event.preventDefault();
      const tab = store.tabs.find((item) => item.id === tabId);
      const targetId = tab?.activeId ?? tab?.selection[0];
      if (tab && tab.location.provider === "local" && targetId) {
        useRenameStore.getState().startRename(tabId, targetId);
      }
      return true;
    }
    case "quickLook": {
      event.preventDefault();
      usePreviewStore.getState().toggleQuickLook(tabId);
      return true;
    }
    case "properties": {
      event.preventDefault();
      requestGetInfoForSelection(tabId);
      return true;
    }
    default:
      return false;
  }
}

/**
 * Saves/restores a view's scroll offset per tab/history/folder/view.
 * Pass `{ restore: false }` for views that manage their own reveal scrolling
 * (Miller columns) and only need the offset persisted.
 */
export function useViewScroll(
  tab: TabState,
  view: ViewMode,
  ref: RefObject<HTMLElement | null>,
  axis: "vertical" | "horizontal" = "vertical",
  options?: { restore?: boolean },
) {
  const restore = options?.restore ?? true;
  const restoreKeyRef = useRef("");
  useEffect(() => {
    if (!restore) return;
    const key = `${tab.id}:${tab.historyIndex}:${tab.location.path}:${view}`;
    if (restoreKeyRef.current === key) return;
    if (tab.loading && tab.entries.length === 0) return;
    restoreKeyRef.current = key;
    const offset = useBrowserStore.getState().getViewScroll(tab.id, view, tab.historyIndex);
    const element = ref.current;
    if (!element) return;
    if (axis === "horizontal") element.scrollLeft = offset;
    else element.scrollTop = offset;
  }, [
    axis,
    ref,
    restore,
    tab.entries.length,
    tab.historyIndex,
    tab.id,
    tab.loading,
    tab.location.path,
    view,
  ]);

  const onScroll = useCallback(
    (event: { currentTarget: HTMLElement }) => {
      const value =
        axis === "horizontal" ? event.currentTarget.scrollLeft : event.currentTarget.scrollTop;
      useBrowserStore.getState().reportViewScroll(tab.id, view, value);
    },
    [axis, tab.id, view],
  );
  return { onScroll };
}

export function typeAheadOverlay(text: string): ReactNode {
  if (!text) return null;
  return (
    <div
      data-testid="type-ahead-overlay"
      className="pointer-events-none absolute bottom-3 right-3 z-20 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-md)]"
    >
      {text}
    </div>
  );
}

/**
 * Marquee/rubber-band selection hook (item 4.01). Attach the returned
 * `onPointerDown` to a view's scroll container and render `overlay`. Starts
 * only on empty background (not rows, buttons or checkboxes).
 */
export function useMarqueeSelection(tabId: string, containerRef: RefObject<HTMLElement | null>) {
  const [rect, setRect] = useState<MarqueeRect | null>(null);
  const startRef = useRef<{
    x: number;
    y: number;
    baseSelection: string[];
    additive: boolean;
  } | null>(null);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      const container = containerRef.current;
      if (!container) return;
      if (
        target?.closest(
          "[data-entry-id], button, input, select, textarea, a, [role='checkbox'], [role='menuitem']",
        )
      ) {
        return;
      }
      const tab = useBrowserStore.getState().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const additive = event.ctrlKey || event.metaKey || event.shiftKey;
      // Clicking empty folder background clears the selection (Explorer behavior).
      if (!additive && tab.selection.length > 0) {
        useBrowserStore.getState().clearSelection(tabId);
      }
      startRef.current = {
        x: event.clientX,
        y: event.clientY,
        baseSelection: additive ? [...tab.selection] : [],
        additive,
      };
      setRect(normalizeRect(event.clientX, event.clientY, event.clientX, event.clientY));
      const handleMove = (moveEvent: PointerEvent) => {
        const start = startRef.current;
        const containerEl = containerRef.current;
        if (!start || !containerEl) return;
        const next = normalizeRect(start.x, start.y, moveEvent.clientX, moveEvent.clientY);
        setRect(next);
        const itemRects = Array.from(
          containerEl.querySelectorAll<HTMLElement>("[data-entry-id]"),
        ).map((element) => {
          const bounds = element.getBoundingClientRect();
          return {
            id: element.dataset.entryId ?? "",
            left: bounds.left,
            top: bounds.top,
            right: bounds.right,
            bottom: bounds.bottom,
          };
        });
        const hit = itemsInMarquee(next, itemRects);
        const ids = start.additive ? Array.from(new Set([...start.baseSelection, ...hit])) : hit;
        useBrowserStore.getState().setSelection(tabId, ids);
      };
      const handleUp = () => {
        startRef.current = null;
        setRect(null);
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
      };
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
    },
    [containerRef, tabId],
  );

  const overlay =
    rect && rect.right - rect.left > 1 && rect.bottom - rect.top > 1 ? (
      <div
        data-testid="marquee-selection"
        aria-hidden="true"
        className="pointer-events-none fixed z-[var(--z-overlay)] border border-[var(--accent)] bg-[var(--accent-soft)]"
        style={{
          left: rect.left,
          top: rect.top,
          width: rect.right - rect.left,
          height: rect.bottom - rect.top,
        }}
      />
    ) : null;

  return { marqueeOverlay: overlay, onMarqueePointerDown: onPointerDown };
}

/**
 * Clears the tab selection when the user clicks empty view background (not an
 * item, button, header or separator). Modifier clicks keep the selection so
 * additive selection flows are not interrupted.
 */
export function clearSelectionOnEmptyPointerDown(
  event: ReactPointerEvent<HTMLElement>,
  tabId: string,
): void {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target as HTMLElement | null;
  if (
    target?.closest(
      "[data-entry-id], [data-column-header], button, input, textarea, select, a, [role='checkbox'], [role='menuitem'], [role='separator'], [role='menu']",
    )
  ) {
    return;
  }
  const store = useBrowserStore.getState();
  const tab = store.tabs.find((item) => item.id === tabId);
  if (tab && tab.selection.length > 0) store.clearSelection(tabId);
}

/** Shared pointerdown handler registering a view container as a drag source. */
export function dragSourcePointerDown(
  event: ReactPointerEvent<HTMLElement>,
  tab: TabState,
  resolveEntry?: (id: string) => Entry | null,
): void {
  beginDragCandidate(event, tab, resolveEntry);
}
