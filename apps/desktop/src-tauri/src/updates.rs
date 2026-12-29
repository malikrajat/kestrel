//! GitHub release detection, verified downloads and installer launch
//! (owner-directed release-readiness slice: automatic update notification).
//!
//! Design constraints:
//! * No telemetry: the only network requests go to the public GitHub Releases
//!   API/asset URLs for the configured repository, and only when the user
//!   enabled update checks (or explicitly pressed "Check for updates").
//! * Everything that touches disk or the network runs off the UI thread from
//!   the command layer (`spawn_blocking`).
//! * Downloads are capped in size, written to a temp file, integrity-checked
//!   (GitHub `digest` SHA-256 when published + exact byte count) and only then
//!   moved into the app's `updates/` folder. Installers are never launched
//!   without an explicit frontend command.
//! * Store-packaged installs (MSIX under `WindowsApps`) are updated through the
//!   Microsoft Store; the UI shows "Open Microsoft Store" instead of trying to
//!   self-update a read-only package.

use kestrel_core::{AppPaths, ErrorCode, KestrelError, UpdateSettings};
use parking_lot::Mutex;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const USER_AGENT: &str = concat!("Kestrel/", env!("CARGO_PKG_VERSION"));
const GITHUB_API_BASE: &str = "https://api.github.com";
const API_TIMEOUT_SECS: u64 = 15;
const DOWNLOAD_TIMEOUT_SECS: u64 = 180;
const MAX_API_BYTES: u64 = 2 * 1024 * 1024;
/// Upper bound for an update artifact (MSIX/MSI/AppImage are far smaller).
pub const MAX_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
const UPDATE_EVENT: &str = "update-download-progress";

// ---------------------------------------------------------------------------
// Public DTOs (mirrored in apps/desktop/src/lib/ipc/types.ts)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAsset {
    pub name: String,
    pub url: String,
    pub size_bytes: u64,
    pub sha256: Option<String>,
    /// msix | msixbundle | msi | exe | appimage | deb | rpm | other
    pub kind: String,
    pub recommended: bool,
    /// Detached Ed25519 signature over the artifact's raw SHA-256 digest
    /// (present only for platforms covered by a verified signed manifest).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub tag: String,
    pub name: String,
    pub notes: String,
    pub release_url: String,
    pub published_at: Option<String>,
    pub prerelease: bool,
    pub asset: Option<UpdateAsset>,
    pub assets: Vec<UpdateAsset>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    /// update_available | up_to_date | not_configured
    pub status: String,
    pub current_version: String,
    pub channel: String,
    pub repository: String,
    pub checked_at_ms: i64,
    pub update: Option<UpdateInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadResult {
    pub path: String,
    pub version: String,
    pub file_name: String,
    pub bytes: u64,
    pub sha256: String,
    pub digest_verified: bool,
    /// True when the downloaded artifact's Ed25519 signature (embedded in a
    /// verified signed update manifest) was checked against the built-in key.
    pub signature_verified: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    pub received: u64,
    pub total: Option<u64>,
    pub percent: Option<u32>,
    pub file_name: String,
    /// downloading | verifying | ready
    pub phase: String,
}

// ---------------------------------------------------------------------------
// GitHub API wire types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub struct GithubRelease {
    #[serde(default)]
    pub tag_name: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub html_url: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    #[serde(default)]
    pub assets: Vec<GithubAsset>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GithubAsset {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub browser_download_url: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub digest: Option<String>,
}

#[derive(Debug, Clone)]
pub struct FetchedResponse {
    pub status: u16,
    pub body: Vec<u8>,
}

/// Minimal HTTP fetch abstraction so update parsing can be unit-tested
/// without touching the network.
pub trait ReleaseFetcher: Send + Sync {
    fn fetch(
        &self,
        url: &str,
        timeout_secs: u64,
        max_bytes: u64,
    ) -> Result<FetchedResponse, KestrelError>;
}

/// Maximum redirect hops followed for one update request.
const MAX_UPDATE_REDIRECTS: usize = 10;

/// Parses `scheme://host[:port]/rest` without accepting user-info or empty
/// hosts. Returns owned lowercase scheme and host plus the remaining path.
fn parse_http_url(url: &str) -> Option<(String, String, String)> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let path = if end < rest.len() { &rest[end..] } else { "/" };
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let host = if authority.starts_with('[') {
        let close = authority.find(']')?;
        &authority[..=close]
    } else {
        authority.split(':').next().unwrap_or(authority)
    };
    if host.is_empty() {
        return None;
    }
    Some((scheme, host.to_ascii_lowercase(), path.to_string()))
}

fn is_loopback_host(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "[::1]")
}

fn is_allowed_update_host(host: &str) -> bool {
    let host = host.trim_end_matches('.');
    matches!(
        host,
        "github.com"
            | "api.github.com"
            | "objects.githubusercontent.com"
            | "release-assets.githubusercontent.com"
            | "github-releases.githubusercontent.com"
    ) || host.ends_with(".githubusercontent.com")
}

fn validate_update_url(url: &str, allow_loopback_http: bool) -> Result<(), KestrelError> {
    let Some((scheme, host, _)) = parse_http_url(url) else {
        return Err(KestrelError::invalid_input(
            "The update URL is not a valid HTTP(S) URL.",
        ));
    };
    let allowed = match scheme.as_str() {
        "https" => is_allowed_update_host(&host),
        "http" => allow_loopback_http && is_loopback_host(&host),
        _ => false,
    };
    if allowed {
        Ok(())
    } else {
        Err(KestrelError::invalid_input(
            "Update requests must use HTTPS GitHub hosts.",
        ))
    }
}

fn resolve_redirect_target(current: &str, location: &str) -> Result<String, KestrelError> {
    let location = location.trim();
    if location.is_empty()
        || location
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(KestrelError::invalid_input(
            "The update redirect location is invalid.",
        ));
    }
    let lower = location.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Ok(location.to_string());
    }
    let Some((scheme, _, _)) = parse_http_url(current) else {
        return Err(KestrelError::invalid_input(
            "The update URL is not a valid HTTP(S) URL.",
        ));
    };
    let authority = current
        .split_once("://")
        .map(|(_, rest)| rest.split(['/', '?', '#']).next().unwrap_or(""))
        .unwrap_or("");
    if authority.is_empty() {
        return Err(KestrelError::invalid_input(
            "The update URL is not a valid HTTP(S) URL.",
        ));
    }
    if location.starts_with("//") {
        return Ok(format!("{scheme}:{location}"));
    }
    if location.starts_with('/') {
        return Ok(format!("{scheme}://{authority}{location}"));
    }
    let base = current
        .split(['?', '#'])
        .next()
        .unwrap_or(current)
        .rsplit_once('/')
        .map(|(prefix, _)| prefix)
        .unwrap_or(current);
    Ok(format!("{base}/{location}"))
}

fn validate_redirect_target(current: &str, location: &str) -> Result<String, KestrelError> {
    let target = resolve_redirect_target(current, location)?;
    let (cur_scheme, cur_host, _) = parse_http_url(current)
        .ok_or_else(|| KestrelError::invalid_input("The update URL is not a valid HTTP(S) URL."))?;
    let (scheme, host, _) = parse_http_url(&target).ok_or_else(|| {
        KestrelError::invalid_input("The update redirect target is not a valid HTTP(S) URL.")
    })?;
    let allowed = (scheme == "https" && is_allowed_update_host(&host))
        || (cur_scheme == "http"
            && scheme == "http"
            && is_loopback_host(&cur_host)
            && is_loopback_host(&host));
    if allowed {
        Ok(target)
    } else {
        Err(KestrelError::invalid_input(
            "The update request was redirected to an untrusted host.",
        ))
    }
}

/// Sends a GET request while validating every redirect target against the
/// update host allowlist. Redirects are followed manually so an HTTPS GitHub
/// URL cannot be bounced to an arbitrary host or downgraded to plain HTTP.
fn send_validated_get(
    url: &str,
    timeout_secs: u64,
    api_headers: bool,
    max_redirects: usize,
    allow_loopback_http: bool,
    start_message: &str,
) -> Result<minreq::ResponseLazy, KestrelError> {
    validate_update_url(url, allow_loopback_http)?;
    let mut current = url.to_string();
    for hop in 0..=max_redirects {
        let mut request = minreq::get(&current)
            .with_header("User-Agent", USER_AGENT)
            .with_timeout(timeout_secs)
            .with_follow_redirects(false);
        if api_headers {
            request = request
                .with_header("Accept", "application/vnd.github+json")
                .with_header("X-GitHub-Api-Version", "2022-11-28");
        }
        let response = request
            .send_lazy()
            .map_err(|error| network_error(start_message, &error))?;
        if matches!(response.status_code, 301 | 302 | 303 | 307 | 308) {
            if hop == max_redirects {
                return Err(network_error(
                    "The update request was redirected too many times.",
                    &current,
                ));
            }
            let location = response
                .headers
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case("location"))
                .map(|(_, value)| value.clone())
                .ok_or_else(|| {
                    KestrelError::invalid_input(
                        "The update redirect response was missing its location.",
                    )
                })?;
            current = validate_redirect_target(&current, &location)?;
            continue;
        }
        return Ok(response);
    }
    Err(network_error(
        "The update request was redirected too many times.",
        &current,
    ))
}

/// Production fetcher backed by `minreq` + OS TLS (schannel on Windows,
/// OpenSSL on Linux).
pub struct MinreqFetcher;

impl ReleaseFetcher for MinreqFetcher {
    fn fetch(
        &self,
        url: &str,
        timeout_secs: u64,
        max_bytes: u64,
    ) -> Result<FetchedResponse, KestrelError> {
        let response = send_validated_get(
            url,
            timeout_secs,
            true,
            5,
            false,
            "Could not reach GitHub for updates.",
        )?;
        let status = response.status_code;
        let mut body = Vec::new();
        if status == 200 {
            let mut limited = response.take(max_bytes.saturating_add(1));
            limited
                .read_to_end(&mut body)
                .map_err(|error| network_error("The update response could not be read.", &error))?;
            if body.len() as u64 > max_bytes {
                return Err(KestrelError::internal(
                    "The update response from GitHub was unexpectedly large.",
                ));
            }
        }
        Ok(FetchedResponse { status, body })
    }
}

fn network_error(message: &str, detail: &dyn std::fmt::Display) -> KestrelError {
    KestrelError::new(ErrorCode::NetworkUnavailable, message).with_detail(detail.to_string())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Version / release evaluation (pure)
// ---------------------------------------------------------------------------

/// Parses a release tag like `v0.2.0` or `1.0.0-beta.1`.
pub fn parse_release_version(tag: &str) -> Option<Version> {
    let trimmed = tag.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    Version::parse(stripped).ok()
}

fn asset_kind(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".msixbundle") {
        "msixbundle"
    } else if lower.ends_with(".msix") {
        "msix"
    } else if lower.ends_with(".msi") {
        "msi"
    } else if lower.ends_with(".exe") {
        "exe"
    } else if lower.ends_with(".appimage") {
        "appimage"
    } else if lower.ends_with(".deb") {
        "deb"
    } else if lower.ends_with(".rpm") {
        "rpm"
    } else if lower.ends_with(".dmg") {
        "dmg"
    } else if lower.ends_with(".pkg") {
        "pkg"
    } else {
        "other"
    }
}

fn parse_digest(digest: Option<&str>) -> Option<String> {
    let raw = digest?.trim();
    let hex = raw
        .strip_prefix("sha256:")
        .or_else(|| raw.strip_prefix("SHA256:"))?;
    if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(hex.to_ascii_lowercase())
    } else {
        None
    }
}

fn asset_rank(file_name: &str, kind: &str, os: &str, arch: &str) -> Option<u32> {
    let lower = file_name.to_ascii_lowercase();
    let looks_x64 = lower.contains("x64") || lower.contains("amd64") || lower.contains("x86_64");
    let looks_arm64 = lower.contains("arm64") || lower.contains("aarch64");
    let arch_mismatch = (arch == "x86_64" && looks_arm64) || (arch == "aarch64" && looks_x64);
    if arch_mismatch {
        return None;
    }
    let mut arch_bonus = if (arch == "x86_64" && looks_x64) || (arch == "aarch64" && looks_arm64) {
        10
    } else {
        0
    };
    if os == "macos" && lower.contains("universal") {
        arch_bonus += 15;
    }
    if os == "windows" {
        // Desktop installs use the NSIS setup `.exe` published with every
        // release; MSIX is only for Store-packaged installs, which never
        // self-update through this path (they open the Microsoft Store).
        let base = match kind {
            "exe" => 110,
            "msi" => 100,
            "msix" => 90,
            "msixbundle" => 85,
            _ => return None,
        };
        Some(base + arch_bonus)
    } else if os == "macos" {
        // Universal DMG is published for every release; PKG is a fallback.
        let base = match kind {
            "dmg" => 110,
            "pkg" => 80,
            _ => return None,
        };
        Some(base + arch_bonus)
    } else {
        let base = match kind {
            "appimage" => 100,
            "deb" => 70,
            "rpm" => 60,
            _ => return None,
        };
        Some(base + arch_bonus)
    }
}

fn evaluate_asset(asset: &GithubAsset, os: &str, arch: &str) -> Option<(u32, UpdateAsset)> {
    if asset.name.trim().is_empty() || asset.browser_download_url.trim().is_empty() {
        return None;
    }
    let kind = asset_kind(&asset.name);
    let rank = asset_rank(&asset.name, kind, os, arch)?;
    let sha256 = parse_digest(asset.digest.as_deref());
    Some((
        rank,
        UpdateAsset {
            name: asset.name.clone(),
            url: asset.browser_download_url.clone(),
            size_bytes: asset.size,
            sha256,
            kind: kind.to_string(),
            recommended: false,
            signature: None,
        },
    ))
}

fn select_asset(
    assets: &[GithubAsset],
    os: &str,
    arch: &str,
) -> (Vec<UpdateAsset>, Option<UpdateAsset>) {
    let mut evaluated: Vec<(u32, UpdateAsset)> = assets
        .iter()
        .filter_map(|asset| evaluate_asset(asset, os, arch))
        .collect();
    // Stable ordering: highest score first, then lexicographic name.
    evaluated.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.name.cmp(&b.1.name)));
    let chosen = evaluated.first().map(|(_, asset)| {
        let mut asset = asset.clone();
        asset.recommended = true;
        asset
    });
    let chosen_key = chosen
        .as_ref()
        .map(|asset| (asset.name.clone(), asset.url.clone()));
    let all: Vec<UpdateAsset> = assets
        .iter()
        .filter(|asset| !asset.name.trim().is_empty())
        .map(|asset| UpdateAsset {
            name: asset.name.clone(),
            url: asset.browser_download_url.clone(),
            size_bytes: asset.size,
            sha256: parse_digest(asset.digest.as_deref()),
            kind: asset_kind(&asset.name).to_string(),
            recommended: chosen_key.as_ref().is_some_and(|(name, url)| {
                name == &asset.name && url == &asset.browser_download_url
            }),
            signature: None,
        })
        .collect();
    (all, chosen)
}

/// Evaluates GitHub releases against the current app version and channel.
pub fn evaluate_releases(
    current_version: &str,
    channel: &str,
    releases: &[GithubRelease],
    repository: &str,
    os: &str,
    arch: &str,
    checked_at_ms: i64,
) -> Result<UpdateCheckResult, KestrelError> {
    let current = Version::parse(current_version).map_err(|error| {
        KestrelError::internal("The running app version is not valid SemVer.")
            .with_detail(error.to_string())
    })?;
    let allow_prerelease = channel == "beta";

    let mut candidates: Vec<(Version, &GithubRelease)> = releases
        .iter()
        .filter(|release| !release.draft && (allow_prerelease || !release.prerelease))
        .filter_map(|release| {
            parse_release_version(&release.tag_name).map(|version| (version, release))
        })
        .collect();
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.tag_name.cmp(&b.1.tag_name)));

    let best = candidates
        .into_iter()
        .find(|(version, _)| version > &current);
    let base = UpdateCheckResult {
        status: "up_to_date".to_string(),
        current_version: current_version.to_string(),
        channel: channel.to_string(),
        repository: repository.to_string(),
        checked_at_ms,
        update: None,
    };
    let Some((version, release)) = best else {
        return Ok(base);
    };
    let tag = release.tag_name.trim().to_string();
    let (assets, asset) = select_asset(&release.assets, os, arch);
    let release_url = release
        .html_url
        .clone()
        .filter(|url| url.starts_with("https://"))
        .unwrap_or_else(|| format!("https://github.com/{repository}/releases/tag/{tag}"));
    let name = release
        .name
        .clone()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("Kestrel {version}"));
    Ok(UpdateCheckResult {
        status: "update_available".to_string(),
        update: Some(UpdateInfo {
            version: version.to_string(),
            tag,
            name,
            notes: release.body.clone().unwrap_or_default(),
            release_url,
            published_at: release.published_at.clone(),
            prerelease: release.prerelease,
            asset,
            assets,
        }),
        ..base
    })
}

fn releases_url(repository: &str, channel: &str) -> Result<String, KestrelError> {
    if !kestrel_core::settings::is_valid_repository(repository) || repository.trim().is_empty() {
        return Err(
            KestrelError::invalid_input("The GitHub repository setting is not valid.")
                .with_detail(format!("updates.repository = {repository:?}")),
        );
    }
    if channel == "beta" {
        Ok(format!(
            "{GITHUB_API_BASE}/repos/{repository}/releases?per_page=20"
        ))
    } else {
        Ok(format!(
            "{GITHUB_API_BASE}/repos/{repository}/releases/latest"
        ))
    }
}

/// Checks GitHub releases for the given settings using the supplied fetcher.
pub fn check_for_update_with(
    settings: &UpdateSettings,
    fetcher: &dyn ReleaseFetcher,
    os: &str,
    arch: &str,
) -> Result<UpdateCheckResult, KestrelError> {
    let public_key = crate::update_signing::configured_public_key()?;
    check_for_update_with_key(settings, fetcher, os, arch, public_key.as_deref())
}

fn signed_manifest_update_error(detail: impl Into<String>) -> KestrelError {
    KestrelError::internal("The signed update manifest could not be verified for this release.")
        .with_detail(detail.into())
}

/// Applies a release's `update-manifest.json` after verifying its Ed25519
/// signature against `public_key`, replacing the selected asset with the
/// signed platform entry (URL, size, SHA-256 and detached artifact signature).
fn apply_signed_manifest(
    mut result: UpdateCheckResult,
    repository: &str,
    channel: &str,
    fetcher: &dyn ReleaseFetcher,
    public_key: &[u8],
    os: &str,
    arch: &str,
) -> Result<UpdateCheckResult, KestrelError> {
    let Some(update) = result.update.as_mut() else {
        return Ok(result);
    };
    let manifest_asset = update
        .assets
        .iter()
        .find(|asset| asset.name == crate::update_signing::MANIFEST_ASSET_NAME)
        .cloned()
        .ok_or_else(|| {
            signed_manifest_update_error("missing update-manifest.json release asset")
        })?;
    validate_asset_url(&manifest_asset.url, repository)?;
    if manifest_asset.size_bytes > crate::update_signing::MAX_MANIFEST_BYTES {
        return Err(signed_manifest_update_error(format!(
            "update-manifest.json is {} bytes (limit {})",
            manifest_asset.size_bytes,
            crate::update_signing::MAX_MANIFEST_BYTES
        )));
    }
    let response = fetcher.fetch(
        &manifest_asset.url,
        API_TIMEOUT_SECS,
        crate::update_signing::MAX_MANIFEST_BYTES,
    )?;
    if response.status != 200 {
        return Err(network_error(
            "GitHub did not provide the signed update manifest.",
            &format!("HTTP {} for {}", response.status, manifest_asset.url),
        ));
    }
    let manifest = crate::update_signing::parse_and_verify_manifest(&response.body, public_key)?;
    if manifest.version != update.version {
        return Err(signed_manifest_update_error(format!(
            "manifest version {} does not match release version {}",
            manifest.version, update.version
        )));
    }
    let expected_channel = if update.prerelease { "beta" } else { "stable" };
    if manifest.channel != expected_channel || (channel == "stable" && manifest.channel == "beta") {
        return Err(signed_manifest_update_error(format!(
            "manifest channel {} does not match release channel {expected_channel}",
            manifest.channel
        )));
    }

    let Some(platform) = crate::update_signing::platform_for(&manifest, os, arch) else {
        // The release has no signed artifact for this platform (same effect as
        // a release without a compatible installer asset).
        update.asset = None;
        for asset in &mut update.assets {
            asset.recommended = false;
        }
        return Ok(result);
    };
    validate_asset_url(&platform.url, repository)?;
    let raw_name = platform.url.rsplit('/').next().unwrap_or("");
    let name = sanitize_file_name(raw_name)
        .ok_or_else(|| signed_manifest_update_error("signed platform URL has no safe file name"))?;
    if !is_allowed_update_extension(&name) {
        return Err(signed_manifest_update_error(format!(
            "signed platform asset {name} is not a supported installer format"
        )));
    }
    let signed_asset = UpdateAsset {
        name,
        url: platform.url.clone(),
        size_bytes: platform.size_bytes,
        sha256: Some(platform.sha256.to_ascii_lowercase()),
        kind: asset_kind(raw_name).to_string(),
        recommended: true,
        signature: Some(platform.signature.clone()),
    };
    update.asset = Some(signed_asset.clone());
    let assets = std::mem::take(&mut update.assets);
    let mut matched = false;
    update.assets = assets
        .into_iter()
        .map(|mut existing| {
            if existing.url == signed_asset.url {
                matched = true;
                existing.name = signed_asset.name.clone();
                existing.size_bytes = signed_asset.size_bytes;
                existing.sha256 = signed_asset.sha256.clone();
                existing.kind = signed_asset.kind.clone();
                existing.signature = signed_asset.signature.clone();
                existing.recommended = true;
            } else {
                existing.recommended = false;
            }
            existing
        })
        .collect();
    if !matched {
        update.assets.insert(0, signed_asset);
    }
    if update.notes.trim().is_empty() && !manifest.notes.trim().is_empty() {
        update.notes = manifest.notes;
    }
    Ok(result)
}

fn check_for_update_with_key(
    settings: &UpdateSettings,
    fetcher: &dyn ReleaseFetcher,
    os: &str,
    arch: &str,
    public_key: Option<&[u8]>,
) -> Result<UpdateCheckResult, KestrelError> {
    let checked_at_ms = now_ms();
    let repository = settings.repository.trim();
    if repository.is_empty() {
        return Ok(UpdateCheckResult {
            status: "not_configured".to_string(),
            current_version: kestrel_core::APP_VERSION.to_string(),
            channel: settings.channel.clone(),
            repository: String::new(),
            checked_at_ms,
            update: None,
        });
    }
    if public_key.is_some() && !repository.eq_ignore_ascii_case(kestrel_core::DEFAULT_GITHUB_REPO) {
        return Err(KestrelError::invalid_input(
            "This build only accepts updates from the official Kestrel repository.",
        ));
    }
    let url = releases_url(repository, &settings.channel)?;
    let response = fetcher.fetch(&url, API_TIMEOUT_SECS, MAX_API_BYTES)?;
    match response.status {
        200 => {}
        403 | 429 => {
            return Err(network_error(
                "GitHub's update service is rate-limited right now. Please try again later.",
                &format!("HTTP {}", response.status),
            ));
        }
        404 => {
            return Err(KestrelError::not_found(format!(
                "No published GitHub releases were found for {repository}."
            ))
            .with_detail(format!("HTTP 404 for {url}")));
        }
        other => {
            return Err(network_error(
                "GitHub could not answer the update check.",
                &format!("HTTP {other} for {url}"),
            ));
        }
    }
    let text = String::from_utf8(response.body).map_err(|error| {
        KestrelError::internal("GitHub returned a non-UTF-8 update response.")
            .with_detail(error.to_string())
    })?;
    let releases: Vec<GithubRelease> = if settings.channel == "beta" {
        serde_json::from_str::<Vec<GithubRelease>>(&text).map_err(|error| {
            KestrelError::internal("GitHub returned an unexpected release list.")
                .with_detail(error.to_string())
        })?
    } else {
        vec![
            serde_json::from_str::<GithubRelease>(&text).map_err(|error| {
                KestrelError::internal("GitHub returned an unexpected release payload.")
                    .with_detail(error.to_string())
            })?,
        ]
    };
    let result = evaluate_releases(
        kestrel_core::APP_VERSION,
        &settings.channel,
        &releases,
        repository,
        os,
        arch,
        checked_at_ms,
    )?;
    match public_key {
        Some(key) if result.status == "update_available" => apply_signed_manifest(
            result,
            repository,
            &settings.channel,
            fetcher,
            key,
            os,
            arch,
        ),
        _ => Ok(result),
    }
}

/// Production update check against the public GitHub API.
pub fn check_for_update(settings: &UpdateSettings) -> Result<UpdateCheckResult, KestrelError> {
    check_for_update_with(
        settings,
        &MinreqFetcher,
        std::env::consts::OS,
        std::env::consts::ARCH,
    )
}

// ---------------------------------------------------------------------------
// Download + integrity verification
// ---------------------------------------------------------------------------

/// Validates that a download URL is an HTTPS GitHub release asset belonging to
/// the configured repository (before any network request is made).
pub fn validate_asset_url(url: &str, repository: &str) -> Result<(), KestrelError> {
    let repo = repository.trim();
    if repo.is_empty() || !kestrel_core::settings::is_valid_repository(repo) {
        return Err(KestrelError::invalid_input(
            "The GitHub repository setting is not valid.",
        ));
    }
    let prefix = format!(
        "https://github.com/{}/releases/download/",
        repo.to_ascii_lowercase()
    );
    let tail = url
        .to_ascii_lowercase()
        .strip_prefix(&prefix)
        .map(str::to_string)
        .ok_or_else(|| {
            KestrelError::invalid_input(
                "Update downloads must be HTTPS GitHub release assets for the configured repository.",
            )
        })?;
    if tail.trim_matches('/').is_empty() {
        return Err(KestrelError::invalid_input(
            "The update asset URL is missing the file name.",
        ));
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(KestrelError::invalid_input(
            "The update asset URL contains invalid characters.",
        ));
    }
    Ok(())
}

/// Restricts downloaded file names to a single safe path component.
pub fn sanitize_file_name(name: &str) -> Option<String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    if base.is_empty() || base == "." || base == ".." {
        return None;
    }
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(160)
        .collect();
    if cleaned.is_empty() || cleaned.starts_with('.') {
        return None;
    }
    Some(cleaned)
}

fn is_allowed_update_extension(file_name: &str) -> bool {
    matches!(
        asset_kind(file_name),
        "msix" | "msixbundle" | "msi" | "exe" | "appimage" | "deb" | "rpm" | "dmg" | "pkg"
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadedFile {
    pub path: PathBuf,
    pub bytes: u64,
    pub sha256: String,
    pub digest_verified: bool,
}

/// Streams a single URL to `destination` (via a `.part` temp file), hashing
/// while downloading. Accepts `http://` too so unit tests can use a local
/// loopback server; production callers validate the URL first.
pub fn download_to_file(
    url: &str,
    destination: &Path,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
    on_progress: &mut dyn FnMut(u64, Option<u64>),
) -> Result<DownloadedFile, KestrelError> {
    let parent = destination.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
    let _ = kestrel_core::restrict_dir_permissions(parent);
    let file_name = destination
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "update".into());
    let temp = destination.with_file_name(format!(".{file_name}.part"));
    let _ = fs::remove_file(&temp);

    // Loopback HTTP is accepted only so tests can exercise downloads against a
    // local server; production callers validate the asset URL as HTTPS first.
    let response = send_validated_get(
        url,
        DOWNLOAD_TIMEOUT_SECS,
        false,
        MAX_UPDATE_REDIRECTS,
        true,
        "The update download could not be started.",
    )?;
    if response.status_code != 200 {
        return Err(network_error(
            "GitHub did not provide the update file.",
            &format!("HTTP {}", response.status_code),
        ));
    }
    let header_total = response
        .headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, value)| value.trim().parse::<u64>().ok());
    let total = expected_size
        .filter(|size| *size > 0)
        .or(header_total)
        .filter(|size| *size > 0);
    if let Some(size) = total {
        if size > MAX_DOWNLOAD_BYTES {
            return Err(KestrelError::invalid_input(
                "The update file is larger than the allowed limit.",
            )
            .with_detail(format!("{size} bytes > {MAX_DOWNLOAD_BYTES} bytes")));
        }
    }

    let cleanup = |temp: &Path| {
        let _ = fs::remove_file(temp);
    };
    let mut file = match File::create(&temp) {
        Ok(file) => file,
        Err(error) => return Err(KestrelError::from_io(&error, Some(&temp))),
    };
    let _ = kestrel_core::restrict_file_permissions(&temp);
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let mut reader = response;
    let mut buffer = [0u8; 64 * 1024];
    on_progress(0, total);
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => n,
            Err(error) => {
                drop(file);
                cleanup(&temp);
                return Err(network_error(
                    "The update download was interrupted.",
                    &error,
                ));
            }
        };
        received = received.saturating_add(read as u64);
        if received > MAX_DOWNLOAD_BYTES || total.is_some_and(|size| received > size) {
            drop(file);
            cleanup(&temp);
            return Err(KestrelError::invalid_input(
                "The update download exceeded its expected size.",
            ));
        }
        if let Err(error) = file.write_all(&buffer[..read]) {
            drop(file);
            cleanup(&temp);
            return Err(KestrelError::from_io(&error, Some(&temp)));
        }
        hasher.update(&buffer[..read]);
        on_progress(received, total);
    }
    if let Err(error) = file.flush() {
        drop(file);
        cleanup(&temp);
        return Err(KestrelError::from_io(&error, Some(&temp)));
    }
    drop(file);

    if let Some(size) = total {
        if received != size {
            cleanup(&temp);
            return Err(KestrelError::new(
                ErrorCode::NetworkUnavailable,
                "The update download was incomplete. Please try again.",
            )
            .with_detail(format!("received {received} of {size} bytes")));
        }
    }
    let actual_sha256 = hex::encode(hasher.finalize());
    let digest_verified = match expected_sha256 {
        Some(expected) if !expected.trim().is_empty() => {
            if !actual_sha256.eq_ignore_ascii_case(expected.trim()) {
                cleanup(&temp);
                return Err(KestrelError::internal(
                    "The downloaded update failed its integrity check and was discarded.",
                )
                .with_detail(format!("expected sha256 {expected}, got {actual_sha256}")));
            }
            true
        }
        _ => false,
    };
    if destination.exists() {
        let _ = fs::remove_file(destination);
    }
    fs::rename(&temp, destination).map_err(|error| {
        cleanup(&temp);
        KestrelError::from_io(&error, Some(destination))
    })?;
    Ok(DownloadedFile {
        path: destination.to_path_buf(),
        bytes: received,
        sha256: actual_sha256,
        digest_verified,
    })
}

/// Tests helper: verify a byte slice against a hex SHA-256.
#[cfg(test)]
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

// ---------------------------------------------------------------------------
// Update service state + install launch
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct PendingUpdate {
    repository: String,
    update: UpdateInfo,
}

/// Digest recorded when Kestrel finishes downloading an update, re-checked
/// right before the installer is launched.
#[derive(Debug, Clone)]
struct VerifiedDownload {
    path: PathBuf,
    bytes: u64,
    sha256: String,
}

fn tampered_download_error() -> KestrelError {
    KestrelError::internal(
        "The downloaded update changed after it was verified and was blocked. Download the update again.",
    )
}

/// Holds the last detected update and the verified download record for the
/// lifetime of the app process.
pub struct UpdateService {
    pending: Mutex<Option<PendingUpdate>>,
    downloaded: Mutex<Option<VerifiedDownload>>,
}

impl Default for UpdateService {
    fn default() -> Self {
        Self::new()
    }
}

impl UpdateService {
    pub fn new() -> Self {
        Self {
            pending: Mutex::new(None),
            downloaded: Mutex::new(None),
        }
    }

    pub fn set_pending(&self, repository: &str, update: Option<UpdateInfo>) {
        *self.pending.lock() = update.map(|update| PendingUpdate {
            repository: repository.to_string(),
            update,
        });
    }

    fn take_pending_for(&self, repository: &str) -> Option<UpdateInfo> {
        let pending = self.pending.lock().clone()?;
        if pending.repository == repository {
            Some(pending.update)
        } else {
            None
        }
    }

    /// Remembers the digest of the file Kestrel just downloaded and verified.
    pub fn record_download(&self, path: &Path, bytes: u64, sha256: &str) {
        *self.downloaded.lock() = Some(VerifiedDownload {
            path: path.to_path_buf(),
            bytes,
            sha256: sha256.to_ascii_lowercase(),
        });
    }

    pub fn clear_download(&self) {
        *self.downloaded.lock() = None;
    }

    /// Resolves a downloaded installer and re-verifies its byte count and
    /// SHA-256 against the record saved when Kestrel finished downloading it.
    /// This blocks another local process from swapping the file between
    /// download and launch.
    pub fn resolve_verified_download(
        &self,
        updates_dir: &Path,
        candidate: &Path,
    ) -> Result<PathBuf, KestrelError> {
        let resolved = resolve_downloaded_update(updates_dir, candidate)?;
        let recorded = self.downloaded.lock().clone().ok_or_else(|| {
            KestrelError::invalid_input(
                "No verified update download is ready to install. Download the update again.",
            )
        })?;
        let recorded_path = recorded
            .path
            .canonicalize()
            .map_err(|error| KestrelError::from_io(&error, Some(&recorded.path)))?;
        if recorded_path != resolved {
            self.clear_download();
            return Err(tampered_download_error());
        }
        let metadata = fs::metadata(&resolved)
            .map_err(|error| KestrelError::from_io(&error, Some(&resolved)))?;
        if metadata.len() != recorded.bytes {
            self.clear_download();
            return Err(tampered_download_error());
        }
        let mut file = File::open(&resolved)
            .map_err(|error| KestrelError::from_io(&error, Some(&resolved)))?;
        let mut hasher = Sha256::new();
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let read = file
                .read(&mut buffer)
                .map_err(|error| KestrelError::from_io(&error, Some(&resolved)))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
        }
        let actual = hex::encode(hasher.finalize());
        if !actual.eq_ignore_ascii_case(&recorded.sha256) {
            self.clear_download();
            return Err(tampered_download_error());
        }
        Ok(resolved)
    }
}

/// Downloads the recommended asset of a pending update into `updates_dir`.
pub fn download_update(
    settings: &UpdateSettings,
    service: &UpdateService,
    paths: &AppPaths,
    on_progress: &mut dyn FnMut(UpdateDownloadProgress),
) -> Result<UpdateDownloadResult, KestrelError> {
    let public_key = crate::update_signing::configured_public_key()?;
    download_update_with_key(settings, service, paths, public_key.as_deref(), on_progress)
}

fn download_update_with_key(
    settings: &UpdateSettings,
    service: &UpdateService,
    paths: &AppPaths,
    public_key: Option<&[u8]>,
    on_progress: &mut dyn FnMut(UpdateDownloadProgress),
) -> Result<UpdateDownloadResult, KestrelError> {
    let repository = settings.repository.trim().to_string();
    if public_key.is_some() && !repository.eq_ignore_ascii_case(kestrel_core::DEFAULT_GITHUB_REPO) {
        return Err(KestrelError::invalid_input(
            "This build only accepts updates from the official Kestrel repository.",
        ));
    }
    let update = service.take_pending_for(&repository).ok_or_else(|| {
        KestrelError::invalid_input("No update is ready to download. Check for updates again.")
    })?;
    let asset = update.asset.clone().ok_or_else(|| {
        KestrelError::invalid_input("This release has no installer asset for this platform.")
            .with_detail(format!(
                "Release {} did not publish a matching MSIX/MSI/AppImage/deb/rpm/DMG asset.",
                update.version
            ))
    })?;
    validate_asset_url(&asset.url, &repository)?;
    let file_name = sanitize_file_name(&asset.name).ok_or_else(|| {
        KestrelError::invalid_input("The release asset name is not a safe file name.")
            .with_detail(asset.name.clone())
    })?;
    if !is_allowed_update_extension(&file_name) {
        return Err(KestrelError::invalid_input(
            "The release asset is not a supported installer format.",
        )
        .with_detail(file_name));
    }
    let destination = paths.updates_dir().join(&update.version).join(&file_name);
    let last_emit = std::cell::Cell::new(0i64);
    let mut emit = |received: u64, total: Option<u64>, phase: &str| {
        let percent = total
            .filter(|t| *t > 0)
            .map(|t| ((received.min(t).saturating_mul(100)) / t) as u32);
        on_progress(UpdateDownloadProgress {
            received,
            total,
            percent,
            file_name: file_name.clone(),
            phase: phase.to_string(),
        });
    };
    let downloaded = {
        let mut on_bytes = |received: u64, total: Option<u64>| {
            let now = now_ms();
            let done = total.is_some_and(|t| received >= t);
            if received == 0 || done || now.saturating_sub(last_emit.get()) >= 120 {
                last_emit.set(now);
                emit(received, total, "downloading");
            }
        };
        download_to_file(
            &asset.url,
            &destination,
            Some(asset.size_bytes),
            asset.sha256.as_deref(),
            &mut on_bytes,
        )?
    };
    let signature_verified =
        verify_downloaded_signature(&downloaded.path, &downloaded.sha256, &asset, public_key)?;
    emit(downloaded.bytes, Some(downloaded.bytes), "verifying");
    emit(downloaded.bytes, Some(downloaded.bytes), "ready");
    if asset.sha256.is_none() && !signature_verified {
        tracing::warn!(
            asset = %file_name,
            version = %update.version,
            "release asset did not publish a sha256 digest; verified byte count only"
        );
    }
    let result = UpdateDownloadResult {
        path: downloaded.path.display().to_string(),
        version: update.version.clone(),
        file_name,
        bytes: downloaded.bytes,
        sha256: downloaded.sha256,
        digest_verified: downloaded.digest_verified,
        signature_verified,
    };
    Ok(result)
}

/// Returns true when the running executable lives inside an MSIX/Store package.
pub fn is_packaged_exe_path(exe: Option<&Path>) -> bool {
    match exe {
        Some(path) => {
            let text = path
                .to_string_lossy()
                .replace('/', "\\")
                .to_ascii_lowercase();
            text.contains("\\windowsapps\\")
        }
        None => false,
    }
}

pub fn is_packaged_install() -> bool {
    is_packaged_exe_path(std::env::current_exe().ok().as_deref())
}

/// Validates that `candidate` is an allowed installer inside `updates_dir`.
pub fn resolve_downloaded_update(
    updates_dir: &Path,
    candidate: &Path,
) -> Result<PathBuf, KestrelError> {
    if !candidate.exists() {
        return Err(
            KestrelError::not_found("The downloaded update file could not be found.")
                .with_location(candidate.display().to_string()),
        );
    }
    let root = updates_dir
        .canonicalize()
        .map_err(|error| KestrelError::from_io(&error, Some(updates_dir)))?;
    let resolved = candidate
        .canonicalize()
        .map_err(|error| KestrelError::from_io(&error, Some(candidate)))?;
    if !resolved.starts_with(&root) {
        return Err(KestrelError::invalid_input(
            "Only updates downloaded by Kestrel can be installed.",
        )
        .with_location(candidate.display().to_string()));
    }
    let name = resolved
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    if !is_allowed_update_extension(&name) {
        return Err(KestrelError::invalid_input(
            "The selected file is not a supported update package.",
        )
        .with_location(resolved.display().to_string()));
    }
    Ok(resolved)
}

/// Verifies a downloaded artifact against the signed manifest policy and
/// removes the file when verification fails.
fn verify_downloaded_signature(
    path: &Path,
    sha256: &str,
    asset: &UpdateAsset,
    public_key: Option<&[u8]>,
) -> Result<bool, KestrelError> {
    match (public_key, asset.signature.as_deref()) {
        (Some(key), Some(signature)) => {
            if let Err(error) =
                crate::update_signing::verify_artifact_signature(sha256, signature, key)
            {
                let _ = fs::remove_file(path);
                return Err(error);
            }
            Ok(true)
        }
        (Some(_), None) => {
            let _ = fs::remove_file(path);
            Err(KestrelError::internal(
                "This update is not covered by a signed update manifest and was discarded.",
            )
            .with_detail(format!("asset {} has no manifest signature", asset.name)))
        }
        (None, Some(_)) => {
            let _ = fs::remove_file(path);
            Err(KestrelError::internal(
                "This update requires a signed update manifest, but no update signing key is configured in this build.",
            )
            .with_detail(format!("asset {} carries a signature", asset.name)))
        }
        (None, None) => Ok(false),
    }
}

/// Launches the downloaded installer. MSIX/MSIX bundles open Windows App
/// Installer; MSI/EXE run their standard installers; Linux packages open the
/// desktop handler (AppImage is launched directly).
pub fn launch_installer(path: &Path) -> Result<(), KestrelError> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let kind = asset_kind(&name);
    tracing::info!(path = %path.display(), kind, "launching update installer");
    #[cfg(windows)]
    {
        match kind {
            "msix" | "msixbundle" => {
                crate::platform_open_default(path)?;
                Ok(())
            }
            "msi" => std::process::Command::new("msiexec.exe")
                .arg("/i")
                .arg(path)
                .arg("/passive")
                .spawn()
                .map(|_| ())
                .map_err(|error| KestrelError::from_io(&error, Some(path))),
            "exe" => std::process::Command::new(path)
                // Tauri's NSIS setup: silent, update-in-place (no uninstall),
                // then relaunch the updated app.
                .args(["/S", "/UPDATE", "/R"])
                .spawn()
                .map(|_| ())
                .map_err(|error| KestrelError::from_io(&error, Some(path))),
            _ => Err(KestrelError::unsupported(
                "This update package type cannot be installed on Windows.",
            )),
        }
    }
    #[cfg(target_os = "macos")]
    {
        match kind {
            // Finder opens the DMG disk image (or Package installer) and
            // verifies the app signature/notarization as configured.
            "dmg" | "pkg" => crate::platform_open_default(path),
            _ => Err(KestrelError::unsupported(
                "This update package type cannot be installed on macOS. Download the universal DMG from the release page.",
            )),
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        match kind {
            "appimage" => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mut permissions = fs::metadata(path)
                        .map_err(|error| KestrelError::from_io(&error, Some(path)))?
                        .permissions();
                    permissions.set_mode(permissions.mode() | 0o111);
                    fs::set_permissions(path, permissions)
                        .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
                }
                std::process::Command::new(path)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .map(|_| ())
                    .map_err(|error| KestrelError::from_io(&error, Some(path)))
            }
            "deb" | "rpm" => crate::platform_open_default(path),
            _ => Err(KestrelError::unsupported(
                "This update package type cannot be installed on Linux.",
            )),
        }
    }
}

/// Opens the Microsoft Store downloads & updates page (Windows only).
pub fn open_store_updates() -> Result<(), KestrelError> {
    #[cfg(windows)]
    {
        crate::platform_open_url("ms-windows-store://downloadsandupdates")
    }
    #[cfg(not(windows))]
    {
        Err(KestrelError::unsupported(
            "Microsoft Store updates are only available on Windows.",
        ))
    }
}

/// Emits the progress event name used by the shell.
pub fn progress_event_name() -> &'static str {
    UPDATE_EVENT
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::net::TcpListener;
    use std::thread;

    fn release_json(
        tag: &str,
        prerelease: bool,
        assets: &[(&str, &str, u64, Option<&str>)],
    ) -> String {
        let assets_json: Vec<String> = assets
            .iter()
            .map(|(name, url, size, digest)| {
                let digest_part = digest
                    .map(|d| format!(r#", "digest": "{d}""#))
                    .unwrap_or_default();
                format!(
                    r#"{{"name":"{name}","browser_download_url":"{url}","size":{size}{digest_part}}}"#
                )
            })
            .collect();
        format!(
            r#"{{"tag_name":"{tag}","name":"Kestrel {tag}","body":"Notes for {tag}","html_url":"https://github.com/malikrajat/kestrel/releases/tag/{tag}","published_at":"2026-12-15T10:00:00Z","draft":false,"prerelease":{prerelease},"assets":[{}]}}"#,
            assets_json.join(",")
        )
    }

    #[test]
    fn parses_release_tags_and_prereleases() {
        assert_eq!(parse_release_version("v0.2.0"), Some(Version::new(0, 2, 0)));
        assert_eq!(
            parse_release_version("1.0.0-beta.1").unwrap().to_string(),
            "1.0.0-beta.1"
        );
        assert!(parse_release_version("nightly").is_none());
    }

    #[test]
    fn detects_newer_stable_release_and_prefers_exe_setup() {
        let json = release_json(
            "v0.2.0",
            false,
            &[
                (
                    "Kestrel_0.2.0_x64-setup.exe",
                    "https://github.com/malikrajat/kestrel/releases/download/v0.2.0/Kestrel_0.2.0_x64-setup.exe",
                    5_000_000,
                    None,
                ),
                (
                    "Kestrel_0.2.0_x64.msix",
                    "https://github.com/malikrajat/kestrel/releases/download/v0.2.0/Kestrel_0.2.0_x64.msix",
                    4_000_000,
                    Some("sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
                ),
                (
                    "Kestrel_0.2.0_arm64.msix",
                    "https://github.com/malikrajat/kestrel/releases/download/v0.2.0/Kestrel_0.2.0_arm64.msix",
                    3_900_000,
                    None,
                ),
            ],
        );
        let release: GithubRelease = serde_json::from_str(&json).unwrap();
        let result = evaluate_releases(
            "0.1.0",
            "stable",
            &[release],
            "malikrajat/kestrel",
            "windows",
            "x86_64",
            42,
        )
        .unwrap();
        assert_eq!(result.status, "update_available");
        assert_eq!(result.checked_at_ms, 42);
        let update = result.update.unwrap();
        assert_eq!(update.version, "0.2.0");
        assert_eq!(update.tag, "v0.2.0");
        let asset = update.asset.unwrap();
        assert_eq!(asset.name, "Kestrel_0.2.0_x64-setup.exe");
        assert_eq!(asset.kind, "exe");
        assert!(asset.recommended);
        assert!(update
            .assets
            .iter()
            .any(|item| item.name == "Kestrel_0.2.0_x64.msix" && !item.recommended));
        assert_eq!(update.notes, "Notes for v0.2.0");
        assert!(update.assets.iter().any(|a| a.name.ends_with("setup.exe")));
    }

    #[test]
    fn stable_ignores_prereleases_and_beta_accepts_them() {
        let beta: GithubRelease =
            serde_json::from_str(&release_json("v0.3.0-beta.1", true, &[])).unwrap();
        let stable_result = evaluate_releases(
            "0.1.0",
            "stable",
            std::slice::from_ref(&beta),
            "malikrajat/kestrel",
            "windows",
            "x86_64",
            1,
        )
        .unwrap();
        assert_eq!(stable_result.status, "up_to_date");

        let beta_result = evaluate_releases(
            "0.1.0",
            "beta",
            &[beta],
            "malikrajat/kestrel",
            "windows",
            "x86_64",
            1,
        )
        .unwrap();
        assert_eq!(beta_result.status, "update_available");
        let update = beta_result.update.unwrap();
        assert_eq!(update.version, "0.3.0-beta.1");
        assert!(update.prerelease);
    }

    #[test]
    fn never_downgrades_to_older_release() {
        let older: GithubRelease =
            serde_json::from_str(&release_json("v0.0.9", false, &[])).unwrap();
        let result = evaluate_releases(
            "0.1.0",
            "stable",
            &[older],
            "malikrajat/kestrel",
            "windows",
            "x86_64",
            1,
        )
        .unwrap();
        assert_eq!(result.status, "up_to_date");
        assert!(result.update.is_none());
    }

    #[test]
    fn chooses_platform_specific_assets() {
        let json = release_json(
            "v1.0.0",
            false,
            &[
                (
                    "Kestrel_1.0.0_amd64.deb",
                    "https://github.com/malikrajat/kestrel/releases/download/v1.0.0/Kestrel_1.0.0_amd64.deb",
                    10,
                    None,
                ),
                (
                    "Kestrel_1.0.0_amd64.AppImage",
                    "https://github.com/malikrajat/kestrel/releases/download/v1.0.0/Kestrel_1.0.0_amd64.AppImage",
                    20,
                    None,
                ),
                (
                    "Kestrel_1.0.0_x64.msix",
                    "https://github.com/malikrajat/kestrel/releases/download/v1.0.0/Kestrel_1.0.0_x64.msix",
                    30,
                    None,
                ),
            ],
        );
        let release: GithubRelease = serde_json::from_str(&json).unwrap();
        let linux = evaluate_releases(
            "0.1.0",
            "stable",
            std::slice::from_ref(&release),
            "malikrajat/kestrel",
            "linux",
            "x86_64",
            1,
        )
        .unwrap();
        assert_eq!(linux.update.unwrap().asset.unwrap().kind, "appimage");
        let windows = evaluate_releases(
            "0.1.0",
            "stable",
            &[release],
            "malikrajat/kestrel",
            "windows",
            "x86_64",
            1,
        )
        .unwrap();
        assert_eq!(windows.update.unwrap().asset.unwrap().kind, "msix");
    }

    struct FakeFetcher {
        response: FetchedResponse,
    }

    impl ReleaseFetcher for FakeFetcher {
        fn fetch(
            &self,
            _url: &str,
            _timeout_secs: u64,
            _max_bytes: u64,
        ) -> Result<FetchedResponse, KestrelError> {
            Ok(self.response.clone())
        }
    }

    #[test]
    fn check_reports_not_configured_for_empty_repository() {
        let settings = UpdateSettings {
            repository: String::new(),
            ..UpdateSettings::default()
        };
        let fetcher = FakeFetcher {
            response: FetchedResponse {
                status: 500,
                body: Vec::new(),
            },
        };
        let result = check_for_update_with(&settings, &fetcher, "windows", "x86_64").unwrap();
        assert_eq!(result.status, "not_configured");
        assert!(result.update.is_none());
    }

    #[test]
    fn check_handles_api_errors_and_success() {
        let settings = UpdateSettings::default();
        let not_found = FakeFetcher {
            response: FetchedResponse {
                status: 404,
                body: Vec::new(),
            },
        };
        let err = check_for_update_with(&settings, &not_found, "windows", "x86_64").unwrap_err();
        assert_eq!(err.code, ErrorCode::NotFound);

        let rate_limited = FakeFetcher {
            response: FetchedResponse {
                status: 403,
                body: Vec::new(),
            },
        };
        let err = check_for_update_with(&settings, &rate_limited, "windows", "x86_64").unwrap_err();
        assert_eq!(err.code, ErrorCode::NetworkUnavailable);

        let body = release_json(
            "v2.1.0",
            false,
            &[(
                "Kestrel_2.1.0_x64.msix",
                "https://github.com/malikrajat/kestrel/releases/download/v2.1.0/Kestrel_2.1.0_x64.msix",
                100,
                None,
            )],
        )
        .into_bytes();
        let ok = FakeFetcher {
            response: FetchedResponse { status: 200, body },
        };
        let result = check_for_update_with(&settings, &ok, "windows", "x86_64").unwrap();
        assert_eq!(result.status, "update_available");
        assert_eq!(result.repository, kestrel_core::DEFAULT_GITHUB_REPO);
    }

    #[test]
    fn validates_redirect_targets_against_update_hosts() {
        let start = "https://github.com/malikrajat/kestrel/releases/download/v2.0.0/Kestrel.exe";
        assert_eq!(
            validate_redirect_target(start, "https://release-assets.githubusercontent.com/abc")
                .unwrap(),
            "https://release-assets.githubusercontent.com/abc"
        );
        assert_eq!(
            validate_redirect_target(start, "/other/path").unwrap(),
            "https://github.com/other/path"
        );
        assert_eq!(
            validate_redirect_target(start, "objects.githubusercontent.com/x").unwrap(),
            "https://github.com/malikrajat/kestrel/releases/download/v2.0.0/objects.githubusercontent.com/x"
        );
        assert!(validate_redirect_target(start, "https://evil.example/file").is_err());
        assert!(validate_redirect_target(start, "http://github.com/file").is_err());
        assert!(validate_redirect_target(start, "http://127.0.0.1/file").is_err());
        assert!(validate_redirect_target(start, "https://github.com@evil.example/x").is_err());
        let local = "http://127.0.0.1:8080/file";
        assert!(validate_redirect_target(local, "http://127.0.0.1:9090/next").is_ok());
        assert!(validate_redirect_target(local, "https://github.com/next").is_ok());
        assert!(validate_redirect_target(local, "http://example.com/next").is_err());
    }

    #[test]
    fn validates_download_urls_belonging_to_repository() {
        let repo = "malikrajat/kestrel";
        assert!(validate_asset_url(
            "https://github.com/malikrajat/kestrel/releases/download/v0.2.0/Kestrel_0.2.0_x64.msix",
            repo
        )
        .is_ok());
        for bad in [
            "http://github.com/malikrajat/kestrel/releases/download/v0.2.0/a.msix",
            "https://evil.example/malikrajat/kestrel/releases/download/v0.2.0/a.msix",
            "https://github.com/other/repo/releases/download/v0.2.0/a.msix",
            "https://github.com/malikrajat/kestrel/archive/refs/heads/main.zip",
            "https://github.com/malikrajat/kestrel/releases/download/v0.2.0/a.msix\nX: y",
        ] {
            assert!(
                validate_asset_url(bad, repo).is_err(),
                "{bad} should be rejected"
            );
        }
        assert!(validate_asset_url(
            "https://github.com/malikrajat/kestrel/releases/download/v0.2.0/a.msix",
            ""
        )
        .is_err());
    }

    #[test]
    fn sanitizes_file_names_and_extensions() {
        assert_eq!(
            sanitize_file_name("Kestrel_0.2.0_x64.msix").as_deref(),
            Some("Kestrel_0.2.0_x64.msix")
        );
        assert_eq!(
            sanitize_file_name("../../evil name.msix").as_deref(),
            Some("evil_name.msix")
        );
        assert_eq!(sanitize_file_name(".hidden"), None);
        assert_eq!(sanitize_file_name("..."), None);
        assert_eq!(sanitize_file_name(""), None);
        assert!(is_allowed_update_extension("Kestrel_0.2.0_x64.msix"));
        assert!(is_allowed_update_extension("App.AppImage"));
        assert!(is_allowed_update_extension("Kestrel_2.0.0_universal.dmg"));
        assert!(!is_allowed_update_extension("notes.txt"));
    }

    #[test]
    fn chooses_universal_macos_dmg_asset() {
        let json = release_json(
            "v2.1.0",
            false,
            &[
                (
                    "Kestrel_2.1.0_x64.dmg",
                    "https://github.com/malikrajat/kestrel/releases/download/v2.1.0/Kestrel_2.1.0_x64.dmg",
                    5_000_000,
                    None,
                ),
                (
                    "Kestrel_2.1.0_universal.dmg",
                    "https://github.com/malikrajat/kestrel/releases/download/v2.1.0/Kestrel_2.1.0_universal.dmg",
                    6_000_000,
                    None,
                ),
                (
                    "Kestrel_2.1.0_aarch64.pkg",
                    "https://github.com/malikrajat/kestrel/releases/download/v2.1.0/Kestrel_2.1.0_aarch64.pkg",
                    6_500_000,
                    None,
                ),
            ],
        );
        let release: GithubRelease = serde_json::from_str(&json).unwrap();
        for arch in ["aarch64", "x86_64"] {
            let result = evaluate_releases(
                "2.0.0",
                "stable",
                std::slice::from_ref(&release),
                "malikrajat/kestrel",
                "macos",
                arch,
                1,
            )
            .unwrap();
            let asset = result.update.unwrap().asset.unwrap();
            assert_eq!(asset.kind, "dmg");
            assert_eq!(asset.name, "Kestrel_2.1.0_universal.dmg", "arch {arch}");
        }
    }

    #[test]
    fn detects_store_packaged_paths() {
        assert!(is_packaged_exe_path(Some(Path::new(
            r"C:\Program Files\WindowsApps\RajatMalik.Kestrel_0.1.0.0_x64__abc\kestrel.exe"
        ))));
        assert!(!is_packaged_exe_path(Some(Path::new(
            r"C:\Users\Rajat\AppData\Local\Kestrel\kestrel.exe"
        ))));
        assert!(!is_packaged_exe_path(None));
    }

    #[test]
    fn computes_digest_and_streams_download_from_local_http() {
        let payload: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let digest = sha256_hex(&payload);
        assert_ne!(digest, "0".repeat(64));

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server_payload = payload.clone();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 1024];
            let _ = stream.read(&mut request);
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                server_payload.len()
            );
            stream.write_all(header.as_bytes()).unwrap();
            // Write in small pieces so the client sees multiple reads.
            for chunk in server_payload.chunks(16 * 1024) {
                stream.write_all(chunk).unwrap();
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let destination = dir.path().join("update.msix");
        let mut samples = Vec::new();
        let downloaded = download_to_file(
            &format!("http://{addr}/update.msix"),
            &destination,
            Some(payload.len() as u64),
            Some(&digest),
            &mut |received, total| samples.push((received, total)),
        )
        .unwrap();
        server.join().unwrap();
        assert_eq!(downloaded.bytes, payload.len() as u64);
        assert_eq!(downloaded.sha256, digest);
        assert!(downloaded.digest_verified);
        assert_eq!(fs::read(&destination).unwrap(), payload);
        assert!(samples.len() >= 2);
        assert!(!dir.path().join(".update.msix.part").exists());
    }

    #[test]
    fn rejects_download_with_bad_digest_and_cleans_temp() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 1024];
            let _ = stream.read(&mut request);
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello",
                )
                .unwrap();
        });
        let dir = tempfile::tempdir().unwrap();
        let destination = dir.path().join("update.msix");
        let err = download_to_file(
            &format!("http://{addr}/update.msix"),
            &destination,
            Some(5),
            Some(&"0".repeat(64)),
            &mut |_, _| {},
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::Internal);
        assert!(!destination.exists());
        assert!(!dir.path().join(".update.msix.part").exists());
    }

    #[test]
    fn resolve_downloaded_update_blocks_other_locations() {
        let root = tempfile::tempdir().unwrap();
        let updates = root.path().join("updates");
        fs::create_dir_all(updates.join("0.2.0")).unwrap();
        let inside = updates.join("0.2.0").join("Kestrel.msix");
        fs::write(&inside, b"pkg").unwrap();
        let resolved = resolve_downloaded_update(&updates, &inside).unwrap();
        assert!(resolved.ends_with("Kestrel.msix"));

        let outside = root.path().join("outside.msix");
        fs::write(&outside, b"pkg").unwrap();
        assert!(resolve_downloaded_update(&updates, &outside).is_err());

        let bad_ext = updates.join("0.2.0").join("readme.txt");
        fs::write(&bad_ext, b"txt").unwrap();
        assert!(resolve_downloaded_update(&updates, &bad_ext).is_err());
    }

    #[test]
    fn verified_download_record_blocks_swapped_or_unrecorded_files() {
        let root = tempfile::tempdir().unwrap();
        let updates = root.path().join("updates");
        let version_dir = updates.join("1.6.0");
        fs::create_dir_all(&version_dir).unwrap();
        let payload = b"verified-installer-bytes";
        let installer = version_dir.join("Kestrel_1.6.0_x64-setup.exe");
        fs::write(&installer, payload).unwrap();
        let digest = sha256_hex(payload);
        let service = UpdateService::new();

        // Without a download record nothing can be launched.
        assert!(service
            .resolve_verified_download(&updates, &installer)
            .is_err());

        service.record_download(&installer, payload.len() as u64, &digest);
        let resolved = service
            .resolve_verified_download(&updates, &installer)
            .unwrap();
        assert!(resolved.ends_with("Kestrel_1.6.0_x64-setup.exe"));

        // Tampering with the file after download is detected and clears the record.
        fs::write(&installer, b"verified-installer-byteZ").unwrap();
        let err = service
            .resolve_verified_download(&updates, &installer)
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::Internal);
        assert!(err.message.contains("changed after it was verified"));
        assert!(service
            .resolve_verified_download(&updates, &installer)
            .is_err());

        // A different file dropped into the updates folder is rejected even with a record.
        let other = version_dir.join("Kestrel_1.6.0_x64.msi");
        fs::write(&other, payload).unwrap();
        service.record_download(&other, payload.len() as u64, &digest);
        assert!(service
            .resolve_verified_download(&updates, &installer)
            .is_err());
    }

    struct MapFetcher {
        responses: HashMap<String, FetchedResponse>,
    }

    impl ReleaseFetcher for MapFetcher {
        fn fetch(
            &self,
            url: &str,
            _timeout_secs: u64,
            _max_bytes: u64,
        ) -> Result<FetchedResponse, KestrelError> {
            self.responses
                .get(url)
                .cloned()
                .ok_or_else(|| network_error("Unexpected URL in test fetcher.", &url))
        }
    }

    fn signed_manifest_fixture(
        keypair: &ring::signature::Ed25519KeyPair,
        payload: &[u8],
        manifest_url: &str,
    ) -> (serde_json::Value, String) {
        let digest = sha256_hex(payload);
        let asset_url =
            "https://github.com/malikrajat/kestrel/releases/download/v2.1.0/Kestrel_2.1.0_x64-setup.exe";
        let artifact_signature =
            crate::update_signing::sign_bytes(keypair, &hex::decode(&digest).expect("digest hex"));
        let body = serde_json::json!({
            "schemaVersion": 1,
            "version": "2.1.0",
            "channel": "stable",
            "publishedAt": "2026-12-26T12:00:00Z",
            "notes": "Signed release notes",
            "mandatory": false,
            "rollbackFrom": ["2.0.0"],
            "platforms": {
                "windows-x86_64": {
                    "url": asset_url,
                    "signature": artifact_signature,
                    "sizeBytes": payload.len(),
                    "sha256": digest
                }
            }
        });
        let canonical = crate::update_signing::canonical_json(&body);
        let manifest_signature = crate::update_signing::sign_bytes(keypair, canonical.as_bytes());
        let mut manifest = body;
        manifest.as_object_mut().unwrap().insert(
            "manifestSignature".to_string(),
            serde_json::Value::String(manifest_signature.clone()),
        );
        let _ = manifest_url;
        (manifest, artifact_signature)
    }

    #[test]
    fn signed_manifest_check_verifies_and_replaces_platform_asset() {
        let (keypair, public_key) = crate::update_signing::test_keypair();
        let payload = b"signed-installer-payload";
        let manifest_url =
            "https://github.com/malikrajat/kestrel/releases/download/v2.1.0/update-manifest.json";
        let (manifest, signature) = signed_manifest_fixture(&keypair, payload, manifest_url);
        let manifest_bytes = serde_json::to_vec(&manifest).unwrap();
        let release = release_json(
            "v2.1.0",
            false,
            &[
                (
                    "Kestrel_2.1.0_x64-setup.exe",
                    "https://github.com/malikrajat/kestrel/releases/download/v2.1.0/Kestrel_2.1.0_x64-setup.exe",
                    payload.len() as u64,
                    Some("sha256:1111111111111111111111111111111111111111111111111111111111111111"),
                ),
                (
                    "update-manifest.json",
                    manifest_url,
                    manifest_bytes.len() as u64,
                    None,
                ),
            ],
        );
        let releases_url = "https://api.github.com/repos/malikrajat/kestrel/releases/latest";
        let resolver = |manifest_body: Vec<u8>| MapFetcher {
            responses: HashMap::from([
                (
                    releases_url.to_string(),
                    FetchedResponse {
                        status: 200,
                        body: release.clone().into_bytes(),
                    },
                ),
                (
                    manifest_url.to_string(),
                    FetchedResponse {
                        status: 200,
                        body: manifest_body,
                    },
                ),
            ]),
        };
        let settings = UpdateSettings {
            repository: "malikrajat/kestrel".into(),
            channel: "stable".into(),
            ..UpdateSettings::default()
        };
        let result = check_for_update_with_key(
            &settings,
            &resolver(manifest_bytes.clone()),
            "windows",
            "x86_64",
            Some(&public_key),
        )
        .unwrap();
        let update = result.update.unwrap();
        let asset = update.asset.unwrap();
        assert_eq!(asset.name, "Kestrel_2.1.0_x64-setup.exe");
        assert_eq!(asset.sha256.as_deref(), Some(sha256_hex(payload).as_str()));
        assert_eq!(asset.signature.as_deref(), Some(signature.as_str()));
        assert!(asset.recommended);
        assert!(update
            .assets
            .iter()
            .any(|item| item.name == "update-manifest.json" && !item.recommended));

        // Tampering with the manifest body invalidates the signature.
        let mut tampered = manifest_bytes.clone();
        let text = String::from_utf8(tampered.clone()).unwrap();
        tampered = text
            .replacen("Signed release notes", "Evil notes", 1)
            .into_bytes();
        let error = check_for_update_with_key(
            &settings,
            &resolver(tampered),
            "windows",
            "x86_64",
            Some(&public_key),
        )
        .unwrap_err();
        assert!(error.message.contains("manifest signature is invalid"));
    }

    #[test]
    fn signed_manifest_requires_manifest_asset_when_key_configured() {
        let (_keypair, public_key) = crate::update_signing::test_keypair();
        let release = release_json(
            "v2.1.0",
            false,
            &[(
                "Kestrel_2.1.0_x64-setup.exe",
                "https://github.com/malikrajat/kestrel/releases/download/v2.1.0/Kestrel_2.1.0_x64-setup.exe",
                100,
                None,
            )],
        );
        let fetcher = FakeFetcher {
            response: FetchedResponse {
                status: 200,
                body: release.into_bytes(),
            },
        };
        let settings = UpdateSettings {
            repository: "malikrajat/kestrel".into(),
            channel: "stable".into(),
            ..UpdateSettings::default()
        };
        let error =
            check_for_update_with_key(&settings, &fetcher, "windows", "x86_64", Some(&public_key))
                .unwrap_err();
        assert!(error.message.contains("signed update manifest"));
    }

    #[test]
    fn downloaded_artifact_signature_policy_fails_closed() {
        let (keypair, public_key) = crate::update_signing::test_keypair();
        let payload = b"installer bytes";
        let digest = sha256_hex(payload);
        let signature = crate::update_signing::sign_bytes(&keypair, &hex::decode(&digest).unwrap());
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("Kestrel_2.1.0_x64-setup.exe");
        let signed_asset = UpdateAsset {
            name: "Kestrel_2.1.0_x64-setup.exe".into(),
            url: "https://github.com/malikrajat/kestrel/releases/download/v2.1.0/Kestrel_2.1.0_x64-setup.exe".into(),
            size_bytes: payload.len() as u64,
            sha256: Some(digest.clone()),
            kind: "exe".into(),
            recommended: true,
            signature: Some(signature.clone()),
        };
        fs::write(&file, payload).unwrap();
        assert!(
            verify_downloaded_signature(&file, &digest, &signed_asset, Some(&public_key)).unwrap()
        );
        assert!(file.exists());

        // Tampered digest discards the downloaded file.
        let wrong_digest = sha256_hex(b"other bytes");
        assert!(verify_downloaded_signature(
            &file,
            &wrong_digest,
            &signed_asset,
            Some(&public_key)
        )
        .is_err());
        assert!(!file.exists());

        // Key configured but asset unsigned -> discarded.
        fs::write(&file, payload).unwrap();
        let unsigned_asset = UpdateAsset {
            signature: None,
            ..signed_asset.clone()
        };
        assert!(
            verify_downloaded_signature(&file, &digest, &unsigned_asset, Some(&public_key))
                .is_err()
        );
        assert!(!file.exists());

        // Signed asset without a configured key -> discarded.
        fs::write(&file, payload).unwrap();
        assert!(verify_downloaded_signature(&file, &digest, &signed_asset, None).is_err());
        assert!(!file.exists());

        // Legacy fallback when no key is configured and no signature is present.
        fs::write(&file, payload).unwrap();
        assert!(!verify_downloaded_signature(&file, &digest, &unsigned_asset, None).unwrap());
        assert!(file.exists());
    }
}
