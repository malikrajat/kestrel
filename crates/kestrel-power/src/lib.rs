//! Phase 14 post-1.0 power features (Tauri-free).
//!
//! Everything here is synchronous filesystem/process work so the desktop
//! shell can run it on blocking worker threads while core crates stay free of
//! Tauri dependencies.

pub mod advanced_quick_actions;
pub mod batch_rename;
pub mod checksums;
pub mod disk_usage;
pub mod duplicates;
pub mod file_split;
pub mod folder_compare;
pub mod pdf_ops;
pub mod plugins;
pub mod secure_delete;
pub mod undo_store;

pub mod phase14_types {
    //! Shared DTOs re-exported at the crate root for convenience.
    pub use crate::advanced_quick_actions::*;
    pub use crate::batch_rename::*;
    pub use crate::checksums::*;
    pub use crate::disk_usage::*;
    pub use crate::duplicates::*;
    pub use crate::file_split::*;
    pub use crate::folder_compare::*;
    pub use crate::pdf_ops::*;
    pub use crate::plugins::*;
    pub use crate::secure_delete::*;
    pub use crate::undo_store::*;
}

pub use advanced_quick_actions::*;
pub use batch_rename::*;
pub use checksums::*;
pub use disk_usage::*;
pub use duplicates::*;
pub use file_split::*;
pub use folder_compare::*;
pub use pdf_ops::*;
pub use plugins::*;
pub use secure_delete::*;
pub use undo_store::*;
