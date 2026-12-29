//! Core domain types for Kestrel.
//!
//! This crate is deliberately independent of Tauri and of any UI framework so
//! that the domain model, error envelope and provider contracts can be reused
//! by every backend crate and tested in isolation.

pub mod clipboard;
pub mod entry;
pub mod error;
pub mod features;
pub mod file_uri;
pub mod ids;
pub mod links;
pub mod location;
pub mod path_rules;
pub mod paths;
pub mod phase10;
pub mod phase12;
pub mod phase14;
pub mod platform;
pub mod provider;
pub mod settings;
pub mod trash;
pub mod vcs;

pub use clipboard::ClipboardPayload;
pub use entry::{Entry, EntryKind};
pub use error::{ErrorCode, ErrorEnvelope, KestrelError};
pub use features::{FileIdentity, NewTemplate, OpenWithApp};
pub use ids::{ItemId, RequestId};
pub use links::{CreateLinkRequest, LinkItem, LinkKind};
pub use location::{LocationRef, ProviderKind};
pub use path_rules::{standard_location, standard_locations, StandardLocation};
pub use paths::{restrict_dir_permissions, restrict_file_permissions, AppPaths};
pub use phase10::{
    CloudFileStatus, CloudPreferences, CloudProviderAction, CloudRoot, ComputerOverview,
    CustomCloudRoot, DriveInfo, DriveToolInfo, NetworkConnection, NetworkConnectionRequest,
    NetworkDiscovery, NetworkResource, PortableDeviceInfo, PortableDevicesInfo, RecentServer,
};
pub use phase12::{
    ActionResult, BuiltinActionInfo, CustomActionCatalog, CustomActionDefinition, FileHashResult,
    PlannedInvocation, SettingsTransferResult,
};
pub use platform::{
    DefaultFileManagerStatus, DesktopEntryStatus, IconImage, IconOverlay, IntegrationBackup,
    MountInfo, OpenTerminalResult, PlatformCapabilities, PlatformIntegration, RecentDocument,
    RootInfo, ShareResult, ShellExtensionStatus, ShellMenuResponse, ShellVerb, SystemAppearance,
    TerminalInfo, WslDiscovery, WslDistro, WslPath,
};
pub use provider::{Capabilities, ListRequest, Provider, WatchEvent, WatchEventKind, WatchHandle};
pub use settings::{Settings, UpdateSettings};
pub use trash::TrashEntry;
pub use vcs::{VcsContext, VcsEntry, VcsEntryKind, VcsEntryStatus};

/// Application product name shared by the backend and diagnostics.
pub const APP_NAME: &str = "Kestrel";

/// Application version reported by the backend and shown in About/diagnostics.
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Bundle identifier used for config/data paths and OS registration.
pub const BUNDLE_ID: &str = "app.kestrel.desktop";

/// Developer credit shown in About, error reports and diagnostics.
pub const DEVELOPER_NAME: &str = "Rajat Malik";

/// Developer portfolio link (About, error reports and diagnostics).
pub const PORTFOLIO_URL: &str = "https://rajatmalik.dev";

/// Product website (About, store listings, metadata and documentation).
pub const WEBSITE_URL: &str = "https://kestrel.rajatmalik.dev";

/// Global keyboard shortcut that opens or focuses Kestrel on Windows.
pub const GLOBAL_OPEN_SHORTCUT: &str = "Win+Shift+E";

/// SPDX license identifier for the application.
pub const LICENSE_NAME: &str = "MIT";

/// Default GitHub repository (`owner/name`) used for release notifications.
/// Owners can override it in Settings → About & Updates without rebuilding.
pub const DEFAULT_GITHUB_REPO: &str = "malikrajat/kestrel";
