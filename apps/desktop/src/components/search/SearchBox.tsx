// Phase 8 toolbar search box: scope selector, recent searches dropdown,
// match mode, syntax validation/help and debounced live search (item 8.04).

import { useEffect, useMemo, useRef, useState } from "react";
import { ClockIcon, SearchIcon, XIcon } from "@/components/icons";
import { IconButton, Spinner, Tooltip } from "@/components/ui";
import { t } from "@/i18n";
import { type DefaultOp, QUERY_SYNTAX_HELP, validateQuery } from "@/lib/search/query";
import {
  parseSearchSpec,
  type SearchScopeKind,
  type SearchTabSpec,
  searchLocation,
} from "@/lib/search/searchTab";
import { applySuggestion, getSearchSuggestions } from "@/lib/search/suggestions";
import { useBrowserStore } from "@/stores/browser";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useUiStore } from "@/stores/ui";

function defaultScopeKind(setting: string | undefined): SearchScopeKind {
  if (setting === "current") return "current";
  if (setting === "all-indexed") return "all-indexed";
  return "current-and-subfolders";
}

function buildSpec(options: {
  q: string;
  scopeKind: SearchScopeKind;
  matchMode: "all" | "any";
  basePath: string;
  home: string;
  customPath?: string;
}): SearchTabSpec {
  const { q, scopeKind, matchMode, basePath, home, customPath } = options;
  switch (scopeKind) {
    case "current":
      return {
        q,
        scopeKind,
        roots: [{ path: basePath || home, recursive: false }],
        allIndexed: false,
        matchMode,
      };
    case "current-and-subfolders":
      return {
        q,
        scopeKind,
        roots: [{ path: basePath || home, recursive: true }],
        allIndexed: false,
        matchMode,
      };
    case "home":
      return {
        q,
        scopeKind,
        roots: [{ path: home, recursive: true }],
        allIndexed: false,
        matchMode,
      };
    case "custom":
      return {
        q,
        scopeKind,
        roots: [{ path: customPath || basePath || home, recursive: true }],
        allIndexed: false,
        matchMode,
        customPath: customPath || basePath || home,
      };
    default:
      return { q, scopeKind: "all-indexed", roots: [], allIndexed: true, matchMode };
  }
}

export function SearchBox() {
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const home = useBrowserStore((state) => state.home);
  const updateSearchTab = useBrowserStore((state) => state.updateSearchTab);
  const reverseNavigate = useBrowserStore((state) => state.reverseNavigate);
  const navigate = useBrowserStore((state) => state.navigate);
  const settings = useSettingsStore((state) => state.settings);
  const focusNonce = useUiStore((state) => state.searchFocusNonce);
  const recentSearches = useSearchStore((state) => state.recentSearches);
  const removeRecentSearch = useSearchStore((state) => state.removeRecentSearch);
  const clearRecentSearches = useSearchStore((state) => state.clearRecentSearches);
  const tags = useTagsStore((state) => state.tags);
  const loading = activeTab?.location.provider === "search" && activeTab.loading;

  const activeSpec = useMemo(
    () => parseSearchSpec(activeTab?.location ?? null),
    [activeTab?.location],
  );
  const defaultScope = defaultScopeKind(settings?.search.defaultScope);
  const [input, setInput] = useState(activeSpec?.q ?? "");
  const [scopeKind, setScopeKind] = useState<SearchScopeKind>(
    activeSpec?.scopeKind ?? defaultScope,
  );
  const [matchMode, setMatchMode] = useState<"all" | "any">(activeSpec?.matchMode ?? "all");
  const [customPath, setCustomPath] = useState<string>(activeSpec?.customPath ?? "");
  const [customOpen, setCustomOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastSpecSynced = useRef<string>("");
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep the input in sync when the active search tab changes externally
  // (Back/Forward, recent search click, Save Search, etc.).
  const activeSpecKey = activeSpec
    ? `${activeSpec.q}|${activeSpec.scopeKind}|${activeSpec.matchMode}|${activeSpec.customPath ?? ""}`
    : "";
  useEffect(() => {
    if (!activeSpec) return;
    if (lastSpecSynced.current === activeSpecKey) return;
    lastSpecSynced.current = activeSpecKey;
    setInput(activeSpec.q);
    setSuggestionsOpen(false);
    setScopeKind(activeSpec.scopeKind);
    setMatchMode(activeSpec.matchMode);
    if (activeSpec.customPath) setCustomPath(activeSpec.customPath);
  }, [activeSpec, activeSpecKey]);

  // Ctrl+F / Ctrl+E focus request.
  useEffect(() => {
    if (focusNonce === 0) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusNonce]);

  // Default scope from settings when not on a search tab.
  const settingsScope = settings?.search.defaultScope;
  useEffect(() => {
    if (activeTab?.location.provider === "search") return;
    setScopeKind(defaultScopeKind(settingsScope));
  }, [settingsScope, activeTab?.location.provider]);

  // Close dropdowns on outside click.
  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setDropdownOpen(false);
        setHelpOpen(false);
        setFocused(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, []);

  // Clear any pending debounce on unmount.
  useEffect(
    () => () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    },
    [],
  );

  const basePath = useMemo(() => {
    if (activeTab?.location.provider === "local") return activeTab.location.path;
    if (activeSpec && activeSpec.scopeKind !== "all-indexed" && activeSpec.scopeKind !== "home") {
      return activeSpec.roots[0]?.path ?? home;
    }
    return home;
  }, [activeTab?.location, activeSpec, home]);

  const performSearch = async (
    query: string,
    options: { forceRecord?: boolean; immediate?: boolean } = {},
  ) => {
    const tabId = activeTabId;
    if (!tabId) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setValidationError(null);
      if (activeTab?.location.provider === "search") {
        const spec = buildSpec({
          q: "",
          scopeKind,
          matchMode,
          basePath,
          home,
          customPath,
        });
        await updateSearchTab(tabId, spec, { recordSearch: false });
      }
      return;
    }
    const op: DefaultOp = matchMode === "any" ? "or" : "and";
    const problem = validateQuery(trimmed, op);
    if (problem) {
      setValidationError(problem);
      return;
    }
    setValidationError(null);
    const spec = buildSpec({
      q: trimmed,
      scopeKind,
      matchMode,
      basePath,
      home,
      customPath,
    });
    const isSameSearch =
      activeTab?.location.provider === "search" &&
      activeTab.location.path === searchLocation(spec).path;
    if (isSameSearch && options.forceRecord) {
      void useSearchStore.getState().recordRecentSearch(trimmed);
    }
    await updateSearchTab(tabId, spec, {
      recordSearch: options.forceRecord ?? !options.immediate,
    });
    void options;
  };

  const scheduleSearch = (value: string) => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      void performSearch(value, { forceRecord: false, immediate: true });
    }, 250);
  };

  const onInputChange = (value: string) => {
    setInput(value);
    setSuggestionsOpen(true);
    const query = value.trim();
    if (query) {
      const problem = validateQuery(query, matchMode === "any" ? "or" : "and");
      if (problem) {
        setValidationError(problem);
        if (debounceTimer.current) clearTimeout(debounceTimer.current);
        return;
      }
    }
    setValidationError(null);
    scheduleSearch(value);
  };

  const submit = async (value?: string) => {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
    const query = value ?? input;
    setSuggestionsOpen(false);
    await performSearch(query, { forceRecord: true, immediate: false });
    setDropdownOpen(false);
  };

  const closeOrClear = () => {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
    setDropdownOpen(false);
    setSuggestionsOpen(false);
    setHelpOpen(false);
    setValidationError(null);
    if (activeTab?.location.provider === "search") {
      setInput("");
      if (activeTab.historyIndex > 0) {
        void reverseNavigate(activeTab.id, "back");
      } else if (activeTabId) {
        void navigate(
          activeTabId,
          { provider: "home", path: "", display: t("sidebar.home") },
          { recordRecent: false },
        );
      }
      return;
    }
    setInput("");
  };

  const changeScope = (next: SearchScopeKind) => {
    if (next === "custom") {
      setCustomPath(customPath || basePath || home);
      setScopeKind("custom");
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    setScopeKind(next);
    if (input.trim() && activeTab?.location.provider === "search") {
      void performSearch(input, { forceRecord: false, immediate: true });
    }
  };

  const applyCustomScope = () => {
    const path = customPath.trim();
    if (!path) return;
    setCustomOpen(false);
    setScopeKind("custom");
    if (input.trim() && activeTab?.location.provider === "search") {
      void performSearch(input, { forceRecord: false, immediate: true });
    } else {
      inputRef.current?.focus();
    }
  };

  const toggleMatchMode = () => {
    const next = matchMode === "all" ? "any" : "all";
    setMatchMode(next);
    if (input.trim() && activeTab?.location.provider === "search") {
      if (!validateQuery(input.trim(), next === "any" ? "or" : "and")) {
        setValidationError(null);
        const spec = buildSpec({
          q: input.trim(),
          scopeKind,
          matchMode: next,
          basePath,
          home,
          customPath,
        });
        if (activeTabId) void updateSearchTab(activeTabId, spec, { recordSearch: false });
      }
    }
  };

  const runRecent = (query: string) => {
    setInput(query);
    setDropdownOpen(false);
    setSuggestionsOpen(false);
    void submit(query);
  };

  const suggestions = useMemo(
    () =>
      focused && input.trim()
        ? getSearchSuggestions(
            input,
            tags.map((tag) => tag.name),
          )
        : { tokenStart: 0, items: [] },
    [focused, input, tags],
  );
  const showRecentDropdown =
    recentSearches.length > 0 && (dropdownOpen || (focused && input.trim() === ""));
  const showSuggestions =
    suggestionsOpen && focused && input.trim() !== "" && suggestions.items.length > 0;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: focusout closes search popovers when focus leaves the field
    <div
      ref={containerRef}
      className="relative flex min-w-0 flex-1 items-center gap-1 lg:max-w-[560px]"
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.contains(next)) return;
        setFocused(false);
        setDropdownOpen(false);
        setSuggestionsOpen(false);
        setHelpOpen(false);
      }}
    >
      <div
        className={`flex h-[var(--control-height)] min-w-0 flex-1 items-center gap-1 overflow-hidden rounded-[var(--radius-md)] border bg-[var(--bg-subtle)] px-1.5 transition-colors ${
          focused
            ? "border-[var(--accent)] bg-[var(--bg-surface)]"
            : "border-[var(--border-subtle)]"
        } ${validationError ? "border-[var(--danger)]" : ""}`}
      >
        <SearchIcon size={14} className="shrink-0 text-[var(--text-tertiary)]" />
        <input
          ref={inputRef}
          type="search"
          data-testid="search-input"
          aria-label={t("search.ariaLabel")}
          aria-invalid={validationError ? true : undefined}
          placeholder={t("search.placeholder")}
          value={input}
          onFocus={() => setFocused(true)}
          onChange={(event) => onInputChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeOrClear();
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-[length:var(--text-sm)] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
        />
        {loading ? (
          <span data-testid="search-loading" className="shrink-0 text-[var(--accent)]">
            <Spinner size={12} />
          </span>
        ) : null}
        {input ? (
          <IconButton
            size="sm"
            label={t("search.actions.clear")}
            tooltip={t("search.actions.clear")}
            data-testid="search-clear"
            onClick={() => {
              setInput("");
              setSuggestionsOpen(false);
              setValidationError(null);
              if (activeTab?.location.provider === "search") {
                void performSearch("", { forceRecord: false, immediate: true });
              } else {
                inputRef.current?.focus();
              }
            }}
          >
            <XIcon size={11} />
          </IconButton>
        ) : null}
        <IconButton
          size="sm"
          label={t("search.recent.label")}
          tooltip={t("search.recent.label")}
          data-testid="recent-searches-button"
          wrapperClassName="hidden xl:inline-flex"
          onClick={() => setDropdownOpen((open) => !open)}
        >
          <ClockIcon size={12} />
        </IconButton>
        <IconButton
          size="sm"
          label={t("search.help")}
          tooltip={t("search.help")}
          data-testid="search-help-button"
          active={helpOpen}
          wrapperClassName="hidden 2xl:inline-flex"
          onClick={() => setHelpOpen((open) => !open)}
        >
          <span className="text-[length:var(--text-xs)] font-semibold">?</span>
        </IconButton>
        <Tooltip content={t("search.match.label")}>
          <button
            type="button"
            data-testid="search-match-toggle"
            aria-label={`${t("search.match.label")}: ${
              matchMode === "all" ? t("search.match.all") : t("search.match.any")
            }`}
            onClick={toggleMatchMode}
            className="hidden h-7 min-w-7 shrink-0 cursor-pointer rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] 2xl:block"
          >
            {matchMode === "all" ? t("search.match.all") : t("search.match.any")}
          </button>
        </Tooltip>
      </div>

      <Tooltip content={t("search.scope.label")}>
        <select
          aria-label={t("search.scope.label")}
          data-testid="search-scope"
          value={scopeKind}
          onChange={(event) => changeScope(event.target.value as SearchScopeKind)}
          className="h-[var(--control-height)] w-[116px] max-w-[150px] shrink-0 cursor-pointer rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)] focus-visible:border-[var(--accent)]"
        >
          <option value="current">{t("search.scope.thisFolder")}</option>
          <option value="current-and-subfolders">{t("search.scope.thisFolderSubfolders")}</option>
          <option value="home">{t("search.scope.home")}</option>
          <option value="all-indexed">{t("search.scope.allIndexed")}</option>
          <option value="custom">{t("search.scope.custom")}</option>
        </select>
      </Tooltip>

      {showSuggestions ? (
        <div
          data-testid="search-suggestions"
          role="listbox"
          aria-label={t("search.chips.field")}
          className="surface-popover absolute left-0 top-[calc(100%+4px)] z-[var(--z-dropdown)] flex w-[320px] flex-col p-1"
        >
          {suggestions.items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="option"
              data-testid="search-suggestion"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const next = applySuggestion(input, suggestions.tokenStart, item.token);
                setInput(next);
                setSuggestionsOpen(item.token.endsWith(":"));
                setValidationError(null);
                inputRef.current?.focus();
              }}
              className="cursor-pointer rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[length:var(--text-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      {validationError && !showSuggestions ? (
        <div
          role="alert"
          data-testid="search-error"
          className="surface-popover absolute left-0 top-[calc(100%+4px)] z-[var(--z-dropdown)] max-w-[420px] px-3 py-2 text-[length:var(--text-xs)] text-[var(--danger)]"
        >
          {validationError}
        </div>
      ) : null}

      {customOpen ? (
        <div
          data-testid="search-custom-scope"
          className="surface-popover absolute right-0 top-[calc(100%+4px)] z-[var(--z-dropdown)] flex w-[380px] flex-col gap-2 p-3"
        >
          <label className="text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
            {t("search.scope.customTitle")}
            <input
              data-testid="search-custom-path"
              value={customPath}
              onChange={(event) => setCustomPath(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  applyCustomScope();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setCustomOpen(false);
                }
              }}
              placeholder={t("search.scope.customPrompt")}
              className="mt-1 h-[var(--control-height-sm)] w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus:outline-none"
            />
          </label>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="h-7 cursor-pointer rounded-[var(--radius-sm)] bg-[var(--accent)] px-3 text-[length:var(--text-xs)] font-medium text-[var(--accent-on)]"
              onClick={applyCustomScope}
            >
              {t("search.scope.customApply")}
            </button>
            <button
              type="button"
              className="h-7 cursor-pointer rounded-[var(--radius-sm)] px-2 text-[length:var(--text-xs)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              onClick={() => setCustomOpen(false)}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {showRecentDropdown ? (
        <div
          data-testid="recent-searches"
          role="listbox"
          aria-label={t("search.recent.label")}
          className="surface-popover absolute left-0 top-[calc(100%+4px)] z-[var(--z-dropdown)] flex max-h-[320px] w-[min(460px,90vw)] flex-col overflow-auto p-1"
        >
          <div className="flex items-center justify-between px-2 py-1 text-[length:var(--text-xs)] font-semibold text-[var(--text-tertiary)]">
            <span>{t("search.recent.label")}</span>
          </div>
          {recentSearches.map((recent) => (
            <div key={recent.query} className="flex items-center gap-1">
              <button
                type="button"
                role="option"
                data-testid="recent-search-item"
                onClick={() => runRecent(recent.query)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[length:var(--text-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <ClockIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" />
                <span className="truncate-1">{recent.query}</span>
              </button>
              <IconButton
                size="sm"
                label={t("search.recent.remove", { query: recent.query })}
                onClick={() => void removeRecentSearch(recent.query)}
              >
                <XIcon size={11} />
              </IconButton>
            </div>
          ))}
          <button
            type="button"
            data-testid="clear-recent-searches"
            onClick={() => void clearRecentSearches()}
            className="mt-1 cursor-pointer rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[length:var(--text-xs)] text-[var(--accent)] hover:bg-[var(--bg-hover)]"
          >
            {t("search.recent.clear")}
          </button>
        </div>
      ) : null}

      {helpOpen ? (
        <div
          data-testid="search-help"
          className="surface-popover absolute right-0 top-[calc(100%+4px)] z-[var(--z-dropdown)] flex w-[430px] flex-col gap-1.5 p-3"
        >
          <p className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            {t("search.helpTitle")}
          </p>
          {QUERY_SYNTAX_HELP.map((item) => (
            <div key={item.token} className="flex flex-col gap-0.5">
              <code className="text-[length:var(--text-xs)] text-[var(--accent)]">
                {item.token}
              </code>
              <span className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {t(item.descriptionKey)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {recentSearches.length === 0 && dropdownOpen ? (
        <div
          data-testid="recent-searches-empty"
          className="surface-popover absolute left-0 top-[calc(100%+4px)] z-[var(--z-dropdown)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
        >
          {t("search.recent.empty")}
        </div>
      ) : null}
    </div>
  );
}
