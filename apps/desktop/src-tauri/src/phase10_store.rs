//! Persistent Phase 10 preferences: recent network servers (addresses only,
//! never credentials) and cloud root hide/custom-folder preferences.

use kestrel_core::phase10::{CloudPreferences, CustomCloudRoot, RecentServer};
use kestrel_core::{AppPaths, KestrelError};
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_RECENT_SERVERS: usize = 30;

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedServers {
    #[serde(default)]
    servers: Vec<RecentServer>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn read_json_or_default<T: Default + for<'de> Deserialize<'de>>(path: &Path) -> T {
    match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|error| {
            tracing::warn!(%error, file = %path.display(), "phase 10 data file corrupt; using defaults");
            T::default()
        }),
        Err(_) => T::default(),
    }
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), KestrelError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
    }
    let json = serde_json::to_string_pretty(value).map_err(|error| {
        KestrelError::internal("Failed to serialize network/cloud data.")
            .with_detail(error.to_string())
    })?;
    let tmp = path.with_extension("json.tmp");
    {
        let mut file =
            fs::File::create(&tmp).map_err(|error| KestrelError::from_io(&error, Some(&tmp)))?;
        file.write_all(json.as_bytes())
            .map_err(|error| KestrelError::from_io(&error, Some(&tmp)))?;
        file.sync_all()
            .map_err(|error| KestrelError::from_io(&error, Some(&tmp)))?;
    }
    if let Err(error) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(KestrelError::from_io(&error, Some(path)));
    }
    Ok(())
}

pub struct Phase10Store {
    servers_path: PathBuf,
    cloud_path: PathBuf,
    servers: RwLock<Vec<RecentServer>>,
    cloud: RwLock<CloudPreferences>,
}

impl Phase10Store {
    pub fn load(paths: &AppPaths) -> Self {
        let servers_path = paths.config_dir.join("network.json");
        let cloud_path = paths.config_dir.join("cloud.json");
        let servers = read_json_or_default::<SavedServers>(&servers_path).servers;
        let cloud = read_json_or_default::<CloudPreferences>(&cloud_path);
        Self {
            servers_path,
            cloud_path,
            servers: RwLock::new(servers),
            cloud: RwLock::new(cloud),
        }
    }

    pub fn recent_servers(&self) -> Vec<RecentServer> {
        self.servers.read().clone()
    }

    pub fn record_recent_server(
        &self,
        uri: &str,
        label: &str,
    ) -> Result<Vec<RecentServer>, KestrelError> {
        let uri = uri.trim();
        if uri.is_empty() {
            return Err(KestrelError::invalid_input("Server address is empty."));
        }
        let label = if label.trim().is_empty() {
            uri.to_string()
        } else {
            label.trim().to_string()
        };
        let mut servers = self.servers.write();
        servers.retain(|server| !server.uri.eq_ignore_ascii_case(uri));
        servers.insert(
            0,
            RecentServer {
                uri: uri.to_string(),
                label,
                last_used_ms: now_ms(),
            },
        );
        servers.truncate(MAX_RECENT_SERVERS);
        let snapshot = servers.clone();
        drop(servers);
        atomic_write_json(
            &self.servers_path,
            &SavedServers {
                servers: snapshot.clone(),
            },
        )?;
        Ok(snapshot)
    }

    pub fn remove_recent_server(&self, uri: &str) -> Result<Vec<RecentServer>, KestrelError> {
        let mut servers = self.servers.write();
        servers.retain(|server| !server.uri.eq_ignore_ascii_case(uri));
        let snapshot = servers.clone();
        drop(servers);
        atomic_write_json(
            &self.servers_path,
            &SavedServers {
                servers: snapshot.clone(),
            },
        )?;
        Ok(snapshot)
    }

    pub fn clear_recent_servers(&self) -> Result<(), KestrelError> {
        self.servers.write().clear();
        atomic_write_json(
            &self.servers_path,
            &SavedServers {
                servers: Vec::new(),
            },
        )
    }

    pub fn cloud_preferences(&self) -> CloudPreferences {
        self.cloud.read().clone()
    }

    pub fn set_cloud_preferences(
        &self,
        prefs: CloudPreferences,
    ) -> Result<CloudPreferences, KestrelError> {
        let mut cleaned = CloudPreferences {
            hidden_ids: prefs
                .hidden_ids
                .into_iter()
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty())
                .collect(),
            custom_roots: prefs
                .custom_roots
                .into_iter()
                .filter(|root| !root.path.trim().is_empty())
                .map(|CustomCloudRoot { id, label, path }| CustomCloudRoot {
                    id,
                    label: label.trim().to_string(),
                    path: path.trim().to_string(),
                })
                .collect(),
        };
        cleaned.hidden_ids.sort();
        cleaned.hidden_ids.dedup();
        atomic_write_json(&self.cloud_path, &cleaned)?;
        *self.cloud.write() = cleaned.clone();
        Ok(cleaned)
    }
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
    fn recent_servers_dedupe_cap_and_persist() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let store = Phase10Store::load(&paths);
        for index in 0..(MAX_RECENT_SERVERS + 5) {
            store
                .record_recent_server(&format!("smb://server{index}/share"), "share")
                .unwrap();
        }
        let listed = store.recent_servers();
        assert_eq!(listed.len(), MAX_RECENT_SERVERS);
        assert_eq!(
            listed[0].uri,
            format!("smb://server{}/share", MAX_RECENT_SERVERS + 4)
        );
        let updated = store
            .record_recent_server("smb://server10/share", "share 10")
            .unwrap();
        assert_eq!(updated[0].label, "share 10");
        let reloaded = Phase10Store::load(&paths);
        assert_eq!(reloaded.recent_servers()[0].uri, "smb://server10/share");
        reloaded
            .remove_recent_server("smb://server10/share")
            .unwrap();
        assert_eq!(
            Phase10Store::load(&paths).recent_servers().len(),
            MAX_RECENT_SERVERS - 1
        );
        reloaded.clear_recent_servers().unwrap();
        assert!(Phase10Store::load(&paths).recent_servers().is_empty());
    }

    #[test]
    fn cloud_preferences_round_trip_and_clean() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let store = Phase10Store::load(&paths);
        let saved = store
            .set_cloud_preferences(CloudPreferences {
                hidden_ids: vec!["onedrive:a".into(), " onedrive:a ".into(), "".into()],
                custom_roots: vec![
                    CustomCloudRoot {
                        id: "custom:1".into(),
                        label: " Sync ".into(),
                        path: " /sync ".into(),
                    },
                    CustomCloudRoot {
                        id: "bad".into(),
                        label: "".into(),
                        path: "".into(),
                    },
                ],
            })
            .unwrap();
        assert_eq!(saved.hidden_ids, vec!["onedrive:a".to_string()]);
        assert_eq!(saved.custom_roots.len(), 1);
        assert_eq!(saved.custom_roots[0].label, "Sync");
        let reloaded = Phase10Store::load(&paths);
        assert_eq!(reloaded.cloud_preferences(), saved);
    }

    #[test]
    fn corrupt_files_fall_back_to_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        fs::create_dir_all(&paths.config_dir).unwrap();
        fs::write(paths.config_dir.join("network.json"), "{bad").unwrap();
        fs::write(paths.config_dir.join("cloud.json"), "[]").unwrap();
        let store = Phase10Store::load(&paths);
        assert!(store.recent_servers().is_empty());
        assert!(store.cloud_preferences().hidden_ids.is_empty());
    }
}
