import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useToastStore } from "@/stores/toast";
import {
  Banner,
  Button,
  Checkbox,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogTrigger,
  EmptyState,
  IconButton,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  RadioGroup,
  ResizablePanel,
  Select,
  Skeleton,
  Spinner,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ToastViewport,
  Tooltip,
  TooltipProvider,
} from "./index";

describe("UI primitives", () => {
  beforeEach(() => {
    useToastStore.getState().clear();
  });

  it("renders buttons and icon buttons with accessible names", () => {
    const onClick = vi.fn();
    render(
      <div>
        <Button variant="primary" onClick={onClick}>
          Save changes
        </Button>
        <IconButton label="Close panel" onClick={onClick}>
          <span>×</span>
        </IconButton>
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("shows tooltips for enabled and disabled icon buttons with shortcut hints", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <TooltipProvider delayDuration={0}>
        <IconButton label="Cut" tooltip="Cut (Ctrl+X)">
          <span>✂</span>
        </IconButton>
      </TooltipProvider>,
    );
    await user.hover(screen.getByRole("button", { name: "Cut" }));
    const cutTip = await screen.findByRole("tooltip");
    expect(cutTip).toHaveTextContent("Cut");
    expect(cutTip).toHaveTextContent("Ctrl+X");
    unmount();

    render(
      <TooltipProvider delayDuration={0}>
        <IconButton label="Paste" tooltip="Paste (Ctrl+V)" disabled>
          <span>📋</span>
        </IconButton>
      </TooltipProvider>,
    );
    await user.hover(screen.getByRole("button", { name: "Paste" }));
    const pasteTip = await screen.findByRole("tooltip");
    expect(pasteTip).toHaveTextContent("Paste");
    expect(pasteTip).toHaveTextContent("Ctrl+V");
  });

  it("renders labelled inputs with hints and error states", () => {
    render(<Input label="Folder name" hint="Used for new folders" />);
    const input = screen.getByLabelText("Folder name");
    expect(input).toHaveAccessibleDescription("Used for new folders");
    expect(input).not.toHaveAttribute("aria-invalid");

    render(<Input label="Delay" error="Must be between 200 and 2000" />);
    const invalid = screen.getByLabelText("Delay");
    expect(invalid).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Must be between 200 and 2000");
  });

  it("toggles checkboxes, switches and radio groups", async () => {
    const user = userEvent.setup();
    const onCheck = vi.fn();
    const onSwitch = vi.fn();
    const onRadio = vi.fn();
    render(
      <div>
        <Checkbox label="Show hidden items" checked={false} onCheckedChange={onCheck} />
        <Switch label="Restore session" checked={false} onCheckedChange={onSwitch} />
        <RadioGroup
          label="Theme"
          value="system"
          onValueChange={onRadio}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
            { value: "system", label: "System" },
          ]}
        />
      </div>,
    );
    await user.click(screen.getByRole("checkbox", { name: "Show hidden items" }));
    expect(onCheck).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole("switch", { name: "Restore session" }));
    expect(onSwitch).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    expect(onRadio).toHaveBeenCalledWith("dark");
  });

  it("renders select values", () => {
    render(
      <Select
        label="Theme"
        value="dark"
        onValueChange={() => {}}
        options={[
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
      />,
    );
    expect(screen.getByLabelText("Theme")).toHaveTextContent("Dark");
  });

  it("opens and closes dialogs with an accessible title and description", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger asChild>
          <Button>Open settings</Button>
        </DialogTrigger>
        <DialogContent title="Settings" description="Changes apply immediately">
          <p>Dialog body</p>
        </DialogContent>
      </Dialog>,
    );
    await user.click(screen.getByRole("button", { name: "Open settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(dialog).toHaveAccessibleDescription("Changes apply immediately");
    expect(screen.getByText("Dialog body")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders banners, feedback and tabs", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <Banner tone="danger" title="Disk full">
          Free some space
        </Banner>
        <Spinner label="Loading things" />
        <Skeleton width={80} height={12} />
        <EmptyState title="Nothing here" description="This folder is empty" />
        <Tabs defaultValue="one">
          <TabsList>
            <TabsTrigger value="one">One</TabsTrigger>
            <TabsTrigger value="two">Two</TabsTrigger>
          </TabsList>
          <TabsContent value="one">First panel</TabsContent>
          <TabsContent value="two">Second panel</TabsContent>
        </Tabs>
      </div>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Disk full");
    expect(screen.getByRole("status", { name: "Loading things" })).toBeInTheDocument();
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
    expect(screen.getByText("First panel")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Two" }));
    expect(screen.getByText("Second panel")).toBeInTheDocument();
  });

  it("renders tooltips, menus and context menus when triggered", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <TooltipProvider>
        <Tooltip content="Refresh the folder" shortcut="F5">
          <Button>Refresh</Button>
        </Tooltip>
        <Menu>
          <MenuTrigger asChild>
            <Button>More</Button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={onSelect}>Open settings</MenuItem>
          </MenuContent>
        </Menu>
        <ContextMenu>
          <ContextMenuTrigger>
            <button type="button">Right-click area</button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem onSelect={onSelect}>Copy path</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </TooltipProvider>,
    );
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More" }));
    const item = await screen.findByRole("menuitem", { name: "Open settings" });
    await user.click(item);
    expect(onSelect).toHaveBeenCalled();
  });

  it("shows toasts from the global store and dismisses them", async () => {
    const user = userEvent.setup();
    render(<ToastViewport />);
    // Owner request: routine success notifications are suppressed; only
    // actionable danger errors surface as in-app alerts.
    useToastStore.getState().push({ title: "Settings saved", tone: "success" });
    expect(screen.queryByText("Settings saved")).not.toBeInTheDocument();
    useToastStore.getState().push({ title: "Could not save settings", tone: "danger" });
    expect(await screen.findByText("Could not save settings")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByText("Could not save settings")).not.toBeInTheDocument();
  });

  it("shows forced release notifications while keeping routine toasts quiet", async () => {
    const user = userEvent.setup();
    render(<ToastViewport />);
    useToastStore.getState().push({ title: "Routine saved", tone: "success" });
    expect(screen.queryByText("Routine saved")).not.toBeInTheDocument();
    useToastStore.getState().push({
      title: "Kestrel 1.1.0 is available",
      description: "Download and install the new release.",
      tone: "info",
      force: true,
      durationMs: 0,
      actions: [{ label: "Install & restart", onClick: () => {} }],
    });
    expect(await screen.findByText("Kestrel 1.1.0 is available")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install & restart" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByText("Kestrel 1.1.0 is available")).not.toBeInTheDocument();
  });

  it("resizes panels with pointer dragging and reports the final width", () => {
    const onResize = vi.fn();
    const onResizeEnd = vi.fn();
    render(
      <ResizablePanel
        side="left"
        width={260}
        min={180}
        max={520}
        label="Sidebar"
        onResize={onResize}
        onResizeEnd={onResizeEnd}
      >
        <div>Panel</div>
      </ResizablePanel>,
    );
    const separator = screen.getByRole("separator", { name: "Sidebar" });
    fireEvent.pointerDown(separator, { button: 0, pointerId: 1, clientX: 260 });
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 300 });
    expect(onResize).toHaveBeenLastCalledWith(300);
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 900 });
    // Clamped to the maximum while dragging.
    expect(onResize).toHaveBeenLastCalledWith(520);
    fireEvent.pointerUp(separator, { pointerId: 1, clientX: 900 });
    expect(onResizeEnd).toHaveBeenLastCalledWith(520);
  });

  it("resizes panels with the keyboard and clamps to bounds", () => {
    const onResize = vi.fn();
    const onResizeEnd = vi.fn();
    const { rerender } = render(
      <ResizablePanel
        side="left"
        width={260}
        min={180}
        max={520}
        label="Sidebar"
        onResize={onResize}
        onResizeEnd={onResizeEnd}
      >
        <div>Panel</div>
      </ResizablePanel>,
    );
    const separator = screen.getByRole("separator", { name: "Sidebar" });
    expect(separator).toHaveAttribute("aria-valuenow", "260");
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(onResize).toHaveBeenCalledWith(276);
    expect(onResizeEnd).toHaveBeenCalledWith(276);
    fireEvent.keyDown(separator, { key: "End" });
    expect(onResize).toHaveBeenLastCalledWith(520);

    rerender(
      <ResizablePanel
        side="right"
        width={320}
        min={200}
        max={720}
        label="Preview"
        onResize={onResize}
        onResizeEnd={onResizeEnd}
      >
        <div>Panel</div>
      </ResizablePanel>,
    );
    const rightSeparator = screen.getByRole("separator", { name: "Preview" });
    fireEvent.keyDown(rightSeparator, { key: "ArrowRight" });
    // Right-side panels shrink when the handle moves right.
    expect(onResize).toHaveBeenLastCalledWith(304);
    fireEvent.keyDown(rightSeparator, { key: "Home" });
    expect(onResize).toHaveBeenLastCalledWith(200);
  });
});
