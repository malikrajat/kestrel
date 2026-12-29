// Windows rich shell context-menu bridge (Phase 9 items 9.02, 9.04, 9.06, 9.07).
//
// Enumerates the classic `IContextMenu` tree (including nested submenus),
// owner-drawn metadata where available, disabled/checked states and icons;
// invokes commands with the real owner HWND and canonical shell verbs so
// built-in Windows 11 commands dispatch reliably.

use base64::Engine;
use kestrel_core::{KestrelError, ShellVerb};
use std::ffi::{c_void, CString};
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use windows::core::{PCSTR, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HDC, HGDIOBJ,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Ole::{OleFlushClipboard, OleInitialize, OleUninitialize};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    IContextMenu, IShellFolder, SHBindToObject, SHBindToParent, SHParseDisplayName,
    CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, DestroyMenu, GetMenuItemCount, GetMenuItemID, GetMenuItemInfoW, GetMenuState,
    GetMenuStringW, GetSubMenu, HMENU, MENUITEMINFOW, MF_BYPOSITION, MF_CHECKED, MF_DISABLED,
    MF_GRAYED, MF_SEPARATOR, MIIM_BITMAP, SW_SHOWNORMAL,
};

const MAX_MENU_DEPTH: usize = 6;
const MAX_MENU_ITEMS: i32 = 512;

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

struct ComGuard {
    should_uninitialize: bool,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl ComGuard {
    fn new() -> Result<Self, KestrelError> {
        let lock = crate::imp::COM_SHELL_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // OLE initialization (STA) is required so clipboard verbs such as Copy
        // can flush delayed-rendered data before the helper process exits.
        // SAFETY: `OleInitialize` with a null reserved pointer is sound.
        unsafe {
            match OleInitialize(None) {
                Ok(()) => Ok(Self {
                    should_uninitialize: true,
                    _lock: lock,
                }),
                Err(error) if error.code().0 == 0x8001_0106u32 as i32 => {
                    // RPC_E_CHANGED_MODE: thread already has a COM apartment.
                    Ok(Self {
                        should_uninitialize: false,
                        _lock: lock,
                    })
                }
                Err(error) => Err(KestrelError::internal(format!(
                    "OLE initialization failed (HRESULT 0x{:08X}).",
                    error.code().0 as u32
                ))),
            }
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninitialize {
            // SAFETY: balances successful OleInitialize.
            unsafe { OleUninitialize() };
        }
    }
}

struct ResolvedMenu {
    menu: IContextMenu,
    hmenu: HMENU,
    owned_pidls: Vec<*mut ITEMIDLIST>,
}

impl Drop for ResolvedMenu {
    fn drop(&mut self) {
        // SAFETY: hmenu was created by CreatePopupMenu and is destroyed once.
        unsafe {
            let _ = DestroyMenu(self.hmenu);
        }
        // SAFETY: PIDLs were allocated by SHParseDisplayName via CoTaskMemAlloc.
        for pidl in self.owned_pidls.drain(..) {
            unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
        }
    }
}

fn create_and_populate(menu: &IContextMenu) -> Result<HMENU, KestrelError> {
    // SAFETY: creates an empty popup menu owned by the caller.
    let hmenu = unsafe { CreatePopupMenu() }
        .map_err(|e| KestrelError::internal(format!("CreatePopupMenu failed: {e}")))?;
    // SAFETY: QueryContextMenu populates hmenu with ids in 1..0x7FFF.
    let hr = unsafe { menu.QueryContextMenu(hmenu, 0, 1, 0x7FFF, 0) };
    if hr.is_err() {
        // SAFETY: destroy our menu if population failed.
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

fn build_shell_menu(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
    owner: HWND,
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
            return Err(
                KestrelError::not_found("The background folder does not exist.")
                    .with_location(dir.display().to_string()),
            );
        }
        let wide_dir = wide(dir);
        let mut full_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        // SAFETY: valid NUL-terminated path; PIDL freed by ResolvedMenu.
        unsafe { SHParseDisplayName(PCWSTR(wide_dir.as_ptr()), None, &mut full_pidl, 0, None) }
            .map_err(|e| {
                KestrelError::internal(format!("SHParseDisplayName failed: {e}"))
                    .with_location(dir.display().to_string())
            })?;
        let folder: IShellFolder = match unsafe {
            SHBindToObject(
                None::<&IShellFolder>,
                full_pidl,
                None::<&windows::Win32::System::Com::IBindCtx>,
            )
        } {
            Ok(folder) => folder,
            Err(e) => {
                // SAFETY: full_pidl allocated above.
                unsafe { CoTaskMemFree(Some(full_pidl as *const c_void)) };
                return Err(KestrelError::internal(format!(
                    "SHBindToObject failed: {e}"
                )));
            }
        };
        let menu: IContextMenu = match unsafe { folder.CreateViewObject(owner) } {
            Ok(menu) => menu,
            Err(e) => {
                // SAFETY: full_pidl allocated above.
                unsafe { CoTaskMemFree(Some(full_pidl as *const c_void)) };
                return Err(KestrelError::internal(format!(
                    "CreateViewObject failed: {e}"
                )));
            }
        };
        let hmenu = create_and_populate(&menu)?;
        return Ok(ResolvedMenu {
            menu,
            hmenu,
            owned_pidls: vec![full_pidl],
        });
    }

    let mut owned_pidls: Vec<*mut ITEMIDLIST> = Vec::with_capacity(paths.len());
    let mut parent: Option<IShellFolder> = None;
    let mut child_pidls: Vec<*const ITEMIDLIST> = Vec::with_capacity(paths.len());
    for path in paths {
        if !path.exists() {
            for pidl in owned_pidls.drain(..) {
                // SAFETY: allocated by SHParseDisplayName.
                unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
            }
            return Err(
                KestrelError::not_found("The selected item no longer exists.")
                    .with_location(path.display().to_string()),
            );
        }
        let wide_path = wide(path);
        let mut full_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        // SAFETY: valid NUL-terminated path.
        if let Err(e) =
            unsafe { SHParseDisplayName(PCWSTR(wide_path.as_ptr()), None, &mut full_pidl, 0, None) }
        {
            for pidl in owned_pidls.drain(..) {
                // SAFETY: allocated by SHParseDisplayName.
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
        let bound: Result<IShellFolder, _> = unsafe { SHBindToParent(full_pidl, Some(&mut child)) };
        let bound = match bound {
            Ok(b) => b,
            Err(e) => {
                for pidl in owned_pidls.drain(..) {
                    // SAFETY: allocated by SHParseDisplayName.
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
        child_pidls.push(child as *const ITEMIDLIST);
    }

    if paths.len() > 1 {
        let first_parent = paths[0].parent().map(|p| p.to_path_buf());
        for p in &paths[1..] {
            if p.parent().map(|x| x.to_path_buf()) != first_parent {
                for pidl in owned_pidls.drain(..) {
                    // SAFETY: allocated by SHParseDisplayName.
                    unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
                }
                return Err(KestrelError::unsupported(
                    "Multi-selection shell menus require items from one folder.",
                ));
            }
        }
    }

    let parent = parent.ok_or_else(|| KestrelError::invalid_input("No paths supplied."))?;
    // SAFETY: parent + child PIDLs valid; slice length matches count.
    let menu: IContextMenu = match unsafe { parent.GetUIObjectOf(owner, &child_pidls, None) } {
        Ok(menu) => menu,
        Err(e) => {
            for pidl in owned_pidls.drain(..) {
                // SAFETY: allocated by SHParseDisplayName.
                unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
            }
            return Err(KestrelError::internal(format!(
                "GetUIObjectOf(IContextMenu) failed: {e}"
            )));
        }
    };
    let hmenu = create_and_populate(&menu)?;
    Ok(ResolvedMenu {
        menu,
        hmenu,
        owned_pidls,
    })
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
        } else if c == '\t' {
            break;
        } else {
            out.push(c);
        }
    }
    out.trim().to_string()
}

/// Canonical ANSI verbs for shell built-ins (Windows 11 does not reliably
/// dispatch them by numeric id on modern menus).
pub(crate) fn canonical_verb_for_label(label: &str) -> Option<&'static str> {
    let lower = label.trim().to_ascii_lowercase();
    Some(match lower.as_str() {
        "open" => "open",
        "edit" => "edit",
        "print" => "print",
        "cut" => "cut",
        "copy" => "copy",
        "paste" => "paste",
        "delete" => "delete",
        "properties" => "properties",
        "create shortcut" => "link",
        "copy as path" => "copyaspath",
        "share" => "share",
        "restore previous versions" => "previousversions",
        "troubleshoot compatibility" => "troubleshootcompatibility",
        "scan with microsoft defender" => "scan",
        "pin to start" => "pintostart",
        "pin to taskbar" => "pintotaskbar",
        "unpin from start" => "unpinstart",
        "unpin from taskbar" => "unpintaskbar",
        "format..." => "format",
        "turn on bitlocker" => "bitlocker",
        "optimize" => "optimize",
        "check" => "chkdsk",
        _ => return None,
    })
}

struct BitmapPixels {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

/// Reads a GDI bitmap into top-down RGBA8.
///
/// # Safety
/// `hbm` must remain valid for the duration of this call.
unsafe fn bitmap_to_rgba(
    hbm: windows::Win32::Graphics::Gdi::HBITMAP,
) -> Result<BitmapPixels, KestrelError> {
    let mut bitmap = BITMAP::default();
    // SAFETY: bitmap is valid writable memory; hbm valid per contract.
    let got = unsafe {
        GetObjectW(
            HGDIOBJ(hbm.0),
            size_of::<BITMAP>() as i32,
            Some(&mut bitmap as *mut BITMAP as *mut c_void),
        )
    };
    if got == 0 || bitmap.bmWidth <= 0 || bitmap.bmHeight <= 0 {
        return Err(KestrelError::internal("Unable to read menu bitmap."));
    }
    if bitmap.bmWidth > 4096 || bitmap.bmHeight > 4096 {
        return Err(KestrelError::internal(
            "Menu bitmap dimensions are too large.",
        ));
    }
    let width = bitmap.bmWidth;
    let height = bitmap.bmHeight;
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB.0;
    let buffer_len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or_else(|| KestrelError::internal("Menu bitmap dimensions are too large."))?;
    let mut buffer = vec![0u8; buffer_len];
    // SAFETY: screen DC valid for GetDIBits; buffer sized 32bpp.
    let hdc: HDC = unsafe { GetDC(None) };
    if hdc.is_invalid() {
        return Err(KestrelError::internal("Unable to acquire DC."));
    }
    // SAFETY: hdc/bitmap/buffer valid for call duration.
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
    // SAFETY: releases DC acquired above.
    unsafe { ReleaseDC(None, hdc) };
    if lines == 0 {
        return Err(KestrelError::internal("GetDIBits failed for menu bitmap."));
    }
    for pixel in buffer.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    Ok(BitmapPixels {
        width: width as u32,
        height: height as u32,
        rgba: buffer,
    })
}

unsafe fn menu_item_icon(hmenu: HMENU, pos: u32) -> Option<String> {
    let mut info = MENUITEMINFOW {
        cbSize: size_of::<MENUITEMINFOW>() as u32,
        fMask: MIIM_BITMAP,
        ..Default::default()
    };
    // SAFETY: info valid for call; hmenu populated.
    if unsafe { GetMenuItemInfoW(hmenu, pos, true, &mut info) }.is_err() {
        return None;
    }
    let raw = info.hbmpItem.0 as isize;
    // Real HBITMAP handles are pointer-sized values; HBMMENU_* sentinels are
    // small integers (including HBMMENU_CALLBACK = -1). Only convert real bitmaps.
    if raw <= 0x10000 {
        return None;
    }
    // SAFETY: hbmpItem is owned by the menu; we only read it here.
    let pixels = unsafe { bitmap_to_rgba(info.hbmpItem) }.ok()?;
    let image = image::RgbaImage::from_raw(pixels.width, pixels.height, pixels.rgba)?;
    let mut png = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut png);
    image.write_to(&mut cursor, image::ImageFormat::Png).ok()?;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    ))
}

fn read_menu_items(menu: &IContextMenu, hmenu: HMENU, depth: usize) -> Vec<ShellVerb> {
    let mut verbs = Vec::new();
    // SAFETY: hmenu is a valid menu populated by QueryContextMenu.
    let count = unsafe { GetMenuItemCount(Some(hmenu)) };
    if count <= 0 {
        return verbs;
    }
    let count = count.min(MAX_MENU_ITEMS);
    for pos in 0..count {
        // SAFETY: pos within [0, count).
        let state = unsafe { GetMenuState(hmenu, pos as u32, MF_BYPOSITION) };
        let is_separator = (state & MF_SEPARATOR.0) != 0;
        // SAFETY: pos within range; returns null HMENU for non-submenu entries.
        let submenu = unsafe { GetSubMenu(hmenu, pos) };
        let is_submenu = !submenu.is_invalid();
        // SAFETY: pos within range.
        let id = unsafe { GetMenuItemID(hmenu, pos) };
        let mut buffer = [0u16; 512];
        let label = if is_separator {
            String::new()
        } else {
            // SAFETY: buffer valid for writes of buffer.len() u16 elements.
            let len =
                unsafe { GetMenuStringW(hmenu, pos as u32, Some(&mut buffer), MF_BYPOSITION) };
            if len > 0 {
                clean_menu_label(&String::from_utf16_lossy(&buffer[..len as usize]))
            } else {
                String::new()
            }
        };
        let disabled = !is_separator && (state & (MF_DISABLED.0 | MF_GRAYED.0)) != 0;
        let checked = !is_separator && (state & MF_CHECKED.0) != 0;
        let children = if is_submenu && depth < MAX_MENU_DEPTH {
            // SAFETY: submenu is valid; recursion bounded by depth.
            read_menu_items(menu, submenu, depth + 1)
        } else {
            Vec::new()
        };
        let canonical = if is_separator || is_submenu {
            None
        } else {
            canonical_verb_for_label(&label).map(str::to_string)
        };
        let icon_data_url = if is_separator {
            None
        } else {
            // SAFETY: hmenu valid; pos within range.
            unsafe { menu_item_icon(hmenu, pos as u32) }
        };
        let _ = menu;
        verbs.push(ShellVerb {
            id: if is_submenu || id == u32::MAX { 0 } else { id },
            label,
            is_separator,
            is_submenu,
            children,
            disabled,
            checked,
            canonical,
            icon_data_url,
        });
    }
    verbs
}

/// Enumerates the full classic shell menu tree (recursive submenus).
pub fn enumerate_rich(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
    owner_hwnd: usize,
) -> Result<Vec<ShellVerb>, KestrelError> {
    let _com = ComGuard::new()?;
    let resolved = build_shell_menu(paths, background_dir, HWND(owner_hwnd as *mut c_void))?;
    Ok(read_menu_items(&resolved.menu, resolved.hmenu, 0))
}

fn find_verb(verbs: &[ShellVerb], id: u32) -> Option<&ShellVerb> {
    for verb in verbs {
        if !verb.is_submenu && verb.id == id {
            return Some(verb);
        }
        if let Some(found) = find_verb(&verb.children, id) {
            return Some(found);
        }
    }
    None
}

/// Invokes a shell command id from [`enumerate_rich`] against a freshly built
/// menu with the correct owner window and canonical verb dispatch.
pub fn invoke_rich(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
    command_id: u32,
    owner_hwnd: usize,
) -> Result<(), KestrelError> {
    let _com = ComGuard::new()?;
    let resolved = build_shell_menu(paths, background_dir, HWND(owner_hwnd as *mut c_void))?;
    let verbs = read_menu_items(&resolved.menu, resolved.hmenu, 0);
    let verb = find_verb(&verbs, command_id).ok_or_else(|| {
        KestrelError::invalid_input("The shell menu command is no longer available.")
    })?;
    if verb.disabled {
        return Err(KestrelError::invalid_input(
            "The shell menu command is disabled.",
        ));
    }
    let canonical = verb
        .canonical
        .clone()
        .or_else(|| canonical_verb_for_label(&verb.label).map(str::to_string));
    let canonical_cstr = match canonical {
        Some(verb) => Some(
            CString::new(verb)
                .map_err(|_| KestrelError::internal("Invalid canonical verb string."))?,
        ),
        None => None,
    };
    let verb_ptr = match &canonical_cstr {
        Some(cstr) => PCSTR(cstr.as_ptr() as *const u8),
        None => PCSTR(command_id as usize as *const u8),
    };
    let info = CMINVOKECOMMANDINFOEX {
        cbSize: size_of::<CMINVOKECOMMANDINFOEX>() as u32,
        fMask: 0,
        hwnd: HWND(owner_hwnd as *mut c_void),
        lpVerb: verb_ptr,
        lpVerbW: PCWSTR::null(),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // SAFETY: casting EX to base CMINVOKECOMMANDINFO is documented Win32 pattern.
    let hr = unsafe {
        resolved
            .menu
            .InvokeCommand(&info as *const CMINVOKECOMMANDINFOEX as *const CMINVOKECOMMANDINFO)
    };
    hr.map_err(|e| {
        KestrelError::internal(format!(
            "Shell verb {} failed (HRESULT 0x{:08X}: {e}).",
            command_id,
            e.code().0 as u32
        ))
    })?;
    // Let asynchronous shell copy operations settle and flush any delayed OLE
    // clipboard data so it survives the isolated helper process exiting.
    std::thread::sleep(std::time::Duration::from_millis(80));
    // SAFETY: OLE is initialized by ComGuard on this thread.
    let _ = unsafe { OleFlushClipboard() };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_accelerator_markers_and_tabs() {
        assert_eq!(clean_menu_label("&Open\tCtrl+O"), "Open");
        assert_eq!(clean_menu_label("Send && receive"), "Send & receive");
    }

    #[test]
    fn enumerates_rich_shell_menu_for_file_and_background() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("menu-test.txt");
        std::fs::write(&file, "hello").unwrap();
        let verbs = enumerate_rich(std::slice::from_ref(&file), None, 0).unwrap();
        assert!(!verbs.is_empty(), "shell menu should not be empty");
        assert!(
            verbs.iter().any(|v| v.is_separator),
            "menu should contain separators"
        );
        assert!(
            verbs
                .iter()
                .any(|v| v.canonical.as_deref() == Some("properties")
                    || v.label.eq_ignore_ascii_case("Properties")),
            "expected a Properties verb"
        );
        let background = enumerate_rich(&[], Some(temp.path()), 0).unwrap();
        assert!(
            !background.is_empty(),
            "background shell menu should not be empty"
        );
        // Submenus (Open with / Send to / etc.) expose nested children when present.
        if let Some(submenu) = verbs
            .iter()
            .find(|v| v.is_submenu && v.label.eq_ignore_ascii_case("Open with"))
        {
            assert!(!submenu.children.is_empty());
            assert!(submenu.children.iter().all(|child| child.id > 0));
        }
        let err = invoke_rich(&[file], None, 65000, 0).unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::InvalidInput);
        let empty = enumerate_rich(&[], None, 0).unwrap_err();
        assert_eq!(empty.code, kestrel_core::ErrorCode::InvalidInput);
        let missing = enumerate_rich(&[temp.path().join("missing.txt")], None, 0).unwrap_err();
        assert_eq!(missing.code, kestrel_core::ErrorCode::NotFound);
    }

    #[test]
    fn multi_selection_within_one_folder_is_supported() {
        let temp = tempfile::tempdir().unwrap();
        let a = temp.path().join("a.txt");
        let b = temp.path().join("b.txt");
        std::fs::write(&a, "a").unwrap();
        std::fs::write(&b, "b").unwrap();
        let verbs = enumerate_rich(&[a, b], None, 0).unwrap();
        assert!(!verbs.is_empty());
        assert!(verbs.iter().any(|v| v.is_separator));
    }
}
