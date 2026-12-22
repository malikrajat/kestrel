// biome-ignore-all lint/style/noNonNullAssertion: test assertions look up rendered elements and fixtures
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { PreviewRenderer } from "@/components/preview/PreviewRenderer";
import { resetMockState } from "@/lib/ipc/mock";
import { mockFsHome, mockPathExists } from "@/lib/ipc/mock_fs";
import type { PreviewDocument } from "@/lib/ipc/types";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState } from "@/stores/clipboard";
import { resetDragRuntimeState } from "@/stores/drag";
import { resetOperationsState } from "@/stores/operations";
import { resetPreviewState, usePreviewStore } from "@/stores/preview";
import { resetRenameState } from "@/stores/rename";
import { resetResourceState } from "@/stores/resources";
import { useSettingsStore } from "@/stores/settings";
import { resetTagsState } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function resetAll() {
  resetMockState();
  resetBrowserRuntimeState();
  resetPreviewState();
  resetResourceState();
  resetClipboardState();
  resetDragRuntimeState();
  resetOperationsState();
  resetRenameState();
  resetTagsState();
  useToastStore.getState().clear();
  useSettingsStore.setState({
    settings: null,
    appInfo: null,
    status: "idle",
    saving: false,
    loadError: null,
  });
  useBrowserStore.setState({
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
  });
  useUiStore.setState({
    devView: "shell",
    settingsOpen: false,
    viewOptionsOpen: false,
    activeRegion: "content",
    addressEditing: false,
    addressEditNonce: 0,
    tagEditorPaths: null,
    getInfoPaths: null,
    openWithPath: null,
  });
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
  document.body.removeAttribute("style");
}

async function renderApp() {
  render(<App />);
  await screen.findByTestId("home-hub");
}

async function openFolder(name: "Documents" | "Downloads" | "Pictures") {
  await renderApp();
  const sidebar = screen.getByTestId("sidebar");
  await userEvent.click(within(sidebar).getByRole("button", { name }));
  await screen.findByTestId("details-view");
  await screen.findByTestId("address-bar");
}

function rowFor(name: string): HTMLElement {
  const el = screen
    .getAllByText(name)
    .map((node) => node.closest<HTMLElement>("[data-entry-id]"))
    .find((node): node is HTMLElement => Boolean(node));
  if (!el) throw new Error(`row not found: ${name}`);
  return el;
}

function activeTab() {
  const state = useBrowserStore.getState();
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab) throw new Error("no active tab");
  return tab;
}

function baseDoc(overrides: Partial<PreviewDocument>): PreviewDocument {
  return {
    status: "ready",
    kind: "unknown",
    path: "C:\\file.bin",
    name: "file.bin",
    metadata: {},
    truncated: false,
    cacheHit: false,
    ...overrides,
  };
}

describe("Phase 7 previews, Quick Look, panes and Quick Actions", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPreviewState();
  });

  it("renders every preview handler safely and exposes fallback cards with Open", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const htmlDoc = baseDoc({
      kind: "html",
      name: "page.html",
      content: {
        type: "text",
        text: `<h1>Hello</h1><script>alert(1)</script><img src="https://evil.example/x.png"><p onclick="x()">Body</p><a href="https://evil.example">link</a>`,
        encoding: "UTF-8",
        language: "html",
        lineCount: 1,
        totalBytes: 120,
      },
    });
    const { rerender } = render(<PreviewRenderer doc={htmlDoc} onOpen={onOpen} />);
    const iframe = screen.getByTestId("preview-html") as HTMLIFrameElement;
    expect(iframe.getAttribute("sandbox")).toBe("");
    expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
    const srcdoc = iframe.getAttribute("srcdoc") ?? "";
    expect(srcdoc).toContain("Content-Security-Policy");
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain("<h1>Hello</h1>");
    expect(srcdoc).not.toContain("alert(1)");
    expect(srcdoc).not.toContain("evil.example");

    const svgDoc = baseDoc({
      kind: "svg",
      name: "vector.svg",
      content: {
        type: "svg",
        svg: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><script>alert(1)</script><rect width="20" height="20" onclick="x()" fill="red"/></svg>',
        width: 20,
        height: 20,
      },
    });
    rerender(<PreviewRenderer doc={svgDoc} onOpen={onOpen} />);
    const svgImg = screen.getByTestId("preview-svg") as HTMLImageElement;
    const svgSource = decodeURIComponent(svgImg.getAttribute("src") ?? "");
    expect(svgSource).toContain("<svg");
    expect(svgSource).not.toContain("script");
    expect(svgSource).not.toContain("onclick");

    const csvDoc = baseDoc({
      kind: "csv",
      name: "data.csv",
      content: {
        type: "csv",
        rows: [
          ["name", "score"],
          ["Ada", "98"],
        ],
        totalRows: 2,
        truncated: false,
      },
    });
    rerender(<PreviewRenderer doc={csvDoc} />);
    expect(screen.getByTestId("preview-csv")).toHaveTextContent("Ada");
    expect(screen.getByTestId("preview-csv")).toHaveTextContent("98");

    rerender(
      <PreviewRenderer
        doc={baseDoc({
          kind: "json",
          content: { type: "structured", format: "json", text: '{\n  "a": 1\n}', truncated: false },
        })}
      />,
    );
    expect(screen.getByTestId("preview-structured")).toHaveTextContent('"a": 1');

    rerender(
      <PreviewRenderer
        doc={baseDoc({
          kind: "archive",
          content: {
            type: "archive",
            format: "zip",
            entries: [
              { name: "readme.txt", size: 12, isDir: false },
              { name: "docs/", size: 0, isDir: true },
            ],
            totalEntries: 2,
            truncated: false,
          },
        })}
      />,
    );
    expect(screen.getByTestId("preview-archive")).toHaveTextContent("readme.txt");
    expect(screen.getByTestId("preview-archive")).toHaveTextContent("docs/");

    rerender(
      <PreviewRenderer
        doc={baseDoc({
          kind: "office",
          content: {
            type: "office",
            format: "docx",
            sections: [{ name: "Document", text: "Quarterly summary" }],
            truncated: false,
          },
        })}
      />,
    );
    expect(screen.getByTestId("preview-office")).toHaveTextContent("Quarterly summary");

    rerender(
      <PreviewRenderer
        doc={baseDoc({
          kind: "folder",
          name: "Album",
          path: `${mockFsHome()}/Documents`,
          content: {
            type: "folder",
            itemCount: 2,
            fileCount: 1,
            folderCount: 1,
            children: [
              {
                name: "photo.png",
                path: `${mockFsHome()}/Documents/photo.png`,
                kind: "file",
                isImage: true,
              },
              {
                name: "Projects",
                path: `${mockFsHome()}/Documents/Projects`,
                kind: "folder",
                isImage: false,
              },
            ],
          },
        })}
      />,
    );
    expect(screen.getByTestId("preview-folder")).toHaveTextContent("2 items");

    rerender(
      <PreviewRenderer
        doc={baseDoc({
          kind: "shortcut",
          content: { type: "shortcut", target: "/usr/bin/demo", note: "Shortcut summary" },
        })}
      />,
    );
    expect(screen.getByTestId("preview-shortcut")).toHaveTextContent("/usr/bin/demo");

    rerender(
      <PreviewRenderer
        doc={baseDoc({
          kind: "audio",
          content: { type: "audio", dataUrl: "data:audio/wav;base64,UklGRg==", mime: "audio/wav" },
        })}
      />,
    );
    expect(screen.getByTestId("preview-audio")).toHaveAttribute("controls");

    rerender(
      <PreviewRenderer
        doc={baseDoc({ kind: "video", content: { type: "video", dataUrl: "", mime: "video/mp4" } })}
      />,
    );
    expect(screen.getByTestId("preview-video-fallback")).toBeInTheDocument();

    const fallback = baseDoc({
      status: "tooLarge",
      kind: "image",
      name: "huge.png",
      size: 999_000_000,
      message: "This image is too large to preview safely.",
      metadata: { details: [{ label: "Kind", value: "PNG Image" }] },
    });
    rerender(<PreviewRenderer doc={fallback} onOpen={onOpen} onOpenWith={vi.fn()} />);
    expect(screen.getByTestId("preview-fallback")).toHaveAttribute(
      "data-preview-status",
      "tooLarge",
    );
    expect(screen.getByTestId("preview-metadata-card")).toHaveTextContent("PNG Image");
    await user.click(screen.getByTestId("preview-open"));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("opens Quick Look with Space, navigates the folder with arrows, prefetches, toggles fullscreen and restores focus on Esc", async () => {
    await openFolder("Documents");
    const notes = rowFor("notes.txt");
    await userEvent.click(notes);
    const details = screen.getByTestId("details-view");
    details.focus();
    fireEvent.keyDown(details, { key: " " });
    const dialog = await screen.findByTestId("quicklook");
    expect(activeTab().selection).toEqual([`${mockFsHome()}/Documents/notes.txt`]);
    await waitFor(() => expect(screen.getByTestId("preview-text-wrap")).toBeInTheDocument());
    expect(screen.getByTestId("preview-text-wrap")).toHaveTextContent("Project notes");
    expect(screen.getByTestId("quicklook-position")).toHaveTextContent(/of \d+/);

    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(activeTab().activeId).toBe(`${mockFsHome()}/Documents/photo2.png`));
    await waitFor(() => expect(screen.getByTestId("preview-image")).toBeInTheDocument());
    expect(screen.getByTestId("quicklook-panel")).toHaveTextContent("photo2.png");

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await waitFor(() => expect(activeTab().activeId).toBe(`${mockFsHome()}/Documents/notes.txt`));
    await waitFor(() => expect(screen.getByTestId("preview-text-wrap")).toBeInTheDocument());

    // Fullscreen toggle via Alt+Shift+Space (handled by Quick Look while open).
    expect(dialog).toHaveAttribute("data-fullscreen", "false");
    fireEvent.keyDown(window, { key: " ", code: "Space", altKey: true, shiftKey: true });
    await waitFor(() =>
      expect(screen.getByTestId("quicklook")).toHaveAttribute("data-fullscreen", "true"),
    );
    fireEvent.keyDown(window, { key: " ", code: "Space", altKey: true, shiftKey: true });
    await waitFor(() =>
      expect(screen.getByTestId("quicklook")).toHaveAttribute("data-fullscreen", "false"),
    );

    // Esc closes and restores exact focus + selection.
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(details));
    expect(activeTab().selection).toEqual([`${mockFsHome()}/Documents/notes.txt`]);
  });

  it("shows a multi-selection index sheet, opens detail on click, and renders Markdown/archive/office previews", async () => {
    const user = userEvent.setup();
    await openFolder("Documents");
    await user.click(rowFor("notes.txt"));
    fireEvent.click(rowFor("photo2.png"), { ctrlKey: true });
    expect(activeTab().selection).toHaveLength(2);
    const details = screen.getByTestId("details-view");
    details.focus();
    fireEvent.keyDown(details, { key: " " });
    const index = await screen.findByTestId("quicklook-index");
    expect(within(index).getAllByTestId("quicklook-index-item")).toHaveLength(2);
    await user.click(within(index).getAllByTestId("quicklook-index-item")[0]!);
    await waitFor(() => expect(screen.queryByTestId("quicklook-index")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("preview-renderer")).toBeInTheDocument());
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());

    // Archive and office entries render summaries via Quick Look.
    await user.click(rowFor("archive.zip"));
    details.focus();
    fireEvent.keyDown(details, { key: " " });
    await waitFor(() => expect(screen.getByTestId("preview-archive")).toBeInTheDocument());
    expect(screen.getByTestId("preview-archive")).toHaveTextContent("readme.txt");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());

    await user.click(rowFor("budget.xlsx"));
    details.focus();
    fireEvent.keyDown(details, { key: " " });
    await waitFor(() => expect(screen.getByTestId("preview-office")).toBeInTheDocument());
    expect(screen.getByTestId("preview-office")).toHaveTextContent("Summary");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());

    // Markdown preview in Projects is sanitized (no scripts, no remote images).
    await user.dblClick(rowFor("Projects"));
    await screen.findByText("plan.md");
    await user.click(rowFor("plan.md"));
    const projectDetails = await screen.findByTestId("details-view");
    projectDetails.focus();
    fireEvent.keyDown(projectDetails, { key: " " });
    const markdown = await screen.findByTestId("preview-markdown");
    expect(markdown).toHaveTextContent("Weekly plan");
    expect(markdown.querySelector("script")).toBeNull();
    expect(markdown.querySelector("img")).toBeNull();
    expect(markdown.innerHTML).not.toContain("evil.example");
    expect(markdown.querySelector('a[href^="https://rajatmalik.dev"]')).not.toBeNull();
    expect(markdown.innerHTML).not.toContain("javascript:");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("preview and details panes follow selection with debounce, handle multi-selection/folders, persist and overlay on narrow windows", async () => {
    const user = userEvent.setup();
    await openFolder("Documents");
    fireEvent.keyDown(window, { key: "p", code: "KeyP", altKey: true });
    await screen.findByTestId("preview-pane");
    await screen.findByTestId("preview-pane-empty");
    await user.click(rowFor("notes.txt"));
    await waitFor(() => expect(screen.getByTestId("preview-text-wrap")).toBeInTheDocument());
    expect(screen.getByTestId("preview-pane")).toHaveTextContent("Project notes");

    // Rapid arrow keying ends on the final selection without stale preview.
    const details = screen.getByTestId("details-view");
    details.focus();
    fireEvent.keyDown(details, { key: "ArrowDown" });
    fireEvent.keyDown(details, { key: "ArrowUp" });
    fireEvent.keyDown(details, { key: "ArrowDown" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/photo2\.png$/));
    await waitFor(() => expect(screen.getByTestId("preview-image")).toBeInTheDocument());
    expect(screen.queryByTestId("preview-text-wrap")).not.toBeInTheDocument();

    // Multi-selection summaries in both panes.
    fireEvent.keyDown(window, { key: "P", code: "KeyP", altKey: true, shiftKey: true });
    await screen.findByTestId("details-pane");
    await user.click(rowFor("notes.txt"));
    fireEvent.click(rowFor("budget.xlsx"), { ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("preview-multi-summary")).toBeInTheDocument());
    expect(screen.getByTestId("preview-multi-summary")).toHaveTextContent("2 items selected");
    await waitFor(() => expect(screen.getByTestId("details-multi-summary")).toBeInTheDocument());
    expect(screen.getByTestId("details-multi-count")).toHaveTextContent("2");

    // Single folder preview + details metadata and on-demand recursive size.
    await user.click(rowFor("Projects"));
    await waitFor(() => expect(screen.getByTestId("preview-folder")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("details-name")).toHaveTextContent("Projects"));
    await waitFor(() =>
      expect(screen.getByTestId("details-metadata")).toHaveTextContent("File folder"),
    );
    const beforeSize = screen.getByTestId("details-folder-size").textContent ?? "";
    await user.click(screen.getByTestId("details-calculate-size"));
    await waitFor(() =>
      expect(screen.getByTestId("details-folder-size").textContent ?? "").not.toBe(beforeSize),
    );
    expect(screen.getByTestId("details-folder-size").textContent ?? "").not.toContain("Unknown");

    // Tags quick-edit in Details pane.
    await waitFor(() => expect(screen.getByTestId("tag-assign-red")).toBeInTheDocument());
    await user.click(screen.getByTestId("tag-assign-red"));
    await waitFor(() =>
      expect(screen.getByTestId("tag-assign-red")).toHaveAttribute("data-state", "checked"),
    );

    // Pane state survives narrow-window overlay mode.
    await act(async () => {
      window.innerWidth = 900;
      window.dispatchEvent(new Event("resize"));
    });
    await waitFor(() =>
      expect(screen.getByTestId("app-shell")).toHaveAttribute("data-panes-overlay", "true"),
    );
    expect(screen.getByTestId("right-panes-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("preview-pane")).toBeInTheDocument();
    expect(screen.getByTestId("details-pane")).toBeInTheDocument();
    expect(useSettingsStore.getState().settings?.shell.previewPaneOpen).toBe(true);
    expect(useSettingsStore.getState().settings?.shell.detailsPaneOpen).toBe(true);
    await act(async () => {
      window.innerWidth = 1280;
      window.dispatchEvent(new Event("resize"));
    });
    await waitFor(() =>
      expect(screen.getByTestId("app-shell")).toHaveAttribute("data-panes-overlay", "false"),
    );
  });

  it("rotates images from Quick Look and Gallery with undo, save copy and quiet notifications", async () => {
    const user = userEvent.setup();
    await openFolder("Documents");
    await user.click(rowFor("photo2.png"));
    const details = screen.getByTestId("details-view");
    details.focus();
    fireEvent.keyDown(details, { key: " " });
    await screen.findByTestId("quicklook");
    await waitFor(() => expect(screen.getByTestId("preview-image")).toBeInTheDocument());
    const firstSrc = screen.getByTestId("preview-image").getAttribute("src") ?? "";
    expect(decodeURIComponent(firstSrc)).toContain("· 0°");

    await user.click(screen.getByTestId("quicklook-rotate-right"));
    await waitFor(() => {
      const src = screen.getByTestId("preview-image").getAttribute("src") ?? "";
      expect(decodeURIComponent(src)).toContain("· 90°");
    });
    expect(screen.getByTestId("quicklook-undo-rotate")).not.toBeDisabled();
    expect(usePreviewStore.getState().rotateUndoStack).toHaveLength(1);

    await user.click(screen.getByTestId("quicklook-save-copy"));
    await waitFor(() =>
      expect(mockPathExists(`${mockFsHome()}/Documents/photo2 - Rotated.png`)).toBe(true),
    );
    expect(usePreviewStore.getState().rotateUndoStack).toHaveLength(1);

    await user.click(screen.getByTestId("quicklook-undo-rotate"));
    await waitFor(() => {
      const src = screen.getByTestId("preview-image").getAttribute("src") ?? "";
      expect(decodeURIComponent(src)).toContain("· 0°");
    });
    expect(usePreviewStore.getState().rotateUndoStack).toHaveLength(0);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());

    // Context menu exposes Quick Actions for raster images.
    fireEvent.contextMenu(rowFor("photo2.png"));
    const trigger = await screen.findByTestId("context-quick-actions");
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
    const rotateLeft = await screen.findByTestId("context-rotate-left");
    expect(rotateLeft).toBeInTheDocument();
    await user.click(rotateLeft);
    await waitFor(() => expect(usePreviewStore.getState().rotateUndoStack).toHaveLength(1));

    // Gallery rotate buttons operate on the selected file and offer undo.
    await user.click(screen.getByTestId("view-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "Gallery" }));
    await screen.findByTestId("gallery-view");
    await waitFor(() => expect(screen.getByTestId("gallery-rotate-left")).toBeInTheDocument());
    expect(screen.getByTestId("gallery-rotate-left")).not.toBeDisabled();
    await user.click(screen.getByTestId("gallery-rotate-left"));
    await waitFor(() => expect(usePreviewStore.getState().rotateUndoStack).toHaveLength(2));
    expect(screen.getByTestId("gallery-quicklook")).not.toBeDisabled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("switches Markdown, HTML and SVG previews between rendered output and raw source without preview scrollbars", async () => {
    const user = userEvent.setup();
    const markdownDoc = baseDoc({
      kind: "markdown",
      name: "notes.md",
      content: {
        type: "text",
        text: "# Title\n\n**Bold** example",
        encoding: "UTF-8",
        language: "markdown",
        lineCount: 3,
        totalBytes: 24,
      },
    });
    const { rerender } = render(<PreviewRenderer doc={markdownDoc} />);
    const renderedMarkdown = screen.getByTestId("preview-markdown");
    expect(renderedMarkdown).toHaveTextContent("Title");
    expect(renderedMarkdown).toHaveClass("preview-scroll");

    await user.click(screen.getByTestId("preview-mode-raw"));
    expect(screen.queryByTestId("preview-markdown")).not.toBeInTheDocument();
    const markdownSource = screen.getByTestId("preview-markdown-source");
    expect(markdownSource).toHaveTextContent("# Title");
    expect(markdownSource).toHaveTextContent("**Bold** example");
    await user.click(screen.getByTestId("preview-mode-rendered"));
    expect(screen.getByTestId("preview-markdown")).toHaveTextContent("Bold");

    const htmlSourceText = "<h1>Hello</h1><script>alert(1)</script>";
    const htmlDoc = baseDoc({
      kind: "html",
      name: "page.html",
      content: {
        type: "text",
        text: htmlSourceText,
        encoding: "UTF-8",
        language: "html",
        lineCount: 1,
        totalBytes: htmlSourceText.length,
      },
    });
    rerender(<PreviewRenderer doc={htmlDoc} />);
    const iframe = screen.getByTestId("preview-html") as HTMLIFrameElement;
    expect(iframe.getAttribute("srcdoc")).toContain("scrollbar-width:none");
    expect(iframe.getAttribute("srcdoc")).toContain("overflow-x:hidden");
    await user.click(screen.getByTestId("preview-mode-raw"));
    expect(screen.queryByTestId("preview-html")).not.toBeInTheDocument();
    const htmlSource = screen.getByTestId("preview-html-source");
    expect(htmlSource).toHaveTextContent("<h1>Hello</h1>");
    expect(htmlSource).toHaveTextContent("<script>alert(1)</script>");

    const svgText =
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>';
    rerender(
      <PreviewRenderer
        doc={baseDoc({
          kind: "svg",
          name: "shape.svg",
          content: { type: "svg", svg: svgText, width: 20, height: 20 },
        })}
      />,
    );
    expect(screen.getByTestId("preview-svg")).toBeInTheDocument();
    await user.click(screen.getByTestId("preview-mode-raw"));
    expect(screen.queryByTestId("preview-svg")).not.toBeInTheDocument();
    expect(screen.getByTestId("preview-svg-source")).toHaveTextContent("<rect");
  });

  it("shows preview cache management in Settings and clears both caches", async () => {
    const user = userEvent.setup();
    await openFolder("Documents");
    await user.click(rowFor("notes.txt"));
    fireEvent.keyDown(window, { key: "p", code: "KeyP", altKey: true });
    await waitFor(() => expect(screen.getByTestId("preview-text-wrap")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(screen.getByTestId("preview-cache-status")).toBeInTheDocument());
    expect(screen.getByTestId("preview-cache-total")).toHaveTextContent(/B/);
    await user.click(screen.getByTestId("preview-cache-clear"));
    await waitFor(() => expect(screen.getByTestId("preview-cache-cleared")).toBeInTheDocument());
    expect(screen.getByTestId("preview-cache-cleared")).toHaveTextContent(/Cleared/);
    expect(screen.getByTestId("preview-cache-total")).toHaveTextContent(/B/);
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("adds richer entry metadata rows to unsupported preview fallback cards", () => {
    render(
      <PreviewRenderer
        doc={baseDoc({
          status: "unsupported",
          kind: "unknown",
          name: "uv.lock",
          path: "D:\\project\\python\\tic-tac\\uv.lock",
          size: 127,
          modifiedMs: 1759201260000,
          metadata: {
            kindLabel: "LOCK File",
            details: [
              { label: "Kind", value: "LOCK File" },
              { label: "Size", value: "127 B" },
            ],
          },
        })}
        extraRows={[
          { label: "Created", value: "Sep 30, 2025, 7:01 AM" },
          { label: "Location", value: "D:\\project\\python\\tic-tac\\uv.lock" },
          { label: "Tags", value: "Green, Blue" },
        ]}
      />,
    );
    const card = screen.getByTestId("preview-metadata-card");
    expect(card).toHaveTextContent("LOCK File");
    expect(card).toHaveTextContent("Sep 30, 2025, 7:01 AM");
    expect(card).toHaveTextContent("D:\\project\\python\\tic-tac\\uv.lock");
    expect(card).toHaveTextContent("Green, Blue");
  });
});
