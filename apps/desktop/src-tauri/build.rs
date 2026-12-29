#[cfg(windows)]
const WINDOWS_MANIFEST_TEMPLATE: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity type="win32" name="app.kestrel.desktop" version="{{VERSION}}" processorArchitecture="*" />
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <!-- Windows 10 / Windows 11 -->
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}" />
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
      <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
    </windowsSettings>
  </application>
</assembly>
"#;

/// Derives the four-part Windows assembly version from `CARGO_PKG_VERSION`
/// instead of duplicating the application version in this file.
#[cfg(windows)]
fn windows_manifest() -> String {
    let mut parts: Vec<String> = env!("CARGO_PKG_VERSION")
        .split('.')
        .map(str::to_string)
        .collect();
    while parts.len() < 4 {
        parts.push("0".to_string());
    }
    let version = parts[..4].join(".");
    WINDOWS_MANIFEST_TEMPLATE.replace("{{VERSION}}", &version)
}

fn main() {
    let attributes = tauri_build::Attributes::new();
    #[cfg(windows)]
    let attributes = attributes
        .windows_attributes(tauri_build::WindowsAttributes::new().app_manifest(windows_manifest()));
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
