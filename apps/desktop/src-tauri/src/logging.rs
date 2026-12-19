//! Logging, panic hook and diagnostics export (plan item 1.09).

use kestrel_core::{AppPaths, KestrelError, Settings};
use serde::{Deserialize, Serialize};
use std::backtrace::Backtrace;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::EnvFilter;

/// Keeps the non-blocking log writer alive for the lifetime of the app.
pub struct LoggingGuard {
    _guard: WorkerGuard,
}

/// Initializes rotating daily file logging in `log_dir`.
///
/// Returns `None` if a global subscriber was already installed (e.g. in tests);
/// the app ignores this and continues.
pub fn init_logging(log_dir: &Path, level: &str, redact_paths: bool) -> Option<LoggingGuard> {
    let _ = fs::create_dir_all(log_dir);
    let _ = kestrel_core::restrict_dir_permissions(log_dir);
    let appender = tracing_appender::rolling::daily(log_dir, "kestrel.log");
    let (non_blocking, guard) = tracing_appender::non_blocking(appender);
    let filter = EnvFilter::try_new(level).unwrap_or_else(|_| EnvFilter::new("info"));
    let result = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(non_blocking)
        .with_ansi(false)
        .with_target(true)
        .with_file(redact_paths)
        .try_init();
    match result {
        Ok(()) => Some(LoggingGuard { _guard: guard }),
        Err(_) => None,
    }
}

/// Installs a panic hook that appends diagnostics to `<log_dir>/panic.log`
/// before delegating to the previously installed hook.
pub fn install_panic_hook(log_dir: std::path::PathBuf) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".into());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "<non-string panic payload>".to_string()
        };
        let backtrace = Backtrace::force_capture();
        let entry = format!(
            "=== PANIC {now_ms} ===\nlocation: {location}\nmessage: {payload}\nbacktrace:\n{backtrace}\n\n"
        );
        let _ = fs::create_dir_all(&log_dir);
        let _ = kestrel_core::restrict_dir_permissions(&log_dir);
        let panic_log = log_dir.join("panic.log");
        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&panic_log)
        {
            let _ = kestrel_core::restrict_file_permissions(&panic_log);
            let _ = file.write_all(entry.as_bytes());
        }
        previous(info);
    }));
}

/// Result of a diagnostics export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsResult {
    pub path: String,
    pub files: u32,
    pub bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VersionInfo<'a> {
    app_name: &'a str,
    app_version: &'a str,
    bundle_id: &'a str,
    schema_version: u32,
    os: &'a str,
    arch: &'a str,
    portable: bool,
    log_level: &'a str,
    developer: &'a str,
    portfolio_url: &'a str,
    website_url: &'a str,
    license: &'a str,
    github_repository: &'a str,
    generated_at_ms: u128,
}

/// A frontend/UI error report sent from the webview for local logging.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendErrorReport {
    pub source: String,
    pub message: String,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub stack: Option<String>,
    #[serde(default)]
    pub component_stack: Option<String>,
    #[serde(default)]
    pub context: Option<String>,
}

const MAX_ERROR_FIELD_CHARS: usize = 8_000;

fn clipped(value: &str) -> String {
    let mut out: String = value.chars().take(MAX_ERROR_FIELD_CHARS).collect();
    if value.chars().count() > MAX_ERROR_FIELD_CHARS {
        out.push_str("\n…[truncated]");
    }
    out
}

/// Formats one UI error entry (pure so tests can assert redaction/limits).
pub fn format_frontend_error_entry(report: &FrontendErrorReport, now_ms: u128) -> String {
    let mut out = String::new();
    out.push_str(&format!("=== UI ERROR {now_ms} ===\n"));
    out.push_str(&format!(
        "app: Kestrel {}\ndeveloper: {} ({})\n",
        kestrel_core::APP_VERSION,
        kestrel_core::DEVELOPER_NAME,
        kestrel_core::PORTFOLIO_URL
    ));
    out.push_str(&format!("source: {}\n", clipped(&report.source)));
    out.push_str(&format!("message: {}\n", clipped(&report.message)));
    if let Some(context) = report.context.as_deref().filter(|v| !v.trim().is_empty()) {
        out.push_str(&format!("context: {}\n", clipped(context)));
    }
    if let Some(detail) = report.detail.as_deref().filter(|v| !v.trim().is_empty()) {
        out.push_str(&format!("detail: {}\n", clipped(detail)));
    }
    if let Some(stack) = report.stack.as_deref().filter(|v| !v.trim().is_empty()) {
        out.push_str(&format!("stack:\n{}\n", clipped(stack)));
    }
    if let Some(stack) = report
        .component_stack
        .as_deref()
        .filter(|v| !v.trim().is_empty())
    {
        out.push_str(&format!("componentStack:\n{}\n", clipped(stack)));
    }
    out.push('\n');
    out
}

/// Appends a UI error to `<log_dir>/ui-errors.log` (included in diagnostics).
pub fn append_frontend_error(
    log_dir: &Path,
    report: &FrontendErrorReport,
) -> Result<PathBuf, KestrelError> {
    fs::create_dir_all(log_dir).map_err(|error| KestrelError::from_io(&error, Some(log_dir)))?;
    let _ = kestrel_core::restrict_dir_permissions(log_dir);
    let path = log_dir.join("ui-errors.log");
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let entry = format_frontend_error_entry(report, now_ms);
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| KestrelError::from_io(&error, Some(&path)))?;
    let _ = kestrel_core::restrict_file_permissions(&path);
    file.write_all(entry.as_bytes())
        .map_err(|error| KestrelError::from_io(&error, Some(&path)))?;
    Ok(path)
}

/// Builds a zip archive containing rotating logs, version metadata and
/// settings (redacted when `advanced.redactPaths` is enabled). File contents
/// are never included (plan item 1.09).
pub fn export_diagnostics(
    paths: &AppPaths,
    settings: &Settings,
) -> Result<DiagnosticsResult, KestrelError> {
    paths
        .ensure_dirs()
        .map_err(|e| KestrelError::from_io(&e, Some(&paths.data_dir)))?;
    let export_dir = paths.diagnostics_dir();
    fs::create_dir_all(&export_dir).map_err(|e| KestrelError::from_io(&e, Some(&export_dir)))?;
    let _ = kestrel_core::restrict_dir_permissions(&export_dir);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let zip_path = export_dir.join(format!("kestrel-diagnostics-{stamp}.zip"));
    let file = File::create(&zip_path).map_err(|e| KestrelError::from_io(&e, Some(&zip_path)))?;
    let _ = kestrel_core::restrict_file_permissions(&zip_path);
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let mut files = 0u32;

    let version_info = VersionInfo {
        app_name: "Kestrel",
        app_version: env!("CARGO_PKG_VERSION"),
        bundle_id: kestrel_core::BUNDLE_ID,
        schema_version: settings.schema_version,
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        portable: paths.portable,
        log_level: &settings.advanced.log_level,
        developer: kestrel_core::DEVELOPER_NAME,
        portfolio_url: kestrel_core::PORTFOLIO_URL,
        website_url: kestrel_core::WEBSITE_URL,
        license: kestrel_core::LICENSE_NAME,
        github_repository: &settings.updates.repository,
        generated_at_ms: stamp,
    };
    let version_json = serde_json::to_string_pretty(&version_info).map_err(|e| {
        KestrelError::internal("Failed to serialize version info.").with_detail(e.to_string())
    })?;
    zip.start_file("versions.json", options)
        .map_err(|e| zip_error(&e, &zip_path))?;
    zip.write_all(version_json.as_bytes())
        .map_err(|e| KestrelError::from_io(&e, Some(&zip_path)))?;
    files += 1;

    let exported_settings = if settings.advanced.redact_paths {
        settings.redacted_for_export()
    } else {
        settings.clone()
    };
    let settings_json = exported_settings
        .to_json_pretty()
        .map_err(|e| KestrelError::internal("Failed to serialize settings.").with_detail(e))?;
    zip.start_file("settings.json", options)
        .map_err(|e| zip_error(&e, &zip_path))?;
    zip.write_all(settings_json.as_bytes())
        .map_err(|e| KestrelError::from_io(&e, Some(&zip_path)))?;
    files += 1;

    if let Ok(entries) = fs::read_dir(&paths.log_dir) {
        let mut log_files: Vec<_> = entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.is_file())
            .collect();
        log_files.sort();
        for log_path in log_files {
            let Some(name) = log_path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !(name.contains(".log") || name == "panic.log") {
                continue;
            }
            let mut data = Vec::new();
            // Cap each log at 4 MB so diagnostics stay lightweight.
            File::open(&log_path)
                .and_then(|f| f.take(4 * 1024 * 1024).read_to_end(&mut data))
                .map_err(|e| KestrelError::from_io(&e, Some(&log_path)))?;
            zip.start_file(format!("logs/{name}"), options)
                .map_err(|e| zip_error(&e, &zip_path))?;
            zip.write_all(&data)
                .map_err(|e| KestrelError::from_io(&e, Some(&zip_path)))?;
            files += 1;
        }
    }

    zip.finish().map_err(|e| zip_error(&e, &zip_path))?;
    let bytes = fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);
    tracing::info!(path = %zip_path.display(), files, bytes, "diagnostics exported");
    Ok(DiagnosticsResult {
        path: zip_path.display().to_string(),
        files,
        bytes,
    })
}

fn zip_error(error: &zip::result::ZipError, path: &Path) -> KestrelError {
    KestrelError::internal("Failed to write diagnostics archive.")
        .with_detail(error.to_string())
        .with_location(path.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use kestrel_core::Settings;

    fn test_paths(root: &Path) -> AppPaths {
        AppPaths {
            config_dir: root.join("config"),
            data_dir: root.join("data"),
            cache_dir: root.join("cache"),
            log_dir: root.join("logs"),
            portable: false,
        }
    }

    #[test]
    fn diagnostics_zip_contains_versions_settings_and_logs() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        paths.ensure_dirs().unwrap();
        fs::write(paths.log_dir.join("kestrel.log.2026-12-15"), "hello log\n").unwrap();
        fs::write(paths.log_dir.join("panic.log"), "panic entry\n").unwrap();
        fs::write(paths.log_dir.join("ignored.txt"), "not a log").unwrap();

        let mut settings = Settings::default();
        settings.advanced.redact_paths = true;
        settings.preview.libreoffice_path = r"C:\Program Files\LibreOffice\soffice.exe".into();

        let result = export_diagnostics(&paths, &settings).unwrap();
        assert_eq!(result.files, 4, "versions + settings + 2 logs");
        assert!(result.bytes > 0);
        let file = File::open(&result.path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        let names: Vec<String> = (0..archive.len())
            .map(|i| archive.by_index(i).unwrap().name().unwrap().to_string())
            .collect();
        assert!(names.contains(&"versions.json".to_string()));
        assert!(names.contains(&"settings.json".to_string()));
        assert!(names.contains(&"logs/kestrel.log.2026-12-15".to_string()));
        assert!(names.contains(&"logs/panic.log".to_string()));
        assert!(!names.iter().any(|n| n.contains("ignored")));

        let mut settings_text = String::new();
        archive
            .by_name("settings.json")
            .unwrap()
            .read_to_string(&mut settings_text)
            .unwrap();
        assert!(settings_text.contains("<redacted>"));
        assert!(!settings_text.contains("LibreOffice"));

        let mut versions_text = String::new();
        archive
            .by_name("versions.json")
            .unwrap()
            .read_to_string(&mut versions_text)
            .unwrap();
        let versions: serde_json::Value = serde_json::from_str(&versions_text).unwrap();
        assert_eq!(versions["appName"], "Kestrel");
        assert_eq!(versions["bundleId"], "app.kestrel.desktop");
        assert_eq!(versions["os"], std::env::consts::OS);
        assert_eq!(versions["developer"], "Rajat Malik");
        assert_eq!(versions["portfolioUrl"], "https://rajatmalik.dev");
        assert_eq!(versions["websiteUrl"], "https://kestrel.rajatmalik.dev");
        assert_eq!(versions["license"], "MIT");
    }

    #[test]
    fn frontend_error_log_appends_and_truncates() {
        let dir = tempfile::tempdir().unwrap();
        let report = FrontendErrorReport {
            source: "error-boundary".into(),
            message: "boom".into(),
            detail: Some("d".repeat(9_000)),
            stack: Some("stack line".into()),
            component_stack: Some("at App".into()),
            context: Some("clicked=open".into()),
        };
        let entry = format_frontend_error_entry(&report, 7);
        assert!(entry.starts_with("=== UI ERROR 7 ==="));
        assert!(entry.contains("app: Kestrel "));
        assert!(entry.contains("developer: Rajat Malik (https://rajatmalik.dev)"));
        assert!(entry.contains("source: error-boundary"));
        assert!(entry.contains("context: clicked=open"));
        assert!(entry.contains("[truncated]"));
        assert!(entry.len() < 40_000);

        let path = append_frontend_error(dir.path(), &report).unwrap();
        assert_eq!(path.file_name().unwrap(), "ui-errors.log");
        append_frontend_error(dir.path(), &report).unwrap();
        let content = fs::read_to_string(&path).unwrap();
        assert_eq!(content.matches("=== UI ERROR").count(), 2);
        assert!(content.contains("message: boom"));
    }

    #[test]
    fn diagnostics_export_without_logs_still_works() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let result = export_diagnostics(&paths, &Settings::default()).unwrap();
        assert_eq!(result.files, 2);
        assert!(Path::new(&result.path).exists());
    }
}
