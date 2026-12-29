//! Kestrel desktop shell (Tauri 2).
//!
//! The Tauri layer is intentionally thin: it wires commands, capabilities,
//! logging, persistent settings and spike commands to the core crates. Domain
//! logic lives in `kestrel-core`, `kestrel-fs-local` and the platform crates.

mod browser_data;
mod commands;
mod content_store;
mod developer;
mod folder_tree;
mod links_bridge;
mod logging;
mod maintenance;
mod media_cache;
mod migration;
mod nearby_service;
mod operation_elevation;
mod operation_journal;
mod phase10_store;
mod phase11;
mod phase12;
mod phase14;
mod phase15;
mod platform_bridge;
mod search_service;
#[cfg(test)]
mod security_tests;
mod settings_store;
mod update_signing;
mod updates;
mod vcs;
mod view_memory;

use commands::AppState;
use kestrel_core::AppPaths;
use settings_store::SettingsStore;
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_window_state::StateFlags;

/// How long a hidden startup window waits for the frontend readiness signal
/// before it is revealed anyway so the app can never stay invisible.
const WINDOW_REVEAL_FALLBACK: std::time::Duration = std::time::Duration::from_secs(8);

/// Position, size, maximized/fullscreen and decoration state are restored while
/// the window is still hidden. The VISIBLE flag is deliberately excluded: the
/// window-state plugin would otherwise call `show()` and `set_focus()` before
/// the webview has painted, causing the initial white flash and monitor jump.
fn window_state_flags() -> StateFlags {
    StateFlags::all() & !StateFlags::VISIBLE
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paths = match AppPaths::try_resolve() {
        Ok(paths) => paths,
        Err(err) => {
            eprintln!("Kestrel: cannot resolve per-user application directories: {err}");
            std::process::exit(1);
        }
    };
    if let Err(err) = paths.ensure_dirs() {
        eprintln!("Kestrel: could not create application directories: {err}");
    }
    // Import bookmarks, tags, favorites, recents and view memory from a
    // previous "Explorer 2" installation before any store opens the files.
    let migration = migration::migrate_legacy_data(&paths);
    let (store, recovery) = SettingsStore::load(paths.clone());
    let settings = store.get();
    let _logging_guard = logging::init_logging(
        &paths.log_dir,
        &settings.advanced.log_level,
        settings.advanced.redact_paths,
    );
    logging::install_panic_hook(paths.log_dir.clone());

    tracing::info!(
        version = kestrel_core::APP_VERSION,
        os = std::env::consts::OS,
        arch = std::env::consts::ARCH,
        portable = paths.portable,
        config_dir = %paths.config_dir.display(),
        "Kestrel starting"
    );
    if migration.migrated || !migration.sources.is_empty() {
        if migration.warnings.is_empty() {
            tracing::info!(summary = %migration.summary(), "legacy data migration finished");
        } else {
            tracing::warn!(summary = %migration.summary(), "legacy data migration finished with warnings");
        }
    }
    if let Some(note) = &recovery {
        tracing::warn!(
            recovered_from_backup = note.recovered_from_backup,
            used_defaults = note.used_defaults,
            reason = %note.reason,
            "settings were recovered after a load problem"
        );
    }

    let cli_args: Vec<String> = std::env::args().skip(1).collect();
    let startup_cli = commands::parse_cli_args(&cli_args);
    let startup_cli = (startup_cli.path.is_some()
        || startup_cli.action.as_deref() == Some("settings"))
    .then_some(startup_cli);
    // Isolated test/profiling runs (KESTREL_HOME) can opt out so a second
    // instance can run beside the user's main window.
    let single_instance = settings.general.single_instance
        && std::env::var_os("KESTREL_DISABLE_SINGLE_INSTANCE").is_none();
    if let Err(error) = platform_bridge::set_app_user_model_id(kestrel_core::BUNDLE_ID) {
        tracing::warn!(%error, "could not set the Windows AppUserModelID");
    }
    let state = match AppState::new(store, paths, recovery) {
        Ok(state) => state,
        Err(error) => {
            eprintln!("Kestrel: cannot initialize application services: {error}");
            std::process::exit(1);
        }
    };
    *state.pending_cli.lock() = startup_cli;

    let mut builder = tauri::Builder::default();
    if single_instance {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let args: Vec<String> = argv.into_iter().skip(1).collect();
            let request = commands::parse_cli_args(&args);
            if request.path.is_some() || request.action.is_some() {
                let _ = app.emit_to("main", "cli-open", &request);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));
    }

    // Startup windows are created hidden and revealed by the frontend once the
    // shell has painted. Do not let the window-state plugin save/restore the
    // VISIBLE flag (restoring it calls show() before the webview is ready).
    let result = builder
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(window_state_flags())
                .build(),
        )
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::get_app_info,
            commands::get_settings,
            commands::update_settings,
            commands::reset_settings,
            commands::export_diagnostics_command,
            commands::spike_extract_icon,
            commands::spike_list_context_menu,
            commands::spike_invoke_context_menu,
            commands::spike_stream_directory,
            commands::spike_cancel_stream,
            commands::spike_start_drag_out,
            commands::start_drag_out,
            commands::get_clipboard_files,
            commands::set_clipboard_files,
            commands::get_volume_key,
            commands::get_browser_bootstrap,
            commands::get_browser_roots,
            commands::resolve_path_input,
            commands::local_parent_location,
            commands::list_directory_stream,
            commands::cancel_stream,
            commands::list_child_folders,
            commands::open_item,
            commands::get_favorites,
            commands::set_favorites,
            commands::get_recents,
            commands::record_recent,
            commands::remove_recent,
            commands::clear_recents,
            commands::set_watched_paths,
            commands::create_kestrel_window,
            commands::save_window_session,
            commands::close_window_session,
            commands::merge_all_windows,
            commands::take_cli_request,
            commands::get_native_icons,
            commands::get_thumbnails,
            commands::get_preview,
            commands::cancel_preview,
            commands::get_preview_cache_info,
            commands::clear_preview_cache,
            commands::rotate_image,
            commands::undo_rotate_image,
            commands::get_view_memory,
            commands::save_view_memory,
            commands::remove_view_memory,
            commands::reset_all_view_memory,
            commands::rename_view_memory,
            commands::prune_view_memory,
            commands::calculate_folder_sizes,
            commands::start_operation,
            commands::list_operations,
            commands::pause_operation,
            commands::resume_operation,
            commands::cancel_operation,
            commands::resolve_operation_conflict,
            commands::resolve_operation_error,
            commands::get_operation_history,
            commands::undo_operation,
            commands::redo_operation,
            commands::retry_failed_operation,
            commands::retry_operation_elevated,
            commands::remove_operation,
            commands::list_trash,
            commands::run_trash_auto_purge,
            commands::send_operation_notification,
            commands::get_operation_recovery,
            commands::acknowledge_operation_recovery,
            commands::extract_metadata,
            commands::get_file_info,
            commands::update_file_attributes,
            commands::set_comments,
            commands::list_tags,
            commands::create_tag,
            commands::update_tag,
            commands::delete_tag,
            commands::set_tags,
            commands::undo_tag_change,
            commands::get_tags_for_paths,
            commands::list_tagged_items,
            commands::export_tags,
            commands::import_tags,
            commands::set_folder_customization,
            commands::open_with_apps,
            commands::open_with_app,
            commands::open_with_chooser,
            commands::open_with_program,
            commands::list_new_templates,
            commands::open_native_properties,
            commands::apply_desktop_ini_icon,
            commands::remove_desktop_ini_icon,
            commands::search_items,
            commands::cancel_search,
            commands::get_index_status,
            commands::add_index_location,
            commands::remove_index_location,
            commands::set_index_location_enabled,
            commands::set_index_paused,
            commands::rebuild_index,
            commands::clear_index,
            commands::list_smart_folders,
            commands::save_smart_folder,
            commands::delete_smart_folder,
            commands::duplicate_smart_folder,
            commands::reorder_smart_folders,
            commands::export_smart_folders,
            commands::import_smart_folders,
            commands::list_recent_searches,
            commands::record_recent_search,
            commands::remove_recent_search,
            commands::clear_recent_searches,
            commands::get_gallery_sources,
            commands::add_gallery_source,
            commands::remove_gallery_source,
            commands::get_gallery_items,
            commands::open_external_url,
            commands::open_logs_folder,
            commands::log_frontend_error,
            commands::check_for_update,
            commands::download_update,
            commands::install_update,
            commands::open_store_updates,
            commands::get_platform_capabilities,
            commands::get_system_appearance,
            commands::get_icon_overlays,
            commands::get_shell_context_menu,
            commands::invoke_shell_context_menu,
            commands::invalidate_shell_menu_cache,
            commands::list_terminals,
            commands::open_in_terminal,
            phase11::folder_structure,
            developer::list_editors,
            developer::open_in_editor,
            commands::share_items,
            commands::open_windows_shell_verb,
            commands::open_default_apps_settings,
            commands::open_shortcut_location,
            commands::get_shell_extension_status,
            commands::install_shell_extension,
            commands::uninstall_shell_extension,
            commands::get_default_file_manager_status,
            commands::set_default_file_manager,
            commands::get_wsl_distros,
            commands::get_wsl_path,
            commands::resolve_wsl_path,
            commands::open_wsl_terminal,
            commands::sync_window_theme,
            commands::show_window_ready,
            commands::flash_taskbar,
            commands::list_recent_documents,
            commands::get_desktop_entry_status,
            commands::install_desktop_entry,
            commands::uninstall_desktop_entry,
            commands::list_mounts,
            commands::mount_volume,
            commands::unmount_volume,
            commands::eject_volume,
            // Phase 10: drives, network, cloud and devices
            commands::get_computer_overview,
            commands::list_drives,
            commands::get_drive_info,
            commands::mount_drive,
            commands::unmount_drive,
            commands::eject_drive,
            commands::get_drive_tools,
            commands::run_drive_tool,
            commands::mount_disk_image,
            commands::discover_network,
            commands::connect_network,
            commands::disconnect_network,
            commands::get_recent_servers,
            commands::remove_recent_server,
            commands::clear_recent_servers,
            commands::get_cloud_roots,
            commands::hide_cloud_root,
            commands::add_custom_cloud_root,
            commands::remove_custom_cloud_root,
            commands::get_cloud_file_status,
            commands::get_cloud_actions,
            commands::open_system_file_manager,
            // Phase 11: archives, shortcuts/aliases, compress and extract
            phase11::list_archive_directory,
            phase11::archive_parent_location,
            phase11::open_archive_entry,
            phase11::archive_temp_root,
            phase11::list_link_targets,
            phase11::resolve_link,
            phase11::create_link,
            phase11::update_link_target,
            phase11::open_link_target,
            phase11::scan_compress_paths,
            // Phase 12: Nearby Transfer, custom actions, Quick Actions v2, settings export/import
            phase12::get_nearby_status,
            phase12::discover_nearby_devices,
            phase12::start_nearby_send,
            phase12::confirm_nearby_pairing,
            phase12::respond_nearby_offer,
            phase12::cancel_nearby_transfer,
            phase12::pause_nearby_transfer,
            phase12::list_nearby_transfers,
            phase12::list_custom_actions,
            phase12::run_custom_action,
            phase12::export_custom_actions,
            phase12::import_custom_actions,
            phase12::create_pdf_from_images,
            phase12::convert_image,
            phase12::undo_quick_action,
            phase12::export_settings,
            phase12::import_settings,
            // Phase 14: power tools, batch rename, advanced Quick Actions, plugins, deferred providers
            phase14::plan_batch_rename,
            phase14::execute_batch_rename,
            phase14::undo_power_action,
            phase14::list_power_undo,
            phase14::compute_checksums,
            phase14::verify_checksum,
            phase14::verify_checksum_manifest,
            phase14::write_checksum_manifest,
            phase14::find_duplicates,
            phase14::compare_folders,
            phase14::apply_folder_sync,
            phase14::scan_disk_usage,
            phase14::split_file,
            phase14::join_files,
            phase14::secure_delete_paths,
            phase14::transform_image,
            phase14::save_image_data,
            phase14::media_tools_status,
            phase14::trim_media,
            phase14::convert_media,
            phase14::pdf_page_count,
            phase14::merge_pdfs,
            phase14::split_pdf,
            phase14::extract_pdf_pages,
            phase14::mark_pdf,
            phase14::list_plugins,
            phase14::install_sample_plugins,
            phase14::set_plugin_enabled,
            phase14::remove_plugin,
            phase14::run_plugin_action,
            phase14::run_plugin_provider,
            phase14::list_portable_devices,
            phase14::open_portable_device,
            phase14::list_libraries,
            phase14::set_wsl_default_distro,
            phase14::terminate_wsl_distro,
            phase14::launch_wsl_distro,
            phase14::create_wsl_distro,
            phase14::import_wsl_distro,
            phase14::export_wsl_distro,
            phase14::unregister_wsl_distro,
            phase14::list_external_index_connectors,
            phase14::search_external_index,
            phase15::list_volume_devices,
            phase15::scan_volume_devices_elevated,
            phase15::scan_volume_image,
            phase15::get_volume_helper_status,
            phase15::open_volume,
            phase15::enable_volume_write,
            phase15::volume_location_info,
            phase15::volume_parent_location,
            phase15::list_volume_directory_stream,
            phase15::stage_volume_entry,
            phase15::unlock_volume,
            phase15::safely_eject_volume,
            vcs::get_vcs_context,
        ])
        .setup(|app| {
            tracing::info!("Kestrel shell ready");
            wire_operation_events(app.handle());
            schedule_trash_auto_purge(app.handle());
            schedule_automatic_maintenance(app.handle());
            commands::restore_saved_windows(app.handle());
            reveal_hidden_main_window_fallback(app.handle());
            // Keep shell setup non-blocking: process spawning, COM and registry
            // work must not hold the main thread while the webview paints.
            let _ = std::thread::Builder::new()
                .name("kestrel-hotkey".into())
                .spawn(|| {
                    if let Err(error) = platform_bridge::ensure_hotkey_daemon() {
                        tracing::warn!(%error, "global open shortcut helper Win+Shift+E could not be started");
                    }
                });
            let jump_handle = app.handle().clone();
            let _ = std::thread::Builder::new()
                .name("kestrel-jump-list".into())
                .spawn(move || refresh_jump_list(&jump_handle));
            let search = app.state::<AppState>().search.clone();
            search.start(app.handle().clone());
            let nearby = app.state::<AppState>().nearby.clone();
            nearby.set_app_handle(app.handle().clone());
            let initial_settings = app.state::<AppState>().store.get();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = nearby.apply_settings(&initial_settings).await {
                    tracing::warn!(%error, "Nearby Transfer listener could not start");
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!());

    let app = match result {
        Ok(app) => app,
        Err(err) => {
            tracing::error!(%err, "fatal error while running Kestrel");
            eprintln!("Kestrel failed to start: {err}");
            return;
        }
    };

    let shutdown_done = std::sync::atomic::AtomicBool::new(false);
    app.run(move |app_handle, event| {
        if matches!(
            event,
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
        ) && !shutdown_done.swap(true, std::sync::atomic::Ordering::SeqCst)
        {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.shutdown();
            }
        }
    });
}

/// Opens a local file/folder with the OS default handler.
pub(crate) fn platform_open_default(
    path: &std::path::Path,
) -> Result<(), kestrel_core::KestrelError> {
    platform_bridge::platform().open_with_default(path)
}

/// Opens an external URL (validated by callers) with the OS default handler.
pub(crate) fn platform_open_url(url: &str) -> Result<(), kestrel_core::KestrelError> {
    platform_bridge::platform().open_url(url)
}

/// Entry point for the isolated Windows shell-menu helper process
/// (`kestrel --shell-helper <request.json> <response.json>`).
pub fn run_shell_helper(request_path: &str, response_path: &str) -> i32 {
    platform_bridge::run_shell_helper(request_path, response_path)
}

/// Entry point for the read-only elevated volume scan helper process
/// (`kestrel --volume-scan-helper <out.json>`).
pub fn run_volume_scan_helper(out_path: &str) -> i32 {
    phase15::run_volume_scan_helper(out_path)
}

/// Entry point for the out-of-process volume read helper
/// (`kestrel --volume-read-helper`). Pure decoder over stdio block callbacks.
pub fn run_volume_read_helper() -> i32 {
    kestrel_volume_helper::run_stdio_helper()
}

/// Entry point for the on-demand elevated volume broker helper
/// (`kestrel --volume-broker-helper <endpoint> <token>`).
pub fn run_volume_broker_helper(endpoint: &str, token: &str) -> i32 {
    phase15::run_volume_broker_helper(endpoint, token)
}

/// Entry point for the tiny background hotkey helper process
/// (`kestrel --hotkey-daemon`) that keeps Win+Shift+E active when the window is closed.
pub fn run_hotkey_daemon() -> i32 {
    platform_bridge::run_hotkey_daemon()
}

/// Quotes one CLI argument for a Windows Jump List shell link.
fn quote_jump_arg(value: &str) -> String {
    if value.is_empty() || value.chars().any(|ch| ch.is_whitespace() || ch == '"') {
        format!("\"{}\"", value.replace('"', "\\\""))
    } else {
        value.to_string()
    }
}

/// Publishes taskbar Jump List quick tasks and recent places (Windows only;
/// no-op on other platforms).
fn refresh_jump_list(app: &tauri::AppHandle) {
    use crate::platform_bridge::JumpListTask as JumpListLink;
    use std::path::Path;
    let exe = std::env::current_exe().unwrap_or_else(|_| std::path::PathBuf::from("kestrel"));
    let standard_locations = kestrel_core::standard_locations();
    let location_path = |id: &str| -> Option<String> {
        standard_locations
            .iter()
            .find(|location| location.id == id)
            .map(|location| location.path.clone())
            .filter(|path| !path.is_empty() && Path::new(path).is_dir())
    };
    let mut tasks: Vec<JumpListLink> = vec![
        JumpListLink {
            title: "New Window".into(),
            description: "Open a new Kestrel window".into(),
            arguments: "--new-window".into(),
        },
        JumpListLink {
            title: "New Tab".into(),
            description: "Open a new tab".into(),
            arguments: "--new-tab".into(),
        },
    ];
    for (title, id) in [
        ("Open Home", "home"),
        ("Open Desktop", "desktop"),
        ("Open Documents", "documents"),
        ("Open Downloads", "downloads"),
        ("Open Pictures", "pictures"),
    ] {
        if let Some(path) = location_path(id) {
            tasks.push(JumpListLink {
                title: title.into(),
                description: title.into(),
                arguments: quote_jump_arg(&path),
            });
        }
    }
    tasks.push(JumpListLink {
        title: "Settings".into(),
        description: "Open Kestrel Settings".into(),
        arguments: "--settings".into(),
    });
    let recent: Vec<JumpListLink> = app
        .state::<AppState>()
        .browser
        .recents()
        .into_iter()
        .filter(|item| Path::new(&item.path).exists())
        .take(8)
        .map(|item| {
            let arguments = if item.kind == "file" {
                format!("--select {}", quote_jump_arg(&item.path))
            } else {
                quote_jump_arg(&item.path)
            };
            JumpListLink {
                title: item.name.clone(),
                description: format!("Open {}", item.name),
                arguments,
            }
        })
        .collect();
    if let Err(error) =
        platform_bridge::update_jump_list(kestrel_core::BUNDLE_ID, &exe, &tasks, &recent)
    {
        tracing::warn!(%error, "could not update the Windows Jump List");
    }
}

/// Wires operation engine progress events to webviews and to the OS taskbar /
/// launcher progress indicator (Phase 5, items 5.08/5.14).
fn wire_operation_events(app: &tauri::AppHandle) {
    use kestrel_ops::OperationJob;
    use std::sync::Arc;
    use tauri::window::{ProgressBarState, ProgressBarStatus};
    use tauri::Manager;

    let handle = app.clone();
    let reconciled_jobs = std::sync::Mutex::new(std::collections::HashSet::<String>::new());
    let sink: kestrel_ops::EventSink = Arc::new(move |job: OperationJob| {
        let _ = handle.emit("operation-updated", &job);
        let state = handle.state::<AppState>();
        let mut finished_now = false;
        if job.status.is_terminal() {
            let first_time = reconciled_jobs
                .lock()
                .map(|mut seen| seen.insert(job.id.clone()))
                .unwrap_or(false);
            if first_time {
                state.content.handle_operation_completed(&job);
                finished_now = true;
            }
        }
        let settings = state.store.get();
        if finished_now {
            if settings.integrations.flash_taskbar_on_completion {
                for window in handle.webview_windows().values() {
                    let owner = platform_bridge::window_hwnd(window);
                    platform_bridge::flash_window(owner);
                }
            }
            if settings.operations.os_notifications {
                let kind = match job.kind {
                    kestrel_ops::OperationKind::Copy => "Copy",
                    kestrel_ops::OperationKind::Move => "Move",
                    kestrel_ops::OperationKind::Delete => "Delete",
                    kestrel_ops::OperationKind::Trash => "Move to Trash",
                    kestrel_ops::OperationKind::Restore => "Restore",
                    _ => "File operation",
                };
                let (title, body) = match job.status {
                    kestrel_ops::JobStatus::Completed => (
                        format!("Kestrel — {kind} complete"),
                        format!("{} item(s) processed.", job.completed_items),
                    ),
                    kestrel_ops::JobStatus::Failed => (
                        format!("Kestrel — {kind} failed"),
                        format!(
                            "{} item(s) failed. Open the Job Center for details.",
                            job.failed_items.max(1)
                        ),
                    ),
                    kestrel_ops::JobStatus::Cancelled => (
                        format!("Kestrel — {kind} cancelled"),
                        "The background operation was cancelled.".to_string(),
                    ),
                    _ => (String::new(), String::new()),
                };
                if !title.is_empty() {
                    platform_bridge::platform().notify(&title, &body);
                }
            }
        }
        let jobs = state.operations.list_jobs();
        let active: Vec<&OperationJob> = jobs
            .iter()
            .filter(|job| {
                matches!(
                    job.status,
                    kestrel_ops::JobStatus::Running
                        | kestrel_ops::JobStatus::Paused
                        | kestrel_ops::JobStatus::WaitingConflict
                        | kestrel_ops::JobStatus::WaitingError
                        | kestrel_ops::JobStatus::Queued
                )
            })
            .collect();
        let any_paused = active
            .iter()
            .any(|job| job.status == kestrel_ops::JobStatus::Paused);
        let any_error = active.iter().any(|job| {
            matches!(
                job.status,
                kestrel_ops::JobStatus::WaitingError | kestrel_ops::JobStatus::WaitingConflict
            )
        });
        let overlay_state = if active.is_empty() {
            "none"
        } else if any_error {
            "error"
        } else if any_paused {
            "paused"
        } else {
            "active"
        };
        for window in handle.webview_windows().values() {
            let owner = platform_bridge::window_hwnd(window);
            platform_bridge::set_taskbar_overlay(owner, overlay_state);
        }
        if !settings.integrations.taskbar_progress {
            for window in handle.webview_windows().values() {
                let _ = window.set_progress_bar(ProgressBarState {
                    status: Some(ProgressBarStatus::None),
                    progress: None,
                });
            }
            return;
        }
        let (status, percent) = if active.is_empty() {
            (ProgressBarStatus::None, None)
        } else {
            let first = active.first().copied().unwrap_or(&job);
            let percent = first.percent().min(100);
            let status = if any_error {
                ProgressBarStatus::Error
            } else if any_paused {
                ProgressBarStatus::Paused
            } else if first.bytes_total == 0 && first.total_items == 0 {
                ProgressBarStatus::Indeterminate
            } else {
                ProgressBarStatus::Normal
            };
            (status, Some(percent))
        };
        for window in handle.webview_windows().values() {
            let _ = window.set_progress_bar(ProgressBarState {
                status: Some(status),
                progress: percent,
            });
        }
    });
    let engine = app.state::<AppState>().operations.clone();
    engine.set_event_sink(Some(sink));
}

/// Runs Kestrel's automatic storage/cache garbage collection shortly after
/// launch and then every 30 minutes while the app is open. Only app-owned
/// caches, logs, stale temp/undo files, WAL files and idle memory caches are
/// touched (see `maintenance.rs`).
fn schedule_automatic_maintenance(app: &tauri::AppHandle) {
    if std::env::var_os("KESTREL_DISABLE_AUTO_MAINTENANCE").is_some() {
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(
            maintenance::MAINTENANCE_STARTUP_DELAY_SECS,
        ))
        .await;
        loop {
            let task_handle = handle.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                let state = task_handle.state::<AppState>();
                crate::maintenance::run_maintenance(&state)
            })
            .await;
            match result {
                Ok(report) if report.reclaimed_anything() => {
                    tracing::info!(
                        files_removed = report.files_removed,
                        bytes_reclaimed = report.bytes_reclaimed,
                        metadata_rows_removed = report.metadata_rows_removed,
                        memory_caches_cleared = report.memory_caches_cleared,
                        duration_ms = report.duration_ms,
                        "automatic cleanup finished"
                    );
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!(%error, "automatic cleanup task failed");
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(
                maintenance::MAINTENANCE_INTERVAL_SECS,
            ))
            .await;
        }
    });
}

/// Reveals a still-hidden Kestrel window after a grace period. Windows are
/// normally shown by `show_window_ready` once the shell has painted; this guard
/// keeps the app reachable if the webview fails to load or the command is never
/// called.
pub(crate) fn schedule_window_reveal_fallback(window: WebviewWindow) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(WINDOW_REVEAL_FALLBACK).await;
        if matches!(window.is_visible(), Ok(false)) {
            tracing::warn!(
                window = %window.label(),
                "shell did not signal readiness; revealing hidden window"
            );
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
}

/// Schedules the readiness fallback for the configured main window.
fn reveal_hidden_main_window_fallback(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        schedule_window_reveal_fallback(window);
    }
}

/// Runs Trash auto-purge on launch and periodically while the app is open.
fn schedule_trash_auto_purge(app: &tauri::AppHandle) {
    use tauri::Manager;
    if std::env::var_os("KESTREL_DISABLE_TRASH_AUTOPURGE").is_some() {
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let days = {
                let state = handle.state::<AppState>();
                state.store.get().general.trash_auto_purge_days
            };
            if days > 0 {
                let result = tauri::async_runtime::spawn_blocking(move || {
                    kestrel_ops::purge_expired_trash(days)
                })
                .await;
                match result {
                    Ok(Ok(purged)) if purged > 0 => {
                        tracing::info!(purged, days, "auto-purged expired Trash items");
                    }
                    Ok(Err(error)) => {
                        tracing::warn!(%error, "Trash auto-purge failed");
                    }
                    _ => {}
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
        }
    });
}

#[cfg(test)]
mod startup_tests {
    use super::*;

    #[test]
    fn window_state_restore_never_reveals_hidden_startup_windows() {
        let flags = window_state_flags();
        assert!(!flags.contains(StateFlags::VISIBLE));
        assert!(flags.contains(StateFlags::POSITION));
        assert!(flags.contains(StateFlags::SIZE));
        assert!(flags.contains(StateFlags::MAXIMIZED));
        assert!(flags.contains(StateFlags::FULLSCREEN));
    }
}
