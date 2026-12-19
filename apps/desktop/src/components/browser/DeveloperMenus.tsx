// Reusable developer launcher submenus (terminals + detected editors/IDEs).
// Rendered inside file/background context menus and dropdown command menus so
// developers can pick which installed terminal or editor opens the selection.

import { CodeIcon, TerminalIcon } from "@/components/icons";
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@/components/ui";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { EditorInfo, TerminalInfo } from "@/lib/ipc/types";
import { usePlatformStore } from "@/stores/platform";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

interface DeveloperMenusProps {
  variant: "context" | "dropdown";
  /** Folder or item path used for the terminal launch. */
  path: string | null | undefined;
  /** Selected file/folder paths used for the editor launch. */
  paths?: string[];
  terminalTriggerTestId?: string;
  editorTriggerTestId?: string;
  terminalItemPrefix?: string;
  editorItemPrefix?: string;
  terminalDisabled?: boolean;
  editorDisabled?: boolean;
}

function openTerminalIn(path: string, terminal: TerminalInfo) {
  void api.openInTerminal(path, terminal.id).catch((reason) => {
    useToastStore.getState().pushError(toErrorEnvelope(reason));
  });
}

function openEditorWith(paths: string[], editor: EditorInfo) {
  void api.openInEditor(paths, editor.id).catch((reason) => {
    useToastStore.getState().pushError(toErrorEnvelope(reason));
  });
}

export function DeveloperMenus({
  variant,
  path,
  paths,
  terminalTriggerTestId,
  editorTriggerTestId,
  terminalItemPrefix = "terminal",
  editorItemPrefix = "editor",
  terminalDisabled,
  editorDisabled,
}: DeveloperMenusProps) {
  const terminals = usePlatformStore((state) => state.terminals);
  const editors = usePlatformStore((state) => state.editors);
  const refreshTerminals = usePlatformStore((state) => state.refreshTerminals);
  const refreshEditors = usePlatformStore((state) => state.refreshEditors);
  const availableTerminals = terminals.filter((terminal) => terminal.available);
  const availableEditors = editors.filter((editor) => editor.available);
  const editorPaths = paths && paths.length > 0 ? paths : path ? [path] : [];
  const canOpenTerminal = Boolean(path) && !terminalDisabled;
  const canOpenEditor = editorPaths.length > 0 && !editorDisabled;

  const refresh = () => {
    void refreshTerminals();
    void refreshEditors();
  };

  const openIntegrations = () => {
    useUiStore.getState().openSettings("integrations");
  };

  if (variant === "dropdown") {
    return (
      <>
        <MenuSub
          onOpenChange={(open) => {
            if (open) refresh();
          }}
        >
          <MenuSubTrigger data-testid={terminalTriggerTestId} disabled={!canOpenTerminal}>
            <TerminalIcon size={14} className="mr-2 inline-block align-[-2px]" />
            {t("developer.openInTerminal")}
          </MenuSubTrigger>
          <MenuSubContent className="min-w-[230px]">
            <MenuLabel>{t("developer.chooseTerminal")}</MenuLabel>
            {availableTerminals.length === 0 ? (
              <MenuItem disabled data-testid={`${terminalItemPrefix}-none`}>
                {t("developer.terminalsUnavailable")}
              </MenuItem>
            ) : (
              availableTerminals.map((terminal) => (
                <MenuItem
                  key={terminal.id}
                  data-testid={`${terminalItemPrefix}-${terminal.id}`}
                  onSelect={() => {
                    if (path) openTerminalIn(path, terminal);
                  }}
                >
                  <span className="flex-1 truncate">{terminal.name}</span>
                  {terminal.preferred ? (
                    <span className="ml-3 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                      {t("developer.preferred")}
                    </span>
                  ) : null}
                </MenuItem>
              ))
            )}
            <MenuSeparator />
            <MenuItem data-testid={`${terminalItemPrefix}-settings`} onSelect={openIntegrations}>
              {t("developer.settingsIntegrations")}
            </MenuItem>
          </MenuSubContent>
        </MenuSub>
        <MenuSub
          onOpenChange={(open) => {
            if (open) refresh();
          }}
        >
          <MenuSubTrigger data-testid={editorTriggerTestId} disabled={!canOpenEditor}>
            <CodeIcon size={14} className="mr-2 inline-block align-[-2px]" />
            {t("developer.openInEditor")}
          </MenuSubTrigger>
          <MenuSubContent className="min-w-[230px]">
            <MenuLabel>{t("developer.chooseEditor")}</MenuLabel>
            {availableEditors.length === 0 ? (
              <MenuItem disabled data-testid={`${editorItemPrefix}-none`}>
                {t("developer.editorsUnavailable")}
              </MenuItem>
            ) : (
              availableEditors.map((editor) => (
                <MenuItem
                  key={editor.id}
                  data-testid={`${editorItemPrefix}-${editor.id}`}
                  onSelect={() => openEditorWith(editorPaths, editor)}
                >
                  {editor.name}
                </MenuItem>
              ))
            )}
            <MenuSeparator />
            <MenuItem data-testid={`${editorItemPrefix}-settings`} onSelect={openIntegrations}>
              {t("developer.settingsIntegrations")}
            </MenuItem>
          </MenuSubContent>
        </MenuSub>
      </>
    );
  }

  return (
    <>
      <ContextMenuSub
        onOpenChange={(open) => {
          if (open) refresh();
        }}
      >
        <ContextMenuSubTrigger
          icon={<TerminalIcon size={14} />}
          data-testid={terminalTriggerTestId}
          disabled={!canOpenTerminal}
          title={!canOpenTerminal ? t("browser.menuExtra.openTerminalLocal") : undefined}
        >
          {t("developer.openInTerminal")}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="min-w-[230px]">
          <ContextMenuLabel>{t("developer.chooseTerminal")}</ContextMenuLabel>
          {availableTerminals.length === 0 ? (
            <ContextMenuItem disabled data-testid={`${terminalItemPrefix}-none`}>
              {t("developer.terminalsUnavailable")}
            </ContextMenuItem>
          ) : (
            availableTerminals.map((terminal) => (
              <ContextMenuItem
                key={terminal.id}
                data-testid={`${terminalItemPrefix}-${terminal.id}`}
                onSelect={() => {
                  if (path) openTerminalIn(path, terminal);
                }}
              >
                <span className="flex-1 truncate">{terminal.name}</span>
                {terminal.preferred ? (
                  <span className="ml-3 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    {t("developer.preferred")}
                  </span>
                ) : null}
              </ContextMenuItem>
            ))
          )}
          <ContextMenuSeparator />
          <ContextMenuItem
            data-testid={`${terminalItemPrefix}-settings`}
            onSelect={openIntegrations}
          >
            {t("developer.settingsIntegrations")}
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSub
        onOpenChange={(open) => {
          if (open) refresh();
        }}
      >
        <ContextMenuSubTrigger
          icon={<CodeIcon size={14} />}
          data-testid={editorTriggerTestId}
          disabled={!canOpenEditor}
        >
          {t("developer.openInEditor")}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="min-w-[230px]">
          <ContextMenuLabel>{t("developer.chooseEditor")}</ContextMenuLabel>
          {availableEditors.length === 0 ? (
            <ContextMenuItem disabled data-testid={`${editorItemPrefix}-none`}>
              {t("developer.editorsUnavailable")}
            </ContextMenuItem>
          ) : (
            availableEditors.map((editor) => (
              <ContextMenuItem
                key={editor.id}
                data-testid={`${editorItemPrefix}-${editor.id}`}
                onSelect={() => openEditorWith(editorPaths, editor)}
              >
                {editor.name}
              </ContextMenuItem>
            ))
          )}
          <ContextMenuSeparator />
          <ContextMenuItem data-testid={`${editorItemPrefix}-settings`} onSelect={openIntegrations}>
            {t("developer.settingsIntegrations")}
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
    </>
  );
}
