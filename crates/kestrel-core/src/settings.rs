//! Versioned application settings (plan Appendix C + Section 4.4).
//!
//! The settings model is stored as pretty-printed JSON, validated on every
//! load/update, and migrated through an explicit schema-version hook.

use crate::location::LocationRef;
use crate::phase12::{
    default_sidebar_sections, default_toolbar_items, migrate_legacy_toolbar_items,
    validate_sidebar_sections, validate_toolbar_items, CustomActionDefinition,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Current settings schema version.
pub const CURRENT_SCHEMA_VERSION: u32 = 1;

fn default_sidebar_width() -> u32 {
    260
}
fn default_preview_width() -> u32 {
    320
}
fn default_details_width() -> u32 {
    300
}
fn default_spring_delay() -> u32 {
    600
}
fn default_trash_days() -> u32 {
    30
}
fn default_slideshow_ms() -> u32 {
    3000
}

/// Native-style keymap default: macOS-style on Macs, Windows/PC elsewhere.
pub fn default_keyboard_preset() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos-style"
    } else {
        "windows"
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GeneralSettings {
    pub default_location: String,
    /// Location opened in new tabs (falls back to `default_location` when
    /// unchanged from defaults in older settings files).
    pub new_tab_location: String,
    /// Location opened in new windows.
    pub new_window_location: String,
    /// Modifier-click / "open folders in tabs" behavior for folder items.
    pub open_folders_in_tabs: bool,
    pub restore_session: bool,
    pub single_instance: bool,
    pub keyboard_preset: String,
    pub single_click_open: bool,
    pub spring_loaded_folders: bool,
    pub spring_load_delay_ms: u32,
    pub confirm_trash: bool,
    pub confirm_empty_trash: bool,
    pub confirm_permanent_delete: bool,
    /// 0 = never auto-purge.
    pub trash_auto_purge_days: u32,
    pub open_with_chooser_unknown: bool,
    /// First-run onboarding completed/skipped (Phase 12.10).
    pub onboarding_completed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppearanceSettings {
    /// `light` | `dark` | `system`
    pub theme: String,
    /// `os` or `#rrggbb`
    pub accent: String,
    /// `comfortable` | `compact`
    pub density: String,
    /// 1.0 = 100%
    pub font_scale: f32,
    /// `system` | `reduce` | `allow`
    pub reduced_motion: String,
    /// `auto` | `always` | `never`
    pub toolbar_labels: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SidebarSettings {
    pub show_favorites: bool,
    pub show_recents: bool,
    pub show_home: bool,
    pub show_gallery: bool,
    pub show_locations: bool,
    pub show_tags: bool,
    pub show_smart_folders: bool,
    pub show_trash: bool,
    pub navigation_tree: bool,
    pub auto_expand_current: bool,
    pub path_bar_enabled: bool,
    /// Show discovered WSL distributions under the Windows sidebar (9.13).
    pub show_wsl: bool,
    /// Phase 10: show drives in the sidebar Locations section.
    pub show_drives: bool,
    /// Phase 10: show the Network node in the sidebar.
    pub show_network: bool,
    /// Phase 10: show detected cloud sync roots in the sidebar.
    pub show_cloud: bool,
    /// Phase 12: optional status bar visibility.
    pub show_status_bar: bool,
    /// Phase 12: optional tab bar visibility (tabs remain available via
    /// shortcuts/menus).
    pub show_tab_bar: bool,
    /// Phase 12: sidebar section order (see `SIDEBAR_SECTION_IDS`).
    pub section_order: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ViewSettings {
    /// `icons` | `tiles` | `content` | `list` | `details` | `columns` | `rows` | `gallery`
    pub default_view: String,
    pub keep_folders_on_top: bool,
    pub show_hidden: bool,
    pub show_protected_os_files: bool,
    pub show_extensions: bool,
    pub warn_extension_change: bool,
    pub show_checkboxes: bool,
    pub show_item_info: bool,
    pub show_icon_previews: bool,
    /// When true, always render native icons and never request thumbnails.
    pub always_show_icons: bool,
    /// Overlay the file-type icon on generated thumbnails.
    pub show_thumbnail_overlay: bool,
    pub default_icon_size: String,
    pub default_text_size: String,
    pub default_grid_spacing: String,
    pub relative_dates: bool,
    pub calculate_folder_sizes: bool,
    pub show_sync_notifications: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PreviewSettings {
    pub quick_look_enabled: bool,
    pub slideshow_interval_ms: u32,
    pub autoplay_videos: bool,
    pub office_builtin_extraction: bool,
    pub office_libreoffice_adapter: bool,
    pub libreoffice_path: String,
    pub thumbnail_cache_limit_mb: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SearchSettings {
    /// `current` | `current-and-subfolders` | `all-indexed`
    pub default_scope: String,
    pub indexed_locations: Vec<String>,
    pub content_indexing: bool,
    pub exclusion_patterns: Vec<String>,
    pub keep_recent_searches: bool,
    /// Master switch for background indexing/watchers (item 8.11).
    pub index_locations_enabled: bool,
    /// Power/performance awareness: crawler yields more often on battery or
    /// when the user wants near-zero background CPU.
    pub battery_aware: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RecentsSettings {
    pub track_recent_files: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OperationSettings {
    pub background_notifications: bool,
    pub os_notifications: bool,
    pub preserve_timestamps: bool,
    pub verify_copy: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TagsSettings {
    /// Optional portable metadata sync (D-05): write tags/comments into NTFS
    /// ADS or Linux `user.kestrel.*` xattrs. Off by default; never blocks
    /// file operations when the filesystem does not support it.
    pub portable_sync: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct IntegrationSettings {
    pub shell_verbs_enabled: bool,
    pub default_file_manager: bool,
    pub terminal_override: String,
    pub taskbar_progress: bool,
    pub jump_list: bool,
    /// Flash the taskbar button when a background job completes (opt-in; 9.11).
    pub flash_taskbar_on_completion: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NearbyTransferSettings {
    pub discoverable: bool,
    pub device_name: String,
    pub save_to: String,
    pub allowed_devices: Vec<String>,
    /// Stable per-install device id generated by the backend (not a secret).
    pub device_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ActionsSettings {
    pub confirm_external_actions: bool,
    pub custom_actions: Vec<CustomActionDefinition>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AdvancedSettings {
    /// `error` | `info` | `debug` (takes effect for file logging on next restart)
    pub log_level: String,
    pub redact_paths: bool,
    pub debug_overlay: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UpdateSettings {
    /// `stable` | `beta`
    pub channel: String,
    pub auto_check: bool,
    /// Feature flag gating update checks.
    ///
    /// Downloads and installs always require an explicit click in the UI:
    /// there is no background auto-download setting (offline-first hardening).
    pub update_checks_enabled: bool,
    /// GitHub repository (`owner/name`) that publishes releases. Editable in
    /// Settings → About & Updates; empty disables network checks.
    pub repository: String,
    pub last_checked_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ShellSettings {
    pub sidebar_width: u32,
    pub sidebar_collapsed: bool,
    pub preview_pane_width: u32,
    pub details_pane_width: u32,
    pub preview_pane_open: bool,
    pub details_pane_open: bool,
    pub active_view: String,
    /// Phase 12: visible/ordered command-bar items (`TOOLBAR_ITEM_IDS`).
    pub toolbar_items: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct KeybindingOverride {
    /// Semantic action id (for example `copy`, `splitPane`, `commandPalette`).
    pub action: String,
    /// Combo like `Ctrl+Shift+P` or `F5`.
    pub combo: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceTab {
    pub location: LocationRef,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view_mode: Option<String>,
}

impl Default for WorkspaceTab {
    fn default() -> Self {
        Self {
            location: LocationRef::home(),
            title: "Home".into(),
            view_mode: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceDefinition {
    pub id: String,
    pub name: String,
    pub tabs: Vec<WorkspaceTab>,
    pub active_index: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BookmarkDefinition {
    pub id: String,
    pub name: String,
    pub location: LocationRef,
}

impl Default for BookmarkDefinition {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            location: LocationRef::home(),
        }
    }
}

/// A pinned folder shown in the Copy to…/Move to… destination picker.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DestinationPin {
    pub id: String,
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ViewPreset {
    pub id: String,
    pub name: String,
    pub view_mode: String,
    pub icon_size: String,
    pub text_size: String,
    pub grid_spacing: String,
    pub sort_key: String,
    pub sort_dir: String,
    pub group_by: String,
    pub stacks: bool,
}

impl Default for ViewPreset {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            view_mode: "details".into(),
            icon_size: "medium".into(),
            text_size: "medium".into(),
            grid_spacing: "normal".into(),
            sort_key: "name".into(),
            sort_dir: "asc".into(),
            group_by: "none".into(),
            stacks: false,
        }
    }
}

/// Phase 14.08 UX extras: icon theme, custom keybindings, workspaces,
/// location bookmarks and named view presets.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ExtrasSettings {
    /// `system` | `colorful` | `monochrome`
    pub icon_theme: String,
    pub keybindings: Vec<KeybindingOverride>,
    pub workspaces: Vec<WorkspaceDefinition>,
    pub bookmarks: Vec<BookmarkDefinition>,
    pub view_presets: Vec<ViewPreset>,
    pub pinned_destinations: Vec<DestinationPin>,
    pub recent_destinations: Vec<String>,
}

impl Default for ExtrasSettings {
    fn default() -> Self {
        Self {
            icon_theme: "system".into(),
            keybindings: Vec::new(),
            workspaces: Vec::new(),
            bookmarks: Vec::new(),
            view_presets: Vec::new(),
            pinned_destinations: Vec::new(),
            recent_destinations: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub schema_version: u32,
    pub general: GeneralSettings,
    pub appearance: AppearanceSettings,
    pub sidebar: SidebarSettings,
    pub views: ViewSettings,
    pub preview: PreviewSettings,
    pub search: SearchSettings,
    pub recents: RecentsSettings,
    pub operations: OperationSettings,
    pub tags: TagsSettings,
    pub integrations: IntegrationSettings,
    pub nearby_transfer: NearbyTransferSettings,
    pub actions: ActionsSettings,
    pub advanced: AdvancedSettings,
    pub updates: UpdateSettings,
    pub shell: ShellSettings,
    pub extras: ExtrasSettings,
}

impl Default for GeneralSettings {
    fn default() -> Self {
        Self {
            default_location: "home".into(),
            new_tab_location: "home".into(),
            new_window_location: "home".into(),
            open_folders_in_tabs: true,
            restore_session: true,
            single_instance: true,
            keyboard_preset: default_keyboard_preset().into(),
            single_click_open: false,
            spring_loaded_folders: true,
            spring_load_delay_ms: default_spring_delay(),
            confirm_trash: true,
            confirm_empty_trash: true,
            confirm_permanent_delete: true,
            trash_auto_purge_days: default_trash_days(),
            open_with_chooser_unknown: true,
            onboarding_completed: false,
        }
    }
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            accent: "os".into(),
            density: "comfortable".into(),
            font_scale: 1.0,
            reduced_motion: "system".into(),
            toolbar_labels: "auto".into(),
        }
    }
}

impl Default for SidebarSettings {
    fn default() -> Self {
        Self {
            show_favorites: true,
            show_recents: true,
            show_home: true,
            show_gallery: true,
            show_locations: true,
            show_tags: true,
            show_smart_folders: true,
            show_trash: true,
            navigation_tree: cfg!(windows),
            auto_expand_current: true,
            path_bar_enabled: false,
            show_wsl: true,
            show_drives: true,
            show_network: true,
            show_cloud: true,
            show_status_bar: true,
            show_tab_bar: true,
            section_order: default_sidebar_sections(),
        }
    }
}

impl Default for ViewSettings {
    fn default() -> Self {
        Self {
            default_view: "details".into(),
            keep_folders_on_top: true,
            show_hidden: false,
            show_protected_os_files: false,
            show_extensions: true,
            warn_extension_change: true,
            show_checkboxes: false,
            show_item_info: false,
            show_icon_previews: true,
            always_show_icons: false,
            show_thumbnail_overlay: true,
            default_icon_size: "medium".into(),
            default_text_size: "medium".into(),
            default_grid_spacing: "normal".into(),
            relative_dates: true,
            calculate_folder_sizes: false,
            show_sync_notifications: true,
        }
    }
}

impl Default for PreviewSettings {
    fn default() -> Self {
        Self {
            quick_look_enabled: true,
            slideshow_interval_ms: default_slideshow_ms(),
            autoplay_videos: false,
            office_builtin_extraction: true,
            office_libreoffice_adapter: false,
            libreoffice_path: String::new(),
            thumbnail_cache_limit_mb: 512,
        }
    }
}

impl Default for SearchSettings {
    fn default() -> Self {
        Self {
            default_scope: "current-and-subfolders".into(),
            indexed_locations: Vec::new(),
            content_indexing: false,
            exclusion_patterns: vec![
                "$RECYCLE.BIN".into(),
                "System Volume Information".into(),
                "node_modules".into(),
                ".git".into(),
            ],
            keep_recent_searches: true,
            index_locations_enabled: true,
            battery_aware: false,
        }
    }
}

impl Default for RecentsSettings {
    fn default() -> Self {
        Self {
            track_recent_files: true,
        }
    }
}

impl Default for OperationSettings {
    fn default() -> Self {
        Self {
            background_notifications: false,
            os_notifications: false,
            preserve_timestamps: true,
            verify_copy: false,
        }
    }
}

impl Default for IntegrationSettings {
    fn default() -> Self {
        Self {
            shell_verbs_enabled: true,
            default_file_manager: false,
            terminal_override: String::new(),
            taskbar_progress: true,
            jump_list: true,
            flash_taskbar_on_completion: false,
        }
    }
}

impl Default for NearbyTransferSettings {
    fn default() -> Self {
        Self {
            discoverable: false,
            device_name: String::new(),
            save_to: "downloads".into(),
            allowed_devices: Vec::new(),
            device_id: String::new(),
        }
    }
}

impl Default for ActionsSettings {
    fn default() -> Self {
        Self {
            confirm_external_actions: true,
            custom_actions: Vec::new(),
        }
    }
}

impl Default for AdvancedSettings {
    fn default() -> Self {
        Self {
            log_level: "info".into(),
            redact_paths: false,
            debug_overlay: false,
        }
    }
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            channel: "stable".into(),
            auto_check: true,
            update_checks_enabled: true,
            repository: crate::DEFAULT_GITHUB_REPO.into(),
            last_checked_ms: None,
        }
    }
}

impl Default for ShellSettings {
    fn default() -> Self {
        Self {
            sidebar_width: default_sidebar_width(),
            sidebar_collapsed: false,
            preview_pane_width: default_preview_width(),
            details_pane_width: default_details_width(),
            preview_pane_open: false,
            details_pane_open: false,
            active_view: "details".into(),
            toolbar_items: default_toolbar_items(),
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            general: GeneralSettings::default(),
            appearance: AppearanceSettings::default(),
            sidebar: SidebarSettings::default(),
            views: ViewSettings::default(),
            preview: PreviewSettings::default(),
            search: SearchSettings::default(),
            recents: RecentsSettings::default(),
            operations: OperationSettings::default(),
            tags: TagsSettings::default(),
            integrations: IntegrationSettings::default(),
            nearby_transfer: NearbyTransferSettings::default(),
            actions: ActionsSettings::default(),
            advanced: AdvancedSettings::default(),
            updates: UpdateSettings::default(),
            shell: ShellSettings::default(),
            extras: ExtrasSettings::default(),
        }
    }
}

impl Settings {
    /// Parses JSON, applies schema migrations, then validates the result.
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        let value: serde_json::Value =
            serde_json::from_str(json).map_err(|e| format!("invalid JSON: {e}"))?;
        let settings = migrate_value(value)?;
        settings.validate()?;
        Ok(settings)
    }

    /// Serializes as pretty-printed JSON with a trailing newline.
    pub fn to_json_pretty(&self) -> Result<String, String> {
        let mut out = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        out.push('\n');
        Ok(out)
    }

    /// Validates every field range/enum. Returns an aggregated error message.
    pub fn validate(&self) -> Result<(), String> {
        let mut errors: Vec<String> = Vec::new();
        macro_rules! check_enum {
            ($field:expr, $value:expr, $allowed:expr $(,)?) => {{
                let allowed: &[&str] = $allowed;
                let value_str: &str = AsRef::<str>::as_ref($value);
                if !allowed.contains(&value_str) {
                    errors.push(format!(
                        "{} must be one of {} (got {:?})",
                        $field,
                        allowed.join(", "),
                        value_str
                    ));
                }
            }};
        }

        if self.schema_version != CURRENT_SCHEMA_VERSION {
            errors.push(format!(
                "schemaVersion must be {CURRENT_SCHEMA_VERSION} (got {})",
                self.schema_version
            ));
        }

        check_enum!(
            "general.keyboardPreset",
            &self.general.keyboard_preset,
            &["windows", "macos-style"]
        );
        check_enum!(
            "general.defaultLocation",
            &self.general.default_location,
            &["home", "desktop", "documents", "downloads"],
        );
        check_enum!(
            "general.newTabLocation",
            &self.general.new_tab_location,
            &["home", "desktop", "documents", "downloads"],
        );
        check_enum!(
            "general.newWindowLocation",
            &self.general.new_window_location,
            &["home", "desktop", "documents", "downloads"],
        );
        if !(200..=2000).contains(&self.general.spring_load_delay_ms) {
            errors.push("general.springLoadDelayMs must be within 200..=2000 ms".into());
        }
        if self.general.trash_auto_purge_days > 3650 {
            errors.push("general.trashAutoPurgeDays must be 0..=3650".into());
        }

        check_enum!(
            "appearance.theme",
            &self.appearance.theme,
            &["light", "dark", "system"]
        );
        check_enum!(
            "appearance.density",
            &self.appearance.density,
            &["comfortable", "compact"]
        );
        check_enum!(
            "appearance.reducedMotion",
            &self.appearance.reduced_motion,
            &["system", "reduce", "allow"]
        );
        check_enum!(
            "appearance.toolbarLabels",
            &self.appearance.toolbar_labels,
            &["auto", "always", "never"]
        );
        if !is_valid_accent(&self.appearance.accent) {
            errors.push("appearance.accent must be \"os\" or a #rrggbb hex color".into());
        }
        if !(0.75..=1.5).contains(&self.appearance.font_scale)
            || self.appearance.font_scale.is_nan()
        {
            errors.push("appearance.fontScale must be within 0.75..=1.5".into());
        }

        check_enum!(
            "views.defaultView",
            &self.views.default_view,
            &["icons", "tiles", "content", "list", "details", "columns", "rows", "gallery"],
        );
        if self.views.show_protected_os_files && !self.views.show_hidden {
            errors.push("views.showProtectedOsFiles requires views.showHidden".into());
        }
        check_enum!(
            "views.defaultIconSize",
            &self.views.default_icon_size,
            &["small", "medium", "large", "xlarge"]
        );
        check_enum!(
            "views.defaultTextSize",
            &self.views.default_text_size,
            &["small", "medium", "large"]
        );
        check_enum!(
            "views.defaultGridSpacing",
            &self.views.default_grid_spacing,
            &["compact", "normal", "wide"]
        );

        if !(500..=60_000).contains(&self.preview.slideshow_interval_ms) {
            errors.push("preview.slideshowIntervalMs must be within 500..=60000".into());
        }
        if !(32..=10_240).contains(&self.preview.thumbnail_cache_limit_mb) {
            errors.push("preview.thumbnailCacheLimitMb must be within 32..=10240".into());
        }
        // Executable paths later passed to Command::new must be single, bounded
        // paths without control characters (no arguments or newline injection).
        for (field, value) in [
            (
                "preview.libreofficePath",
                self.preview.libreoffice_path.as_str(),
            ),
            (
                "integrations.terminalOverride",
                self.integrations.terminal_override.as_str(),
            ),
        ] {
            if value.len() > 1024
                || value.chars().any(|ch| ch.is_control())
                || value.trim() != value
            {
                errors.push(format!(
                    "{field} must be a single program path (at most 1024 characters, no control characters or surrounding whitespace)"
                ));
            }
        }

        check_enum!(
            "search.defaultScope",
            &self.search.default_scope,
            &["current", "current-and-subfolders", "all-indexed"],
        );
        check_enum!(
            "nearbyTransfer.saveTo",
            &self.nearby_transfer.save_to,
            &["downloads", "documents", "desktop", "ask"],
        );
        if self.nearby_transfer.device_name.chars().count() > 80
            || self
                .nearby_transfer
                .device_name
                .chars()
                .any(|ch| ch.is_control())
        {
            errors.push("nearbyTransfer.deviceName must be at most 80 characters without control characters".into());
        }
        if self.nearby_transfer.device_id.len() > 100
            || self
                .nearby_transfer
                .device_id
                .chars()
                .any(|ch| ch.is_control())
        {
            errors.push("nearbyTransfer.deviceId is invalid".into());
        }
        for allowed in &self.nearby_transfer.allowed_devices {
            if allowed.trim().is_empty()
                || allowed.len() > 100
                || allowed.chars().any(|ch| ch.is_control())
            {
                errors.push("nearbyTransfer.allowedDevices contains an invalid device id".into());
                break;
            }
        }

        if let Err(message) = validate_sidebar_sections(&self.sidebar.section_order) {
            errors.push(format!("sidebar.sectionOrder: {message}"));
        }
        if let Err(message) = validate_toolbar_items(&self.shell.toolbar_items) {
            errors.push(format!("shell.toolbarItems: {message}"));
        }

        let mut action_ids = std::collections::BTreeSet::new();
        for action in &self.actions.custom_actions {
            if let Err(message) = action.validate() {
                errors.push(format!("actions.customActions: {message}"));
            }
            if !action_ids.insert(action.id.as_str()) {
                errors.push(format!("actions.customActions: duplicate id {}", action.id));
            }
        }
        check_enum!(
            "advanced.logLevel",
            &self.advanced.log_level,
            &["error", "info", "debug"]
        );
        check_enum!(
            "updates.channel",
            &self.updates.channel,
            &["stable", "beta"]
        );
        if !is_valid_repository(&self.updates.repository) {
            errors.push(
                "updates.repository must be empty or a GitHub owner/name (letters, digits, . _ -)"
                    .into(),
            );
        }

        if !(180..=520).contains(&self.shell.sidebar_width) {
            errors.push("shell.sidebarWidth must be within 180..=520".into());
        }
        if !(200..=720).contains(&self.shell.preview_pane_width) {
            errors.push("shell.previewPaneWidth must be within 200..=720".into());
        }
        if !(200..=720).contains(&self.shell.details_pane_width) {
            errors.push("shell.detailsPaneWidth must be within 200..=720".into());
        }
        check_enum!(
            "shell.activeView",
            &self.shell.active_view,
            &["icons", "tiles", "content", "list", "details", "columns", "rows", "gallery"],
        );

        check_enum!(
            "extras.iconTheme",
            &self.extras.icon_theme,
            &["system", "colorful", "monochrome"],
        );
        if self.extras.keybindings.len() > 100 {
            errors.push("extras.keybindings supports at most 100 overrides".into());
        }
        let mut binding_actions = std::collections::BTreeSet::new();
        for binding in &self.extras.keybindings {
            let action = binding.action.trim();
            if action.is_empty()
                || action.len() > 60
                || !action
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
            {
                errors.push("extras.keybindings contains an invalid action id".into());
                break;
            }
            if !binding_actions.insert(action.to_string()) {
                errors.push(format!(
                    "extras.keybindings contains duplicate action {action}"
                ));
                break;
            }
            let combo = binding.combo.trim();
            if combo.is_empty() || combo.len() > 80 || combo.chars().any(|ch| ch.is_control()) {
                errors.push(format!("extras.keybindings combo for {action} is invalid"));
                break;
            }
        }
        if self.extras.workspaces.len() > 20 {
            errors.push("extras.workspaces supports at most 20 workspaces".into());
        }
        let mut workspace_ids = std::collections::BTreeSet::new();
        for workspace in &self.extras.workspaces {
            if workspace.id.trim().is_empty()
                || workspace.id.len() > 60
                || !workspace
                    .id
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
            {
                errors.push("extras.workspaces contains an invalid id".into());
                break;
            }
            if !workspace_ids.insert(workspace.id.as_str()) {
                errors.push(format!("extras.workspaces duplicate id {}", workspace.id));
                break;
            }
            if workspace.name.trim().is_empty() || workspace.name.chars().count() > 80 {
                errors.push("extras.workspaces name must be 1..=80 characters".into());
                break;
            }
            if workspace.tabs.is_empty() || workspace.tabs.len() > 100 {
                errors.push("extras.workspaces must contain 1..=100 tabs".into());
                break;
            }
            if workspace.active_index >= workspace.tabs.len() {
                errors.push("extras.workspaces activeIndex is out of range".into());
                break;
            }
        }
        if self.extras.bookmarks.len() > 100 {
            errors.push("extras.bookmarks supports at most 100 bookmarks".into());
        }
        let mut bookmark_ids = std::collections::BTreeSet::new();
        for bookmark in &self.extras.bookmarks {
            if bookmark.id.trim().is_empty()
                || bookmark.id.len() > 60
                || !bookmark_ids.insert(bookmark.id.as_str())
            {
                errors.push("extras.bookmarks contains an invalid or duplicate id".into());
                break;
            }
            if bookmark.name.trim().is_empty() || bookmark.name.chars().count() > 120 {
                errors.push("extras.bookmarks name must be 1..=120 characters".into());
                break;
            }
        }
        if self.extras.view_presets.len() > 30 {
            errors.push("extras.viewPresets supports at most 30 presets".into());
        }
        let mut preset_ids = std::collections::BTreeSet::new();
        for preset in &self.extras.view_presets {
            if preset.id.trim().is_empty()
                || preset.id.len() > 60
                || !preset_ids.insert(preset.id.as_str())
            {
                errors.push("extras.viewPresets contains an invalid or duplicate id".into());
                break;
            }
            if preset.name.trim().is_empty() || preset.name.chars().count() > 80 {
                errors.push("extras.viewPresets name must be 1..=80 characters".into());
                break;
            }
            if ![
                "icons", "tiles", "content", "list", "details", "columns", "rows", "gallery",
            ]
            .contains(&preset.view_mode.as_str())
                || !["asc", "desc"].contains(&preset.sort_dir.as_str())
            {
                errors.push("extras.viewPresets has an invalid viewMode or sortDir".into());
                break;
            }
        }
        if self.extras.pinned_destinations.len() > 30 {
            errors.push("extras.pinnedDestinations supports at most 30 folders".into());
        }
        let mut destination_ids = std::collections::BTreeSet::new();
        for pin in &self.extras.pinned_destinations {
            if pin.id.trim().is_empty()
                || pin.id.len() > 60
                || !destination_ids.insert(pin.id.as_str())
            {
                errors.push("extras.pinnedDestinations contains an invalid or duplicate id".into());
                break;
            }
            if pin.name.trim().is_empty() || pin.name.chars().count() > 120 {
                errors.push("extras.pinnedDestinations name must be 1..=120 characters".into());
                break;
            }
            if pin.path.trim().is_empty()
                || pin.path.chars().count() > 1024
                || pin.path.contains('\0')
            {
                errors.push("extras.pinnedDestinations contains an invalid path".into());
                break;
            }
        }
        if self.extras.recent_destinations.len() > 12 {
            errors.push("extras.recentDestinations supports at most 12 folders".into());
        }
        for path in &self.extras.recent_destinations {
            if path.trim().is_empty() || path.chars().count() > 1024 || path.contains('\0') {
                errors.push("extras.recentDestinations contains an invalid path".into());
                break;
            }
        }

        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }

    /// Resets a named section ("all" or a section key such as "appearance",
    /// "shell", "views", ...) to defaults. Returns an error for unknown names.
    pub fn reset_section(&mut self, section: &str) -> Result<(), String> {
        let defaults = Settings::default();
        match section {
            "all" => *self = defaults,
            "general" => self.general = defaults.general,
            "appearance" => self.appearance = defaults.appearance,
            "sidebar" => self.sidebar = defaults.sidebar,
            "views" => self.views = defaults.views,
            "preview" => self.preview = defaults.preview,
            "search" => self.search = defaults.search,
            "recents" => self.recents = defaults.recents,
            "operations" => self.operations = defaults.operations,
            "tags" => self.tags = defaults.tags,
            "integrations" => self.integrations = defaults.integrations,
            "nearbyTransfer" => self.nearby_transfer = defaults.nearby_transfer,
            "actions" => self.actions = defaults.actions,
            "advanced" => self.advanced = defaults.advanced,
            "updates" => self.updates = defaults.updates,
            "shell" => self.shell = defaults.shell,
            "extras" => self.extras = defaults.extras,
            other => return Err(format!("unknown settings section: {other}")),
        }
        Ok(())
    }

    /// Returns a copy with path-like fields redacted for diagnostics export.
    pub fn redacted_for_export(&self) -> Settings {
        let mut copy = self.clone();
        copy.preview.libreoffice_path = redact_if_set(&copy.preview.libreoffice_path);
        copy.integrations.terminal_override = redact_if_set(&copy.integrations.terminal_override);
        copy.search.indexed_locations = copy
            .search
            .indexed_locations
            .iter()
            .map(|_| "<redacted>".to_string())
            .collect();
        copy
    }

    /// Returns a keyword -> section summary list used by the Settings UI.
    pub fn section_names() -> &'static [&'static str] {
        &[
            "general",
            "appearance",
            "sidebar",
            "views",
            "preview",
            "search",
            "recents",
            "operations",
            "tags",
            "integrations",
            "nearbyTransfer",
            "actions",
            "advanced",
            "updates",
            "shell",
            "extras",
        ]
    }
}

fn redact_if_set(value: &str) -> String {
    if value.trim().is_empty() {
        String::new()
    } else {
        "<redacted>".to_string()
    }
}

/// Validates a GitHub `owner/name` repository slug. Empty is allowed and means
/// "not configured" (release checks are skipped with a clear message).
pub fn is_valid_repository(repository: &str) -> bool {
    let trimmed = repository.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed != repository || trimmed.len() > 120 {
        return false;
    }
    let mut parts = trimmed.split('/');
    let (Some(owner), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    let valid_part = |part: &str| {
        !part.is_empty()
            && part.len() <= 60
            && part != "."
            && part != ".."
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    };
    valid_part(owner) && valid_part(name)
}

fn is_valid_accent(accent: &str) -> bool {
    if accent == "os" {
        return true;
    }
    let Some(hex) = accent.strip_prefix('#') else {
        return false;
    };
    hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Applies schema migrations to a raw JSON value and deserializes `Settings`.
///
/// * Missing/0 `schemaVersion` is treated as the unversioned draft (v0): the
///   version is set to 1 and missing fields fall back to defaults.
/// * A version newer than [`CURRENT_SCHEMA_VERSION`] is rejected.
pub fn migrate_value(mut value: serde_json::Value) -> Result<Settings, String> {
    let object = value
        .as_object_mut()
        .ok_or_else(|| "settings root must be a JSON object".to_string())?;

    let version = object
        .get("schemaVersion")
        .and_then(|v| v.as_u64())
        .or_else(|| object.get("schema_version").and_then(|v| v.as_u64()))
        .unwrap_or(0) as u32;

    if version > CURRENT_SCHEMA_VERSION {
        return Err(format!(
            "settings schema version {version} is newer than supported version {CURRENT_SCHEMA_VERSION}"
        ));
    }

    let mut current = version;
    while current < CURRENT_SCHEMA_VERSION {
        match current {
            0 => {
                // v0 (draft) -> v1: only the version marker was missing; serde
                // defaults fill every absent field.
                object.insert(
                    "schemaVersion".into(),
                    serde_json::Value::from(CURRENT_SCHEMA_VERSION),
                );
                object.remove("schema_version");
            }
            other => {
                return Err(format!(
                    "no migration registered from schema version {other}"
                ))
            }
        }
        current += 1;
    }

    // Older settings files only had `defaultLocation`; mirror it into the
    // separate new-tab/new-window locations when those fields are absent.
    if let Some(general) = value.get_mut("general").and_then(|g| g.as_object_mut()) {
        let legacy = general
            .get("defaultLocation")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        if let Some(legacy) = legacy {
            if !general.contains_key("newTabLocation") {
                general.insert(
                    "newTabLocation".into(),
                    serde_json::Value::String(legacy.clone()),
                );
            }
            if !general.contains_key("newWindowLocation") {
                general.insert(
                    "newWindowLocation".into(),
                    serde_json::Value::String(legacy),
                );
            }
        }
    }

    // Older builds shipped the wrong GitHub owner as the default update
    // repository. Remap only those known default slugs; custom repositories
    // chosen by the user are preserved.
    if let Some(updates) = value.get_mut("updates").and_then(|u| u.as_object_mut()) {
        let repository = updates
            .get("repository")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        if repository.as_deref().is_some_and(|repo| {
            repo.eq_ignore_ascii_case("rajatmalik/kestrel")
                || repo.eq_ignore_ascii_case("rajatmalik/explorer-2")
        }) {
            updates.insert(
                "repository".into(),
                serde_json::Value::String(crate::DEFAULT_GITHUB_REPO.into()),
            );
        }
    }

    let mut settings =
        serde_json::from_value::<Settings>(value).map_err(|e| format!("invalid settings: {e}"))?;
    // Existing v1 files shipped without the explorer file actions in their
    // default toolbar list; upgrade only the untouched default list so custom
    // user layouts are preserved.
    settings.shell.toolbar_items = migrate_legacy_toolbar_items(&settings.shell.toolbar_items);
    Ok(settings)
}

/// Small helper for computing a section map (kept for future settings search).
pub fn section_map(settings: &Settings) -> BTreeMap<String, serde_json::Value> {
    let mut map = BTreeMap::new();
    if let Ok(serde_json::Value::Object(obj)) = serde_json::to_value(settings) {
        for (k, v) in obj {
            if k != "schemaVersion" {
                map.insert(k, v);
            }
        }
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_catalogue_and_validate() {
        let s = Settings::default();
        assert_eq!(s.schema_version, 1);
        assert_eq!(s.general.keyboard_preset, default_keyboard_preset());
        assert_eq!(s.general.spring_load_delay_ms, 600);
        assert_eq!(s.general.trash_auto_purge_days, 30);
        assert_eq!(s.appearance.theme, "system");
        assert_eq!(s.appearance.density, "comfortable");
        assert!(s.views.show_extensions);
        assert!(!s.views.show_hidden);
        assert!(!s.search.content_indexing);
        assert!(!s.nearby_transfer.discoverable);
        assert_eq!(s.advanced.log_level, "info");
        assert_eq!(s.shell.sidebar_width, 260);
        s.validate().unwrap();
    }

    #[test]
    fn json_round_trip_is_stable() {
        let s = Settings::default();
        let json = s.to_json_pretty().unwrap();
        assert!(json.ends_with('\n'));
        let back = Settings::from_json_str(&json).unwrap();
        assert_eq!(s, back);
    }

    #[test]
    fn validation_rejects_out_of_range_and_bad_enums() {
        let mut s = Settings::default();
        s.appearance.theme = "neon".into();
        s.appearance.accent = "#12".into();
        s.appearance.font_scale = 9.0;
        s.shell.sidebar_width = 10;
        s.general.spring_load_delay_ms = 50;
        s.views.show_protected_os_files = true;
        s.views.show_hidden = false;
        s.preview.slideshow_interval_ms = 10;
        let err = s.validate().unwrap_err();
        assert!(err.contains("appearance.theme"));
        assert!(err.contains("appearance.accent"));
        assert!(err.contains("appearance.fontScale"));
        assert!(err.contains("shell.sidebarWidth"));
        assert!(err.contains("general.springLoadDelayMs"));
        assert!(err.contains("views.showProtectedOsFiles"));
        assert!(err.contains("preview.slideshowIntervalMs"));
    }

    #[test]
    fn accepts_hex_accents_and_os_accent() {
        let mut s = Settings::default();
        for accent in ["os", "#2563eb", "#ABCDEF"] {
            s.appearance.accent = accent.into();
            s.validate().unwrap();
        }
        for accent in ["#12345", "2563eb", "#gggggg"] {
            s.appearance.accent = accent.into();
            assert!(s.validate().is_err(), "{accent} should be rejected");
        }
    }

    #[test]
    fn migrates_legacy_default_update_repository() {
        for old in ["rajatmalik/kestrel", "rajatmalik/explorer-2"] {
            let json = format!(r#"{{"schemaVersion":1,"updates":{{"repository":"{old}"}}}}"#);
            let parsed = Settings::from_json_str(&json).unwrap();
            assert_eq!(parsed.updates.repository, crate::DEFAULT_GITHUB_REPO);
        }
        let custom = r#"{"schemaVersion":1,"updates":{"repository":"someone/custom"}}"#;
        let parsed = Settings::from_json_str(custom).unwrap();
        assert_eq!(parsed.updates.repository, "someone/custom");
    }

    #[test]
    fn migrates_unversioned_v0_payload() {
        let v0 = r#"{
            "appearance": { "theme": "dark" },
            "shell": { "sidebarWidth": 300 }
        }"#;
        let s = Settings::from_json_str(v0).unwrap();
        assert_eq!(s.schema_version, 1);
        assert_eq!(s.appearance.theme, "dark");
        assert_eq!(s.shell.sidebar_width, 300);
        // Untouched fields fall back to defaults.
        assert_eq!(s.general.keyboard_preset, default_keyboard_preset());
        assert_eq!(s.appearance.density, "comfortable");
    }

    #[test]
    fn rejects_newer_schema_and_non_object() {
        let newer = r#"{ "schemaVersion": 99 }"#;
        let err = Settings::from_json_str(newer).unwrap_err();
        assert!(err.contains("newer than supported"));
        assert!(Settings::from_json_str("[]").is_err());
        assert!(Settings::from_json_str("{ not json").is_err());
    }

    #[test]
    fn reset_section_restores_only_that_section() {
        let mut s = Settings::default();
        s.appearance.theme = "dark".into();
        s.appearance.density = "compact".into();
        s.shell.sidebar_width = 400;
        s.reset_section("appearance").unwrap();
        assert_eq!(s.appearance.theme, "system");
        assert_eq!(s.appearance.density, "comfortable");
        assert_eq!(s.shell.sidebar_width, 400);
        s.reset_section("all").unwrap();
        assert_eq!(s.shell.sidebar_width, 260);
        assert!(s.reset_section("nope").is_err());
    }

    #[test]
    fn redacted_export_hides_paths() {
        let mut s = Settings::default();
        s.preview.libreoffice_path = r"C:\Program Files\LibreOffice\soffice.exe".into();
        s.integrations.terminal_override = "wt.exe".into();
        s.search.indexed_locations = vec![r"C:\Users\Alex".into()];
        let r = s.redacted_for_export();
        assert_eq!(r.preview.libreoffice_path, "<redacted>");
        assert_eq!(r.integrations.terminal_override, "<redacted>");
        assert_eq!(r.search.indexed_locations, vec!["<redacted>".to_string()]);
        // Original untouched.
        assert!(s.preview.libreoffice_path.contains("LibreOffice"));
    }

    #[test]
    fn legacy_update_settings_ignore_retired_auto_download_flag() {
        // Older builds persisted `autoDownload: true`; loading must stay
        // compatible, while updates now always wait for an explicit click.
        let mut value = serde_json::to_value(Settings::default()).unwrap();
        value["updates"]["autoDownload"] = serde_json::Value::Bool(true);
        let parsed: Settings = serde_json::from_value(value).unwrap();
        assert!(parsed.updates.auto_check);
        assert!(parsed.updates.update_checks_enabled);
    }

    #[test]
    fn migrates_legacy_default_toolbar_items_to_explorer_actions() {
        let mut value = serde_json::to_value(Settings::default()).unwrap();
        value["shell"]["toolbarItems"] = serde_json::json!(crate::phase12::LEGACY_TOOLBAR_ITEM_IDS
            .iter()
            .map(|id| (*id).to_string())
            .collect::<Vec<_>>());
        let parsed = migrate_value(value).unwrap();
        for expected in ["cut", "copy", "paste", "rename", "delete"] {
            assert!(parsed
                .shell
                .toolbar_items
                .iter()
                .any(|item| item == expected));
        }

        // A customized legacy layout is preserved as-is (users can add the new
        // actions from Settings → Toolbar).
        let mut custom = serde_json::to_value(Settings::default()).unwrap();
        custom["shell"]["toolbarItems"] = serde_json::json!(["settings", "new"]);
        let preserved = migrate_value(custom).unwrap();
        assert_eq!(preserved.shell.toolbar_items, vec!["settings", "new"]);
    }

    #[test]
    fn validates_update_repository_slug() {
        let mut s = Settings::default();
        assert_eq!(s.updates.repository, crate::DEFAULT_GITHUB_REPO);
        assert!(s.updates.auto_check);
        assert!(s.updates.update_checks_enabled);
        for valid in ["", "malikrajat/kestrel", "owner/repo.js", "a_b/c-d"] {
            s.updates.repository = valid.into();
            s.validate()
                .unwrap_or_else(|e| panic!("{valid} should be valid: {e}"));
        }
        for invalid in [
            "owner",
            "owner/repo/extra",
            "/repo",
            "owner/",
            "own er/repo",
            " owner/repo",
            "owner/repo?x=1",
        ] {
            s.updates.repository = invalid.into();
            assert!(s.validate().is_err(), "{invalid} should be rejected");
        }
    }

    #[test]
    fn validates_executable_path_settings() {
        let mut s = Settings::default();
        s.preview.libreoffice_path = r"C:\Program Files\LibreOffice\soffice.exe".into();
        s.integrations.terminal_override = "/usr/bin/kitty".into();
        s.validate().unwrap();
        s.integrations.terminal_override.clear();
        s.validate().unwrap();

        for bad in [
            "notepad.exe\n--flag",
            "  /usr/bin/kitty  ",
            &"a".repeat(1025),
            "tool\0name",
        ] {
            let mut candidate = Settings::default();
            candidate.integrations.terminal_override = bad.into();
            assert!(
                candidate.validate().is_err(),
                "terminalOverride {bad:?} should be rejected"
            );
            let mut candidate = Settings::default();
            candidate.preview.libreoffice_path = bad.into();
            assert!(
                candidate.validate().is_err(),
                "libreofficePath {bad:?} should be rejected"
            );
        }
    }

    #[test]
    fn validates_pinned_and_recent_destinations() {
        let mut s = Settings::default();
        s.extras.pinned_destinations.push(DestinationPin {
            id: "pin-1".into(),
            name: "Archive".into(),
            path: "/home/user/Archive".into(),
        });
        s.extras
            .recent_destinations
            .push("/home/user/Projects".into());
        s.validate().unwrap();

        let mut bad_pin = s.clone();
        bad_pin.extras.pinned_destinations[0].name = "   ".into();
        assert!(bad_pin.validate().is_err());

        let mut duplicate = s.clone();
        duplicate
            .extras
            .pinned_destinations
            .push(s.extras.pinned_destinations[0].clone());
        assert!(duplicate.validate().is_err());

        let mut too_many_recent = s.clone();
        too_many_recent.extras.recent_destinations =
            (0..13).map(|index| format!("/tmp/{index}")).collect();
        assert!(too_many_recent.validate().is_err());

        // Older settings without the new fields deserialize with defaults.
        let mut value = serde_json::to_value(Settings::default()).unwrap();
        value["extras"]
            .as_object_mut()
            .unwrap()
            .remove("pinnedDestinations");
        value["extras"]
            .as_object_mut()
            .unwrap()
            .remove("recentDestinations");
        let parsed: Settings = serde_json::from_value(value).unwrap();
        assert!(parsed.extras.pinned_destinations.is_empty());
        assert!(parsed.extras.recent_destinations.is_empty());
    }

    #[test]
    fn section_map_lists_sections() {
        let map = section_map(&Settings::default());
        assert!(map.contains_key("appearance"));
        assert!(!map.contains_key("schemaVersion"));
        assert_eq!(Settings::section_names().len(), 16);
    }
}
