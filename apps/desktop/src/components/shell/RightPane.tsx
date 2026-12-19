import { InfoIcon, PanelRightIcon, XIcon } from "@/components/icons";
import { DetailsPane } from "@/components/preview/DetailsPane";
import { PreviewPane } from "@/components/preview/PreviewPane";
import { IconButton } from "@/components/ui";
import { t } from "@/i18n";

export interface RightPaneProps {
  kind: "preview" | "details";
  onClose: () => void;
}

/** Docked right panes: rich Preview pane or Details pane (Phase 7). */
export function RightPane({ kind, onClose }: RightPaneProps) {
  const isPreview = kind === "preview";
  const title = isPreview ? t("panes.preview") : t("panes.details");
  return (
    <aside
      data-testid={`${kind}-pane`}
      data-focus-region={kind}
      tabIndex={-1}
      aria-label={title}
      className="flex h-full min-h-0 flex-col bg-[var(--bg-surface)] focus:outline-none"
    >
      <div className="flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] pl-3 pr-1.5">
        <h2 className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {isPreview ? <PanelRightIcon size={14} /> : <InfoIcon size={14} />}
          {title}
        </h2>
        <IconButton
          label={isPreview ? t("panes.closePreview") : t("panes.closeDetails")}
          tooltip={t("common.close")}
          size="sm"
          onClick={onClose}
        >
          <XIcon size={13} />
        </IconButton>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {isPreview ? <PreviewPane /> : <DetailsPane />}
      </div>
    </aside>
  );
}
