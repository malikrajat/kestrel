import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/ipc/client";
import { resetMockState } from "@/lib/ipc/mock";
import { mockGetSession } from "@/lib/ipc/mock_fs";
import {
  homeLocation,
  localLocation,
  recentsLocation,
  resetBrowserRuntimeState,
  type TabState,
  useBrowserStore,
} from "./browser";
import { useSettingsStore } from "./settings";
import { useToastStore } from "./toast";

const initialBrowserState = {
  windowLabel: "main",
  platform: "windows",
  home: "",
  standardLocations: [],
  roots: [],
  favorites: [],
  recents: [],
  tabs: [],
  activeTabId: null,
  closedTabs: [],
  initialized: false,
  initError: null,
};

function resetBrowserStore() {
  useBrowserStore.setState(initialBrowserState);
}

function activeTab(): TabState {
  const state = useBrowserStore.getState();
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab) throw new Error("no active tab");
  return tab;
}

async function waitLoaded(tabId?: string): Promise<TabState> {
  await vi.waitFor(
    () => {
      const state = useBrowserStore.getState();
      const tab = tabId
        ? state.tabs.find((item) => item.id === tabId)
        : state.tabs.find((item) => item.id === state.activeTabId);
      expect(tab).toBeTruthy();
      expect(tab?.loading).toBe(false);
      expect(tab?.requestId).toBeNull();
    },
    { timeout: 3000 },
  );
  const state = useBrowserStore.getState();
  const tab = tabId
    ? state.tabs.find((item) => item.id === tabId)
    : state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab) throw new Error("tab missing");
  return tab;
}

async function initWithDocs() {
  await useBrowserStore.getState().init("main");
  const state = useBrowserStore.getState();
  const docs = state.standardLocations.find((item) => item.id === "documents");
  if (!docs) throw new Error("documents location missing");
  const tabId = state.activeTabId;
  if (!tabId) throw new Error("no active tab after init");
  await state.navigate(tabId, localLocation(docs.path), { recordRecent: true });
  return { docsPath: docs.path, tabId };
}

describe("browser store", () => {
  beforeEach(() => {
    resetMockState();
    resetBrowserRuntimeState();
    resetBrowserStore();
    useToastStore.getState().clear();
    useSettingsStore.setState({
      settings: null,
      appInfo: null,
      status: "idle",
      saving: false,
      loadError: null,
    });
  });

  it("initializes with bootstrap data and a Home tab", async () => {
    await useBrowserStore.getState().init("main");
    const state = useBrowserStore.getState();
    expect(state.initialized).toBe(true);
    expect(state.standardLocations.map((l) => l.id)).toContain("documents");
    expect(state.roots.length).toBeGreaterThan(0);
    expect(state.tabs).toHaveLength(1);
    expect(activeTab().location.provider).toBe("home");
    expect(activeTab().title).toBe("Home");
    expect(activeTab().entries).toHaveLength(0);
  });

  it("navigates to a folder, streams entries sorted folders-first, and records recents", async () => {
    const { docsPath, tabId } = await initWithDocs();
    const tab = await waitLoaded(tabId);
    expect(tab.location.path).toBe(docsPath);
    expect(tab.title).toBe("Documents");
    // Hidden entries are present in the data model with the hidden flag set.
    const hiddenEntry = tab.entries.find((entry) => entry.name === ".hidden-only");
    expect(hiddenEntry?.hidden).toBe(true);
    const names = tab.entries.filter((entry) => !entry.hidden).map((entry) => entry.name);
    expect(names[0]).toBe("Projects");
    expect(names[1]).toBe("Reports");
    expect(names.indexOf("Projects")).toBeLessThan(names.indexOf("Reports"));
    expect(names.indexOf("Reports")).toBeLessThan(names.indexOf("archive.zip"));
    expect(names).toContain("café 日本語 😀.txt");
    const projects = tab.entries.find((entry) => entry.name === "Projects");
    expect(projects?.kind).toBe("folder");
    expect(projects?.id).toBe(`${docsPath}/Projects`);
    expect(
      useBrowserStore.getState().recents.some((r) => r.kind === "folder" && r.path === docsPath),
    ).toBe(true);
    expect(tab.history).toHaveLength(2);
    expect(tab.historyIndex).toBe(1);
  });

  it("supports back, forward, up-with-child-selection and history state restore", async () => {
    const { docsPath, tabId } = await initWithDocs();
    await waitLoaded(tabId);
    const projectsEntry = activeTab().entries.find((entry) => entry.name === "Projects");
    if (!projectsEntry) throw new Error("Projects missing");
    // Select an item in Documents, then navigate into Projects.
    useBrowserStore.getState().selectOnly(tabId, projectsEntry.id);
    useBrowserStore.getState().reportScroll(tabId, 120);
    await useBrowserStore.getState().openEntry(tabId, projectsEntry);
    let tab = await waitLoaded(tabId);
    expect(tab.location.path).toBe(`${docsPath}/Projects`);
    expect(tab.entries.map((entry) => entry.name)).toContain("plan.md");

    // Back restores Documents and the previous selection.
    await useBrowserStore.getState().reverseNavigate(tabId, "back");
    tab = await waitLoaded(tabId);
    expect(tab.location.path).toBe(docsPath);
    expect(tab.selection).toEqual([projectsEntry.id]);
    expect(tab.historyIndex).toBe(1);
    expect(useBrowserStore.getState().getHistoryScroll(tabId, 1)).toBe(120);

    // Forward returns to Projects.
    await useBrowserStore.getState().reverseNavigate(tabId, "forward");
    tab = await waitLoaded(tabId);
    expect(tab.location.path).toBe(`${docsPath}/Projects`);
    expect(tab.historyIndex).toBe(2);

    // Up selects the folder we came from.
    await useBrowserStore.getState().goUp(tabId);
    tab = await waitLoaded(tabId);
    expect(tab.location.path).toBe(docsPath);
    expect(tab.selection).toEqual([`${docsPath}/Projects`]);
  });

  it("stores and restores tab/window session through the backend contract", async () => {
    const { docsPath, tabId } = await initWithDocs();
    await waitLoaded(tabId);
    const docsTabId = tabId;
    const newTabId = useBrowserStore.getState().createTab(localLocation(docsPath));
    await waitLoaded(newTabId);
    expect(useBrowserStore.getState().tabs).toHaveLength(2);
    await useBrowserStore.getState().saveSessionNow();
    const saved = mockGetSession("main");
    expect(saved).not.toBeNull();
    expect(saved?.tabs).toHaveLength(2);
    expect(saved?.activeTabIndex).toBe(1);

    // Simulate a fresh app start: reset only the in-memory store, keep storage.
    resetBrowserStore();
    await useBrowserStore.getState().init("main");
    const restored = useBrowserStore.getState();
    expect(restored.tabs).toHaveLength(2);
    expect(restored.tabs[0]?.location.path).toBe(docsPath);
    expect(restored.activeTabId).toBe(restored.tabs[1]?.id);
    const loaded = await waitLoaded(restored.tabs[1]?.id);
    expect(loaded.entries.length).toBeGreaterThan(5);
    expect(docsTabId).not.toBe(restored.tabs[0]?.id);
  });

  it("manages tabs: activate, duplicate, close, reopen, reorder, close others/right", async () => {
    const { docsPath, tabId } = await initWithDocs();
    await waitLoaded(tabId);
    const store = useBrowserStore.getState();
    const second = store.createTab(localLocation(`${docsPath}/Projects`));
    await waitLoaded(second);
    const third = store.duplicateTab(second);
    expect(third).toBeTruthy();
    await waitLoaded(third ?? undefined);
    expect(useBrowserStore.getState().tabs).toHaveLength(3);

    // Reorder tab 2 to index 0.
    useBrowserStore.getState().reorderTabs(2, 0);
    expect(useBrowserStore.getState().tabs[0]?.id).toBe(third);

    // Close active tab (third); active moves to neighbour and tab is remembered.
    useBrowserStore.getState().closeTab(third ?? "");
    expect(useBrowserStore.getState().tabs).toHaveLength(2);
    useBrowserStore.getState().reopenClosedTab();
    expect(useBrowserStore.getState().tabs).toHaveLength(3);
    expect(activeTab().location.path).toBe(`${docsPath}/Projects`);

    const firstId = useBrowserStore.getState().tabs[0]?.id ?? "";
    useBrowserStore.getState().closeTabsToRight(firstId);
    expect(useBrowserStore.getState().tabs).toHaveLength(1);
    expect(activeTab().id).toBe(firstId);

    // Closing the last tab produces a fresh Home tab.
    useBrowserStore.getState().closeTab(firstId);
    expect(useBrowserStore.getState().tabs).toHaveLength(1);
    expect(activeTab().location.provider).toBe("home");
  });

  it("closes other tabs and creates a new tab to the right", async () => {
    const { docsPath, tabId } = await initWithDocs();
    await waitLoaded(tabId);
    const second = useBrowserStore.getState().newTabToRight(tabId);
    await vi.waitFor(() => expect(useBrowserStore.getState().tabs.length).toBe(2));
    expect(useBrowserStore.getState().tabs[1]?.id).toBe(second);
    await waitLoaded(second);
    useBrowserStore.getState().closeOtherTabs(tabId);
    expect(useBrowserStore.getState().tabs.map((t) => t.id)).toEqual([tabId]);
    expect(activeTab().location.path).toBe(docsPath);
  });

  it("sorts by size and toggles direction while keeping folders on top", async () => {
    const { tabId } = await initWithDocs();
    await waitLoaded(tabId);
    useBrowserStore.getState().setSort(tabId, "size");
    let tab = activeTab();
    expect(tab.sortKey).toBe("size");
    expect(tab.sortDir).toBe("asc");
    expect(tab.entries[0]?.kind).toBe("folder");
    const fileSizes = tab.entries.filter((e) => e.kind === "file").map((e) => e.size ?? 0);
    expect(fileSizes).toEqual([...fileSizes].sort((a, b) => a - b));
    useBrowserStore.getState().setSort(tabId, "size");
    tab = activeTab();
    expect(tab.sortDir).toBe("desc");
    expect(tab.entries[0]?.kind).toBe("folder");
    const descSizes = tab.entries.filter((e) => e.kind === "file").map((e) => e.size ?? 0);
    expect(descSizes).toEqual([...descSizes].sort((a, b) => b - a));
  });

  it("handles selection: single, toggle, range, select all, keyboard movement, clear", async () => {
    const { tabId } = await initWithDocs();
    const tab = await waitLoaded(tabId);
    const ids = tab.entries.filter((entry) => !entry.hidden).map((e) => e.id);
    const store = useBrowserStore.getState();
    store.selectOnly(tabId, ids[2] ?? "");
    expect(activeTab().selection).toEqual([ids[2]]);
    store.toggleSelect(tabId, ids[4] ?? "");
    expect(activeTab().selection).toEqual([ids[2], ids[4]]);
    store.selectOnly(tabId, ids[1] ?? "");
    store.selectRange(tabId, ids[3] ?? "");
    expect(activeTab().selection).toEqual([ids[1], ids[2], ids[3]]);
    store.selectRange(tabId, ids[5] ?? "", true);
    expect(activeTab().selection).toEqual([ids[1], ids[2], ids[3], ids[4], ids[5]]);
    store.selectAll(tabId);
    expect(activeTab().selection).toHaveLength(ids.length);
    store.clearSelection(tabId);
    expect(activeTab().selection).toEqual([]);

    // Keyboard movement selects and extends from the anchor.
    const first = useBrowserStore.getState().moveActive(tabId, "down", false);
    expect(first).toBe(ids[0]);
    useBrowserStore.getState().moveActive(tabId, "down", false);
    expect(activeTab().selection).toEqual([ids[1]]);
    useBrowserStore.getState().moveActive(tabId, "down", true);
    expect(activeTab().selection).toEqual([ids[1], ids[2]]);
    const last = useBrowserStore.getState().moveActive(tabId, "end", false);
    expect(last).toBe(ids[ids.length - 1]);
    const home = useBrowserStore.getState().moveActive(tabId, "home", false);
    expect(home).toBe(ids[0]);
  });

  it("opens files via the OS contract and updates recents", async () => {
    const { tabId } = await initWithDocs();
    const tab = await waitLoaded(tabId);
    const notes = tab.entries.find((entry) => entry.name === "notes.txt");
    if (!notes) throw new Error("notes.txt missing");
    await useBrowserStore.getState().openEntry(tabId, notes);
    await vi.waitFor(() =>
      expect(
        useBrowserStore
          .getState()
          .recents.some((item) => item.kind === "file" && item.path === notes.id),
      ).toBe(true),
    );
    expect(activeTab().location.path).toBe(tab.location.path);
  });

  it("pins, reorders and unpins favorites", async () => {
    const { docsPath, tabId } = await initWithDocs();
    await waitLoaded(tabId);
    await useBrowserStore.getState().toggleFavorite({
      path: docsPath,
      name: "Documents",
      kind: "folder",
    });
    expect(useBrowserStore.getState().favorites).toHaveLength(1);
    await useBrowserStore.getState().toggleFavorite({
      path: `${docsPath}/Projects`,
      name: "Projects",
      kind: "folder",
    });
    let favorites = useBrowserStore.getState().favorites;
    expect(favorites.map((f) => f.name)).toEqual(["Projects", "Documents"]);
    const [projectsFavorite, documentsFavorite] = favorites;
    if (!projectsFavorite || !documentsFavorite) throw new Error("favorites missing");
    await useBrowserStore.getState().reorderFavorites([documentsFavorite, projectsFavorite]);
    favorites = useBrowserStore.getState().favorites;
    expect(favorites.map((f) => f.name)).toEqual(["Documents", "Projects"]);
    await useBrowserStore.getState().toggleFavorite({
      path: docsPath,
      name: "Documents",
      kind: "folder",
    });
    expect(useBrowserStore.getState().favorites.map((f) => f.name)).toEqual(["Projects"]);
  });

  it("refreshes silently on directory changes while preserving selection", async () => {
    const { tabId } = await initWithDocs();
    const tab = await waitLoaded(tabId);
    const target = tab.entries.find((entry) => entry.name === "notes.txt");
    if (!target) throw new Error("notes.txt missing");
    useBrowserStore.getState().selectOnly(tabId, target.id);
    useBrowserStore.getState().reportScroll(tabId, 42);
    useBrowserStore.getState().handleDirectoryChanged({
      location: tab.location,
      kind: "modified",
      paths: [target.id],
    });
    const refreshed = await waitLoaded(tabId);
    expect(refreshed.selection).toEqual([target.id]);
    expect(refreshed.entries.some((entry) => entry.id === target.id)).toBe(true);
    // Refreshing must not append the new stream onto the retained snapshot.
    const ids = refreshed.entries.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(refreshed.entries).toHaveLength(tab.entries.length);
    expect(useBrowserStore.getState().getHistoryScroll(tabId, refreshed.historyIndex)).toBe(42);
  });

  it("surfaces typed errors for missing folders and clears them on recovery", async () => {
    await useBrowserStore.getState().init("main");
    const tabId = useBrowserStore.getState().activeTabId;
    if (!tabId) throw new Error("no tab");
    await useBrowserStore
      .getState()
      .navigate(tabId, localLocation("/definitely/not/here"), { recordRecent: false });
    await vi.waitFor(() => expect(activeTab().loading).toBe(false));
    expect(activeTab().error?.code).toBe("NOT_FOUND");
    expect(activeTab().entries).toEqual([]);

    // Navigating home clears the error state for the tab.
    await useBrowserStore.getState().navigate(tabId, homeLocation());
    expect(activeTab().error).toBeNull();
    expect(activeTab().location.provider).toBe("home");
  });

  it("records recent folders, removes single recents and clears all", async () => {
    const { docsPath, tabId } = await initWithDocs();
    await waitLoaded(tabId);
    await vi.waitFor(() =>
      expect(useBrowserStore.getState().recents.some((r) => r.path === docsPath)).toBe(true),
    );
    await useBrowserStore.getState().removeRecent(docsPath);
    expect(useBrowserStore.getState().recents.some((r) => r.path === docsPath)).toBe(false);
    await useBrowserStore.getState().navigate(tabId, recentsLocation());
    expect(activeTab().location.provider).toBe("recents");
    await useBrowserStore.getState().clearRecents();
    expect(useBrowserStore.getState().recents).toEqual([]);
  });

  it("merges another window's tabs into this window", async () => {
    const { docsPath, tabId } = await initWithDocs();
    await waitLoaded(tabId);
    await useBrowserStore.getState().saveSessionNow();
    const otherLabel = await api.createKestrelWindow(localLocation(`${docsPath}/Projects`));
    expect(otherLabel).toContain("win-");
    await useBrowserStore.getState().mergeAllWindows();
    await vi.waitFor(() => expect(useBrowserStore.getState().tabs).toHaveLength(2));
    const paths = useBrowserStore.getState().tabs.map((tab) => tab.location.path);
    expect(paths).toContain(docsPath);
    expect(paths).toContain(`${docsPath}/Projects`);
    expect(useBrowserStore.getState().closedTabs).toEqual([]);
  });

  it("accumulates every streamed batch for folders larger than one batch", async () => {
    await useBrowserStore.getState().init("main");
    const state = useBrowserStore.getState();
    const tabId = state.activeTabId;
    if (!tabId) throw new Error("no tab");
    await state.navigate(tabId, localLocation(`${state.home}/benchmark-1k`), {
      recordRecent: false,
    });
    const tab = await waitLoaded(tabId);
    expect(tab.entries).toHaveLength(1_000);
    expect(tab.entries[0]?.name).toBe("item-000000.txt");
    expect(tab.entries[1_000 - 1]?.name).toBe("item-000999.txt");
  });

  it("cancels an in-flight navigation when a new navigation starts", async () => {
    await useBrowserStore.getState().init("main");
    const state = useBrowserStore.getState();
    const tabId = state.activeTabId;
    if (!tabId) throw new Error("no tab");
    const started = Date.now();
    const slow = state.navigate(tabId, localLocation(`${state.home}/benchmark-100k`), {
      recordRecent: false,
    });
    const fast = state.navigate(tabId, localLocation(`${state.home}/Downloads`), {
      recordRecent: false,
    });
    await Promise.all([slow, fast]);
    // Cancellation should end the 100k stream immediately, not drain 391 batches.
    expect(Date.now() - started).toBeLessThan(2_000);
    const tab = await waitLoaded(tabId);
    expect(tab.location.path.endsWith("/Downloads")).toBe(true);
    expect(tab.entries.map((entry) => entry.name)).toContain("sample.zip");
    expect(tab.entries.some((entry) => entry.name.startsWith("item-"))).toBe(false);
  });

  it("keeps history invariants under repeated navigation, cap and forward truncation", async () => {
    await useBrowserStore.getState().init("main");
    const state = useBrowserStore.getState();
    const tabId = state.activeTabId;
    if (!tabId) throw new Error("no tab");
    const folders = ["Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos"];
    for (let i = 0; i < 56; i += 1) {
      const folder = folders[i % folders.length];
      await state.navigate(tabId, localLocation(`${state.home}/${folder}`), {
        recordRecent: false,
      });
    }
    let tab = await waitLoaded(tabId);
    expect(tab.history.length).toBeLessThanOrEqual(50);
    expect(tab.history.length).toBe(50);
    expect(tab.historyIndex).toBe(tab.history.length - 1);
    expect(tab.history[tab.historyIndex]?.location.path).toBe(tab.location.path);

    await useBrowserStore.getState().reverseNavigate(tabId, "back");
    tab = await waitLoaded(tabId);
    expect(tab.historyIndex).toBe(48);

    await useBrowserStore.getState().jumpToHistory(tabId, 10);
    tab = await waitLoaded(tabId);
    expect(tab.historyIndex).toBe(10);
    expect(tab.history[10]?.location.path).toBe(tab.location.path);

    // A fresh navigation from a middle history position drops the forward branch.
    await useBrowserStore
      .getState()
      .navigate(tabId, localLocation(`${state.home}/Documents/Projects`), { recordRecent: false });
    tab = await waitLoaded(tabId);
    expect(tab.history).toHaveLength(12);
    expect(tab.historyIndex).toBe(11);
    expect(tab.history[11]?.location.path).toBe(`${state.home}/Documents/Projects`);
  });

  it("adopts a tab dropped from another window at the target index", async () => {
    const { docsPath, tabId } = await initWithDocs();
    await waitLoaded(tabId);
    const dropped = {
      location: localLocation(`${docsPath}/Projects`),
      title: "Projects",
      history: [
        { location: localLocation(docsPath), selection: [], anchorId: null },
        { location: localLocation(`${docsPath}/Projects`), selection: ["x"], anchorId: "x" },
      ],
      historyIndex: 1,
    };
    const adopted = useBrowserStore.getState().adoptDroppedTab(dropped, 0);
    expect(useBrowserStore.getState().tabs[0]?.id).toBe(adopted);
    expect(useBrowserStore.getState().tabs).toHaveLength(2);
    const tab = await waitLoaded(adopted);
    expect(tab.location.path).toBe(`${docsPath}/Projects`);
    expect(tab.history).toHaveLength(2);
    expect(tab.historyIndex).toBe(1);
    expect(tab.entries.map((entry) => entry.name)).toContain("plan.md");
  });

  it("reveals a file in its parent folder and selects it", async () => {
    const { docsPath, tabId } = await initWithDocs();
    await waitLoaded(tabId);
    const filePath = `${docsPath}/Projects/plan.md`;
    await useBrowserStore.getState().revealInFolder(filePath);
    const tab = await waitLoaded(tabId);
    expect(tab.location.path).toBe(`${docsPath}/Projects`);
    expect(tab.selection).toEqual([filePath]);
  });
});
