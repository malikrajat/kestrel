//! Phase 12 Nearby Transfer service wrapper: owns the Tauri-free
//! `kestrel_transfer::NearbyNode`, maps settings (identity, discoverable,
//! save-to, allowed devices) onto the node configuration and forwards node
//! events to the webview (`nearby-event`).

use kestrel_core::{AppPaths, Settings};
use kestrel_transfer::{
    DeviceIdentity, EventSink, NearbyConfig, NearbyEvent, NearbyNode, DEFAULT_DISCOVERY_PORT,
    DEFAULT_TRANSFER_PORT,
};
use parking_lot::Mutex;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

pub struct NearbyService {
    node: NearbyNode,
    paths: AppPaths,
    app: Arc<Mutex<Option<AppHandle>>>,
    device_id: String,
}

impl NearbyService {
    pub fn new(paths: &AppPaths, settings: &Settings) -> Self {
        let app: Arc<Mutex<Option<AppHandle>>> = Arc::new(Mutex::new(None));
        let app_slot = Arc::clone(&app);
        let events: EventSink = Arc::new(move |event: NearbyEvent| {
            if let Some(handle) = app_slot.lock().as_ref() {
                let _ = handle.emit("nearby-event", &event);
            }
        });
        let device_id = persistent_device_id(paths, settings);
        let node = NearbyNode::new(device_identity(settings, &device_id), events)
            .expect("Nearby Transfer TLS identity initialization failed");
        Self {
            node,
            paths: paths.clone(),
            app,
            device_id,
        }
    }

    pub fn set_app_handle(&self, handle: AppHandle) {
        *self.app.lock() = Some(handle);
    }

    pub fn node(&self) -> &NearbyNode {
        &self.node
    }

    fn build_config(&self, settings: &Settings) -> NearbyConfig {
        NearbyConfig {
            device: device_identity(settings, &self.device_id),
            discoverable: settings.nearby_transfer.discoverable,
            discovery_port: DEFAULT_DISCOVERY_PORT,
            transfer_port: DEFAULT_TRANSFER_PORT,
            bind_host: "0.0.0.0".to_string(),
            discovery_target: None,
            default_destination: default_destination(&self.paths, settings),
            allowed_device_ids: settings.nearby_transfer.allowed_devices.clone(),
        }
    }

    /// Applies settings to the node (starts/stops listeners when discoverability
    /// or ports change; updates device name, destination and allow list).
    pub async fn apply_settings(
        &self,
        settings: &Settings,
    ) -> Result<(), kestrel_core::KestrelError> {
        let config = self.build_config(settings);
        self.node.configure(config).await
    }

    /// Stops discovery/transfer listeners on application shutdown so no sockets
    /// or background tasks remain active after the window closes.
    pub async fn shutdown(&self, settings: &Settings) {
        let mut config = self.build_config(settings);
        config.discoverable = false;
        let _ = self.node.configure(config).await;
    }
}

fn device_display_name(settings: &Settings) -> String {
    let configured = settings.nearby_transfer.device_name.trim();
    if !configured.is_empty() {
        return configured.chars().take(80).collect();
    }
    let env_name = std::env::var("COMPUTERNAME")
        .ok()
        .or_else(|| std::env::var("HOSTNAME").ok())
        .unwrap_or_default();
    let trimmed = env_name.trim();
    if !trimmed.is_empty() {
        trimmed.chars().take(60).collect()
    } else {
        "Kestrel Device".to_string()
    }
}

fn persistent_device_id(paths: &AppPaths, settings: &Settings) -> String {
    let configured = settings.nearby_transfer.device_id.trim();
    if !configured.is_empty() {
        return configured.to_string();
    }
    let file = paths.config_dir.join("nearby-device-id");
    if let Ok(existing) = std::fs::read_to_string(&file) {
        let trimmed = existing.trim();
        if !trimmed.is_empty() && trimmed.len() <= 100 && !trimmed.chars().any(|ch| ch.is_control())
        {
            return trimmed.to_string();
        }
    }
    let generated = uuid::Uuid::new_v4().to_string();
    let _ = std::fs::create_dir_all(&paths.config_dir);
    let _ = kestrel_core::restrict_dir_permissions(&paths.config_dir);
    let _ = std::fs::write(&file, format!("{generated}\n"));
    let _ = kestrel_core::restrict_file_permissions(&file);
    generated
}

fn device_identity(settings: &Settings, device_id: &str) -> DeviceIdentity {
    DeviceIdentity {
        device_id: device_id.to_string(),
        name: device_display_name(settings),
        platform: std::env::consts::OS.to_string(),
    }
}

/// Resolves the default receive folder from the `saveTo` setting (Downloads,
/// Documents, Desktop; `ask` falls back to Downloads as the prompt default).
pub fn default_destination(paths: &AppPaths, settings: &Settings) -> PathBuf {
    let requested_id = match settings.nearby_transfer.save_to.as_str() {
        "documents" => "documents",
        "desktop" => "desktop",
        _ => "downloads",
    };
    let locations = kestrel_core::standard_locations();
    if let Some(found) = locations
        .iter()
        .find(|location| location.id == requested_id)
    {
        return PathBuf::from(&found.path);
    }
    if let Some(home) = locations.iter().find(|location| location.id == "home") {
        return PathBuf::from(&home.path).join("Downloads");
    }
    paths.data_dir.join("Downloads")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_paths(root: &std::path::Path) -> AppPaths {
        AppPaths {
            config_dir: root.join("config"),
            data_dir: root.join("data"),
            cache_dir: root.join("cache"),
            log_dir: root.join("logs"),
            portable: false,
        }
    }

    #[test]
    fn device_name_settings_override_and_fallback_are_bounded() {
        let mut settings = Settings::default();
        settings.nearby_transfer.device_name = "  Rajat's Laptop  ".into();
        let identity = device_identity(&settings, "device-test");
        assert_eq!(identity.name, "Rajat's Laptop");
        assert_eq!(identity.platform, std::env::consts::OS);
        assert_eq!(identity.device_id, "device-test");
        settings.nearby_transfer.device_name = "x".repeat(200);
        // Invalid settings are rejected by validation; the helper still bounds it.
        assert!(
            device_identity(&settings, "device-test")
                .name
                .chars()
                .count()
                <= 80
        );
    }

    #[test]
    fn destination_maps_save_to_setting_with_downloads_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let mut settings = Settings::default();
        settings.nearby_transfer.save_to = "downloads".into();
        let downloads = default_destination(&paths, &settings);
        assert_eq!(
            downloads,
            PathBuf::from(
                kestrel_core::standard_locations()
                    .iter()
                    .find(|location| location.id == "downloads")
                    .map(|location| location.path.clone())
                    .unwrap_or_else(|| {
                        PathBuf::from(
                            kestrel_core::standard_locations()
                                .iter()
                                .find(|location| location.id == "home")
                                .map(|location| location.path.clone())
                                .unwrap_or_default(),
                        )
                        .join("Downloads")
                        .to_string_lossy()
                        .to_string()
                    })
            )
        );
        settings.nearby_transfer.save_to = "documents".into();
        assert_eq!(
            default_destination(&paths, &settings),
            PathBuf::from(
                kestrel_core::standard_locations()
                    .iter()
                    .find(|location| location.id == "documents")
                    .map(|location| location.path.clone())
                    .unwrap_or_default()
            )
        );
        settings.nearby_transfer.device_id = "device-123".into();
        assert_eq!(persistent_device_id(&paths, &settings), "device-123");
        settings.nearby_transfer.device_id.clear();
        let generated = persistent_device_id(&paths, &settings);
        assert!(!generated.is_empty());
        assert_eq!(persistent_device_id(&paths, &settings), generated);
    }
}
