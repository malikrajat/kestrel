// Phase 14.06 archive provider browser dialog: renders a plugin-provided
// archive listing (JSON entries or raw output) without executing HTML.

import { ArchiveIcon } from "@/components/icons";
import { PluginProviderView } from "@/components/preview/PluginProviderView";
import { Dialog, DialogContent } from "@/components/ui";
import { t } from "@/i18n";
import { usePluginsStore } from "@/stores/plugins";

export function PluginArchiveDialog() {
  const target = usePluginsStore((state) => state.archiveBrowser);
  const close = usePluginsStore((state) => state.closeArchiveBrowser);
  if (!target) return null;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("phase14.plugins.archiveDialogTitle", { provider: target.providerName })}
        description={target.path}
        size="lg"
        icon={<ArchiveIcon size={18} />}
        data-testid="plugin-archive-dialog"
      >
        <div className="flex min-h-[280px] flex-col px-5 py-4">
          <PluginProviderView
            kind="archive"
            pluginId={target.pluginId}
            providerId={target.providerId}
            providerName={target.providerName}
            path={target.path}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
