#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Phase 5 elevated helper mode: the same executable runs a single
    // validated privileged operation without starting the UI or Tauri runtime.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(position) = args.iter().position(|arg| arg == "--elevated-helper") {
        let spec = args.get(position + 1).map(String::as_str);
        std::process::exit(kestrel_ops::run_helper_cli(spec));
    }
    // Phase 9 isolated shell-menu helper: runs a single enumeration/invocation
    // without starting the UI or Tauri runtime (a bad shell extension can only
    // crash or hang this disposable process).
    if let Some(position) = args.iter().position(|arg| arg == "--shell-helper") {
        let request = args.get(position + 1).map(String::as_str).unwrap_or("");
        let response = args.get(position + 2).map(String::as_str).unwrap_or("");
        std::process::exit(kestrel_desktop_lib::run_shell_helper(request, response));
    }
    // Phase 15.1 read-only elevated volume scan helper: enumerates physical
    // disks/partitions as Administrator/root and writes a JSON result, without
    // starting the UI or Tauri runtime.
    if let Some(position) = args.iter().position(|arg| arg == "--volume-scan-helper") {
        let out_path = args.get(position + 1).map(String::as_str).unwrap_or("");
        std::process::exit(kestrel_desktop_lib::run_volume_scan_helper(out_path));
    }
    // Phase 15.2 out-of-process volume read helper (APFS/HFS+ pure decoder
    // over stdio block callbacks). Never opens device paths itself.
    if args.iter().any(|arg| arg == "--volume-read-helper") {
        std::process::exit(kestrel_desktop_lib::run_volume_read_helper());
    }
    // Phase 15.2 on-demand elevated broker helper: serves one bounded volume
    // session over the app's private endpoint and exits when it closes.
    if let Some(position) = args.iter().position(|arg| arg == "--volume-broker-helper") {
        let endpoint = args.get(position + 1).map(String::as_str).unwrap_or("");
        let token = args.get(position + 2).map(String::as_str).unwrap_or("");
        std::process::exit(kestrel_desktop_lib::run_volume_broker_helper(
            endpoint, token,
        ));
    }
    // Background shortcut helper: owns Win+Shift+E and launches the normal UI
    // without creating a window. It stays alive after the app window closes.
    if args.iter().any(|arg| arg == "--hotkey-daemon") {
        std::process::exit(kestrel_desktop_lib::run_hotkey_daemon());
    }
    kestrel_desktop_lib::run();
}
