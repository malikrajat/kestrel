//! Owner-directed offline-hardening guard tests: lock the webview CSP,
//! capabilities and network code locations so future changes cannot silently
//! reopen remote access or add background network calls.

use std::path::{Path, PathBuf};

const TAURI_CONF: &str = include_str!("../tauri.conf.json");
const CAPABILITIES: &str = include_str!("../capabilities/default.json");
const MANIFEST: &str = include_str!("../Cargo.toml");

#[test]
fn startup_windows_are_created_hidden_with_a_painted_background() {
    let conf: serde_json::Value = serde_json::from_str(TAURI_CONF).unwrap();
    let main = &conf["app"]["windows"][0];
    assert_eq!(main["label"], "main");
    assert_eq!(main["visible"], serde_json::Value::Bool(false));
    assert_eq!(main["focus"], serde_json::Value::Bool(false));
    assert_eq!(main["backgroundColor"], "#e7e9ed");

    let macos: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
    let mac_main = &macos["app"]["windows"][0];
    assert_eq!(mac_main["label"], "main");
    assert_eq!(mac_main["visible"], serde_json::Value::Bool(false));
    assert_eq!(mac_main["focus"], serde_json::Value::Bool(false));
    assert_eq!(mac_main["backgroundColor"], "#e7e9ed");
}

#[test]
fn production_csp_blocks_remote_content_and_network_origins() {
    let conf: serde_json::Value = serde_json::from_str(TAURI_CONF).unwrap();
    let csp = conf["app"]["security"]["csp"].as_str().unwrap();
    for directive in [
        "default-src 'self'",
        "script-src 'self'",
        "connect-src ipc: http://ipc.localhost",
        "worker-src 'self'",
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
        "manifest-src 'none'",
    ] {
        assert!(
            csp.contains(directive),
            "production CSP is missing `{directive}`: {csp}"
        );
    }
    // Only Tauri's local IPC/asset pseudo-origins are allowed in the app; no
    // remote http(s) origins and no wildcards may appear anywhere in the CSP.
    let scrubbed = csp
        .replace("http://ipc.localhost", "")
        .replace("http://asset.localhost", "");
    assert!(
        !scrubbed.contains("http://"),
        "unexpected http origin in CSP: {csp}"
    );
    assert!(
        !scrubbed.contains("https://"),
        "unexpected https origin in CSP: {csp}"
    );
    assert!(
        !csp.contains('*'),
        "wildcards are not allowed in CSP: {csp}"
    );
    assert_eq!(
        conf["app"]["security"]["freezePrototype"],
        serde_json::Value::Bool(true)
    );
    assert!(conf["app"]["security"]
        .get("dangerousDisableAssetCspModification")
        .is_none());
}

#[test]
fn webview_capabilities_expose_only_core_window_apis() {
    let caps: serde_json::Value = serde_json::from_str(CAPABILITIES).unwrap();
    let permissions = caps["permissions"].as_array().unwrap();
    assert!(!permissions.is_empty());
    for permission in permissions {
        let name = permission.as_str().unwrap();
        assert!(
            name == "core:default" || name.starts_with("core:window:"),
            "unexpected webview permission `{name}`"
        );
    }
    // No generic filesystem, shell, http, process, dialog or clipboard plugins
    // may be granted to the webview.
    for forbidden in [
        "\"fs:",
        "\"shell:",
        "\"http:",
        "\"process:",
        "\"dialog:",
        "\"clipboard:",
    ] {
        assert!(
            !CAPABILITIES.contains(forbidden),
            "capability file grants `{forbidden}`"
        );
    }
}

#[test]
fn desktop_shell_does_not_expose_keyring_ipc_or_manual_cmd_wrappers() {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let lib_rs = std::fs::read_to_string(manifest_dir.join("src/lib.rs")).unwrap();
    for command in [
        "commands::secret_store",
        "commands::secret_lookup",
        "commands::secret_delete",
    ] {
        assert!(
            !lib_rs.contains(command),
            "keyring command `{command}` must not be registered for the webview"
        );
    }
    for rel in ["src/developer.rs", "src/phase12.rs"] {
        let text = std::fs::read_to_string(manifest_dir.join(rel)).unwrap();
        assert!(
            !text.contains(r#"args(["/D", "/S", "/C"]"#),
            "{rel} must not wrap process launches in cmd.exe /D /S /C"
        );
    }
    let phase6_win = manifest_dir.join("../../../crates/kestrel-platform-win/src/phase6_win.rs");
    if phase6_win.is_file() {
        let text = std::fs::read_to_string(phase6_win).unwrap();
        assert!(
            !text.contains("launch_command_template(app_id"),
            "Windows open_with_app must validate app ids against open_with_apps"
        );
    }
}

#[test]
fn custom_action_shell_mode_stays_explicit_opt_in() {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let core_phase12 =
        std::fs::read_to_string(manifest_dir.join("../../../crates/kestrel-core/src/phase12.rs"))
            .unwrap();
    // The core shell wrapper must remain gated on the definition's explicit
    // shell_mode flag and keep both platform wrappers visible for review.
    assert!(core_phase12.contains("if shell_mode {"));
    assert!(core_phase12.contains("cmd.exe"));
    assert!(core_phase12.contains("/bin/sh"));
    // The desktop shell must not flip shell_mode on for user-provided or
    // imported custom actions.
    let shell_phase12 = std::fs::read_to_string(manifest_dir.join("src/phase12.rs")).unwrap();
    let shell_production = shell_phase12
        .split("#[cfg(test)]")
        .next()
        .expect("phase12 production source");
    assert!(!shell_production.contains("shell_mode = true"));
    assert!(!shell_production.contains("shell_mode: true"));
    // Common Tauri modules must not embed a raw cmd.exe wrapper.
    for rel in ["src/commands.rs", "src/phase14.rs", "src/phase15.rs"] {
        let text = std::fs::read_to_string(manifest_dir.join(rel)).unwrap();
        assert!(
            !text.contains("cmd.exe /C") && !text.contains("cmd.exe /D /S /C"),
            "{rel} must not embed a raw cmd.exe wrapper"
        );
    }
}

#[test]
fn desktop_manifest_does_not_enable_tauri_devtools() {
    assert!(
        !MANIFEST.contains("devtools"),
        "release builds must not enable Tauri devtools"
    );
}

fn collect_rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if matches!(name, "target" | "node_modules" | "gen") {
                continue;
            }
            collect_rust_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

#[test]
fn network_code_stays_confined_to_updates_and_nearby_transfer() {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));

    // Desktop shell: only updates.rs may use the HTTP client; no other module
    // opens sockets (Nearby Transfer lives in kestrel-transfer).
    let shell_src = manifest_dir.join("src");
    let mut shell_files = Vec::new();
    collect_rust_files(&shell_src, &mut shell_files);
    assert!(!shell_files.is_empty());
    for path in &shell_files {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name == "security_tests.rs" {
            continue;
        }
        let text = std::fs::read_to_string(path).unwrap();
        if name != "updates.rs" {
            for needle in [
                "minreq::get",
                "TcpListener::bind",
                "UdpSocket::bind",
                "TcpStream::connect",
            ] {
                assert!(
                    !text.contains(needle),
                    "{} contains direct network call `{needle}` outside updates.rs",
                    path.display()
                );
            }
        }
    }
    let updates = std::fs::read_to_string(shell_src.join("updates.rs")).unwrap();
    assert!(updates.contains("minreq::get"));
    assert!(!updates.contains("TcpStream::connect"));

    // Workspace crates: only the opt-in Nearby Transfer node may bind/listen
    // or connect sockets. Platform crates go through OS APIs / helper tools.
    let crates_dir = manifest_dir.join("../../../crates");
    if crates_dir.is_dir() {
        let mut crate_files = Vec::new();
        collect_rust_files(&crates_dir, &mut crate_files);
        for path in &crate_files {
            let allowed = path.ends_with("kestrel-transfer/src/node.rs");
            if allowed {
                continue;
            }
            let text = std::fs::read_to_string(path).unwrap();
            for needle in [
                "minreq::",
                "tokio::net::",
                "TcpListener::bind",
                "UdpSocket::bind",
                "TcpStream::connect",
            ] {
                assert!(
                    !text.contains(needle),
                    "{} contains socket/network code `{needle}` outside kestrel-transfer",
                    path.display()
                );
            }
        }
    }
}
