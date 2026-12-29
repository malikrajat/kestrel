//! Read-only Git working-copy context for the browser UI.
//!
//! The parsing lives in the Tauri-free `kestrel-core::vcs` module. This thin
//! command validates the local folder path and runs the scan off the async
//! runtime's caller thread so a large `.git/index` never blocks the webview.

use std::path::PathBuf;

use kestrel_core::{KestrelError, VcsContext};
use tauri::command;

#[command]
pub async fn get_vcs_context(path: String) -> Result<Option<VcsContext>, KestrelError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input("A folder path is required."));
    }
    if trimmed.contains("://") || trimmed.starts_with("kestrel:") {
        return Err(KestrelError::invalid_input(
            "Working-copy status is only available for local folders.",
        ));
    }
    let folder = PathBuf::from(trimmed);
    tauri::async_runtime::spawn_blocking(move || kestrel_core::vcs::inspect(&folder))
        .await
        .map_err(|error| {
            KestrelError::internal("Working-copy status could not be read.")
                .with_detail(error.to_string())
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn rejects_empty_and_non_local_paths() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            assert!(get_vcs_context(String::new()).await.is_err());
            assert!(get_vcs_context("  ".to_string()).await.is_err());
            assert!(get_vcs_context("kestrel://archive/x.zip".to_string())
                .await
                .is_err());
            assert!(get_vcs_context("file:///tmp/x".to_string()).await.is_err());
        });
    }

    #[test]
    fn returns_none_for_a_plain_folder_and_context_for_a_repo() {
        let temp = tempfile::tempdir().unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let plain = temp.path().join("plain");
            fs::create_dir_all(&plain).unwrap();
            let context = get_vcs_context(plain.to_string_lossy().into_owned())
                .await
                .unwrap();
            assert!(context.is_none());

            let repo = temp.path().join("repo");
            fs::create_dir_all(repo.join(".git/rebase-merge")).unwrap();
            fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
            fs::write(
                repo.join(".git/rebase-merge/head-name"),
                "refs/heads/main\n",
            )
            .unwrap();
            fs::write(repo.join(".git/rebase-merge/msgnum"), "1\n").unwrap();
            fs::write(repo.join(".git/rebase-merge/end"), "4\n").unwrap();
            let context = get_vcs_context(repo.to_string_lossy().into_owned())
                .await
                .unwrap()
                .expect("repository context");
            assert_eq!(context.branch, "main");
            assert_eq!(context.operation.as_deref(), Some("rebase"));
            assert_eq!(context.operation_step, Some(1));
            assert_eq!(context.operation_total, Some(4));
            assert_eq!(context.conflict_count, 0);
        });
    }
}
