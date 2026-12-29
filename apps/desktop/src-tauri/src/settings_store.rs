//! Persistent settings store: validation, atomic writes, backup and corruption
//! recovery (plan item 1.08).

use kestrel_core::{AppPaths, KestrelError, Settings};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Details about a non-standard load (recovered from backup or defaults).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryNote {
    pub recovered_from_backup: bool,
    pub corrupt_file_preserved_as: Option<String>,
    pub reason: String,
    pub used_defaults: bool,
}

pub struct SettingsStore {
    paths: AppPaths,
    current: RwLock<Settings>,
    /// Serializes read-modify-write updates and disk writes.
    write_lock: Mutex<()>,
    first_run: bool,
}

impl SettingsStore {
    /// Loads settings from disk, recovering from the backup copy when the main
    /// file is corrupt or invalid, and finally falling back to defaults.
    pub fn load(paths: AppPaths) -> (Self, Option<RecoveryNote>) {
        let _ = paths.ensure_dirs();
        let settings_file = paths.settings_file();
        let backup_file = paths.settings_backup_file();
        let first_run = !settings_file.exists() && !backup_file.exists();
        let mut note: Option<RecoveryNote> = None;

        let main_result = read_settings_file(&settings_file);
        let mut loaded: Option<Settings> = None;

        match main_result {
            Ok(Some(settings)) => loaded = Some(settings),
            Ok(None) => {
                // No main file yet; try backup before defaulting.
                if let Ok(Some(settings)) = read_settings_file(&backup_file) {
                    note = Some(RecoveryNote {
                        recovered_from_backup: true,
                        corrupt_file_preserved_as: None,
                        reason: "settings.json was missing; restored from backup".into(),
                        used_defaults: false,
                    });
                    loaded = Some(settings);
                }
            }
            Err(reason) => {
                tracing::warn!(%reason, "settings file is unreadable or invalid; attempting recovery");
                let preserved = preserve_corrupt_file(&settings_file, &paths.config_dir);
                match read_settings_file(&backup_file) {
                    Ok(Some(settings)) => {
                        note = Some(RecoveryNote {
                            recovered_from_backup: true,
                            corrupt_file_preserved_as: preserved,
                            reason,
                            used_defaults: false,
                        });
                        loaded = Some(settings);
                    }
                    _ => {
                        note = Some(RecoveryNote {
                            recovered_from_backup: false,
                            corrupt_file_preserved_as: preserved,
                            reason,
                            used_defaults: true,
                        });
                    }
                }
            }
        }

        let settings = loaded.unwrap_or_default();
        let store = Self {
            paths,
            current: RwLock::new(settings.clone()),
            write_lock: Mutex::new(()),
            first_run,
        };
        // Persist the resolved state (creates a fresh main file, replaces a
        // corrupt one with recovered/default settings).
        if let Err(err) = store.write_to_disk(&settings) {
            tracing::error!(%err, "failed to persist initial settings");
        }
        (store, note)
    }

    pub fn get(&self) -> Settings {
        self.current.read().clone()
    }

    /// True when this launch created a brand-new settings file (first run).
    pub fn first_run(&self) -> bool {
        self.first_run
    }

    /// Validates and persists a full settings document.
    pub fn update(&self, candidate: Settings) -> Result<Settings, KestrelError> {
        let _guard = self.write_lock.lock();
        let saved = self.persist_validated(candidate)?;
        tracing::info!("settings updated and persisted");
        Ok(saved)
    }

    /// Atomically modifies the current settings under the write lock so
    /// concurrent updates cannot overwrite each other.
    pub fn modify<F: FnOnce(&mut Settings)>(&self, mutate: F) -> Result<Settings, KestrelError> {
        let _guard = self.write_lock.lock();
        let mut next = self.current.read().clone();
        mutate(&mut next);
        let saved = self.persist_validated(next)?;
        tracing::info!("settings updated and persisted");
        Ok(saved)
    }

    /// Resets one section (or everything when `section` is `None`).
    pub fn reset(&self, section: Option<String>) -> Result<Settings, KestrelError> {
        let _guard = self.write_lock.lock();
        let mut next = self.current.read().clone();
        let section_name = section.unwrap_or_else(|| "all".to_string());
        next.reset_section(&section_name).map_err(|msg| {
            KestrelError::invalid_input("Unknown settings section.").with_detail(msg)
        })?;
        let saved = self.persist_validated(next)?;
        tracing::info!(section = %section_name, "settings section reset");
        Ok(saved)
    }

    /// Caller must hold `write_lock`.
    fn persist_validated(&self, candidate: Settings) -> Result<Settings, KestrelError> {
        candidate.validate().map_err(|msg| {
            KestrelError::invalid_input("Settings validation failed.").with_detail(msg)
        })?;
        self.write_to_disk(&candidate)?;
        *self.current.write() = candidate.clone();
        Ok(candidate)
    }

    fn write_to_disk(&self, settings: &Settings) -> Result<(), KestrelError> {
        let config_dir = &self.paths.config_dir;
        fs::create_dir_all(config_dir).map_err(|e| KestrelError::from_io(&e, Some(config_dir)))?;
        let target = self.paths.settings_file();
        let backup = self.paths.settings_backup_file();
        let temp = temp_path_for(&target);
        let json = settings
            .to_json_pretty()
            .map_err(|e| KestrelError::internal("Failed to serialize settings.").with_detail(e))?;

        // 1. Write complete temp file with O_EXCL semantics and flush it to disk.
        {
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options
                .open(&temp)
                .map_err(|e| KestrelError::from_io(&e, Some(&temp)))?;
            let _ = kestrel_core::restrict_file_permissions(&temp);
            file.write_all(json.as_bytes())
                .map_err(|e| KestrelError::from_io(&e, Some(&temp)))?;
            file.sync_all()
                .map_err(|e| KestrelError::from_io(&e, Some(&temp)))?;
        }

        // 2. Preserve the previous valid file as the backup copy (best effort,
        //    but a failure to write the backup is not fatal for saving).
        if target.exists() {
            let backup_temp = temp_path_for(&backup);
            match fs::copy(&target, &backup_temp).and_then(|_| {
                let _ = kestrel_core::restrict_file_permissions(&backup_temp);
                fs::OpenOptions::new()
                    .write(true)
                    .open(&backup_temp)
                    .and_then(|file| file.sync_all())
                    .and_then(|()| fs::rename(&backup_temp, &backup))
            }) {
                Ok(_) => {}
                Err(e) => {
                    let _ = fs::remove_file(&backup_temp);
                    tracing::warn!(%e, "could not refresh settings backup copy");
                }
            }
        }

        // 3. Atomically replace the target (rename replaces existing on Windows
        //    and on POSIX filesystems).
        if let Err(e) = fs::rename(&temp, &target) {
            let _ = fs::remove_file(&temp);
            return Err(KestrelError::from_io(&e, Some(&target)));
        }
        // 4. Persist the directory entry on POSIX so the rename survives a crash.
        #[cfg(unix)]
        {
            if let Ok(dir) = fs::File::open(config_dir) {
                let _ = dir.sync_all();
            }
        }
        Ok(())
    }
}

fn read_settings_file(path: &Path) -> Result<Option<Settings>, String> {
    match fs::read_to_string(path) {
        Ok(content) => Settings::from_json_str(&content).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("cannot read {}: {e}", path.display())),
    }
}

fn preserve_corrupt_file(path: &Path, dir: &Path) -> Option<String> {
    if !path.exists() {
        return None;
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let preserved = dir.join(format!("settings.corrupt-{stamp}.json"));
    match fs::rename(path, &preserved) {
        Ok(_) => {
            let _ = kestrel_core::restrict_file_permissions(&preserved);
            Some(preserved.display().to_string())
        }
        Err(_) => None,
    }
}

fn temp_path_for(target: &Path) -> PathBuf {
    let mut name = target
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    name.push(format!(".{}.{seq}.tmp", std::process::id()));
    target.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn first_load_creates_default_settings_file() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let (store, note) = SettingsStore::load(paths.clone());
        assert!(note.is_none());
        assert_eq!(store.get(), Settings::default());
        assert!(paths.settings_file().exists());
        let on_disk =
            Settings::from_json_str(&fs::read_to_string(paths.settings_file()).unwrap()).unwrap();
        assert_eq!(on_disk, Settings::default());
    }

    #[test]
    fn update_persists_and_creates_backup_then_reloads() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let (store, _) = SettingsStore::load(paths.clone());

        let mut next = store.get();
        next.appearance.theme = "dark".into();
        next.shell.sidebar_width = 340;
        let saved = store.update(next.clone()).unwrap();
        assert_eq!(saved, next);
        assert!(
            paths.settings_backup_file().exists(),
            "previous file should be backed up"
        );

        let (reloaded, note) = SettingsStore::load(paths);
        assert!(note.is_none());
        assert_eq!(reloaded.get(), next);
    }

    #[test]
    fn invalid_update_is_rejected_without_touching_disk() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let (store, _) = SettingsStore::load(paths.clone());
        let before = fs::read_to_string(paths.settings_file()).unwrap();

        let mut bad = store.get();
        bad.shell.sidebar_width = 5;
        let err = store.update(bad).unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::InvalidInput);
        assert!(err.detail.unwrap_or_default().contains("sidebarWidth"));
        let after = fs::read_to_string(paths.settings_file()).unwrap();
        assert_eq!(before, after);
        assert_eq!(store.get(), Settings::default());
    }

    #[test]
    fn corrupt_main_recovers_from_backup_and_preserves_corrupt_file() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        fs::create_dir_all(&paths.config_dir).unwrap();

        let mut good = Settings::default();
        good.appearance.theme = "dark".into();
        good.shell.sidebar_width = 333;
        fs::write(paths.settings_backup_file(), good.to_json_pretty().unwrap()).unwrap();
        fs::write(paths.settings_file(), r#"{ this is not valid json"#).unwrap();

        let (store, note) = SettingsStore::load(paths.clone());
        let note = note.expect("recovery note expected");
        assert!(note.recovered_from_backup);
        assert!(!note.used_defaults);
        assert!(note.corrupt_file_preserved_as.is_some());
        assert_eq!(store.get(), good);
        // Main file is rewritten with the recovered settings.
        let main =
            Settings::from_json_str(&fs::read_to_string(paths.settings_file()).unwrap()).unwrap();
        assert_eq!(main, good);
        let preserved = note.corrupt_file_preserved_as.unwrap();
        assert!(Path::new(&preserved).exists());
    }

    #[test]
    fn corrupt_main_and_missing_backup_falls_back_to_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        fs::create_dir_all(&paths.config_dir).unwrap();
        fs::write(paths.settings_file(), "not json at all").unwrap();

        let (store, note) = SettingsStore::load(paths.clone());
        let note = note.expect("recovery note expected");
        assert!(!note.recovered_from_backup);
        assert!(note.used_defaults);
        assert_eq!(store.get(), Settings::default());
        assert!(paths.settings_file().exists());
    }

    #[test]
    fn missing_main_with_valid_backup_recovers() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        fs::create_dir_all(&paths.config_dir).unwrap();
        let mut good = Settings::default();
        good.appearance.density = "compact".into();
        fs::write(paths.settings_backup_file(), good.to_json_pretty().unwrap()).unwrap();

        let (store, note) = SettingsStore::load(paths.clone());
        let note = note.expect("recovery note expected");
        assert!(note.recovered_from_backup);
        assert_eq!(store.get().appearance.density, "compact");
        assert!(paths.settings_file().exists());
    }

    #[test]
    fn reset_section_and_reset_all_persist() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let (store, _) = SettingsStore::load(paths.clone());
        let mut next = store.get();
        next.appearance.theme = "dark".into();
        next.shell.sidebar_width = 420;
        store.update(next).unwrap();

        let updated = store.reset(Some("appearance".into())).unwrap();
        assert_eq!(updated.appearance.theme, "system");
        assert_eq!(updated.shell.sidebar_width, 420);

        let all = store.reset(None).unwrap();
        assert_eq!(all, Settings::default());
        assert!(store.reset(Some("bogus".into())).is_err());

        let (reloaded, _) = SettingsStore::load(paths);
        assert_eq!(reloaded.get(), Settings::default());
    }

    #[test]
    fn concurrent_modifications_are_serialized_and_leave_no_temp_files() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let (store, _) = SettingsStore::load(paths.clone());
        let store = std::sync::Arc::new(store);
        let handles: Vec<_> = (0..6)
            .map(|worker| {
                let store = std::sync::Arc::clone(&store);
                std::thread::spawn(move || {
                    for step in 0..8 {
                        let width = 300 + ((worker * 8 + step) % 100) as u32;
                        store
                            .modify(|settings| settings.shell.sidebar_width = width)
                            .unwrap();
                    }
                })
            })
            .collect();
        for handle in handles {
            handle.join().unwrap();
        }
        let persisted =
            Settings::from_json_str(&fs::read_to_string(paths.settings_file()).unwrap()).unwrap();
        assert!((300..=399).contains(&persisted.shell.sidebar_width));
        assert_eq!(persisted, store.get());
        let leftovers: Vec<_> = fs::read_dir(&paths.config_dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "no temp files should remain");
    }

    #[test]
    fn no_temp_files_are_left_behind() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let (store, _) = SettingsStore::load(paths.clone());
        for width in [280, 300, 320] {
            let mut next = store.get();
            next.shell.sidebar_width = width;
            store.update(next).unwrap();
        }
        let leftovers: Vec<_> = fs::read_dir(&paths.config_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn persisted_settings_and_backup_are_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        fn mode(path: &Path) -> u32 {
            fs::metadata(path).unwrap().permissions().mode() & 0o777
        }
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let (store, _) = SettingsStore::load(paths.clone());
        assert_eq!(mode(&paths.settings_file()), 0o600);
        let mut next = store.get();
        next.general.single_click_open = true;
        store.update(next).unwrap();
        assert_eq!(mode(&paths.settings_file()), 0o600);
        assert_eq!(mode(&paths.settings_backup_file()), 0o600);
    }
}
