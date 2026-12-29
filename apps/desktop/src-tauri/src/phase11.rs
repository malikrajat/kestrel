//! Phase 11 Tauri commands: archive browsing/extraction helpers and the
//! shortcut/alias bridge.

use crate::commands::AppState;
use crate::links_bridge;
use kestrel_archive::{ArchiveListResult, ArchivePath, ArchiveService};
use kestrel_core::{CreateLinkRequest, KestrelError, LinkItem, LocationRef};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveParentInfo {
    pub location: LocationRef,
    /// Entry path/id to select after navigating to the parent location.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub select: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTargetEntry {
    pub name: String,
    pub path: String,
    /// `folder` | `file`
    pub kind: String,
}

#[tauri::command]
pub async fn list_archive_directory(
    state: State<'_, AppState>,
    location: LocationRef,
    password: Option<String>,
) -> Result<ArchiveListResult, KestrelError> {
    let service = Arc::clone(&state.archive);
    tokio::task::spawn_blocking(move || service.list_location(&location, password.as_deref()))
        .await
        .map_err(|error| {
            KestrelError::internal("Archive listing task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub fn archive_parent_location(
    state: State<'_, AppState>,
    location: LocationRef,
) -> Option<ArchiveParentInfo> {
    let (parent, select) = state.archive.parent_location(&location)?;
    Some(ArchiveParentInfo {
        location: parent,
        select,
    })
}

/// Executable/script/shortcut extensions that must not be extracted-and-launched
/// straight from an untrusted archive with a single click.
const BLOCKED_ARCHIVE_OPEN_EXTENSIONS: &[&str] = &[
    "exe",
    "msi",
    "msix",
    "msixbundle",
    "appx",
    "bat",
    "cmd",
    "com",
    "pif",
    "scr",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "hta",
    "cpl",
    "lnk",
    "url",
    "desktop",
    "app",
    "command",
    "appimage",
    "run",
    "sh",
    "bash",
    "zsh",
    "py",
    "pl",
    "rb",
    "jar",
    "reg",
    "scf",
];

fn archive_open_block_reason(entry: &str) -> Option<&'static str> {
    let lower = entry.to_ascii_lowercase();
    let name = lower.rsplit(['/', '\\']).next().unwrap_or(lower.as_str());
    let extension = name.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
    if BLOCKED_ARCHIVE_OPEN_EXTENSIONS.contains(&extension) {
        Some("Executable or script files inside archives must be extracted first and opened explicitly.")
    } else {
        None
    }
}

/// On Windows, mark files extracted from an archive with Mark-of-the-Web
/// (`Zone.Identifier` ZoneId=3) so SmartScreen/Office treat them as downloaded.
#[cfg(windows)]
fn mark_extracted_with_motw(path: &Path) {
    let mut stream = path.as_os_str().to_os_string();
    stream.push(":Zone.Identifier");
    let _ = std::fs::write(PathBuf::from(stream), "[ZoneTransfer]\r\nZoneId=3\r\n");
}

#[cfg(not(windows))]
fn mark_extracted_with_motw(_path: &Path) {}

#[tauri::command]
pub async fn open_archive_entry(
    state: State<'_, AppState>,
    archive_path: String,
    entry: String,
    password: Option<String>,
) -> Result<String, KestrelError> {
    let archive_path = ArchivePath::parse(&archive_path)?;
    let inner = kestrel_archive::normalize_inner_dir(&entry);
    if inner.is_empty() {
        return Err(KestrelError::invalid_input(
            "No archive entry was selected.",
        ));
    }
    if let Some(reason) = archive_open_block_reason(&inner) {
        return Err(KestrelError::invalid_input(reason));
    }
    let service = Arc::clone(&state.archive);
    let extracted = tokio::task::spawn_blocking(move || {
        service.extract_entry_to_temp(&archive_path, &inner, password.as_deref())
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Archive extraction task failed.").with_detail(error.to_string())
    })??;
    mark_extracted_with_motw(&extracted);
    crate::platform_open_default(&extracted)?;
    Ok(extracted.to_string_lossy().to_string())
}

/// Copies a bounded, readable folder tree into a `FolderStructureResult` for
/// the context-menu "Copy Folder Structure" developer action.
#[tauri::command]
pub async fn folder_structure(
    path: String,
) -> Result<crate::folder_tree::FolderStructureResult, KestrelError> {
    tokio::task::spawn_blocking(move || crate::folder_tree::build_folder_structure(&path))
        .await
        .map_err(|error| {
            KestrelError::internal("Folder structure task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub fn archive_temp_root(state: State<'_, AppState>) -> String {
    state.archive.temp_root().to_string_lossy().to_string()
}

#[tauri::command]
pub fn list_link_targets(directory: String) -> Result<Vec<LinkTargetEntry>, KestrelError> {
    let dir = Path::new(directory.trim());
    let meta = std::fs::metadata(dir).map_err(|error| KestrelError::from_io(&error, Some(dir)))?;
    if !meta.is_dir() {
        return Err(
            KestrelError::new(kestrel_core::ErrorCode::NotADirectory, "Not a folder.")
                .with_location(dir.display().to_string()),
        );
    }
    let read_dir =
        std::fs::read_dir(dir).map_err(|error| KestrelError::from_io(&error, Some(dir)))?;
    let mut entries: Vec<LinkTargetEntry> = Vec::new();
    for item in read_dir.flatten() {
        if entries.len() >= 500 {
            break;
        }
        let Ok(metadata) = std::fs::metadata(item.path()) else {
            continue;
        };
        let name = item.file_name().to_string_lossy().to_string();
        let kind = if metadata.is_dir() { "folder" } else { "file" };
        entries.push(LinkTargetEntry {
            name,
            path: item.path().to_string_lossy().to_string(),
            kind: kind.to_string(),
        });
    }
    entries.sort_by(|a, b| {
        (a.kind != "folder")
            .cmp(&(b.kind != "folder"))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[tauri::command]
pub fn resolve_link(path: String) -> Result<LinkItem, KestrelError> {
    links_bridge::resolve_link(Path::new(&path))
}

#[tauri::command]
pub fn create_link(request: CreateLinkRequest) -> Result<LinkItem, KestrelError> {
    links_bridge::create_link(&request)
}

#[tauri::command]
pub fn update_link_target(path: String, target: String) -> Result<LinkItem, KestrelError> {
    links_bridge::update_link_target(Path::new(&path), &target)
}

/// Opens the resolved target of a shortcut (file or http(s) URL only). Folder
/// targets are navigated by the frontend instead. Resolution happens in the
/// backend so loops/broken links are rejected and `.desktop` Exec lines are
/// never interpreted.
#[tauri::command]
pub fn open_link_target(path: String) -> Result<LinkItem, KestrelError> {
    let item = links_bridge::resolve_link(Path::new(&path))?;
    if item.loop_detected {
        return Err(kestrel_core::KestrelError::new(
            kestrel_core::ErrorCode::LinkLoop,
            "The shortcut points to itself.",
        )
        .with_location(path));
    }
    if item.broken {
        return Err(kestrel_core::KestrelError::new(
            kestrel_core::ErrorCode::LinkBroken,
            "The shortcut target no longer exists.",
        )
        .with_location(path));
    }
    match item.target_kind.as_str() {
        "url" => {
            let url = item.target.as_deref().unwrap_or("");
            if !kestrel_core::links::is_allowed_link_url(url) {
                return Err(kestrel_core::KestrelError::invalid_input(
                    "Only HTTP(S) URL shortcuts can be opened.",
                ));
            }
            crate::platform_open_url(url)?;
        }
        "file" => {
            let target = item.target.as_deref().ok_or_else(|| {
                kestrel_core::KestrelError::not_found("The shortcut target is missing.")
            })?;
            crate::platform_open_default(Path::new(target))?;
        }
        "folder" => {
            let target = item.target.as_deref().ok_or_else(|| {
                kestrel_core::KestrelError::not_found("The shortcut target is missing.")
            })?;
            crate::platform_open_default(Path::new(target))?;
        }
        _ => {
            return Err(kestrel_core::KestrelError::new(
                kestrel_core::ErrorCode::LinkBroken,
                "The shortcut target cannot be opened.",
            )
            .with_location(path));
        }
    }
    Ok(item)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressScanResult {
    pub files: u64,
    pub folders: u64,
    pub bytes: u64,
}

/// Returns `(files, folders, bytes)` for a prospective compression selection;
/// errors explain empty-folder/nothing-to-compress selections.
#[tauri::command]
pub async fn scan_compress_paths(paths: Vec<String>) -> Result<CompressScanResult, KestrelError> {
    tokio::task::spawn_blocking(move || {
        let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let (files, folders, bytes) = kestrel_archive::scan_compress_sources(&paths)?;
        Ok(CompressScanResult {
            files,
            folders,
            bytes,
        })
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Compress scan task failed.").with_detail(error.to_string())
    })?
}

/// Cleans stale archive temp folders older than 24 hours (called at startup).
pub fn cleanup_stale_archive_temp(cache_dir: &Path) {
    let root = cache_dir.join("archive-temp");
    let Ok(entries) = std::fs::read_dir(&root) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        let modified = meta.modified().unwrap_or(now);
        let age = now
            .duration_since(modified)
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        if age < 24 * 3600 * 1000 {
            continue;
        }
        if meta.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// Builds the session-scoped archive temp root.
pub fn session_archive_temp_root(cache_dir: &Path) -> PathBuf {
    cache_dir.join("archive-temp").join(format!(
        "session-{}-{}",
        std::process::id(),
        crate::browser_data::now_ms()
    ))
}

/// Helper used by commands/preview to create the shared archive service.
pub fn new_archive_service(cache_dir: &Path) -> Arc<ArchiveService> {
    cleanup_stale_archive_temp(cache_dir);
    Arc::new(ArchiveService::new(session_archive_temp_root(cache_dir)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use kestrel_core::LinkKind;

    #[test]
    fn archive_open_blocks_executables_and_allows_documents() {
        for blocked in [
            "setup.exe",
            "folder/INSTALL.BAT",
            "installer.msi",
            "script.ps1",
            "payload.js",
            "Shortcut.lnk",
            "app.desktop",
            "run.sh",
            "bundle.appimage",
            "folder/archive.SCR",
        ] {
            assert!(
                archive_open_block_reason(blocked).is_some(),
                "{blocked} should be blocked"
            );
        }
        for allowed in [
            "report.pdf",
            "photo.png",
            "notes.txt",
            "data.json",
            "folder/readme.md",
        ] {
            assert!(
                archive_open_block_reason(allowed).is_none(),
                "{allowed} should be allowed"
            );
        }
    }

    fn create_req(
        directory: &Path,
        target: &str,
        mode: Option<&str>,
        name: Option<&str>,
    ) -> CreateLinkRequest {
        CreateLinkRequest {
            directory: directory.to_string_lossy().to_string(),
            target: target.to_string(),
            mode: mode.map(str::to_string),
            name: name.map(str::to_string),
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_lnk_create_resolve_broken_update_and_loop() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("note.txt");
        std::fs::write(&target, b"hello").unwrap();
        let link = links_bridge::create_link(&create_req(
            dir.path(),
            &target.to_string_lossy(),
            None,
            None,
        ))
        .expect("create lnk");
        assert_eq!(link.kind, LinkKind::Lnk);
        assert!(link.path.ends_with("note.txt - Shortcut.lnk"));
        let resolved_target = Path::new(link.target.as_deref().unwrap())
            .canonicalize()
            .unwrap();
        assert_eq!(resolved_target, target.canonicalize().unwrap());
        assert_eq!(link.target_kind, "file");
        assert!(!link.broken);

        // Broken target is detected accessibly.
        std::fs::remove_file(&target).unwrap();
        let broken = links_bridge::resolve_link(Path::new(&link.path)).unwrap();
        assert!(broken.broken);
        assert_eq!(broken.target_kind, "missing");

        // Change Target repairs the link to a folder target.
        let folder = dir.path().join("docs");
        std::fs::create_dir_all(&folder).unwrap();
        let repaired =
            links_bridge::update_link_target(Path::new(&link.path), &folder.to_string_lossy())
                .expect("update target");
        assert!(!repaired.broken);
        assert_eq!(repaired.target_kind, "folder");

        // Looping aliases (via desktop-link chains, which Windows also reads as
        // Type=Link data) are detected instead of recursing forever.
        let first_desktop = dir.path().join("Loop A.desktop");
        let second_desktop = dir.path().join("Loop B.desktop");
        std::fs::write(
            &first_desktop,
            kestrel_core::links::format_desktop_link(
                "A",
                &kestrel_core::links::path_to_file_url(&second_desktop),
                None,
            ),
        )
        .unwrap();
        std::fs::write(
            &second_desktop,
            kestrel_core::links::format_desktop_link(
                "B",
                &kestrel_core::links::path_to_file_url(&first_desktop),
                None,
            ),
        )
        .unwrap();
        let looped = links_bridge::resolve_link(&first_desktop).unwrap();
        assert!(looped.loop_detected);
        assert!(looped.broken);

        // .desktop Type=Link data is safely readable; application Exec is never
        // treated as a link.
        let desktop_link = dir.path().join("Docs.desktop");
        std::fs::write(
            &desktop_link,
            "[Desktop Entry]\nType=Link\nName=Docs\nURL=file:///tmp\n",
        )
        .unwrap();
        let parsed = links_bridge::inspect_link(&desktop_link).expect("desktop link inspected");
        assert_eq!(parsed.kind, LinkKind::DesktopLink);
        let app = dir.path().join("Evil.desktop");
        std::fs::write(
            &app,
            "[Desktop Entry]\nType=Application\nName=Evil\nExec=calc.exe\n",
        )
        .unwrap();
        assert!(links_bridge::inspect_link(&app).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_desktop_links_symlinks_broken_update_and_loops() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("note.txt");
        std::fs::write(&target, b"hello").unwrap();

        let link = links_bridge::create_link(&create_req(
            dir.path(),
            &target.to_string_lossy(),
            None,
            None,
        ))
        .expect("create desktop link");
        assert_eq!(link.kind, LinkKind::DesktopLink);
        assert!(link.path.ends_with("note.txt.desktop"));
        let text = std::fs::read_to_string(&link.path).unwrap();
        assert!(text.contains("Type=Link"));
        assert!(!text.contains("Exec="));
        assert_eq!(link.target_kind, "file");

        let sym = links_bridge::create_link(&create_req(
            dir.path(),
            &target.to_string_lossy(),
            Some("symlink"),
            Some("Note Link"),
        ))
        .expect("create symlink");
        assert_eq!(sym.kind, LinkKind::Symlink);
        assert!(!sym.broken);

        std::fs::remove_file(&target).unwrap();
        let broken = links_bridge::resolve_link(Path::new(&sym.path)).unwrap();
        assert!(broken.broken);

        let folder = dir.path().join("docs");
        std::fs::create_dir_all(&folder).unwrap();
        let repaired =
            links_bridge::update_link_target(Path::new(&link.path), &folder.to_string_lossy())
                .unwrap();
        assert!(!repaired.broken);
        assert_eq!(repaired.target_kind, "folder");

        // Symlink loop detection.
        let a = dir.path().join("a");
        let b = dir.path().join("b");
        std::os::unix::fs::symlink(&b, &a).unwrap();
        std::os::unix::fs::symlink(&a, &b).unwrap();
        let looped = links_bridge::resolve_link(&a).unwrap();
        assert!(looped.loop_detected);
        assert!(looped.broken);

        // Application .desktop Exec lines are never treated as alias targets.
        let app = dir.path().join("app.desktop");
        std::fs::write(
            &app,
            "[Desktop Entry]\nType=Application\nName=App\nExec=sh -c 'echo hi'\n",
        )
        .unwrap();
        assert!(links_bridge::inspect_link(&app).is_none());
    }
}
