// Included from lib.rs on `cfg(windows)`. All `unsafe` calls are Win32/COM
// interop; every block carries a `// SAFETY:` note describing the invariant.

use kestrel_core::{
    ClipboardPayload, KestrelError, IconImage, IconOverlay, RootInfo, ShellVerb, TrashEntry,
};
use std::ffi::c_void;
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use windows::core::{PCSTR, PCWSTR};
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND, SIZE};
use windows::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_READONLY, FILE_FLAGS_AND_ATTRIBUTES, GetFileAttributesW, SetFileAttributesW,
    INVALID_FILE_ATTRIBUTES,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{
    GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock,
};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, DeleteObject, GetDC, GetDIBits,
    GetObjectW, HDC, HGDIOBJ, ReleaseDC,
};
use windows::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_NORMAL, GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives,
    GetVolumeInformationW, GetVolumePathNameW,
};
use windows::Win32::System::Com::{
    COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize, IDataObject,
};
use windows::Win32::System::Ole::{DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_MOVE};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX, IContextMenu, IShellFolder, IShellItemImageFactory,
    SHBindToObject, SHBindToParent, SHCreateItemFromParsingName, SHDoDragDrop, SHFILEINFOW,
    SHGFI_ICON, SHGFI_LARGEICON, SHGFI_OVERLAYINDEX, SHGetFileInfoW, SHParseDisplayName, SIIGBF,
    SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY, SIIGBF_THUMBNAILONLY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, DestroyIcon, DestroyMenu, GetIconInfo, GetMenuItemCount, GetMenuItemID,
    GetMenuState, GetMenuStringW, GetSubMenu, HICON, HMENU, ICONINFO, MF_BYPOSITION, MF_SEPARATOR,
    SW_SHOWNORMAL,
};
use windows::Win32::UI::Shell::ShellExecuteW;

const MAX_MENU_ITEMS: usize = 512;

pub(crate) fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn wide_str(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn human_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut index = 0usize;
    while value >= 1024.0 && index < UNITS.len() - 1 {
        value /= 1024.0;
        index += 1;
    }
    if index == 0 {
        format!("{bytes} B")
    } else if value >= 100.0 {
        format!("{value:.0} {}", UNITS[index])
    } else {
        format!("{value:.1} {}", UNITS[index])
    }
}

/// Opens a local path with the OS default handler (ShellExecuteW "open").
pub fn open_with_default_app(path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let _com = ComGuard::new()?;
    let wide_path = wide(path);
    let verb = wide_str("open");
    // SAFETY: both UTF-16 buffers are NUL-terminated and outlive the call.
    let instance = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(wide_path.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if instance.0 as isize > 32 {
        Ok(())
    } else {
        let code = instance.0 as isize;
        let hint = if code == 1155 || code <= 32 {
            " No app is associated with this file type — choose Open with… or set a default app."
        } else {
            ""
        };
        Err(KestrelError::internal(format!(
            "Windows could not open the item (ShellExecuteW code {code}).{hint}"
        ))
        .with_location(path.display().to_string()))
    }
}

/// Opens an HTTPS URL in the user's default browser with ShellExecuteW.
pub fn open_url(url: &str) -> Result<(), KestrelError> {
    let verb = wide_str("open");
    let target = wide_str(url);
    // SAFETY: both UTF-16 buffers are NUL-terminated and outlive the call.
    let instance = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if instance.0 as isize > 32 {
        Ok(())
    } else {
        Err(KestrelError::internal(format!(
            "Windows could not open the link (ShellExecuteW code {}).",
            instance.0 as isize
        )))
    }
}

/// Returns true when `path` is on a fixed local drive. Used to avoid
/// blocking on UNC paths, mapped network drives, removable/optical media or
/// WSL shares during UI-adjacent existence checks.
pub fn is_fixed_local_path(path: &Path) -> bool {
    let text = path.to_string_lossy();
    let bytes = text.as_bytes();
    if bytes.len() < 2 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return false;
    }
    let root = format!("{}:\\", bytes[0] as char);
    let wide_root = wide_str(&root);
    // SAFETY: NUL-terminated drive root path; GetDriveTypeW only reads it.
    unsafe { GetDriveTypeW(PCWSTR(wide_root.as_ptr())) == 3 }
}

/// Enumerates ready logical drives with labels, type and free-space details.
pub fn list_roots() -> Vec<RootInfo> {
    let mut roots = Vec::new();
    // SAFETY: no pointers; returns a bitmask of available drive letters.
    let mask = unsafe { GetLogicalDrives() };
    for index in 0..26u32 {
        if mask & (1 << index) == 0 {
            continue;
        }
        let letter = (b'A' + index as u8) as char;
        let root = format!("{letter}:\\");
        let wide_root = wide_str(&root);
        // SAFETY: NUL-terminated root path.
        let drive_type = unsafe { GetDriveTypeW(PCWSTR(wide_root.as_ptr())) };
        let kind = match drive_type {
            2 => "removable",
            3 => "fixed",
            4 => "network",
            5 => "optical",
            6 => "ramdisk",
            _ => "drive",
        };
        let mut volume_name = [0u16; 261];
        // SAFETY: buffer outlives the call; other outputs are optional.
        let has_volume = unsafe {
            GetVolumeInformationW(
                PCWSTR(wide_root.as_ptr()),
                Some(&mut volume_name),
                None,
                None,
                None,
                None,
            )
        }
        .is_ok();
        let volume = if has_volume {
            let len = volume_name
                .iter()
                .position(|&ch| ch == 0)
                .unwrap_or(volume_name.len());
            String::from_utf16_lossy(&volume_name[..len]).trim().to_string()
        } else {
            String::new()
        };
        let mut free_available = 0u64;
        let mut total = 0u64;
        let mut total_free = 0u64;
        // SAFETY: valid pointers to stack u64 values.
        let has_space = unsafe {
            GetDiskFreeSpaceExW(
                PCWSTR(wide_root.as_ptr()),
                Some(&mut free_available),
                Some(&mut total),
                Some(&mut total_free),
            )
        }
        .is_ok();
        let default_label = match kind {
            "fixed" => "Local Disk",
            "removable" => "Removable Disk",
            "network" => "Network Drive",
            "optical" => "DVD Drive",
            "ramdisk" => "RAM Disk",
            _ => "Drive",
        };
        let label_text = if volume.is_empty() {
            default_label.to_string()
        } else {
            volume
        };
        let letter_label = format!("{letter}:");
        let detail = if has_space && total > 0 {
            Some(format!(
                "{} free of {}",
                human_bytes(free_available),
                human_bytes(total)
            ))
        } else if kind == "optical" {
            Some("No media".to_string())
        } else {
            None
        };
        roots.push(RootInfo {
            path: root,
            label: format!("{label_text} ({letter_label})"),
            kind: kind.to_string(),
            detail,
            free_bytes: has_space.then_some(free_available),
            total_bytes: (has_space && total > 0).then_some(total),
        });
    }
    roots
}

/// Serializes in-process COM shell calls across worker threads. Windows shell
/// providers and image-list helpers share process-wide resources; one call at
/// a time keeps concurrent icon/menu/property requests deterministic (menu
/// enumeration/invocation runs isolated in a helper process anyway).
pub(crate) static COM_SHELL_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Initializes COM as apartment-threaded for the duration of a shell call.
/// If the thread already has a different COM apartment we proceed without
/// uninitializing it on drop (RPC_E_CHANGED_MODE).
pub(crate) struct ComGuard {
    should_uninitialize: bool,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl ComGuard {
    pub(crate) fn new() -> Result<Self, KestrelError> {
        let lock = COM_SHELL_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // SAFETY: `CoInitializeEx` with a null reserved pointer is always sound;
        // pairing with `CoUninitialize` on success is handled in `Drop`.
        unsafe {
            let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            if hr.is_ok() {
                Ok(Self {
                    should_uninitialize: true,
                    _lock: lock,
                })
            } else if hr.0 == 0x8001_0106u32 as i32 {
                // RPC_E_CHANGED_MODE: COM already initialized on this thread.
                Ok(Self {
                    should_uninitialize: false,
                    _lock: lock,
                })
            } else {
                Err(KestrelError::internal(format!(
                    "COM initialization failed (HRESULT 0x{:08X}).",
                    hr.0 as u32
                )))
            }
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninitialize {
            // SAFETY: balances the successful `CoInitializeEx` in `new`.
            unsafe { CoUninitialize() };
        }
    }
}

/// Shell overlay index from `SHGetFileInfoW`'s `iIcon` (upper eight bits).
fn shell_overlay_index(i_icon: i32) -> u32 {
    ((i_icon as u32) >> 24) & 0xFF
}

/// Reports shell overlay badges (shortcut, shared, sync/cloud/offline, read-only)
/// for an item (item 9.03). Uses SHGetFileInfoW's overlay index from the system
/// image list; unknown third-party overlays use a stable `other:<n>` kind.
pub fn shell_overlays(path: &Path) -> Vec<IconOverlay> {
    let mut overlays = Vec::new();
    if !path.exists() {
        return overlays;
    }
    if let Ok(_com) = ComGuard::new() {
        let wide_path = wide(path);
        let mut info = SHFILEINFOW::default();
        // SAFETY: valid UTF-16 path; returned icon destroyed below.
        let result = unsafe {
            SHGetFileInfoW(
                PCWSTR(wide_path.as_ptr()),
                FILE_ATTRIBUTE_NORMAL,
                Some(&mut info),
                size_of::<SHFILEINFOW>() as u32,
                SHGFI_ICON | SHGFI_LARGEICON | SHGFI_OVERLAYINDEX,
            )
        };
        if result != 0 {
            if !info.hIcon.is_invalid() {
                // SAFETY: icon owned by this function after SHGetFileInfoW.
                unsafe {
                    let _ = DestroyIcon(info.hIcon);
                }
            }
            // SHGFI_OVERLAYINDEX stores the overlay index in the upper eight
            // bits of iIcon; the lower bits are the base icon index. Reading
            // all of iIcon would misclassify ordinary icons (for example base
            // icon index 4) as cloud/sync overlays on every local item.
            let index = shell_overlay_index(info.iIcon);
            if index > 0 {
                let known = match index {
                    1 => Some(("shortcut", "Shortcut")),
                    2 => Some(("shared", "Shared")),
                    3 => Some(("offline", "Offline")),
                    4 => Some(("cloud", "Cloud / sync status")),
                    5 => Some(("sync", "Sync status")),
                    _ => None,
                };
                if let Some((kind, label)) = known {
                    overlays.push(IconOverlay {
                        kind: kind.to_string(),
                        label: label.to_string(),
                        overlay_index: Some(index),
                    });
                } else {
                    overlays.push(IconOverlay {
                        kind: format!("other:{index}"),
                        label: format!("Shell overlay {index}"),
                        overlay_index: Some(index),
                    });
                }
            }
        }
    }
    // Read-only is reliably exposed via file attributes even when the shell
    // has no overlay image registered.
    if let Ok(metadata) = std::fs::metadata(path) {
        if metadata.permissions().readonly() {
            overlays.push(IconOverlay {
                kind: "readonly".to_string(),
                label: "Read-only".to_string(),
                overlay_index: None,
            });
        }
    }
    overlays
}

/// Extracts a native shell icon or thumbnail as RGBA8.
///
/// Order: `IShellItemImageFactory::GetImage` (icon-only, biggersizeok) then
/// `SHGetFileInfoW(SHGFI_ICON | SHGFI_LARGEICON)` as fallback.
pub fn extract_shell_image(path: &Path, size: u32) -> Result<IconImage, KestrelError> {
    let _com = ComGuard::new()?;
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let wide_path = wide(path);
    let pcw = PCWSTR(wide_path.as_ptr());
    let requested = size.clamp(16, 512) as i32;

    // SAFETY: `pcw` is a NUL-terminated UTF-16 buffer that outlives the call.
    let factory = unsafe {
        SHCreateItemFromParsingName::<_, _, IShellItemImageFactory>(pcw, None)
    };
    if let Ok(factory) = factory {
        let flags = SIIGBF(SIIGBF_ICONONLY.0 | SIIGBF_BIGGERSIZEOK.0);
        // SAFETY: valid COM interface; HBITMAP returned must be deleted by us.
        if let Ok(hbitmap) = unsafe {
            factory.GetImage(
                SIZE {
                    cx: requested,
                    cy: requested,
                },
                flags,
            )
        } {
            // SAFETY: `hbitmap` is a valid GDI bitmap owned by this function.
            let converted = unsafe { hbitmap_to_rgba(hbitmap) };
            // SAFETY: deleting the HBITMAP exactly once after conversion.
            unsafe {
                let _ = DeleteObject(HGDIOBJ(hbitmap.0));
            }
            if let Ok((width, height, rgba, had_alpha)) = converted {
                return Ok(IconImage {
                    width,
                    height,
                    rgba: if had_alpha {
                        rgba
                    } else {
                        flatten_alpha(rgba)
                    },
                    source: "shell-image-factory".to_string(),
                });
            }
        }
    }

    // Fallback: classic shell icon.
    let mut info = SHFILEINFOW::default();
    // SAFETY: `info` is a valid writable SHFILEINFOW and the path is NUL-terminated.
    let result = unsafe {
        SHGetFileInfoW(
            pcw,
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info),
            size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if result == 0 || info.hIcon.is_invalid() {
        return Err(KestrelError::internal(
            "Windows shell could not produce an icon for this item.",
        )
        .with_location(path.display().to_string()));
    }
    // SAFETY: `info.hIcon` is a valid icon owned by this function until DestroyIcon.
    let converted = unsafe { hicon_to_rgba(info.hIcon) };
    // SAFETY: destroys the icon returned by SHGetFileInfoW exactly once.
    unsafe {
        let _ = DestroyIcon(info.hIcon);
    }
    let (width, height, rgba) = converted?;
    Ok(IconImage {
        width,
        height,
        rgba,
        source: "shell-icon".to_string(),
    })
}

/// Produces a thumbnail through the Windows shell thumbnail provider (images,
/// videos, PDFs, Office documents and folder composites when available), falling
/// back to the native icon when no thumbnail provider exists.
pub fn extract_shell_thumbnail(path: &Path, size: u32) -> Result<IconImage, KestrelError> {
    let _com = ComGuard::new()?;
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let wide_path = wide(path);
    let pcw = PCWSTR(wide_path.as_ptr());
    let requested = size.clamp(32, 512) as i32;
    // SAFETY: `pcw` is a NUL-terminated UTF-16 buffer that outlives the call.
    let factory = unsafe {
        SHCreateItemFromParsingName::<_, _, IShellItemImageFactory>(pcw, None)
    };
    if let Ok(factory) = factory {
        // Try a real thumbnail first (no icon fallback), then allow the shell
        // to return the best available image (including folder composites).
        for flags in [
            SIIGBF(SIIGBF_THUMBNAILONLY.0 | SIIGBF_BIGGERSIZEOK.0),
            SIIGBF(SIIGBF_BIGGERSIZEOK.0),
        ] {
            // SAFETY: valid COM interface; returned HBITMAP is owned by us.
            if let Ok(hbitmap) = unsafe {
                factory.GetImage(
                    SIZE {
                        cx: requested,
                        cy: requested,
                    },
                    flags,
                )
            } {
                // SAFETY: `hbitmap` is a valid GDI bitmap owned by this function.
                let converted = unsafe { hbitmap_to_rgba(hbitmap) };
                // SAFETY: deletes the HBITMAP exactly once after conversion.
                unsafe {
                    let _ = DeleteObject(HGDIOBJ(hbitmap.0));
                }
                if let Ok((width, height, rgba, had_alpha)) = converted {
                    if width >= 16 && height >= 16 {
                        return Ok(IconImage {
                            width,
                            height,
                            rgba: if had_alpha {
                                rgba
                            } else {
                                flatten_alpha(rgba)
                            },
                            source: "shell-thumbnail".to_string(),
                        });
                    }
                }
            }
        }
    }
    drop(_com);
    extract_shell_image(path, size)
}

fn flatten_alpha(mut rgba: Vec<u8>) -> Vec<u8> {
    for pixel in rgba.chunks_exact_mut(4) {
        pixel[3] = 255;
    }
    rgba
}

struct BitmapPixels {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
    had_alpha: bool,
}

/// Reads a GDI bitmap into top-down RGBA8 using `GetDIBits`.
///
/// # Safety
/// `hbm` must be a valid HBITMAP for the duration of the call.
unsafe fn bitmap_to_rgba(hbm: windows::Win32::Graphics::Gdi::HBITMAP) -> Result<BitmapPixels, KestrelError> {
    let mut bitmap = BITMAP::default();
    // SAFETY: `bitmap` is valid writable memory of the correct size.
    let got = unsafe {
        GetObjectW(
            HGDIOBJ(hbm.0),
            size_of::<BITMAP>() as i32,
            Some(&mut bitmap as *mut BITMAP as *mut c_void),
        )
    };
    if got == 0 || bitmap.bmWidth <= 0 || bitmap.bmHeight <= 0 {
        return Err(KestrelError::internal("Unable to read bitmap dimensions."));
    }
    if bitmap.bmWidth > 4096 || bitmap.bmHeight > 4096 {
        return Err(KestrelError::internal("Bitmap dimensions are too large."));
    }
    let width = bitmap.bmWidth;
    let height = bitmap.bmHeight;
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height; // top-down rows
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB.0;

    let buffer_len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or_else(|| KestrelError::internal("Bitmap dimensions are too large."))?;
    let mut buffer = vec![0u8; buffer_len];
    // SAFETY: a screen DC is valid for GetDIBits; buffer is sized for 32bpp.
    let hdc: HDC = unsafe { GetDC(None) };
    if hdc.is_invalid() {
        return Err(KestrelError::internal("Unable to acquire a device context."));
    }
    let lines = unsafe {
        GetDIBits(
            hdc,
            hbm,
            0,
            height as u32,
            Some(buffer.as_mut_ptr() as *mut c_void),
            &mut info,
            DIB_RGB_COLORS,
        )
    };
    // SAFETY: releases the DC acquired above.
    unsafe {
        ReleaseDC(None, hdc);
    }
    if lines == 0 {
        return Err(KestrelError::internal("GetDIBits failed for shell image."));
    }
    // BGRA -> RGBA and detect whether the provider wrote meaningful alpha.
    let mut had_alpha = false;
    for pixel in buffer.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        if pixel[3] != 0 {
            had_alpha = true;
        }
    }
    Ok(BitmapPixels {
        width: width as u32,
        height: height as u32,
        rgba: buffer,
        had_alpha,
    })
}

/// # Safety
/// `hbm` must be a valid HBITMAP; the caller keeps it alive until this returns.
unsafe fn hbitmap_to_rgba(
    hbm: windows::Win32::Graphics::Gdi::HBITMAP,
) -> Result<(u32, u32, Vec<u8>, bool), KestrelError> {
    // SAFETY: forwarded contract from the caller.
    let pixels = unsafe { bitmap_to_rgba(hbm) }?;
    Ok((pixels.width, pixels.height, pixels.rgba, pixels.had_alpha))
}

/// Converts an HICON to RGBA8. Color bitmaps with alpha are used directly;
/// otherwise the 1bpp mask is applied as transparency.
///
/// # Safety
/// `hicon` must be a valid HICON for the duration of the call.
unsafe fn hicon_to_rgba(hicon: HICON) -> Result<(u32, u32, Vec<u8>), KestrelError> {
    let mut icon_info = ICONINFO::default();
    // SAFETY: valid icon handle and writable ICONINFO.
    unsafe { GetIconInfo(hicon, &mut icon_info) }
        .map_err(|e| KestrelError::internal(format!("GetIconInfo failed: {e}")))?;

    let cleanup = |info: &ICONINFO| {
        // SAFETY: bitmaps returned by GetIconInfo are owned by the caller.
        unsafe {
            if !info.hbmColor.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(info.hbmColor.0));
            }
            if !info.hbmMask.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(info.hbmMask.0));
            }
        }
    };

    if icon_info.hbmColor.is_invalid() {
        cleanup(&icon_info);
        return Err(KestrelError::internal(
            "Monochrome shell icons are not supported by the Phase 1 spike.",
        ));
    }

    // SAFETY: color bitmap is valid while icon_info is alive.
    let color = unsafe { bitmap_to_rgba(icon_info.hbmColor) };
    let mut pixels = match color {
        Ok(p) => p,
        Err(e) => {
            cleanup(&icon_info);
            return Err(e);
        }
    };

    if !pixels.had_alpha && !icon_info.hbmMask.is_invalid() {
        // SAFETY: apply the AND-mask (1 = transparent) when the color bitmap
        // carries no alpha channel.
        if let Ok(mask_bits) = unsafe { read_mask_bits(icon_info.hbmMask, pixels.width as i32, pixels.height as i32) } {
            for (i, pixel) in pixels.rgba.chunks_exact_mut(4).enumerate() {
                let bit = mask_bits.get(i).copied().unwrap_or(0);
                if bit == 0 {
                    pixel[3] = 255;
                } else {
                    pixel[3] = 0;
                    pixel[0] = 0;
                    pixel[1] = 0;
                    pixel[2] = 0;
                }
            }
        } else {
            for pixel in pixels.rgba.chunks_exact_mut(4) {
                pixel[3] = 255;
            }
        }
    } else if pixels.had_alpha {
        // Some legacy icons write 0 alpha for fully opaque pixels; leave values
        // that have any alpha untouched (modern shell icons set this correctly).
    }

    cleanup(&icon_info);
    Ok((pixels.width, pixels.height, pixels.rgba))
}

/// Reads a 1bpp monochrome mask into a flat vector of 0/1 values (row-major).
///
/// # Safety
/// `hbm_mask` must be a valid monochrome HBITMAP with the given dimensions.
unsafe fn read_mask_bits(
    hbm_mask: windows::Win32::Graphics::Gdi::HBITMAP,
    width: i32,
    height: i32,
) -> Result<Vec<u8>, KestrelError> {
    if width <= 0 || height <= 0 || width > 4096 || height > 4096 {
        return Err(KestrelError::internal("Icon mask dimensions are invalid."));
    }
    let stride = (width as usize).div_ceil(32) * 4;
    let buffer_len = stride
        .checked_mul(height as usize)
        .ok_or_else(|| KestrelError::internal("Icon mask dimensions are too large."))?;
    let bits_len = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| KestrelError::internal("Icon mask dimensions are too large."))?;
    let mut buffer = vec![0u8; buffer_len];
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 1;
    info.bmiHeader.biCompression = BI_RGB.0;
    // SAFETY: screen DC + 1bpp buffer sized from width/height.
    let hdc = unsafe { GetDC(None) };
    let lines = unsafe {
        GetDIBits(
            hdc,
            hbm_mask,
            0,
            height as u32,
            Some(buffer.as_mut_ptr() as *mut c_void),
            &mut info,
            DIB_RGB_COLORS,
        )
    };
    unsafe { ReleaseDC(None, hdc) };
    if lines == 0 {
        return Err(KestrelError::internal("GetDIBits failed for icon mask."));
    }
    let mut bits = vec![0u8; bits_len];
    for y in 0..height as usize {
        for x in 0..width as usize {
            let byte = buffer[y * stride + x / 8];
            bits[y * (width as usize) + x] = (byte >> (7 - (x % 8))) & 1;
        }
    }
    Ok(bits)
}

struct ResolvedMenu {
    _menu: IContextMenu,
    hmenu: HMENU,
    /// Full PIDLs allocated by the shell; freed in `Drop`.
    owned_pidls: Vec<*mut ITEMIDLIST>,
}

impl Drop for ResolvedMenu {
    fn drop(&mut self) {
        // SAFETY: `hmenu` was created by CreatePopupMenu and is destroyed once.
        unsafe {
            let _ = DestroyMenu(self.hmenu);
        }
        // SAFETY: each pointer was allocated by SHParseDisplayName via CoTaskMemAlloc.
        for pidl in self.owned_pidls.drain(..) {
            unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
        }
    }
}

/// Builds the shell `IContextMenu` for either selected items (all in the same
/// parent folder) or a folder background.
fn build_shell_menu(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
) -> Result<ResolvedMenu, KestrelError> {
    if paths.is_empty() && background_dir.is_none() {
        return Err(KestrelError::invalid_input(
            "At least one path or a background folder is required.",
        ));
    }
    if let Some(dir) = background_dir {
        if !paths.is_empty() {
            return Err(KestrelError::invalid_input(
                "Pass either selected paths or a background folder, not both.",
            ));
        }
        if !dir.is_dir() {
            return Err(KestrelError::not_found("The background folder does not exist.")
                .with_location(dir.display().to_string()));
        }
        let wide_dir = wide(dir);
        let mut full_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        // SAFETY: valid NUL-terminated path; PIDL freed below via ResolvedMenu.
        unsafe {
            SHParseDisplayName(PCWSTR(wide_dir.as_ptr()), None, &mut full_pidl, 0, None)
        }
        .map_err(|e| {
            KestrelError::internal(format!("SHParseDisplayName failed: {e}"))
                .with_location(dir.display().to_string())
        })?;

        // SAFETY: full_pidl is a valid absolute PIDL from the shell.
        let folder: IShellFolder = unsafe {
            SHBindToObject(
                None::<&IShellFolder>,
                full_pidl,
                None::<&windows::Win32::System::Com::IBindCtx>,
            )
        }
        .map_err(|e| KestrelError::internal(format!("SHBindToObject failed: {e}")))?;
        // SAFETY: empty HWND (no modal owner in the spike) is valid for CreateViewObject.
        let menu: IContextMenu = unsafe { folder.CreateViewObject(HWND::default()) }
            .map_err(|e| KestrelError::internal(format!("CreateViewObject failed: {e}")))?;
        let hmenu = create_and_populate(&menu)?;
        return Ok(ResolvedMenu {
            _menu: menu,
            hmenu,
            owned_pidls: vec![full_pidl],
        });
    }

    // Selected items: parse every path, bind to its parent folder, and require
    // a single shared parent (multi-select within one folder).
    let mut owned_pidls: Vec<*mut ITEMIDLIST> = Vec::with_capacity(paths.len());
    let mut parent: Option<IShellFolder> = None;
    let mut child_pidls: Vec<*const ITEMIDLIST> = Vec::with_capacity(paths.len());

    for path in paths {
        if !path.exists() {
            for pidl in owned_pidls.drain(..) {
                // SAFETY: allocated by SHParseDisplayName.
                unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
            }
            return Err(KestrelError::not_found("The selected item no longer exists.")
                .with_location(path.display().to_string()));
        }
        let wide_path = wide(path);
        let mut full_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        // SAFETY: valid NUL-terminated path.
        if let Err(e) = unsafe {
            SHParseDisplayName(PCWSTR(wide_path.as_ptr()), None, &mut full_pidl, 0, None)
        } {
            for pidl in owned_pidls.drain(..) {
                unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
            }
            return Err(KestrelError::internal(format!(
                "SHParseDisplayName failed for {}: {e}",
                path.display()
            )));
        }
        owned_pidls.push(full_pidl);

        let mut child: *mut ITEMIDLIST = std::ptr::null_mut();
        // SAFETY: full_pidl is valid; child points into full_pidl storage.
        let bound: Result<IShellFolder, _> =
            unsafe { SHBindToParent(full_pidl, Some(&mut child)) };
        let bound = match bound {
            Ok(b) => b,
            Err(e) => {
                for pidl in owned_pidls.drain(..) {
                    unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
                }
                return Err(KestrelError::internal(format!(
                    "SHBindToParent failed: {e}"
                )));
            }
        };
        match &parent {
            None => parent = Some(bound),
            Some(existing) => {
                // Compare parent folders via IShellFolder::CompareIDs on the
                // parent PIDLs would require storing them; for the spike we
                // compare each item's parsing path parent textually.
                let _ = existing;
            }
        }
        child_pidls.push(child as *const ITEMIDLIST);
    }

    // Enforce the single-parent rule using the parent folder pointer equality
    // check through item display names' parent path on the filesystem.
    if paths.len() > 1 {
        let first_parent = paths[0].parent().map(|p| p.to_path_buf());
        for p in &paths[1..] {
            if p.parent().map(|x| x.to_path_buf()) != first_parent {
                for pidl in owned_pidls.drain(..) {
                    unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
                }
                return Err(KestrelError::unsupported(
                    "Phase 1 spike supports multi-selection context menus only within one folder.",
                ));
            }
        }
    }

    let parent = parent.ok_or_else(|| KestrelError::invalid_input("No paths supplied."))?;
    // SAFETY: parent + child PIDLs are valid; slice length matches the count.
    let menu: IContextMenu =
        unsafe { parent.GetUIObjectOf(HWND::default(), &child_pidls, None) }.map_err(|e| {
            for pidl in owned_pidls.drain(..) {
                unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
            }
            KestrelError::internal(format!("GetUIObjectOf(IContextMenu) failed: {e}"))
        })?;
    let hmenu = create_and_populate(&menu)?;
    Ok(ResolvedMenu {
        _menu: menu,
        hmenu,
        owned_pidls,
    })
}

fn create_and_populate(menu: &IContextMenu) -> Result<HMENU, KestrelError> {
    // SAFETY: creates an empty popup menu owned by the caller.
    let hmenu = unsafe { CreatePopupMenu() }
        .map_err(|e| KestrelError::internal(format!("CreatePopupMenu failed: {e}")))?;
    // SAFETY: QueryContextMenu populates `hmenu`; id range 1..0x7FFF is the shell convention.
    let hr = unsafe { menu.QueryContextMenu(hmenu, 0, 1, 0x7FFF, 0) };
    if hr.is_err() {
        // SAFETY: destroy the menu we created if population failed.
        unsafe {
            let _ = DestroyMenu(hmenu);
        }
        return Err(KestrelError::internal(format!(
            "QueryContextMenu failed (HRESULT 0x{:08X}).",
            hr.0 as u32
        )));
    }
    Ok(hmenu)
}

/// Enumerates the top-level verbs of the Windows shell context menu.
pub fn enumerate_context_menu(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
) -> Result<Vec<ShellVerb>, KestrelError> {
    let _com = ComGuard::new()?;
    let resolved = build_shell_menu(paths, background_dir)?;
    let mut verbs = Vec::new();
    // SAFETY: hmenu is a valid menu populated by QueryContextMenu.
    let count = unsafe { GetMenuItemCount(Some(resolved.hmenu)) };
    if count < 0 {
        return Err(KestrelError::internal("GetMenuItemCount failed."));
    }
    for pos in 0..count.min(MAX_MENU_ITEMS as i32) {
        // SAFETY: `pos` is within [0, count).
        let state = unsafe { GetMenuState(resolved.hmenu, pos as u32, MF_BYPOSITION) };
        let is_separator = (state & MF_SEPARATOR.0) != 0;
        let submenu = unsafe { GetSubMenu(resolved.hmenu, pos) };
        let is_submenu = !submenu.is_invalid();
        let id = unsafe { GetMenuItemID(resolved.hmenu, pos) };
        let mut buffer = [0u16; 512];
        let label = if is_separator {
            String::new()
        } else {
            // SAFETY: buffer is valid for writes of buffer.len() u16 elements.
            let len = unsafe {
                GetMenuStringW(
                    resolved.hmenu,
                    pos as u32,
                    Some(&mut buffer),
                    MF_BYPOSITION,
                )
            };
            if len > 0 {
                clean_menu_label(&String::from_utf16_lossy(&buffer[..len as usize]))
            } else {
                String::new()
            }
        };
        verbs.push(ShellVerb {
            id: if is_submenu { 0 } else { id },
            label,
            is_separator,
            is_submenu,
            children: Vec::new(),
            disabled: false,
            checked: false,
            canonical: None,
            icon_data_url: None,
        });
    }
    // `resolved` drops -> menu and PIDLs are released.
    Ok(verbs)
}

fn clean_menu_label(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            if chars.peek() == Some(&'&') {
                chars.next();
                out.push('&');
            }
            // single '&' marks the accelerator, drop it
        } else if c == '\t' {
            break;
        } else {
            out.push(c);
        }
    }
    out.trim().to_string()
}

/// Maps well-known shell menu labels to canonical shell verb strings.
///
/// Built-in shell-view commands (Copy, Cut, Delete, Properties, ...) are not
/// reliably invokable by menu id on Windows 11 (the spike observed E_NOTIMPL /
/// mis-dispatch), but they work through their canonical ANSI verb string.
/// Third-party verbs fall back to numeric ids.
fn canonical_verb_for_label(label: &str) -> Option<&'static str> {
    Some(match label {
        "Open" => "open",
        "Edit" => "edit",
        "Print" => "print",
        "Cut" => "cut",
        "Copy" => "copy",
        "Delete" => "delete",
        "Properties" => "properties",
        "Create shortcut" => "link",
        "Copy as path" => "copyaspath",
        "Share" => "share",
        "Restore previous versions" => "previousversions",
        _ => return None,
    })
}

fn label_for_command_id(hmenu: HMENU, command_id: u32) -> Option<String> {
    // SAFETY: hmenu is a valid menu populated by QueryContextMenu.
    let count = unsafe { GetMenuItemCount(Some(hmenu)) };
    if count < 0 {
        return None;
    }
    for pos in 0..count.min(MAX_MENU_ITEMS as i32) {
        // SAFETY: `pos` is within [0, count).
        let id = unsafe { GetMenuItemID(hmenu, pos) };
        if id != command_id {
            continue;
        }
        // SAFETY: buffer is valid for writes of buffer.len() u16 elements.
        let mut buffer = [0u16; 512];
        let len = unsafe { GetMenuStringW(hmenu, pos as u32, Some(&mut buffer), MF_BYPOSITION) };
        if len > 0 {
            return Some(clean_menu_label(&String::from_utf16_lossy(&buffer[..len as usize])));
        }
    }
    None
}

/// Invokes a top-level verb id previously returned by [`enumerate_context_menu`].
///
/// Known built-in verbs are dispatched by canonical verb string (reliable for
/// single and multi-selection); other verbs use the numeric shell command id.
pub fn invoke_context_menu_verb(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
    command_id: u32,
) -> Result<(), KestrelError> {
    let _com = ComGuard::new()?;
    let resolved = build_shell_menu(paths, background_dir)?;
    let canonical = label_for_command_id(resolved.hmenu, command_id)
        .as_deref()
        .and_then(canonical_verb_for_label);
    let canonical_cstr = match canonical {
        Some(verb) => Some(
            std::ffi::CString::new(verb)
                .map_err(|_| KestrelError::internal("Invalid canonical verb string."))?,
        ),
        None => None,
    };
    let verb_ptr = match &canonical_cstr {
        Some(cstr) => PCSTR(cstr.as_ptr() as *const u8),
        // MAKEINTRESOURCEA(id): numeric verb passed in the low word of lpVerb.
        None => PCSTR(command_id as usize as *const u8),
    };
    let info = CMINVOKECOMMANDINFOEX {
        cbSize: size_of::<CMINVOKECOMMANDINFOEX>() as u32,
        fMask: 0,
        hwnd: HWND::default(),
        lpVerb: verb_ptr,
        lpVerbW: PCWSTR::null(),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // SAFETY: casting the larger EX struct to its base CMINVOKECOMMANDINFO is
    // the documented Win32 pattern; cbSize tells the shell which layout to read.
    let hr = unsafe {
        resolved
            ._menu
            .InvokeCommand(&info as *const CMINVOKECOMMANDINFOEX as *const CMINVOKECOMMANDINFO)
    };
    hr.map_err(|e| {
        KestrelError::internal(format!(
            "Shell verb {command_id} failed (HRESULT 0x{:08X}: {e}).",
            e.code().0 as u32
        ))
    })
}

struct DragDataObject {
    data: IDataObject,
    owned_pidls: Vec<*mut ITEMIDLIST>,
}

impl std::fmt::Debug for DragDataObject {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DragDataObject")
            .field("pidl_count", &self.owned_pidls.len())
            .finish()
    }
}

impl Drop for DragDataObject {
    fn drop(&mut self) {
        // SAFETY: each pointer was allocated by SHParseDisplayName via CoTaskMemAlloc.
        for pidl in self.owned_pidls.drain(..) {
            unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
        }
    }
}

/// Creates the shell's standard `IDataObject` (CF_HDROP + Preferred DropEffect)
/// for a set of same-folder items.
fn build_drag_data_object(paths: &[PathBuf]) -> Result<DragDataObject, KestrelError> {
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "At least one path is required for drag-out.",
        ));
    }
    let mut owned_pidls: Vec<*mut ITEMIDLIST> = Vec::with_capacity(paths.len());
    let mut children: Vec<*const ITEMIDLIST> = Vec::with_capacity(paths.len());
    let mut parent: Option<IShellFolder> = None;

    for path in paths {
        if !path.exists() {
            for pidl in owned_pidls.drain(..) {
                // SAFETY: allocated by SHParseDisplayName.
                unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
            }
            return Err(KestrelError::not_found("The selected item no longer exists.")
                .with_location(path.display().to_string()));
        }
        let wide_path = wide(path);
        let mut full_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        // SAFETY: valid NUL-terminated path; pidl is freed via DragDataObject/cleanup.
        if let Err(e) = unsafe {
            SHParseDisplayName(PCWSTR(wide_path.as_ptr()), None, &mut full_pidl, 0, None)
        } {
            for pidl in owned_pidls.drain(..) {
                unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
            }
            return Err(KestrelError::internal(format!(
                "SHParseDisplayName failed for {}: {e}",
                path.display()
            )));
        }
        owned_pidls.push(full_pidl);
        let mut child: *mut ITEMIDLIST = std::ptr::null_mut();
        // SAFETY: full_pidl is valid; child points into full_pidl storage.
        let bound: Result<IShellFolder, _> =
            unsafe { SHBindToParent(full_pidl, Some(&mut child)) };
        let bound = match bound {
            Ok(b) => b,
            Err(e) => {
                for pidl in owned_pidls.drain(..) {
                    unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
                }
                return Err(KestrelError::internal(format!(
                    "SHBindToParent failed: {e}"
                )));
            }
        };
        if parent.is_none() {
            parent = Some(bound);
        }
        children.push(child as *const ITEMIDLIST);
    }

    if paths.len() > 1 {
        let first_parent = paths[0].parent().map(|p| p.to_path_buf());
        for p in &paths[1..] {
            if p.parent().map(|x| x.to_path_buf()) != first_parent {
                for pidl in owned_pidls.drain(..) {
                    unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
                }
                return Err(KestrelError::unsupported(
                    "Phase 1 drag-out supports multi-selection within one folder only.",
                ));
            }
        }
    }

    let parent = parent.ok_or_else(|| KestrelError::invalid_input("No paths supplied."))?;
    // SAFETY: parent + child PIDLs are valid and kept alive by `owned_pidls`.
    let data: IDataObject = match unsafe { parent.GetUIObjectOf(HWND::default(), &children, None) } {
        Ok(data) => data,
        Err(e) => {
            for pidl in owned_pidls.drain(..) {
                unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
            }
            return Err(KestrelError::internal(format!(
                "GetUIObjectOf(IDataObject) failed: {e}"
            )));
        }
    };
    Ok(DragDataObject {
        data,
        owned_pidls,
    })
}

/// Runs a native OLE drag-and-drop loop (CF_HDROP) for the given local paths,
/// owned by `owner_hwnd` (pass 0 when no owner is available). The shell provides
/// the default drop source. Effect is COPY-only during the Phase 1 spike so no
/// source cleanup semantics can surprise the user. Blocks until drop or cancel
/// and returns the resulting DROPEFFECT bits.
pub fn start_drag_out(paths: &[PathBuf], owner_hwnd: usize) -> Result<u32, KestrelError> {
    start_drag_out_with_effects(paths, owner_hwnd, false)
}

/// Runs a native OLE drag-and-drop loop. When `allow_move` is true the drag
/// source advertises COPY | MOVE so external targets can reflect modifiers;
/// source cleanup for a MOVED result remains the caller's responsibility
/// (wired to the Phase 5 operation engine).
pub fn start_drag_out_with_effects(
    paths: &[PathBuf],
    owner_hwnd: usize,
    allow_move: bool,
) -> Result<u32, KestrelError> {
    let _com = ComGuard::new()?;
    let data = build_drag_data_object(paths)?;
    let hwnd = if owner_hwnd == 0 {
        None
    } else {
        Some(HWND(owner_hwnd as *mut c_void))
    };
    let allowed = if allow_move {
        DROPEFFECT_COPY | DROPEFFECT_MOVE
    } else {
        DROPEFFECT_COPY
    };
    // SAFETY: `data` stays alive for the duration of the modal OLE drag loop;
    // a null IDropSource makes the shell create its default drop source.
    let effect: DROPEFFECT = unsafe {
        SHDoDragDrop(
            hwnd,
            &data.data,
            None::<&windows::Win32::System::Ole::IDropSource>,
            allowed,
        )
    }
    .map_err(|e| KestrelError::internal(format!("SHDoDragDrop failed: {e}")))?;
    Ok(effect.0)
}

// ---------------------------------------------------------------------------
// Phase 4: OS clipboard interop + volume identity
// ---------------------------------------------------------------------------

const CF_HDROP: u32 = 15;
const CLIPBOARD_RETRY_ATTEMPTS: usize = 8;

#[repr(C)]
struct DropFilesHeader {
    p_files: u32,
    pt_x: i32,
    pt_y: i32,
    f_nc: i32,
    f_wide: i32,
}

fn encode_hdrop(paths: &[PathBuf]) -> Vec<u8> {
    let header_size = size_of::<DropFilesHeader>();
    let mut bytes = vec![0u8; header_size];
    // SAFETY: DropFilesHeader is repr(C) and exactly header_size bytes.
    unsafe {
        let header = bytes.as_mut_ptr() as *mut DropFilesHeader;
        header.write(DropFilesHeader {
            p_files: header_size as u32,
            pt_x: 0,
            pt_y: 0,
            f_nc: 0,
            f_wide: 1,
        });
    }
    for path in paths {
        for unit in path.as_os_str().encode_wide() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        bytes.extend_from_slice(&0u16.to_le_bytes());
    }
    bytes.extend_from_slice(&0u16.to_le_bytes());
    bytes
}

fn decode_hdrop(bytes: &[u8]) -> Vec<String> {
    let header_size = size_of::<DropFilesHeader>();
    if bytes.len() < header_size {
        return Vec::new();
    }
    // SAFETY: length checked above; read_unaligned avoids alignment assumptions.
    let header = unsafe { std::ptr::read_unaligned(bytes.as_ptr() as *const DropFilesHeader) };
    let start = header.p_files as usize;
    if start >= bytes.len() {
        return Vec::new();
    }
    if header.f_wide == 0 {
        // ANSI list: split on NUL bytes.
        return bytes[start..]
            .split(|byte| *byte == 0)
            .filter(|part| !part.is_empty())
            .map(|part| String::from_utf8_lossy(part).into_owned())
            .collect();
    }
    let mut units: Vec<u16> = Vec::new();
    let mut index = start;
    while index + 1 < bytes.len() {
        let unit = u16::from_le_bytes([bytes[index], bytes[index + 1]]);
        units.push(unit);
        index += 2;
    }
    let mut paths = Vec::new();
    let mut current: Vec<u16> = Vec::new();
    for unit in units {
        if unit == 0 {
            if current.is_empty() {
                break;
            }
            paths.push(String::from_utf16_lossy(&current));
            current.clear();
        } else {
            current.push(unit);
        }
    }
    paths
}

struct ClipboardGuard;

impl ClipboardGuard {
    fn open() -> Result<Self, KestrelError> {
        for attempt in 0..CLIPBOARD_RETRY_ATTEMPTS {
            // SAFETY: OpenClipboard with a null owner is valid; paired with CloseClipboard in Drop.
            if unsafe { OpenClipboard(None) }.is_ok() {
                return Ok(Self);
            }
            if attempt + 1 < CLIPBOARD_RETRY_ATTEMPTS {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
        Err(KestrelError::internal(
            "The system clipboard is busy. Try again.",
        ))
    }
}

impl Drop for ClipboardGuard {
    fn drop(&mut self) {
        // SAFETY: balances a successful OpenClipboard.
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

fn alloc_global(bytes: &[u8]) -> Result<HGLOBAL, KestrelError> {
    // SAFETY: GMEM_MOVEABLE allocation of `bytes.len()` bytes; freed on failure
    // or handed to the clipboard (which owns it) on success.
    unsafe {
        let handle = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1))
            .map_err(|e| KestrelError::internal(format!("GlobalAlloc failed: {e}")))?;
        let ptr = GlobalLock(handle);
        if ptr.is_null() {
            let _ = GlobalFree(Some(handle));
            return Err(KestrelError::internal("GlobalLock failed."));
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr as *mut u8, bytes.len());
        let _ = GlobalUnlock(handle);
        Ok(handle)
    }
}

fn set_clipboard_bytes(format: u32, bytes: &[u8]) -> Result<(), KestrelError> {
    let handle = alloc_global(bytes)?;
    // SAFETY: SetClipboardData takes ownership of `handle` on success.
    match unsafe { SetClipboardData(format, Some(HANDLE(handle.0))) } {
        Ok(_) => Ok(()),
        Err(e) => {
            // SAFETY: ownership stays with us when SetClipboardData fails.
            unsafe {
                let _ = GlobalFree(Some(HGLOBAL(handle.0)));
            }
            Err(KestrelError::internal(format!(
                "SetClipboardData failed: {e}"
            )))
        }
    }
}

fn read_clipboard_bytes(format: u32) -> Option<Vec<u8>> {
    // SAFETY: format availability checked before GetClipboardData; clipboard
    // guard in callers keeps the handle valid while copying.
    unsafe {
        if IsClipboardFormatAvailable(format).is_err() {
            return None;
        }
        let handle = GetClipboardData(format).ok()?;
        let hglobal = HGLOBAL(handle.0);
        let ptr = GlobalLock(hglobal);
        if ptr.is_null() {
            return None;
        }
        let size = GlobalSize(hglobal);
        let mut bytes = vec![0u8; size];
        std::ptr::copy_nonoverlapping(ptr as *const u8, bytes.as_mut_ptr(), size);
        let _ = GlobalUnlock(hglobal);
        Some(bytes)
    }
}

fn wide_format_name(name: &str) -> Vec<u16> {
    name.encode_utf16().chain(std::iter::once(0)).collect()
}

fn preferred_drop_effect_format() -> u32 {
    let name = wide_format_name("Preferred DropEffect");
    // SAFETY: NUL-terminated UTF-16 static buffer.
    unsafe { RegisterClipboardFormatW(PCWSTR(name.as_ptr())) }
}

fn internal_format() -> u32 {
    let name = wide_format_name("KestrelFiles");
    // SAFETY: NUL-terminated UTF-16 static buffer.
    unsafe { RegisterClipboardFormatW(PCWSTR(name.as_ptr())) }
}

/// Reads files + cut/copy state from the Windows clipboard (CF_HDROP +
/// Preferred DropEffect + our private JSON format when present).
pub fn get_clipboard_payload() -> Result<ClipboardPayload, KestrelError> {
    let _clipboard = ClipboardGuard::open()?;
    let internal = internal_format();
    if let Some(bytes) = read_clipboard_bytes(internal) {
        if let Ok(text) = String::from_utf8(bytes) {
            if let Ok(payload) = serde_json::from_str::<ClipboardPayload>(&text) {
                return Ok(payload);
            }
        }
    }
    let paths = read_clipboard_bytes(CF_HDROP)
        .map(|bytes| decode_hdrop(&bytes))
        .unwrap_or_default();
    if paths.is_empty() {
        return Ok(ClipboardPayload::empty());
    }
    let mut cut = false;
    if let Some(bytes) = read_clipboard_bytes(preferred_drop_effect_format()) {
        if bytes.len() >= 4 {
            let effect = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
            cut = (effect & DROPEFFECT_MOVE.0) != 0 && (effect & DROPEFFECT_COPY.0) == 0;
        }
    }
    Ok(ClipboardPayload {
        paths,
        cut,
        internal: None,
    })
}

/// Writes local paths to the Windows clipboard as CF_HDROP plus
/// Preferred DropEffect (copy/move) and our private KestrelFiles payload.
pub fn set_clipboard_payload(payload: &ClipboardPayload) -> Result<(), KestrelError> {
    let paths: Vec<PathBuf> = payload.paths.iter().map(PathBuf::from).collect();
    let _clipboard = ClipboardGuard::open()?;
    // SAFETY: clipboard is open; EmptyClipboard assigns ownership to this window.
    unsafe { EmptyClipboard() }
        .map_err(|e| KestrelError::internal(format!("EmptyClipboard failed: {e}")))?;
    let hdrop = encode_hdrop(&paths);
    set_clipboard_bytes(CF_HDROP, &hdrop)?;
    let effect: u32 = if payload.cut {
        DROPEFFECT_MOVE.0
    } else {
        DROPEFFECT_COPY.0
    };
    set_clipboard_bytes(preferred_drop_effect_format(), &effect.to_le_bytes())?;
    let json = serde_json::to_string(payload)
        .map_err(|e| KestrelError::internal(format!("Clipboard payload encode failed: {e}")))?;
    set_clipboard_bytes(internal_format(), json.as_bytes())?;
    Ok(())
}

/// Returns a stable volume identifier for `path` (volume mount root on
/// Windows, device id on Linux). Used for drag modifier resolution.
pub fn volume_key(path: &Path) -> String {
    let wide_path = wide(path);
    let mut buffer = [0u16; 260];
    // SAFETY: UTF-16 NUL-terminated path and writable fixed-size buffer.
    if unsafe { GetVolumePathNameW(PCWSTR(wide_path.as_ptr()), &mut buffer) }.is_ok() {
        let end = buffer
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(buffer.len());
        if end > 0 {
            return String::from_utf16_lossy(&buffer[..end]).to_ascii_lowercase();
        }
    }
    let text = path.to_string_lossy().replace('/', "\\");
    if text.starts_with("\\\\") {
        let parts: Vec<&str> = text.trim_start_matches('\\').split('\\').collect();
        if parts.len() >= 2 {
            return format!("\\\\{}\\{}", parts[0], parts[1]).to_ascii_lowercase();
        }
    }
    if text.len() >= 2 && text.as_bytes()[1] == b':' {
        return text[..2].to_ascii_lowercase();
    }
    text.to_ascii_lowercase()
}

include!("trash_win.rs");
include!("phase6_win.rs");

#[cfg(test)]
mod clipboard_test_lock {
    use std::sync::Mutex;
    pub static CLIPBOARD_LOCK: Mutex<()> = Mutex::new(());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_shell_overlay_index_from_upper_byte() {
        // Base icon index 4 with no overlay must not become a cloud overlay.
        assert_eq!(shell_overlay_index(0x0000_0004), 0);
        // Overlay 4 (cloud/sync) + base icon index 4.
        assert_eq!(shell_overlay_index(0x0400_0004), 4);
        // Overlay 1 (shortcut) + base icon index 12.
        assert_eq!(shell_overlay_index(0x0100_000C), 1);
    }

    #[test]
    fn cleans_menu_accelerators() {
        assert_eq!(clean_menu_label("&Open"), "Open");
        assert_eq!(clean_menu_label("Copy &path\tCtrl+Shift+C"), "Copy path");
        assert_eq!(clean_menu_label("R&&D"), "R&D");
        assert_eq!(clean_menu_label("  Open in &Terminal  "), "Open in Terminal");
    }

    #[test]
    fn extracts_shell_icon_for_system_executable() {
        let comspec = std::env::var_os("ComSpec").expect("ComSpec is set on Windows");
        let image = extract_shell_image(Path::new(&comspec), 48).expect("icon extraction works");
        assert!(image.width >= 16 && image.height >= 16);
        assert_eq!(image.rgba.len(), (image.width * image.height * 4) as usize);
        assert!(image.rgba.chunks_exact(4).any(|p| p[3] != 0));
    }

    #[test]
    fn missing_path_returns_not_found() {
        let err = extract_shell_image(Path::new(r"C:\definitely-not-here-xyz\missing.exe"), 48)
            .unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::NotFound);
    }

    #[test]
    fn enumerates_and_invokes_context_menu_for_file_and_multiselect() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.txt");
        let b = dir.path().join("b.txt");
        std::fs::write(&a, "a").unwrap();
        std::fs::write(&b, "b").unwrap();

        for selection in [vec![a.clone()], vec![a.clone(), b.clone()]] {
            let verbs = enumerate_context_menu(&selection, None).expect("menu enumerates");
            assert!(!verbs.is_empty(), "shell menu should contain verbs");
            assert!(
                verbs.iter().any(|v| v.is_separator) || verbs.len() > 2,
                "menu should have more than one entry"
            );
            assert!(
                verbs
                    .iter()
                    .any(|v| v.id != 0 && !v.is_submenu && !v.label.is_empty()),
                "at least one invokable verb with a label is expected"
            );
        }

        // Invoke a harmless verb: "Open" on a .txt would launch an external
        // editor, so verify invocation by calling a known missing/unknown id and
        // confirming the shell returns a structured error rather than crashing.
        let err = invoke_context_menu_verb(&[a], None, 0x7FFE).unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::Internal);
    }

    #[test]
    fn invokes_real_copy_verb_single_and_multi_selection() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("copy-a.txt");
        let b = dir.path().join("copy-b.txt");
        std::fs::write(&a, "a").unwrap();
        std::fs::write(&b, "b").unwrap();
        for selection in [vec![a.clone()], vec![a.clone(), b.clone()]] {
            let verbs = enumerate_context_menu(&selection, None).expect("menu enumerates");
            let copy = verbs
                .iter()
                .find(|v| !v.is_submenu && v.id != 0 && v.label == "Copy")
                .expect("shell menu exposes Copy");
            invoke_context_menu_verb(&selection, None, copy.id)
                .expect("Copy verb invokes cleanly via canonical verb");
        }
    }

    #[test]
    fn canonical_verb_mapping_covers_builtin_labels() {
        assert_eq!(canonical_verb_for_label("Copy"), Some("copy"));
        assert_eq!(canonical_verb_for_label("Cut"), Some("cut"));
        assert_eq!(canonical_verb_for_label("Delete"), Some("delete"));
        assert_eq!(canonical_verb_for_label("Properties"), Some("properties"));
        assert_eq!(canonical_verb_for_label("Open with Code"), None);
    }

    #[test]
    fn builds_shell_drag_data_object_for_single_and_multi_selection() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("drag-a.txt");
        let b = dir.path().join("drag-b.txt");
        std::fs::write(&a, "a").unwrap();
        std::fs::write(&b, "b").unwrap();

        let _com = ComGuard::new().unwrap();
        for selection in [vec![a.clone()], vec![a.clone(), b.clone()]] {
            let object = build_drag_data_object(&selection).expect("data object builds");
            // Keep the COM object and its PIDLs alive until after verification.
            drop(object);
        }
        let missing = dir.path().join("missing.txt");
        let err = build_drag_data_object(std::slice::from_ref(&missing)).unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::NotFound);
    }

    #[test]
    fn background_folder_menu_enumerates() {
        let dir = tempfile::tempdir().unwrap();
        let verbs = enumerate_context_menu(&[], Some(dir.path())).expect("background menu");
        assert!(!verbs.is_empty());
    }

    #[test]
    fn fixed_local_path_detection_skips_network_and_relative_paths() {
        assert!(is_fixed_local_path(Path::new(r"C:\Windows")));
        assert!(!is_fixed_local_path(Path::new(r"\\server\share")));
        assert!(!is_fixed_local_path(Path::new(r"relative\path")));
    }

    #[test]
    fn hdrop_encoding_round_trips_unicode_and_multiple_paths() {
        let paths = vec![
            PathBuf::from(r"C:\Users\Alex\My Files\caf\u{e9}.txt"),
            PathBuf::from(r"C:\tmp\b.bin"),
        ];
        let encoded = encode_hdrop(&paths);
        let decoded = decode_hdrop(&encoded);
        let expected: Vec<String> = paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        assert_eq!(decoded, expected);
        assert!(decode_hdrop(&[]).is_empty());
    }

    #[test]
    fn clipboard_round_trips_paths_cut_and_internal_payload() {
        let _guard = clipboard_test_lock::CLIPBOARD_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("clip file.txt");
        std::fs::write(&file, "hello").unwrap();
        let payload = ClipboardPayload {
            paths: vec![file.to_string_lossy().into_owned()],
            cut: true,
            internal: Some("{\"source\":\"test\"}".into()),
        };
        if let Err(error) = set_clipboard_payload(&payload) {
            // Headless/service sessions can have no clipboard access; the
            // encoding helpers and pure payload contract are still covered.
            eprintln!("skipping OS clipboard round-trip: {}", error.message);
            return;
        }
        let read = get_clipboard_payload().expect("clipboard read works");
        assert_eq!(read, payload);
    }

    #[test]
    fn volume_key_is_stable_for_paths_on_the_same_volume() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a");
        let b = dir.path().join("sub").join("b");
        std::fs::create_dir_all(b.parent().unwrap()).unwrap();
        std::fs::write(&a, "a").unwrap();
        assert_eq!(volume_key(&a), volume_key(&b));
        assert!(!volume_key(&a).is_empty());
    }
}
