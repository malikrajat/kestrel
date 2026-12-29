import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FolderIcon,
  HardDriveIcon,
  HomeIcon,
  MonitorIcon,
  NetworkIcon,
  PencilIcon,
} from "@/components/icons";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuTrigger,
  Spinner,
  Tooltip,
} from "@/components/ui";
import { t } from "@/i18n";
import {
  archiveLocationFor,
  archiveUriForPath,
  baseNameOfPath,
  parseArchivePath,
} from "@/lib/archivePath";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { ChildFolder, TabLocation } from "@/lib/ipc/types";
import { firstDroppedPath, type PathSegment, splitPathSegmentsDisplay } from "@/lib/pathDisplay";
import { parseVolumeLocationPath, volumeBreadcrumbs, volumeUriForPath } from "@/lib/volumePath";
import { localLocation, samePath, useBrowserStore } from "@/stores/browser";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";

interface SiblingEntry {
  name: string;
  path: string;
}

function SiblingMenu({
  segment,
  platform,
  showHidden,
  currentPath,
  onNavigate,
  label,
}: {
  segment: PathSegment;
  platform: string;
  showHidden: boolean;
  currentPath: string;
  onNavigate: (path: string) => void;
  label: string;
}) {
  const roots = useBrowserStore((state) => state.roots);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SiblingEntry[] | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setItems(null);
    if (segment.parentPath) {
      api
        .listChildFolders(segment.parentPath, showHidden)
        .then((folders: ChildFolder[]) => {
          if (!cancelled) setItems(folders.map((f) => ({ name: f.name, path: f.path })));
        })
        .catch(() => {
          if (!cancelled) setItems([]);
        });
    } else {
      setItems(roots.map((root) => ({ name: root.label, path: root.path })));
    }
    return () => {
      cancelled = true;
    };
  }, [open, segment.parentPath, showHidden, roots]);

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className="flex h-7 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ChevronDownIcon size={11} />
        </button>
      </MenuTrigger>
      <MenuContent align="start" className="max-h-[320px] min-w-[220px] overflow-auto">
        <MenuLabel>
          {segment.parentPath ? t("browser.siblingFolders") : t("browser.locations")}
        </MenuLabel>
        {items === null ? (
          <div className="flex items-center gap-2 px-2 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            <Spinner size={12} /> {t("common.loading")}
          </div>
        ) : items.length === 0 ? (
          <div className="px-2 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("browser.noSubfolders")}
          </div>
        ) : (
          items.map((item) => {
            const isCurrent = samePath(item.path, currentPath, platform);
            return (
              <MenuItem
                key={item.path}
                icon={
                  isCurrent ? (
                    <CheckIcon size={13} strokeWidth={2} className="text-[var(--accent)]" />
                  ) : (
                    <span className="block h-4 w-4" />
                  )
                }
                onSelect={() => onNavigate(item.path)}
              >
                {item.name}
              </MenuItem>
            );
          })
        )}
      </MenuContent>
    </Menu>
  );
}

interface Suggestion {
  label: string;
  path: string;
  detail: string;
}

function useAddressSuggestions(editing: boolean, input: string): Suggestion[] {
  const recents = useBrowserStore((state) => state.recents);
  const standardLocations = useBrowserStore((state) => state.standardLocations);
  const roots = useBrowserStore((state) => state.roots);
  const platform = useBrowserStore((state) => state.platform);
  const home = useBrowserStore((state) => state.home);
  const bookmarks = useSettingsStore((state) => state.settings?.extras?.bookmarks ?? []);
  return useMemo(() => {
    if (!editing) return [];
    const query = input.trim().toLowerCase();
    const pool: Suggestion[] = [];
    const seen = new Set<string>();
    const push = (label: string, path: string, detail: string) => {
      const key = platform === "windows" ? path.toLowerCase() : path;
      if (seen.has(key)) return;
      seen.add(key);
      pool.push({ label, path, detail });
    };
    // Phase 14.08: shell: aliases and environment variables resolve through the
    // backend `resolve_path_input` normalizer.
    const shellAliases = [
      "shell:Home",
      "shell:Desktop",
      "shell:Documents",
      "shell:Downloads",
      "shell:ThisPC",
      "shell:Network",
    ];
    for (const alias of shellAliases) {
      push(alias, alias, t("phase14.address.shellAlias"));
    }
    push("%USERPROFILE%", "%USERPROFILE%", t("phase14.address.envVar"));
    push("$HOME", "$HOME", t("phase14.address.envVar"));
    if (home) {
      push("~", home, home);
      push("~\\", home, home);
    }
    for (const bookmark of bookmarks) {
      if (bookmark.location.provider === "local") {
        push(bookmark.name, bookmark.location.path, bookmark.location.path);
      }
    }
    for (const recent of recents) {
      if (recent.kind === "folder") push(recent.name, recent.path, recent.path);
    }
    for (const standard of standardLocations) {
      push(standard.label, standard.path, standard.path);
    }
    for (const root of roots) {
      push(root.label, root.path, root.path);
    }
    if (!query) return pool.slice(0, 8);
    return pool
      .filter(
        (item) =>
          item.label.toLowerCase().includes(query) || item.path.toLowerCase().includes(query),
      )
      .slice(0, 8);
  }, [editing, input, recents, standardLocations, roots, platform, home, bookmarks]);
}

/** Breadcrumb address bar with an editable path mode (item 2.10, 2.11). */
export function AddressBar() {
  const platform = useBrowserStore((state) => state.platform);
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const navigate = useBrowserStore((state) => state.navigate);
  const showHidden = useSettingsStore((state) => state.settings?.views.showHidden ?? false);
  const editing = useUiStore((state) => state.addressEditing);
  const nonce = useUiStore((state) => state.addressEditNonce);
  const beginEdit = useUiStore((state) => state.beginAddressEdit);
  const endEdit = useUiStore((state) => state.endAddressEdit);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const suggestions = useAddressSuggestions(editing, input);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce intentionally re-runs focus/select when edit mode is requested again
  useEffect(() => {
    if (!editing) return;
    const current = useBrowserStore.getState();
    const tab = current.tabs.find((item) => item.id === current.activeTabId);
    const localDisplay =
      tab?.location.provider === "local" &&
      /^(smb|sftp|davs?):\/\//i.test(tab.location.display || "")
        ? tab.location.display
        : tab?.location.provider === "local"
          ? tab.location.path
          : tab?.location.provider === "archive"
            ? archiveUriForPath(tab.location.path)
            : tab?.location.provider === "volume"
              ? volumeUriForPath(tab.location.path)
              : "";
    setInput(localDisplay);
    setError(null);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing, nonce]);

  const submit = async (value?: string) => {
    const text = value ?? input;
    setBusy(true);
    setError(null);
    try {
      const location = await api.resolvePathInput(text);
      endEdit();
      const tabId = useBrowserStore.getState().activeTabId;
      if (tabId) await navigate(tabId, location, { recordRecent: true });
    } catch (err) {
      const envelope = toErrorEnvelope(err);
      setError(envelope.detail ? `${envelope.message} (${envelope.detail})` : envelope.message);
    } finally {
      setBusy(false);
    }
  };

  const startEdit = () => {
    if (
      activeTab?.location.provider !== "local" &&
      activeTab?.location.provider !== "archive" &&
      activeTab?.location.provider !== "volume"
    ) {
      return;
    }
    beginEdit();
  };

  if (editing) {
    return (
      <div className="relative min-w-0 flex-1">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="flex h-[var(--control-height)] min-w-0 items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--accent)] bg-[var(--bg-surface)] px-2"
        >
          <FolderIcon size={14} className="shrink-0 text-[var(--accent)]" />
          <input
            ref={inputRef}
            data-testid="address-input"
            aria-label={t("browser.addressInput")}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "address-error" : undefined}
            value={input}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              setInput(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                endEdit();
                setError(null);
                document
                  .querySelector<HTMLElement>(
                    '[data-testid="details-view"], [data-testid="home-hub"], [data-testid="recents-view"]',
                  )
                  ?.focus();
              }
            }}
            placeholder={t("browser.addressPlaceholder")}
            className="h-full min-w-0 flex-1 bg-transparent text-[length:var(--text-md)] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
          />
          {busy ? <Spinner size={13} /> : null}
        </form>
        {error ? (
          <p
            id="address-error"
            role="alert"
            data-testid="address-error"
            className="absolute left-0 top-full z-30 mt-1 w-full rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[length:var(--text-xs)] text-[var(--danger)] shadow-[var(--shadow-md)]"
          >
            {error}
          </p>
        ) : suggestions.length > 0 ? (
          <ul
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: virtualized ARIA widget uses div elements
            role="listbox"
            aria-label={t("browser.pathSuggestions")}
            data-testid="address-suggestions"
            className="surface-popover absolute left-0 top-full z-30 mt-1 max-h-[260px] w-full overflow-auto p-1"
          >
            {suggestions.map((suggestion) => (
              // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole lint/a11y/useFocusableInteractive: virtualized ARIA widget uses div elements; focusable container owns keyboard navigation
              <li key={suggestion.path} role="option" aria-selected={false}>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setInput(suggestion.path);
                    void submit(suggestion.path);
                  }}
                  className="flex w-full cursor-pointer flex-col rounded-[var(--radius-sm)] px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                >
                  <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                    {suggestion.label}
                  </span>
                  <span className="truncate text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    {suggestion.detail}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  const renderCrumbs = () => {
    if (!activeTab) return <span className="px-1 text-[var(--text-tertiary)]">—</span>;
    if (activeTab.location.provider === "home") {
      return (
        <span className="flex items-center gap-1.5 px-1 font-medium text-[var(--text-primary)]">
          <HomeIcon size={14} /> {t("sidebar.home")}
        </span>
      );
    }
    if (activeTab.location.provider === "recents") {
      return (
        <span className="flex items-center gap-1.5 px-1 font-medium text-[var(--text-primary)]">
          <ClockIcon size={14} /> {t("sidebar.recents")}
        </span>
      );
    }
    if (activeTab.location.provider === "computer") {
      return (
        <span className="flex items-center gap-1.5 px-1 font-medium text-[var(--text-primary)]">
          <MonitorIcon size={14} /> {activeTab.location.display || t("computer.thisPc")}
        </span>
      );
    }
    if (activeTab.location.provider === "network") {
      return (
        <span className="flex items-center gap-1.5 px-1 font-medium text-[var(--text-primary)]">
          <NetworkIcon size={14} /> {activeTab.location.display || t("network.title")}
        </span>
      );
    }
    if (activeTab.location.provider === "volume") {
      const parsed = parseVolumeLocationPath(activeTab.location.path);
      if (!parsed || activeTab.location.provider !== "volume") {
        return (
          <span className="truncate px-1 text-[var(--text-tertiary)]">
            {activeTab.location.display || activeTab.location.path}
          </span>
        );
      }
      const rootLabel =
        activeTab.volumeInfo?.location.display ||
        activeTab.location.display?.split("/")[0] ||
        activeTab.title;
      const crumbs = volumeBreadcrumbs(
        activeTab.location.path,
        rootLabel,
        activeTab.location.display,
      );
      const goVolume = (path: string, index: number) => {
        const tabId = useBrowserStore.getState().activeTabId;
        if (!tabId) return;
        const labels = crumbs.slice(0, index + 1).map((crumb) => crumb.label);
        void navigate(
          tabId,
          {
            provider: "volume",
            path,
            display: labels.join("/"),
          },
          { recordRecent: false },
        );
      };
      return crumbs.map((crumb, index) => {
        const isLast = index === crumbs.length - 1;
        return (
          <Fragment key={`volume-${crumb.path}`}>
            <button
              type="button"
              data-testid={`volume-breadcrumb-${index}`}
              data-drop-kind="breadcrumb"
              data-drop-path={crumb.path}
              data-drop-label={crumb.label}
              onClick={() => goVolume(crumb.path, index)}
              aria-current={isLast ? "location" : undefined}
              title={crumb.path}
              className={`flex h-7 min-w-6 max-w-[200px] cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 text-[length:var(--text-md)] transition-colors hover:bg-[var(--bg-hover)] ${
                isLast ? "font-medium text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
              }`}
            >
              {index === 0 ? (
                <HardDriveIcon size={14} className="shrink-0 text-[var(--accent)]" />
              ) : (
                <FolderIcon size={14} className="shrink-0 text-[var(--accent)]" />
              )}
              <span className="truncate-1">{crumb.label}</span>
            </button>
            {!isLast ? (
              <ChevronRightIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" />
            ) : null}
          </Fragment>
        );
      });
    }
    if (activeTab.location.provider === "archive") {
      const parsed = parseArchivePath(activeTab.location.path);
      const crumbs: { key: string; label: string; location: TabLocation }[] = [];
      const outerRoot = archiveLocationFor({
        archives: parsed.archives.slice(0, 1),
        inner: "",
      });
      crumbs.push({
        key: `archive-${outerRoot.path}`,
        label: baseNameOfPath(
          parsed.archives[0] ?? t("archive.notice", { format: "Archive", count: 0 }),
        ),
        location: outerRoot,
      });
      for (let index = 1; index < parsed.archives.length; index += 1) {
        const nestedLocation = archiveLocationFor({
          archives: parsed.archives.slice(0, index + 1),
          inner: "",
        });
        crumbs.push({
          key: `archive-${nestedLocation.path}`,
          label: baseNameOfPath(parsed.archives[index] ?? ""),
          location: nestedLocation,
        });
      }
      const innerParts = parsed.inner ? parsed.inner.split("/") : [];
      let cumulative = "";
      for (const part of innerParts) {
        cumulative = cumulative ? `${cumulative}/${part}` : part;
        const location = archiveLocationFor({
          archives: [...parsed.archives],
          inner: cumulative,
        });
        crumbs.push({
          key: `inner-${cumulative}`,
          label: part,
          location,
        });
      }
      if (crumbs.length === 0) {
        crumbs.push({
          key: "archive-current",
          label: baseNameOfPath(parsed.archives[parsed.archives.length - 1] ?? ""),
          location: activeTab.location,
        });
      }
      const goArchive = (location: TabLocation) => {
        const tabId = useBrowserStore.getState().activeTabId;
        if (tabId) void navigate(tabId, location, { recordRecent: false });
      };
      return crumbs.map((crumb, index) => {
        const isLast = index === crumbs.length - 1;
        return (
          <Fragment key={crumb.key}>
            <button
              type="button"
              data-testid={`archive-breadcrumb-${index}`}
              onClick={() => goArchive(crumb.location)}
              aria-current={isLast ? "location" : undefined}
              title={crumb.location.display}
              className={`flex h-7 min-w-6 max-w-[200px] cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 text-[length:var(--text-md)] transition-colors hover:bg-[var(--bg-hover)] ${
                isLast ? "font-medium text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
              }`}
            >
              {crumb.key.startsWith("archive-") ? (
                <ArchiveIcon size={14} className="shrink-0 text-[var(--accent)]" />
              ) : (
                <FolderIcon size={14} className="shrink-0 text-[var(--accent)]" />
              )}
              <span className="truncate-1">{crumb.label}</span>
            </button>
            {!isLast ? (
              <ChevronRightIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" />
            ) : null}
          </Fragment>
        );
      });
    }
    const home = useBrowserStore.getState().home;
    const segments = splitPathSegmentsDisplay(activeTab.location.path, platform);
    if (segments.length === 0) {
      return (
        <span className="truncate px-1 text-[var(--text-tertiary)]">{activeTab.location.path}</span>
      );
    }
    const pathKey =
      platform === "windows" ? activeTab.location.path.toLowerCase() : activeTab.location.path;
    const homeKey = platform === "windows" ? home.toLowerCase() : home;
    const insideHome =
      Boolean(homeKey) &&
      (pathKey === homeKey ||
        pathKey.startsWith(
          homeKey.endsWith("\\") || homeKey.endsWith("/")
            ? homeKey
            : `${homeKey}${platform === "windows" ? "\\" : "/"}`,
        ));
    // Phase 14.08: replace the home directory prefix with a clickable `~`
    // environment breadcrumb instead of cramming an extra segment in.
    let viewSegments = segments;
    let showTilde = false;
    if (insideHome) {
      const homeSegments = splitPathSegmentsDisplay(home, platform);
      if (
        homeSegments.length > 0 &&
        segments.length >= homeSegments.length &&
        homeSegments.every((homeSegment, index) =>
          samePath(segments[index]?.path ?? "", homeSegment.path, platform),
        )
      ) {
        viewSegments = segments.slice(homeSegments.length);
        showTilde = true;
      }
    }
    const go = (path: string) => {
      const tabId = useBrowserStore.getState().activeTabId;
      if (tabId) void navigate(tabId, localLocation(path), { recordRecent: true });
    };
    if (showTilde && viewSegments.length === 0) {
      return (
        <button
          type="button"
          data-testid="breadcrumb-home-env"
          data-drop-kind="breadcrumb"
          data-drop-path={home}
          data-drop-label="~"
          title={home}
          onClick={() => go(home)}
          className="flex h-7 min-w-6 shrink-0 cursor-pointer items-center rounded-[var(--radius-sm)] px-1.5 font-[var(--font-mono)] text-[length:var(--text-md)] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
        >
          ~
        </button>
      );
    }
    const collapsed = viewSegments.length > 4;
    const head = collapsed ? viewSegments.slice(0, 1) : [];
    const middle = collapsed ? viewSegments.slice(1, -2) : [];
    const tail = collapsed ? viewSegments.slice(-2) : viewSegments;
    const dropFolder = async (dataTransfer: DataTransfer) => {
      const text = firstDroppedPath(
        dataTransfer.getData("text/uri-list"),
        dataTransfer.getData("text/plain"),
      );
      if (!text) return;
      try {
        const location = await api.resolvePathInput(text);
        if (location.provider === "local") {
          go(location.path);
        } else if (location.provider === "archive") {
          const tabId = useBrowserStore.getState().activeTabId;
          if (tabId) void navigate(tabId, location, { recordRecent: false });
        }
      } catch {
        // Ignore drops that are not existing folders or archives.
      }
    };
    const renderSegment = (segment: PathSegment, showChevron: boolean) => {
      const isLast = samePath(segment.path, activeTab.location.path, platform);
      const canShowSiblings = Boolean(segment.parentPath) || segment.isRoot;
      return (
        <Fragment key={segment.key}>
          <span className="flex min-w-0 items-center">
            <button
              type="button"
              data-drop-kind="breadcrumb"
              data-drop-path={segment.path}
              data-drop-label={segment.label}
              onClick={() => go(segment.path)}
              onDragOver={(event) => {
                if (
                  event.dataTransfer.types.includes("text/uri-list") ||
                  event.dataTransfer.types.includes("text/plain")
                ) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "link";
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                void dropFolder(event.dataTransfer);
              }}
              aria-current={isLast ? "location" : undefined}
              className={`flex h-7 min-w-6 max-w-[200px] cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 text-[length:var(--text-md)] transition-colors hover:bg-[var(--bg-hover)] ${
                isLast ? "font-medium text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
              }`}
            >
              {segment.isRoot ? (
                /^(smb|sftp|davs?):\/\//i.test(segment.label) ? (
                  <NetworkIcon size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                ) : (
                  <HardDriveIcon size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                )
              ) : (
                <FolderIcon size={14} className="shrink-0 text-[var(--accent)]" />
              )}
              <span className="truncate-1">{segment.label}</span>
            </button>
            {canShowSiblings ? (
              <SiblingMenu
                segment={segment}
                platform={platform}
                showHidden={showHidden}
                currentPath={activeTab.location.path}
                onNavigate={go}
                label={t("browser.showSiblings", { name: segment.label })}
              />
            ) : null}
          </span>
          {showChevron ? (
            <ChevronRightIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" />
          ) : null}
        </Fragment>
      );
    };
    const crumbs: ReactNode[] = [];
    if (showTilde) {
      crumbs.push(
        <Fragment key="home-env">
          <button
            type="button"
            data-testid="breadcrumb-home-env"
            data-drop-kind="breadcrumb"
            data-drop-path={home}
            data-drop-label="~"
            title={home}
            onClick={() => go(home)}
            className="flex h-7 min-w-6 shrink-0 cursor-pointer items-center rounded-[var(--radius-sm)] px-1.5 font-[var(--font-mono)] text-[length:var(--text-md)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            ~
          </button>
          <ChevronRightIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" />
        </Fragment>,
      );
    }
    for (const segment of head) crumbs.push(renderSegment(segment, true));
    if (collapsed && middle.length > 0) {
      crumbs.push(
        <span key="ellipsis" className="flex items-center">
          <Menu>
            <MenuTrigger asChild>
              <button
                type="button"
                aria-label={t("browser.showHiddenPathSegments")}
                title={t("browser.showHiddenPathSegments")}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                …
              </button>
            </MenuTrigger>
            <MenuContent align="start" className="max-w-[320px]">
              <MenuLabel>{t("browser.pathSegments")}</MenuLabel>
              {middle.map((segment) => (
                <MenuItem
                  key={segment.key}
                  icon={<FolderIcon size={14} />}
                  onSelect={() => go(segment.path)}
                >
                  {segment.label}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
          <ChevronRightIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" />
        </span>,
      );
    }
    for (let index = 0; index < tail.length; index += 1) {
      const segment = tail[index];
      if (segment) crumbs.push(renderSegment(segment, index < tail.length - 1));
    }
    return crumbs;
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
    <div
      role="navigation"
      aria-label={t("shell.address")}
      data-testid="address-bar"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable view region owns keyboard navigation
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) {
          event.preventDefault();
          startEdit();
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) startEdit();
      }}
      onDragOver={(event) => {
        if (
          event.dataTransfer.types.includes("text/uri-list") ||
          event.dataTransfer.types.includes("text/plain")
        ) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "link";
        }
      }}
      onDrop={(event) => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        const text = firstDroppedPath(
          event.dataTransfer.getData("text/uri-list"),
          event.dataTransfer.getData("text/plain"),
        );
        if (!text) return;
        void (async () => {
          try {
            const location = await api.resolvePathInput(text);
            const tabId = useBrowserStore.getState().activeTabId;
            if (tabId) {
              await navigate(tabId, location, {
                recordRecent: location.provider === "local",
              });
            }
          } catch {
            // Ignore dropped text that is not a location.
          }
        })();
      }}
      className="flex h-[var(--control-height)] min-w-0 flex-1 items-center gap-0.5 overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1 text-[length:var(--text-md)] text-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
        {renderCrumbs()}
      </div>
      <Tooltip content={t("browser.editPath")}>
        <span className="inline-flex shrink-0">
          <button
            type="button"
            aria-label={t("browser.editPath")}
            disabled={
              activeTab?.location.provider !== "local" &&
              activeTab?.location.provider !== "archive" &&
              activeTab?.location.provider !== "volume"
            }
            onClick={startEdit}
            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
          >
            <PencilIcon size={13} />
          </button>
        </span>
      </Tooltip>
    </div>
  );
}

/** Optional Finder-style bottom path bar (item 2.12). */
export function PathBar() {
  const platform = useBrowserStore((state) => state.platform);
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const navigate = useBrowserStore((state) => state.navigate);
  const showHidden = useSettingsStore((state) => state.settings?.views.showHidden ?? false);
  if (!activeTab) return null;
  const go = (path: string) => {
    const tabId = useBrowserStore.getState().activeTabId;
    if (tabId) void navigate(tabId, localLocation(path), { recordRecent: true });
  };
  const dropFolder = async (dataTransfer: DataTransfer) => {
    const text = firstDroppedPath(
      dataTransfer.getData("text/uri-list"),
      dataTransfer.getData("text/plain"),
    );
    if (!text) return;
    try {
      const location = await api.resolvePathInput(text);
      if (location.provider === "local") go(location.path);
    } catch {
      // Ignore drops that are not existing folders.
    }
  };
  const segments =
    activeTab.location.provider === "local"
      ? splitPathSegmentsDisplay(activeTab.location.path, platform)
      : [];
  return (
    // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
    <div
      data-testid="path-bar"
      role="navigation"
      aria-label={t("browser.pathBar")}
      className="flex h-7 shrink-0 items-center gap-0.5 overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
    >
      {activeTab.location.provider !== "local" ? (
        <span className="font-medium text-[var(--text-primary)]">{activeTab.title}</span>
      ) : (
        segments.map((segment, index) => (
          <Fragment key={segment.key}>
            <span className="flex shrink-0 items-center">
              <button
                type="button"
                data-drop-kind="pathbar"
                data-drop-path={segment.path}
                data-drop-label={segment.label}
                onClick={() => go(segment.path)}
                onDragOver={(event) => {
                  if (
                    event.dataTransfer.types.includes("text/uri-list") ||
                    event.dataTransfer.types.includes("text/plain")
                  ) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "link";
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  void dropFolder(event.dataTransfer);
                }}
                className="flex h-5 cursor-pointer items-center gap-1 rounded-[var(--radius-xs)] px-1 hover:bg-[var(--bg-hover)]"
              >
                {segment.isRoot ? (
                  <HardDriveIcon size={12} className="text-[var(--text-tertiary)]" />
                ) : (
                  <FolderIcon size={12} className="text-[var(--accent)]" />
                )}
                <span className="max-w-[140px] truncate-1">{segment.label}</span>
              </button>
              {segment.parentPath || segment.isRoot ? (
                <SiblingMenu
                  segment={segment}
                  platform={platform}
                  showHidden={showHidden}
                  currentPath={activeTab.location.path}
                  onNavigate={go}
                  label={t("browser.showSiblings", { name: segment.label })}
                />
              ) : null}
            </span>
            {index < segments.length - 1 ? (
              <ChevronRightIcon size={10} className="shrink-0 text-[var(--text-tertiary)]" />
            ) : null}
          </Fragment>
        ))
      )}
    </div>
  );
}
