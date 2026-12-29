// Phase 14.05 Power Tools dialog: duplicate finder, checksum generator and
// verifier, folder compare/two-way sync preview, disk usage treemap, file
// split/join, secure delete disclaimer and bulk tag/comment editor.

import { useEffect, useMemo, useState } from "react";
import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Select,
  Spinner,
} from "@/components/ui";
import { formatBytes, formatNumber, type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  ChecksumEntry,
  ChecksumManifestResult,
  ChecksumVerifyResult,
  DiskUsageNode,
  DiskUsageReport,
  DuplicateReport,
  FolderComparison,
  FolderSyncResult,
  JoinResult,
  PowerUndoRecord,
  SplitResult,
} from "@/lib/ipc/types";
import { useBrowserStore } from "@/stores/browser";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

const COMPARE_STATE_KEYS: Record<string, MessageKey> = {
  same: "phase14.tools.compare.state.same",
  leftOnly: "phase14.tools.compare.state.leftOnly",
  rightOnly: "phase14.tools.compare.state.rightOnly",
  different: "phase14.tools.compare.state.different",
  typeMismatch: "phase14.tools.compare.state.typeMismatch",
};

const COMPARE_ACTION_KEYS: Record<string, MessageKey> = {
  none: "phase14.tools.compare.action.none",
  copyLeftToRight: "phase14.tools.compare.action.copyLeftToRight",
  copyRightToLeft: "phase14.tools.compare.action.copyRightToLeft",
  review: "phase14.tools.compare.action.review",
};

function compareLabel(map: Record<string, MessageKey>, value: string): string {
  const key = map[value];
  return key ? t(key) : value;
}

function parentFolder(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index > 0 ? trimmed.slice(0, index) : trimmed;
}

function linesToPaths(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function commaOrLines(text: string): string[] {
  return text
    .split(/[\r\n,]+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function TabButton({
  id,
  active,
  onClick,
  label,
}: {
  id: string;
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-testid={`power-tab-${id}`}
      onClick={onClick}
      className={`shrink-0 rounded-[var(--radius-md)] px-3 py-1.5 text-[length:var(--text-sm)] transition-colors ${
        active
          ? "bg-[var(--accent-soft)] font-medium text-[var(--accent)]"
          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
      }`}
    >
      {label}
    </button>
  );
}

function DuplicatesTab({ defaultRoot }: { defaultRoot: string }) {
  const [roots, setRoots] = useState(defaultRoot);
  const [minSize, setMinSize] = useState(1);
  const [includeHidden, setIncludeHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DuplicateReport | null>(null);

  const scan = async () => {
    const rootList = linesToPaths(roots);
    if (rootList.length === 0) {
      setError(t("phase14.tools.duplicates.noRoots"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await api.findDuplicates({
        roots: rootList,
        minSize: Math.max(0, Math.round(minSize)),
        includeHidden,
        maxFiles: 200_000,
        maxDepth: 32,
      });
      setReport(next);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="power-panel-duplicates">
      <Input
        label={t("phase14.tools.duplicates.roots")}
        data-testid="duplicates-roots"
        value={roots}
        onChange={(event) => setRoots(event.target.value)}
      />
      <div className="grid grid-cols-2 gap-3">
        <Input
          label={t("phase14.tools.duplicates.minSize")}
          data-testid="duplicates-min-size"
          type="number"
          min={0}
          value={minSize}
          onChange={(event) => setMinSize(Number(event.target.value) || 0)}
        />
        <div className="flex items-end pb-1">
          <Checkbox
            label={t("phase14.tools.duplicates.includeHidden")}
            checked={includeHidden}
            onCheckedChange={(checked) => setIncludeHidden(checked === true)}
          />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          data-testid="duplicates-scan"
          disabled={busy}
          onClick={() => void scan()}
        >
          {busy ? <Spinner size={12} /> : null}
          {t("phase14.tools.duplicates.scan")}
        </Button>
        {report ? (
          <span
            data-testid="duplicates-summary"
            className="text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          >
            {t("phase14.tools.duplicates.summary", {
              groups: report.groups.length,
              files: report.scannedFiles,
              reclaimable: formatBytes(report.reclaimableBytes),
            })}
          </span>
        ) : null}
      </div>
      {error ? <Banner tone="danger" title={error} /> : null}
      {report ? (
        <div className="flex max-h-[260px] flex-col gap-2 overflow-auto">
          {report.groups.length === 0 ? (
            <p className="text-[length:var(--text-sm)] text-[var(--text-tertiary)]">
              {t("phase14.tools.duplicates.none")}
            </p>
          ) : (
            report.groups.map((group) => (
              <div
                key={group.sha256}
                data-testid="duplicate-group"
                className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2 text-[length:var(--text-xs)]">
                  <span className="font-medium text-[var(--text-primary)]">
                    {t("phase14.tools.duplicates.groupHeading", {
                      count: group.files.length,
                      size: formatBytes(group.size),
                    })}
                  </span>
                  <span className="text-[var(--text-tertiary)]">
                    {t("phase14.tools.duplicates.reclaimable", {
                      size: formatBytes(group.reclaimableBytes),
                    })}
                  </span>
                </div>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {group.files.map((file) => (
                    <li
                      key={file.path}
                      className="truncate-1 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                      title={file.path}
                    >
                      {file.path}
                      {file.hardlinkGroup ? (
                        <span className="ml-2 text-[var(--text-tertiary)]">
                          ({t("phase14.tools.duplicates.hardlink")})
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
          {report.warnings.length > 0 ? (
            <p className="text-[length:var(--text-xs)] text-[var(--warning)]">
              {report.warnings.slice(0, 3).join(" ")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ChecksumsTab({ defaultPaths }: { defaultPaths: string[] }) {
  const [pathsText, setPathsText] = useState(defaultPaths.join("\n"));
  const [entries, setEntries] = useState<ChecksumEntry[] | null>(null);
  const [manifestPath, setManifestPath] = useState(
    defaultPaths[0] ? `${parentFolder(defaultPaths[0])}/checksums.sha256` : "",
  );
  const [expected, setExpected] = useState("");
  const [verifyResult, setVerifyResult] = useState<ChecksumVerifyResult | null>(null);
  const [manifestCheckPath, setManifestCheckPath] = useState("");
  const [manifestResult, setManifestResult] = useState<ChecksumManifestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const compute = async () => {
    const paths = linesToPaths(pathsText);
    if (paths.length === 0) {
      setError(t("phase14.tools.checksums.noPaths"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.computeChecksums(paths);
      setEntries(result);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    const first =
      entries?.find((entry) => entry.kind === "file")?.path ?? linesToPaths(pathsText)[0];
    if (!first) {
      setError(t("phase14.tools.checksums.noPaths"));
      return;
    }
    if (!expected.trim()) {
      setError(t("phase14.tools.checksums.expectedRequired"));
      return;
    }
    setError(null);
    try {
      setVerifyResult(await api.verifyChecksum(first, expected.trim()));
    } catch (reason) {
      setVerifyResult(null);
      setError(toErrorEnvelope(reason).message);
    }
  };

  const writeManifest = async () => {
    if (!entries || entries.length === 0) return;
    try {
      const path = await api.writeChecksumManifest(entries, manifestPath.trim());
      setNotice(t("phase14.tools.checksums.manifestWritten", { path }));
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    }
  };

  const verifyManifest = async () => {
    if (!manifestCheckPath.trim()) {
      setError(t("phase14.tools.checksums.manifestPathRequired"));
      return;
    }
    try {
      setManifestResult(await api.verifyChecksumManifest(manifestCheckPath.trim()));
      setError(null);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="power-panel-checksums">
      <Input
        label={t("phase14.tools.checksums.pathsLabel")}
        data-testid="checksums-paths"
        value={pathsText}
        onChange={(event) => setPathsText(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          data-testid="checksums-compute"
          disabled={busy}
          onClick={() => void compute()}
        >
          {busy ? <Spinner size={12} /> : null}
          {t("phase14.tools.checksums.compute")}
        </Button>
        {entries ? (
          <Button
            size="sm"
            variant="secondary"
            data-testid="checksums-write-manifest"
            disabled={!manifestPath.trim()}
            onClick={() => void writeManifest()}
          >
            {t("phase14.tools.checksums.writeManifest")}
          </Button>
        ) : null}
      </div>
      {error ? <Banner tone="danger" title={error} /> : null}
      {notice ? <Banner tone="success" title={notice} data-testid="checksums-notice" /> : null}
      {entries ? (
        <div className="overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
          <table className="w-full border-collapse text-left text-[length:var(--text-xs)]">
            <thead className="bg-[var(--bg-surface)] text-[var(--text-tertiary)]">
              <tr>
                <th className="px-2 py-1.5">{t("phase14.tools.checksums.name")}</th>
                <th className="px-2 py-1.5">CRC32</th>
                <th className="px-2 py-1.5">SHA-256</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry, index) => (
                <tr
                  key={entry.path}
                  data-testid={`checksum-row-${index}`}
                  className="border-t border-[var(--border-subtle)]"
                >
                  <td className="px-2 py-1.5 text-[var(--text-primary)]">{entry.name}</td>
                  <td className="px-2 py-1.5 font-[var(--font-mono)] text-[var(--text-secondary)]">
                    {entry.crc32 || entry.error || "—"}
                  </td>
                  <td className="max-w-[260px] break-all px-2 py-1.5 font-[var(--font-mono)] text-[var(--text-secondary)]">
                    {entry.sha256 || entry.error || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Input
            label={t("phase14.tools.checksums.verifyExpected")}
            data-testid="checksums-expected"
            value={expected}
            placeholder={t("phase14.tools.checksums.expectedPlaceholder")}
            onChange={(event) => setExpected(event.target.value)}
          />
          <Button
            size="sm"
            variant="secondary"
            data-testid="checksums-verify"
            onClick={() => void verify()}
          >
            {t("phase14.tools.checksums.verify")}
          </Button>
          {verifyResult ? (
            <p
              data-testid="checksums-verify-result"
              className={`text-[length:var(--text-xs)] ${
                verifyResult.matches ? "text-[var(--success)]" : "text-[var(--danger)]"
              }`}
            >
              {verifyResult.matches
                ? t("phase14.tools.checksums.matches")
                : t("phase14.tools.checksums.mismatch")}{" "}
              ({verifyResult.algorithm})
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <Input
            label={t("phase14.tools.checksums.manifestVerifyPath")}
            data-testid="checksums-manifest-path"
            value={manifestCheckPath}
            onChange={(event) => setManifestCheckPath(event.target.value)}
          />
          <Input
            label={t("phase14.tools.checksums.manifestWritePath")}
            data-testid="checksums-manifest-write-path"
            value={manifestPath}
            onChange={(event) => setManifestPath(event.target.value)}
          />
          <Button
            size="sm"
            variant="secondary"
            data-testid="checksums-verify-manifest"
            onClick={() => void verifyManifest()}
          >
            {t("phase14.tools.checksums.verifyManifest")}
          </Button>
          {manifestResult ? (
            <p
              data-testid="checksums-manifest-result"
              className="text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              {t("phase14.tools.checksums.manifestSummary", {
                matched: manifestResult.matched,
                failed: manifestResult.failed,
                missing: manifestResult.missing,
              })}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function CompareTab({ defaultLeft, onChanged }: { defaultLeft: string; onChanged: () => void }) {
  const [left, setLeft] = useState(defaultLeft);
  const [right, setRight] = useState("");
  const [compareContent, setCompareContent] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FolderComparison | null>(null);
  const [mode, setMode] = useState("suggested");
  const [replaceExisting, setReplaceExisting] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [syncResult, setSyncResult] = useState<FolderSyncResult | null>(null);
  const [undoing, setUndoing] = useState(false);

  const compare = async () => {
    if (!left.trim() || !right.trim()) {
      setError(t("phase14.tools.compare.requireBoth"));
      return;
    }
    setBusy(true);
    setError(null);
    setConfirming(false);
    setSyncResult(null);
    try {
      const next = await api.compareFolders({
        left: left.trim(),
        right: right.trim(),
        compareContent,
        includeHidden: false,
        maxEntries: 200_000,
      });
      setResult(next);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const applySync = async () => {
    if (!left.trim() || !right.trim()) {
      setError(t("phase14.tools.compare.requireBoth"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await api.applyFolderSync({
        left: left.trim(),
        right: right.trim(),
        compareContent,
        includeHidden: false,
        maxEntries: 200_000,
        mode,
        replaceExisting,
      });
      setSyncResult(next);
      setConfirming(false);
      onChanged();
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const undoLastSync = async () => {
    if (!syncResult?.undoId) return;
    setUndoing(true);
    setError(null);
    try {
      const undone = await api.undoPowerAction(syncResult.undoId);
      useToastStore.getState().push({
        title: undone.message,
        tone: "success",
        durationMs: 2400,
        force: true,
      });
      setSyncResult(null);
      onChanged();
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="power-panel-compare">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Input
          label={t("phase14.tools.compare.left")}
          data-testid="compare-left"
          value={left}
          onChange={(event) => setLeft(event.target.value)}
        />
        <Input
          label={t("phase14.tools.compare.right")}
          data-testid="compare-right"
          value={right}
          onChange={(event) => setRight(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          variant="primary"
          data-testid="compare-run"
          disabled={busy}
          onClick={() => void compare()}
        >
          {busy ? <Spinner size={12} /> : null}
          {t("phase14.tools.compare.compare")}
        </Button>
        <Checkbox
          label={t("phase14.tools.compare.compareContent")}
          checked={compareContent}
          onCheckedChange={(checked) => setCompareContent(checked === true)}
        />
      </div>
      {error ? <Banner tone="danger" title={error} /> : null}
      {result ? (
        <>
          <p
            data-testid="compare-summary"
            className="text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          >
            {t("phase14.tools.compare.summary", {
              same: result.same,
              leftOnly: result.leftOnly,
              rightOnly: result.rightOnly,
              different: result.different,
            })}
          </p>
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("phase14.tools.compare.syncNote")}
          </p>
          <div className="flex flex-wrap items-end gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
            <div className="w-[220px]">
              <Select
                label={t("phase14.tools.compare.syncMode")}
                data-testid="compare-sync-mode"
                value={mode}
                onValueChange={(value) => {
                  setMode(value);
                  setConfirming(false);
                }}
                options={[
                  { value: "suggested", label: t("phase14.tools.compare.modeSuggested") },
                  { value: "leftToRight", label: t("phase14.tools.compare.modeLeftToRight") },
                  { value: "rightToLeft", label: t("phase14.tools.compare.modeRightToLeft") },
                ]}
              />
            </div>
            <div className="pb-1.5">
              <Checkbox
                label={t("phase14.tools.compare.replaceExisting")}
                data-testid="compare-replace-existing"
                checked={replaceExisting}
                onCheckedChange={(checked) => setReplaceExisting(checked === true)}
              />
            </div>
            <Button
              size="sm"
              variant="primary"
              data-testid="compare-apply"
              disabled={busy || result.truncated}
              title={result.truncated ? t("phase14.tools.compare.truncated") : undefined}
              onClick={() => setConfirming(true)}
            >
              {t("phase14.tools.compare.applySync")}
            </Button>
          </div>
          {confirming ? (
            <Banner tone="warning" title={t("phase14.tools.compare.confirmTitle")}>
              <p>
                {t("phase14.tools.compare.confirmBody", { left: left.trim(), right: right.trim() })}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="compare-apply-confirm"
                  disabled={busy}
                  onClick={() => void applySync()}
                >
                  {t("phase14.tools.compare.confirmAction")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="compare-apply-cancel"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                >
                  {t("common.cancel")}
                </Button>
              </div>
            </Banner>
          ) : null}
          {syncResult ? (
            <div
              data-testid="compare-sync-result"
              className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              <span>
                {t("phase14.tools.compare.syncSummary", {
                  copied: syncResult.copied,
                  overwritten: syncResult.overwritten,
                  skipped: syncResult.skipped,
                  dirs: syncResult.directoriesCreated,
                })}
              </span>
              {syncResult.undoId ? (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="compare-sync-undo"
                  disabled={undoing}
                  onClick={() => void undoLastSync()}
                >
                  {t("phase14.tools.compare.undoSync")}
                </Button>
              ) : null}
            </div>
          ) : null}
          <div className="max-h-[260px] overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
            <table className="w-full border-collapse text-left text-[length:var(--text-xs)]">
              <thead className="sticky top-0 bg-[var(--bg-surface)] text-[var(--text-tertiary)]">
                <tr>
                  <th className="px-2 py-1.5">{t("phase14.tools.compare.path")}</th>
                  <th className="px-2 py-1.5">{t("phase14.tools.compare.stateColumn")}</th>
                  <th className="px-2 py-1.5">{t("phase14.tools.compare.suggestion")}</th>
                </tr>
              </thead>
              <tbody>
                {result.entries.map((entry, index) => (
                  <tr
                    key={entry.relativePath}
                    data-testid={`compare-row-${index}`}
                    data-state={entry.state}
                    className="border-t border-[var(--border-subtle)]"
                  >
                    <td className="px-2 py-1.5 text-[var(--text-primary)]">{entry.relativePath}</td>
                    <td className="px-2 py-1.5 text-[var(--text-secondary)]">
                      {compareLabel(COMPARE_STATE_KEYS, entry.state)}
                    </td>
                    <td className="px-2 py-1.5 text-[var(--text-secondary)]">
                      {entry.suggestedAction === "none"
                        ? "—"
                        : compareLabel(COMPARE_ACTION_KEYS, entry.suggestedAction)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}

function TreemapNode({ node, depth }: { node: DiskUsageNode; depth: number }) {
  const hue = (node.name.length * 47 + depth * 83) % 360;
  return (
    <div
      title={`${node.path} — ${formatBytes(node.size)}`}
      data-testid={depth === 0 ? "treemap-root" : "treemap-node"}
      style={{
        background: `hsla(${hue}, 55%, 55%, 0.28)`,
        borderColor: `hsla(${hue}, 55%, 45%, 0.55)`,
      }}
      className="flex min-h-[28px] min-w-[28px] flex-1 flex-col overflow-hidden rounded border p-1 text-[length:10px] text-[var(--text-primary)]"
    >
      <span className="truncate-1 font-medium">{node.name}</span>
      <span className="truncate-1 text-[var(--text-tertiary)]">{formatBytes(node.size)}</span>
    </div>
  );
}

function DiskUsageTab({ defaultRoot }: { defaultRoot: string }) {
  const [root, setRoot] = useState(defaultRoot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DiskUsageReport | null>(null);

  const scan = async () => {
    if (!root.trim()) {
      setError(t("phase14.tools.disk.rootRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setReport(
        await api.scanDiskUsage({
          root: root.trim(),
          maxEntries: 200_000,
          maxDepth: 32,
          includeHidden: false,
        }),
      );
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const topChildren = report?.root.children ?? [];
  const total = report?.totalSize ?? 0;

  return (
    <div className="flex flex-col gap-3" data-testid="power-panel-disk">
      <Input
        label={t("phase14.tools.disk.root")}
        data-testid="disk-root"
        value={root}
        onChange={(event) => setRoot(event.target.value)}
      />
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          data-testid="disk-scan"
          disabled={busy}
          onClick={() => void scan()}
        >
          {busy ? <Spinner size={12} /> : null}
          {t("phase14.tools.disk.scan")}
        </Button>
        {report ? (
          <span
            data-testid="disk-summary"
            className="text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          >
            {t("phase14.tools.disk.summary", {
              size: formatBytes(report.totalSize),
              files: formatNumber(report.totalFiles),
              folders: formatNumber(report.totalFolders),
            })}
          </span>
        ) : null}
      </div>
      {error ? <Banner tone="danger" title={error} /> : null}
      {report ? (
        <div className="flex flex-col gap-2">
          <div
            data-testid="disk-treemap"
            className="flex h-[230px] gap-1 overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-1"
          >
            {topChildren.map((child) => (
              <div
                key={child.path}
                style={{ flexGrow: Math.max(1, child.size), flexBasis: 0 }}
                className="flex min-w-0 flex-col gap-1"
              >
                <TreemapNode node={child} depth={0} />
                {child.children && child.children.length > 0 ? (
                  <div className="flex min-h-0 flex-1 gap-1">
                    {child.children.slice(0, 4).map((grand) => (
                      <TreemapNode key={grand.path} node={grand} depth={1} />
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
          {total > 0 ? (
            <ul className="flex max-h-[120px] flex-col gap-1 overflow-auto text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {topChildren.slice(0, 10).map((child) => (
                <li key={child.path} className="flex items-center justify-between gap-2">
                  <span className="truncate-1">{child.name}</span>
                  <span className="shrink-0 text-[var(--text-tertiary)]">
                    {formatBytes(child.size)} ({Math.round((child.size / total) * 100)}%)
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SplitJoinTab({ defaultFile, onChanged }: { defaultFile: string; onChanged: () => void }) {
  const [filePath, setFilePath] = useState(defaultFile);
  const [chunkMb, setChunkMb] = useState(10);
  const [overwrite, setOverwrite] = useState(false);
  const [splitResult, setSplitResult] = useState<SplitResult | null>(null);
  const [joinParts, setJoinParts] = useState("");
  const [joinOutput, setJoinOutput] = useState("");
  const [expectedSha, setExpectedSha] = useState("");
  const [joinOverwrite, setJoinOverwrite] = useState(false);
  const [joinResult, setJoinResult] = useState<JoinResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const split = async () => {
    if (!filePath.trim()) {
      setError(t("phase14.tools.splitjoin.fileRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.splitFile({
        path: filePath.trim(),
        chunkSize: Math.max(1, Math.round(chunkMb * 1024 * 1024)),
        outputDir: "",
        overwrite,
      });
      setSplitResult(result);
      onChanged();
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const join = async () => {
    const parts = commaOrLines(joinParts);
    if (parts.length === 0 || !joinOutput.trim()) {
      setError(t("phase14.tools.splitjoin.joinRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.joinFiles({
        parts,
        outputPath: joinOutput.trim(),
        overwrite: joinOverwrite,
        expectedSha256: expectedSha.trim() || null,
        deleteParts: false,
      });
      setJoinResult(result);
      onChanged();
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="power-panel-splitjoin">
      {error ? <Banner tone="danger" title={error} /> : null}
      <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.tools.splitjoin.splitHeading")}
        </h3>
        <Input
          label={t("phase14.tools.splitjoin.file")}
          data-testid="split-file-path"
          value={filePath}
          onChange={(event) => setFilePath(event.target.value)}
        />
        <div className="grid grid-cols-2 gap-3">
          <Input
            label={t("phase14.tools.splitjoin.chunkMb")}
            data-testid="split-chunk-mb"
            type="number"
            min={1}
            value={chunkMb}
            onChange={(event) => setChunkMb(Math.max(1, Number(event.target.value) || 1))}
          />
          <div className="flex items-end pb-1">
            <Checkbox
              label={t("phase14.tools.splitjoin.overwrite")}
              checked={overwrite}
              onCheckedChange={(checked) => setOverwrite(checked === true)}
            />
          </div>
        </div>
        <div>
          <Button
            size="sm"
            variant="primary"
            data-testid="split-run"
            disabled={busy}
            onClick={() => void split()}
          >
            {t("phase14.tools.splitjoin.split")}
          </Button>
        </div>
        {splitResult ? (
          <div
            data-testid="split-result"
            className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          >
            <span>
              {t("phase14.tools.splitjoin.splitSummary", {
                parts: splitResult.parts.length,
                size: formatBytes(splitResult.totalSize),
              })}
            </span>
            {splitResult.parts.map((part) => (
              <span key={part.path} className="truncate-1 font-[var(--font-mono)]">
                {part.path} — {formatBytes(part.size)}
              </span>
            ))}
          </div>
        ) : null}
      </section>
      <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
        <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("phase14.tools.splitjoin.joinHeading")}
        </h3>
        <Input
          label={t("phase14.tools.splitjoin.parts")}
          data-testid="join-parts"
          placeholder={t("phase14.tools.splitjoin.partsPlaceholder")}
          value={joinParts}
          onChange={(event) => setJoinParts(event.target.value)}
        />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Input
            label={t("phase14.tools.splitjoin.output")}
            data-testid="join-output"
            value={joinOutput}
            onChange={(event) => setJoinOutput(event.target.value)}
          />
          <Input
            label={t("phase14.tools.splitjoin.expectedSha")}
            data-testid="join-expected-sha"
            value={expectedSha}
            onChange={(event) => setExpectedSha(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Checkbox
            label={t("phase14.tools.splitjoin.overwrite")}
            checked={joinOverwrite}
            onCheckedChange={(checked) => setJoinOverwrite(checked === true)}
          />
          <Button
            size="sm"
            variant="primary"
            data-testid="join-run"
            disabled={busy}
            onClick={() => void join()}
          >
            {t("phase14.tools.splitjoin.join")}
          </Button>
        </div>
        {joinResult ? (
          <p
            data-testid="join-result"
            className="break-all text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          >
            {t("phase14.tools.splitjoin.joinSummary", {
              path: joinResult.path,
              size: formatBytes(joinResult.size),
              parts: joinResult.partsJoined,
            })}{" "}
            <span className="font-[var(--font-mono)]">{joinResult.sha256}</span>
          </p>
        ) : null}
      </section>
    </div>
  );
}

function SecureDeleteTab({ defaultPaths }: { defaultPaths: string[] }) {
  const [pathsText, setPathsText] = useState(defaultPaths.join("\n"));
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    deleted: string[];
    bytesOverwritten: number;
    failures: { path: string; error: string }[];
    disclaimer: string;
  } | null>(null);

  const run = async () => {
    const paths = linesToPaths(pathsText);
    if (paths.length === 0) {
      setError(t("phase14.tools.secure.noPaths"));
      return;
    }
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api.secureDeletePaths(paths);
      setResult(next);
      useToastStore.getState().push({
        title: t("phase14.tools.secure.deleted", { count: next.deleted.length }),
        tone: "success",
        durationMs: 2400,
      });
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="power-panel-secure">
      <Banner tone="warning" title={t("phase14.tools.secure.disclaimerTitle")}>
        {t("phase14.tools.secure.disclaimer")}
      </Banner>
      <Input
        label={t("phase14.tools.secure.paths")}
        data-testid="secure-paths"
        value={pathsText}
        onChange={(event) => setPathsText(event.target.value)}
      />
      <Checkbox
        label={t("phase14.tools.secure.confirm")}
        data-testid="secure-confirm"
        checked={confirmed}
        onCheckedChange={(checked) => setConfirmed(checked === true)}
      />
      <div>
        <Button
          size="sm"
          variant="danger"
          data-testid="secure-run"
          disabled={busy || !confirmed}
          onClick={() => void run()}
        >
          {busy ? <Spinner size={12} /> : null}
          {t("phase14.tools.secure.run")}
        </Button>
      </div>
      {error ? <Banner tone="danger" title={error} /> : null}
      {result ? (
        <div
          data-testid="secure-result"
          className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
        >
          <span>
            {t("phase14.tools.secure.resultSummary", {
              count: result.deleted.length,
              size: formatBytes(result.bytesOverwritten),
            })}
          </span>
          {result.failures.map((failure) => (
            <span key={failure.path} className="text-[var(--danger)]">
              {failure.path}: {failure.error}
            </span>
          ))}
          <span className="text-[var(--text-tertiary)]">{result.disclaimer}</span>
        </div>
      ) : null}
    </div>
  );
}

function BulkMetadataTab({ defaultPaths }: { defaultPaths: string[] }) {
  const tags = useTagsStore((state) => state.tags);
  const loadTags = useTagsStore((state) => state.loadTags);
  const [pathsText, setPathsText] = useState(defaultPaths.join("\n"));
  const [addTagIds, setAddTagIds] = useState<string[]>([]);
  const [removeTagIds, setRemoveTagIds] = useState<string[]>([]);
  const [comments, setComments] = useState("");
  const [applyComments, setApplyComments] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (tags.length === 0) void loadTags();
  }, [tags.length, loadTags]);

  const toggle = (ids: string[], setIds: (next: string[]) => void, id: string) => {
    setIds(ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]);
  };

  const apply = async () => {
    const paths = linesToPaths(pathsText);
    if (paths.length === 0) {
      setError(t("phase14.tools.metadata.noPaths"));
      return;
    }
    if (addTagIds.length === 0 && removeTagIds.length === 0 && !applyComments) {
      setError(t("phase14.tools.metadata.nothing"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let updated = 0;
      if (addTagIds.length > 0 || removeTagIds.length > 0) {
        const result = await api.setTags(paths, addTagIds, removeTagIds);
        updated = Math.max(updated, result.updated);
        if (result.updated > 0) void loadTags();
      }
      if (applyComments) {
        await api.setComments(paths, comments);
        updated += paths.length;
      }
      setNotice(t("phase14.tools.metadata.applied", { count: updated }));
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="power-panel-metadata">
      <Input
        label={t("phase14.tools.metadata.paths")}
        data-testid="bulk-paths"
        value={pathsText}
        onChange={(event) => setPathsText(event.target.value)}
      />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <fieldset className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
          <legend className="px-1 text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
            {t("phase14.tools.metadata.addTags")}
          </legend>
          {tags.length === 0 ? (
            <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("tags.none")}
            </p>
          ) : (
            tags.map((tag) => (
              <Checkbox
                key={tag.id}
                label={`${tag.name} (${tag.count})`}
                data-testid={`bulk-add-tag-${tag.id}`}
                checked={addTagIds.includes(tag.id)}
                onCheckedChange={() => toggle(addTagIds, setAddTagIds, tag.id)}
              />
            ))
          )}
        </fieldset>
        <fieldset className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
          <legend className="px-1 text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
            {t("phase14.tools.metadata.removeTags")}
          </legend>
          {tags.map((tag) => (
            <Checkbox
              key={tag.id}
              label={tag.name}
              data-testid={`bulk-remove-tag-${tag.id}`}
              checked={removeTagIds.includes(tag.id)}
              onCheckedChange={() => toggle(removeTagIds, setRemoveTagIds, tag.id)}
            />
          ))}
        </fieldset>
      </div>
      <div className="flex items-end gap-2">
        <Input
          label={t("phase14.tools.metadata.comments")}
          data-testid="bulk-comments"
          value={comments}
          onChange={(event) => setComments(event.target.value)}
        />
        <div className="pb-1">
          <Checkbox
            label={t("phase14.tools.metadata.applyComments")}
            checked={applyComments}
            onCheckedChange={(checked) => setApplyComments(checked === true)}
          />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          data-testid="bulk-apply"
          disabled={busy}
          onClick={() => void apply()}
        >
          {busy ? <Spinner size={12} /> : null}
          {t("phase14.tools.metadata.apply")}
        </Button>
        {notice ? (
          <span
            data-testid="bulk-result"
            className="text-[length:var(--text-xs)] text-[var(--success)]"
          >
            {notice}
          </span>
        ) : null}
      </div>
      {error ? <Banner tone="danger" title={error} /> : null}
    </div>
  );
}

export function PowerToolsDialog() {
  const open = useUiStore((state) => state.powerToolsOpen);
  const initialTab = useUiStore((state) => state.powerToolsTab);
  const close = useUiStore((state) => state.closePowerTools);
  const settings = useSettingsStore((state) => state.settings);
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const [tab, setTab] = useState(initialTab || "duplicates");
  const [undoRecords, setUndoRecords] = useState<PowerUndoRecord[]>([]);

  const selectionPaths = useMemo(() => {
    if (!activeTab) return [];
    if (activeTab.selection.length > 0) return [...activeTab.selection];
    if (activeTab.activeId) return [activeTab.activeId];
    return [];
  }, [activeTab]);
  const currentFolder = activeTab?.location.provider === "local" ? activeTab.location.path : "";

  const loadUndo = () => {
    void api
      .listPowerUndo()
      .then(setUndoRecords)
      .catch(() => {});
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: loadUndo is a stable best-effort refresh on open
  useEffect(() => {
    if (!open) return;
    setTab(initialTab || "duplicates");
    loadUndo();
  }, [open, initialTab]);

  if (!open) return null;

  const undoLast = async () => {
    const latest = undoRecords[0] ?? (await api.listPowerUndo())[0];
    if (!latest) {
      useToastStore.getState().push({
        title: t("phase14.tools.noUndo"),
        tone: "info",
        durationMs: 2000,
      });
      return;
    }
    try {
      const result = await api.undoPowerAction(latest.id);
      useToastStore.getState().push({
        title: result.message,
        tone: "success",
        durationMs: 2400,
      });
      loadUndo();
      const browser = useBrowserStore.getState();
      const active = browser.tabs.find((item) => item.id === browser.activeTabId);
      if (active && active.location.provider === "local") void browser.refresh(active.id);
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason));
    }
  };

  const tabs: { id: string; label: string }[] = [
    { id: "duplicates", label: t("phase14.tools.tabs.duplicates") },
    { id: "checksums", label: t("phase14.tools.tabs.checksums") },
    { id: "compare", label: t("phase14.tools.tabs.compare") },
    { id: "disk", label: t("phase14.tools.tabs.disk") },
    { id: "splitjoin", label: t("phase14.tools.tabs.splitjoin") },
    { id: "secure", label: t("phase14.tools.tabs.secure") },
    { id: "metadata", label: t("phase14.tools.tabs.metadata") },
  ];

  const firstFile =
    selectionPaths.find((path) => !/[\\/]$/.test(path)) ??
    (activeTab?.location.provider === "local" ? activeTab.location.path : "");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("phase14.tools.title")}
        description={t("phase14.tools.description")}
        size="xl"
        data-testid="power-tools-dialog"
      >
        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-2">
          <div
            role="tablist"
            aria-label={t("phase14.tools.tabsLabel")}
            className="scroll-area flex flex-1 gap-1 overflow-x-auto"
          >
            {tabs.map((item) => (
              <TabButton
                key={item.id}
                id={item.id}
                label={item.label}
                active={tab === item.id}
                onClick={() => setTab(item.id)}
              />
            ))}
          </div>
          <Button
            size="sm"
            variant="secondary"
            data-testid="power-undo-last"
            disabled={undoRecords.length === 0}
            onClick={() => void undoLast()}
          >
            {t("phase14.tools.undoLast")}
          </Button>
        </div>
        <div className="scroll-area min-h-0 flex-1 overflow-auto px-5 py-4">
          {tab === "duplicates" ? <DuplicatesTab defaultRoot={currentFolder} /> : null}
          {tab === "checksums" ? <ChecksumsTab defaultPaths={selectionPaths} /> : null}
          {tab === "compare" ? (
            <CompareTab defaultLeft={currentFolder} onChanged={loadUndo} />
          ) : null}
          {tab === "disk" ? <DiskUsageTab defaultRoot={currentFolder} /> : null}
          {tab === "splitjoin" ? (
            <SplitJoinTab defaultFile={firstFile} onChanged={loadUndo} />
          ) : null}
          {tab === "secure" ? <SecureDeleteTab defaultPaths={selectionPaths} /> : null}
          {tab === "metadata" ? <BulkMetadataTab defaultPaths={selectionPaths} /> : null}
        </div>
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {settings?.general.keyboardPreset === "macos-style"
              ? t("phase14.tools.footerMac")
              : t("phase14.tools.footer")}
          </span>
          <Button size="sm" variant="secondary" onClick={close}>
            {t("common.close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
