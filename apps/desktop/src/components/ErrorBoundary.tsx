import { Component, type ErrorInfo, type ReactNode } from "react";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  FolderIcon,
  GitHubIcon,
} from "@/components/icons";
import { Button } from "@/components/ui";
import { t } from "@/i18n";
import { reportClientError } from "@/lib/errorReporting";
import { api } from "@/lib/ipc/client";
import { useSettingsStore } from "@/stores/settings";

interface ErrorBoundaryState {
  error: Error | null;
  componentStack: string;
  copied: boolean;
  diagnosticsPath: string | null;
  actionError: string | null;
}

/** Top-level UI error boundary: shows a recoverable fallback instead of a blank webview. */
export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    error: null,
    componentStack: "",
    copied: false,
    diagnosticsPath: null,
    actionError: null,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? "" });
    // Capture to the rotating backend logs + ui-errors.log with version and
    // developer contact metadata (never includes file contents).
    reportClientError("error-boundary", error, error.message, info.componentStack ?? undefined);
  }

  private copyDetails = async () => {
    const { error, componentStack } = this.state;
    const text = `Kestrel UI error\n${error?.name ?? "Error"}: ${error?.message ?? "unknown"}\n${error?.stack ?? ""}\n${componentStack}`;
    try {
      await navigator.clipboard?.writeText(text);
      this.setState({ copied: true });
    } catch {
      // Clipboard may be unavailable; details remain visible on screen.
    }
  };

  private exportDiagnostics = async () => {
    try {
      const result = await api.exportDiagnostics();
      this.setState({ diagnosticsPath: result.path, actionError: null });
    } catch (error) {
      this.setState({
        actionError: error instanceof Error ? error.message : String(error),
      });
    }
  };

  private openLogs = async () => {
    try {
      await api.openLogsFolder();
    } catch (error) {
      this.setState({
        actionError: error instanceof Error ? error.message : String(error),
      });
    }
  };

  private reportBug = async () => {
    const info = useSettingsStore.getState().appInfo;
    const url = info?.issuesUrl ?? info?.portfolioUrl ?? "https://rajatmalik.dev";
    try {
      await api.openExternalUrl(url);
    } catch (error) {
      this.setState({
        actionError: error instanceof Error ? error.message : String(error),
      });
    }
  };

  render() {
    const { error, componentStack, copied, diagnosticsPath, actionError } = this.state;
    if (!error) return this.props.children;
    const appInfo = useSettingsStore.getState().appInfo;
    const developer = appInfo?.developer ?? "Rajat Malik";
    const portfolio = appInfo?.portfolioUrl ?? "https://rajatmalik.dev";
    return (
      <div
        role="alert"
        data-testid="error-boundary"
        className="flex h-full w-full flex-col items-center justify-center gap-4 bg-[var(--bg-app)] p-8 text-[var(--text-primary)]"
      >
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--danger-soft)] text-[var(--danger)]">
          <AlertTriangleIcon size={22} />
        </span>
        <div className="text-center">
          <h1 className="text-[length:var(--text-xl)] font-semibold">{t("errorScreen.title")}</h1>
          <p className="mt-1 max-w-[540px] text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            {t("errorScreen.body")}
          </p>
          <p className="mt-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("errorScreen.captured")}
          </p>
        </div>
        <pre className="text-selectable max-h-56 w-[min(680px,100%)] overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {error.name}: {error.message}
          {error.stack ? `\n\n${error.stack}` : ""}
          {componentStack ? `\n\nComponent stack:${componentStack}` : ""}
        </pre>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button variant="primary" onClick={() => window.location.reload()}>
            {t("errorScreen.reload")}
          </Button>
          <Button variant="secondary" onClick={this.copyDetails}>
            {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
            {copied ? t("errorScreen.copied") : t("errorScreen.copyDetails")}
          </Button>
          <Button variant="secondary" onClick={() => void this.exportDiagnostics()}>
            <DatabaseIcon size={14} />
            {t("errorScreen.exportDiagnostics")}
          </Button>
          <Button variant="secondary" onClick={() => void this.openLogs()}>
            <FolderIcon size={14} />
            {t("errorScreen.openLogs")}
          </Button>
          <Button variant="ghost" onClick={() => void this.reportBug()}>
            <GitHubIcon size={13} />
            {t("errorScreen.reportBug")}
            <ExternalLinkIcon size={12} />
          </Button>
        </div>
        {diagnosticsPath ? (
          <p className="text-selectable max-w-[640px] break-all text-center text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {t("errorScreen.diagnosticsExported", { path: diagnosticsPath })}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="text-center text-[length:var(--text-xs)] text-[var(--danger)]">
            {actionError}
          </p>
        ) : null}
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("errorScreen.developerLine", { developer, portfolio })}
        </p>
      </div>
    );
  }
}
