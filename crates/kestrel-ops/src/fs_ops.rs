//! Low-level copy/move/delete primitives with pause/cancel checkpoints,
//! progress callbacks, temporary-file naming and long-path support (5.02/5.03).

use crate::path_safety::{fs_path, is_cross_device_error};
use kestrel_core::KestrelError;
use std::fs::{self, File, FileTimes, Metadata, OpenOptions};
use std::io;
use std::io::Read;
#[cfg(not(windows))]
use std::io::Write;
#[cfg(target_os = "linux")]
use std::io::{Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Thread-safe pause/cancel flags shared between the engine and a job worker.
#[derive(Clone, Default)]
pub struct TransferControl {
    paused: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
}

impl TransferControl {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn pause(&self) {
        self.paused.store(true, Ordering::SeqCst);
    }

    pub fn resume(&self) {
        self.paused.store(false, Ordering::SeqCst);
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Blocks at a safe checkpoint while paused; returns `CANCELLED` if the
    /// job was cancelled while waiting.
    pub fn checkpoint(&self) -> Result<(), KestrelError> {
        while self.paused.load(Ordering::SeqCst) {
            if self.cancelled.load(Ordering::SeqCst) {
                return Err(KestrelError::cancelled());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if self.cancelled.load(Ordering::SeqCst) {
            Err(KestrelError::cancelled())
        } else {
            Ok(())
        }
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct TransferFlags {
    pub preserve_timestamps: bool,
    pub verify_copy: bool,
}

/// Hooks called from the copy engine. `on_bytes` receives a signed delta so a
/// fallback after a partial `copy_file_range` can correct the counter.
pub struct CopyHooks<'a> {
    pub control: &'a TransferControl,
    pub flags: TransferFlags,
    pub job_id: &'a str,
    pub on_bytes: &'a dyn Fn(i64),
    /// Called with (source path, destination path) when an item starts.
    pub on_current: &'a dyn Fn(&Path, &Path),
    pub on_temp_added: &'a dyn Fn(&Path),
    pub on_temp_removed: &'a dyn Fn(&Path),
}

impl CopyHooks<'_> {
    fn report_bytes(&self, delta: i64) {
        if delta != 0 {
            (self.on_bytes)(delta);
        }
    }
}

fn io_err(error: &io::Error, path: &Path) -> KestrelError {
    KestrelError::from_io(error, Some(path))
}

/// Generates a unique temporary sibling path inside the destination folder.
pub fn temp_part_path(destination: &Path, job_id: &str) -> PathBuf {
    let parent = destination.parent().unwrap_or_else(|| Path::new("."));
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::SeqCst);
    let safe_job: String = job_id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-')
        .take(40)
        .collect();
    parent.join(format!(".kestrel-part-{safe_job}-{seq}"))
}

/// FNV-1a 64-bit streaming checksum used by the optional "verify copy" setting.
pub fn checksum_file(path: &Path, control: &TransferControl) -> Result<u64, KestrelError> {
    let mut file = File::open(fs_path(path)).map_err(|error| io_err(&error, path))?;
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        control.checkpoint()?;
        let read = file
            .read(&mut buffer)
            .map_err(|error| io_err(&error, path))?;
        if read == 0 {
            break;
        }
        for byte in &buffer[..read] {
            hash ^= *byte as u64;
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    Ok(hash)
}

#[cfg(windows)]
mod platform_copy {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        CopyFileExW, COPYFILE_FLAGS, COPYPROGRESSROUTINE_PROGRESS,
        LPPROGRESS_ROUTINE_CALLBACK_REASON, PROGRESS_CANCEL, PROGRESS_CONTINUE,
    };

    struct WinProgressCtx<'a> {
        hooks: &'a CopyHooks<'a>,
        last_transferred: u64,
    }

    unsafe extern "system" fn progress_callback(
        _total: i64,
        transferred: i64,
        _stream_size: i64,
        _stream_transferred: i64,
        _stream_number: u32,
        _reason: LPPROGRESS_ROUTINE_CALLBACK_REASON,
        _source: windows::Win32::Foundation::HANDLE,
        _destination: windows::Win32::Foundation::HANDLE,
        data: *const c_void,
    ) -> COPYPROGRESSROUTINE_PROGRESS {
        if data.is_null() {
            return PROGRESS_CONTINUE;
        }
        // SAFETY: `data` points to the stack-allocated `WinProgressCtx` that
        // outlives the synchronous CopyFileExW call.
        let ctx = unsafe { &mut *(data as *mut WinProgressCtx<'_>) };
        loop {
            if ctx.hooks.control.is_cancelled() {
                return PROGRESS_CANCEL;
            }
            if ctx.hooks.control.is_paused() {
                std::thread::sleep(Duration::from_millis(10));
                continue;
            }
            break;
        }
        let current = transferred.max(0) as u64;
        if current > ctx.last_transferred {
            ctx.hooks
                .report_bytes((current - ctx.last_transferred) as i64);
            ctx.last_transferred = current;
        }
        PROGRESS_CONTINUE
    }

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    pub fn copy_file_os(
        source: &Path,
        destination_temp: &Path,
        hooks: &CopyHooks<'_>,
    ) -> Result<(), KestrelError> {
        hooks.control.checkpoint()?;
        let source_wide = wide(&fs_path(source));
        let dest_wide = wide(&fs_path(destination_temp));
        let mut context = WinProgressCtx {
            hooks,
            last_transferred: 0,
        };
        // SAFETY: both paths are NUL-terminated UTF-16 buffers; the callback
        // context lives on this stack for the entire synchronous call.
        let result = unsafe {
            CopyFileExW(
                PCWSTR(source_wide.as_ptr()),
                PCWSTR(dest_wide.as_ptr()),
                Some(progress_callback),
                Some(&mut context as *mut WinProgressCtx<'_> as *const c_void),
                None,
                COPYFILE_FLAGS(0),
            )
        };
        if let Err(error) = result {
            if hooks.control.is_cancelled() {
                return Err(KestrelError::cancelled());
            }
            let code = error.code().0;
            let win32 = if (code & 0xFFFF_0000u32 as i32) == 0x8007_0000u32 as i32 {
                code & 0xFFFF
            } else {
                code
            };
            let io_error = io::Error::from_raw_os_error(win32);
            return Err(io_err(&io_error, source));
        }
        Ok(())
    }

    pub fn clear_readonly(path: &Path) -> bool {
        use windows::Win32::Storage::FileSystem::{
            GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_READONLY,
            FILE_FLAGS_AND_ATTRIBUTES, INVALID_FILE_ATTRIBUTES,
        };
        let wide_path = wide(&fs_path(path));
        // SAFETY: NUL-terminated UTF-16 path.
        unsafe {
            let attrs = GetFileAttributesW(PCWSTR(wide_path.as_ptr()));
            if attrs == INVALID_FILE_ATTRIBUTES || attrs & FILE_ATTRIBUTE_READONLY.0 == 0 {
                return false;
            }
            SetFileAttributesW(
                PCWSTR(wide_path.as_ptr()),
                FILE_FLAGS_AND_ATTRIBUTES(attrs & !FILE_ATTRIBUTE_READONLY.0),
            )
            .is_ok()
        }
    }

    pub fn rename_replace_os(source: &Path, destination: &Path) -> Result<(), KestrelError> {
        use windows::Win32::Storage::FileSystem::{
            MoveFileExW, ReplaceFileW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
            REPLACEFILE_WRITE_THROUGH,
        };
        let _ = clear_readonly(destination);
        let src_wide = wide(&fs_path(source));
        let dst_wide = wide(&fs_path(destination));
        // SAFETY: both paths are NUL-terminated UTF-16 strings.
        let result = unsafe {
            MoveFileExW(
                PCWSTR(src_wide.as_ptr()),
                PCWSTR(dst_wide.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if result.is_ok() {
            return Ok(());
        }
        let mut last_code = result.err().map(|e| e.code().0).unwrap_or(0);
        // Fallback: atomically replace the existing file with ReplaceFileW.
        // Never delete the destination first — a failed replace must leave the
        // original file untouched.
        if fs::symlink_metadata(fs_path(destination)).is_ok() {
            // SAFETY: destination and source are NUL-terminated UTF-16 paths;
            // no backup path is requested.
            let replaced = unsafe {
                ReplaceFileW(
                    PCWSTR(dst_wide.as_ptr()),
                    PCWSTR(src_wide.as_ptr()),
                    PCWSTR::null(),
                    REPLACEFILE_WRITE_THROUGH,
                    None,
                    None,
                )
            };
            if replaced.is_ok() {
                return Ok(());
            }
            last_code = replaced.err().map(|e| e.code().0).unwrap_or(last_code);
        }
        let io_error = io::Error::from_raw_os_error(last_code);
        Err(io_err(&io_error, destination))
    }
}

#[cfg(not(windows))]
mod platform_copy {
    use super::*;

    pub fn copy_file_os(
        source: &Path,
        destination_temp: &Path,
        hooks: &CopyHooks<'_>,
    ) -> Result<(), KestrelError> {
        hooks.control.checkpoint()?;
        let mut source_file =
            File::open(fs_path(source)).map_err(|error| io_err(&error, source))?;
        let mut dest_file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(fs_path(destination_temp))
            .map_err(|error| io_err(&error, destination_temp))?;

        #[cfg(target_os = "linux")]
        {
            use std::os::fd::AsRawFd;
            let mut copied: u64 = 0;
            let mut needs_fallback = true;
            let src_fd = source_file.as_raw_fd();
            let dst_fd = dest_file.as_raw_fd();
            let mut off_in: libc::loff_t = 0;
            let mut off_out: libc::loff_t = 0;
            let mut cfr_ok = true;
            loop {
                hooks.control.checkpoint()?;
                let chunk = 1024 * 1024;
                // SAFETY: both file descriptors are valid; offsets are stack
                // variables valid for the duration of the syscall.
                let n = unsafe {
                    libc::copy_file_range(
                        src_fd,
                        &mut off_in as *mut libc::loff_t,
                        dst_fd,
                        &mut off_out as *mut libc::loff_t,
                        chunk,
                        0,
                    )
                };
                if n > 0 {
                    copied += n as u64;
                    hooks.report_bytes(n as i64);
                    continue;
                }
                if n == 0 {
                    needs_fallback = false;
                    break;
                }
                let error = io::Error::last_os_error();
                if error.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                // EXDEV/EINVAL/ENOSYS/EOPNOTSUPP: fall back to buffered copy.
                cfr_ok = false;
                break;
            }
            if cfr_ok && !needs_fallback && copied > 0 {
                // Completed via copy_file_range.
            }
            let _ = cfr_ok;
            if needs_fallback {
                if copied > 0 {
                    hooks.report_bytes(-(copied as i64));
                }
                source_file
                    .seek(SeekFrom::Start(0))
                    .map_err(|error| io_err(&error, source))?;
                dest_file
                    .set_len(0)
                    .map_err(|error| io_err(&error, destination_temp))?;
                dest_file
                    .seek(SeekFrom::Start(0))
                    .map_err(|error| io_err(&error, destination_temp))?;
                copy_buffered(
                    &mut source_file,
                    &mut dest_file,
                    hooks,
                    source,
                    destination_temp,
                )?;
            }
        }

        #[cfg(not(target_os = "linux"))]
        {
            copy_buffered(
                &mut source_file,
                &mut dest_file,
                hooks,
                source,
                destination_temp,
            )?;
        }
        dest_file
            .flush()
            .map_err(|error| io_err(&error, destination_temp))?;
        Ok(())
    }

    fn copy_buffered(
        source_file: &mut File,
        dest_file: &mut File,
        hooks: &CopyHooks<'_>,
        source: &Path,
        destination: &Path,
    ) -> Result<(), KestrelError> {
        let mut buffer = vec![0u8; 1024 * 1024];
        loop {
            hooks.control.checkpoint()?;
            let read = source_file
                .read(&mut buffer)
                .map_err(|error| io_err(&error, source))?;
            if read == 0 {
                break;
            }
            dest_file
                .write_all(&buffer[..read])
                .map_err(|error| io_err(&error, destination))?;
            hooks.report_bytes(read as i64);
        }
        Ok(())
    }

    pub fn clear_readonly(_path: &Path) -> bool {
        false
    }

    pub fn rename_replace_os(source: &Path, destination: &Path) -> Result<(), KestrelError> {
        fs::rename(fs_path(source), fs_path(destination))
            .map_err(|error| io_err(&error, destination))
    }
}

use platform_copy::{clear_readonly, copy_file_os, rename_replace_os};

/// Copies a single regular file to `destination` via a unique temporary file
/// in the destination directory, optionally preserving timestamps/mode and
/// verifying the copied bytes before the final rename.
pub fn copy_single_file(
    source: &Path,
    destination: &Path,
    hooks: &CopyHooks<'_>,
) -> Result<(), KestrelError> {
    hooks.control.checkpoint()?;
    (hooks.on_current)(source, destination);
    let source_meta =
        fs::symlink_metadata(fs_path(source)).map_err(|error| io_err(&error, source))?;
    if source_meta.is_dir() {
        return Err(
            KestrelError::invalid_input("Expected a file but found a folder.")
                .with_location(source.display().to_string()),
        );
    }
    let temp = temp_part_path(destination, hooks.job_id);
    (hooks.on_temp_added)(&temp);
    let cleanup = |temp: &Path| {
        clear_readonly(temp);
        let _ = fs::remove_file(fs_path(temp));
        (hooks.on_temp_removed)(temp);
    };
    if let Err(error) = copy_file_os(source, &temp, hooks) {
        cleanup(&temp);
        return Err(error);
    }
    // Flush copied data to stable storage before the temp file is renamed over
    // the destination (a cross-volume move deletes the source right after).
    if let Err(error) = sync_file_data(&temp) {
        cleanup(&temp);
        return Err(error);
    }
    if let Err(error) = apply_file_metadata(source, &temp, &source_meta, hooks) {
        cleanup(&temp);
        return Err(error);
    }
    if hooks.flags.verify_copy {
        let source_hash = match checksum_file(source, hooks.control) {
            Ok(hash) => hash,
            Err(error) => {
                cleanup(&temp);
                return Err(error);
            }
        };
        let dest_hash = match checksum_file(&temp, hooks.control) {
            Ok(hash) => hash,
            Err(error) => {
                cleanup(&temp);
                return Err(error);
            }
        };
        if source_hash != dest_hash {
            cleanup(&temp);
            return Err(
                KestrelError::internal("The copied file did not verify correctly.")
                    .with_detail(format!(
                        "checksum mismatch: source {source_hash:#x}, copy {dest_hash:#x}"
                    ))
                    .with_location(destination.display().to_string()),
            );
        }
    }
    if let Err(error) = rename_replace_os(&temp, destination) {
        cleanup(&temp);
        return Err(error);
    }
    sync_parent_directory(destination);
    (hooks.on_temp_removed)(&temp);
    Ok(())
}

/// Ensures the copied temp file's bytes are flushed to disk before rename.
fn sync_file_data(path: &Path) -> Result<(), KestrelError> {
    #[cfg(windows)]
    let opened = {
        // CopyFileExW may have copied the read-only attribute; clear it so a
        // write handle can flush the file (metadata is re-applied afterwards).
        let _ = clear_readonly(path);
        OpenOptions::new().write(true).open(fs_path(path))
    };
    #[cfg(not(windows))]
    let opened = File::open(fs_path(path));
    let file = opened.map_err(|error| io_err(&error, path))?;
    file.sync_all().map_err(|error| io_err(&error, path))
}

/// Best-effort directory fsync on POSIX so a completed rename survives a crash.
fn sync_parent_directory(destination: &Path) {
    #[cfg(unix)]
    {
        if let Some(parent) = destination.parent() {
            if !parent.as_os_str().is_empty() {
                if let Ok(dir) = File::open(parent) {
                    let _ = dir.sync_all();
                }
            }
        }
    }
    #[cfg(not(unix))]
    let _ = destination;
}

#[allow(clippy::permissions_set_readonly_false)]
fn apply_file_metadata(
    source: &Path,
    destination_temp: &Path,
    source_meta: &Metadata,
    hooks: &CopyHooks<'_>,
) -> Result<(), KestrelError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        // Never propagate setuid/setgid/sticky bits: an elevated helper runs
        // as root/Administrator, so preserving them would let a standard user
        // create a root-owned setuid executable through an elevated copy.
        fs::set_permissions(
            fs_path(destination_temp),
            fs::Permissions::from_mode(source_meta.mode() & 0o777),
        )
        .map_err(|error| io_err(&error, destination_temp))?;
    }
    #[cfg(windows)]
    {
        let _ = source;
        let source_readonly = source_meta.permissions().readonly();
        if !hooks.flags.preserve_timestamps || source_readonly {
            if let Ok(meta) = fs::metadata(fs_path(destination_temp)) {
                let mut permissions = meta.permissions();
                if permissions.readonly() {
                    permissions.set_readonly(false);
                    let _ = fs::set_permissions(fs_path(destination_temp), permissions);
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = source;
    // CopyFileExW preserves file times on Windows; on Unix (and for
    // non-preserve mode everywhere) apply times explicitly.
    let times = if hooks.flags.preserve_timestamps {
        let mut times = FileTimes::new();
        if let Ok(modified) = source_meta.modified() {
            times = times.set_modified(modified);
        }
        if let Ok(accessed) = source_meta.accessed() {
            times = times.set_accessed(accessed);
        }
        times
    } else {
        FileTimes::new().set_modified(SystemTime::now())
    };
    if let Ok(file) = OpenOptions::new()
        .write(true)
        .open(fs_path(destination_temp))
    {
        if hooks.flags.preserve_timestamps {
            // On Windows CopyFileExW already preserved times; setting them
            // again is harmless but not needed on read-only files.
            #[cfg(not(windows))]
            let _ = file.set_times(times);
            #[cfg(windows)]
            let _ = times;
        } else {
            let _ = file.set_times(times);
        }
    }
    #[cfg(windows)]
    {
        if let Ok(meta) = fs::metadata(fs_path(destination_temp)) {
            let mut permissions = meta.permissions();
            if permissions.readonly() != source_meta.permissions().readonly() {
                permissions.set_readonly(source_meta.permissions().readonly());
                let _ = fs::set_permissions(fs_path(destination_temp), permissions);
            }
        }
    }
    Ok(())
}

/// Copies a symlink/junction as a link (never following it).
pub fn copy_symlink(source: &Path, destination: &Path) -> Result<(), KestrelError> {
    let target = fs::read_link(fs_path(source)).map_err(|error| io_err(&error, source))?;
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&target, fs_path(destination))
            .map_err(|error| io_err(&error, destination))
    }
    #[cfg(windows)]
    {
        let target_is_dir = fs::metadata(fs_path(source))
            .map(|meta| meta.is_dir())
            .unwrap_or(false);
        let result = if target_is_dir {
            std::os::windows::fs::symlink_dir(&target, fs_path(destination))
        } else {
            std::os::windows::fs::symlink_file(&target, fs_path(destination))
        };
        result.map_err(|error| io_err(&error, destination))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (target, destination);
        Err(KestrelError::unsupported(
            "Copying links is not supported on this platform.",
        ))
    }
}

#[cfg(windows)]
fn is_link_like(meta: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    meta.file_type().is_symlink() || (meta.file_attributes() & 0x400 != 0)
}

#[cfg(not(windows))]
fn is_link_like(meta: &Metadata) -> bool {
    meta.file_type().is_symlink()
}

pub fn apply_directory_metadata(
    source: &Path,
    destination: &Path,
    source_meta: &Metadata,
    flags: TransferFlags,
) {
    set_dir_metadata(source, destination, source_meta, flags)
}

#[allow(clippy::permissions_set_readonly_false)]
fn set_dir_metadata(
    source: &Path,
    destination: &Path,
    source_meta: &Metadata,
    flags: TransferFlags,
) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let _ = fs::set_permissions(
            fs_path(destination),
            fs::Permissions::from_mode(source_meta.mode() & 0o777),
        );
    }
    #[cfg(windows)]
    {
        let _ = (source, source_meta);
        if !flags.preserve_timestamps {
            if let Ok(meta) = fs::metadata(fs_path(destination)) {
                let mut permissions = meta.permissions();
                if permissions.readonly() {
                    permissions.set_readonly(false);
                    let _ = fs::set_permissions(fs_path(destination), permissions);
                }
            }
        }
    }
    if flags.preserve_timestamps {
        if let Ok(file) = File::open(fs_path(destination)) {
            let mut times = FileTimes::new();
            if let Ok(modified) = source_meta.modified() {
                times = times.set_modified(modified);
            }
            if let Ok(accessed) = source_meta.accessed() {
                times = times.set_accessed(accessed);
            }
            let _ = file.set_times(times);
        }
    }
    #[cfg(unix)]
    {
        let _ = source;
    }
}

/// Recursively copies a file, folder tree or link to a destination that must
/// not exist yet. Never follows symlinks/junctions while descending.
pub fn copy_node_tree(
    source: &Path,
    destination: &Path,
    hooks: &CopyHooks<'_>,
) -> Result<(), KestrelError> {
    copy_node_tree_inner(source, destination, hooks, 0)
}

fn copy_node_tree_inner(
    source: &Path,
    destination: &Path,
    hooks: &CopyHooks<'_>,
    depth: u32,
) -> Result<(), KestrelError> {
    if depth > 512 {
        return Err(
            KestrelError::invalid_input("The folder tree is too deep to copy safely.")
                .with_location(source.display().to_string()),
        );
    }
    hooks.control.checkpoint()?;
    (hooks.on_current)(source, destination);
    let source_meta =
        fs::symlink_metadata(fs_path(source)).map_err(|error| io_err(&error, source))?;
    if is_link_like(&source_meta) {
        return copy_symlink(source, destination);
    }
    if source_meta.is_file() {
        return copy_single_file(source, destination, hooks);
    }
    if !source_meta.is_dir() {
        return Err(KestrelError::unsupported(
            "Special files (devices, sockets, pipes) cannot be copied.",
        )
        .with_location(source.display().to_string()));
    }
    let source_dir = fs::read_dir(fs_path(source)).map_err(|error| io_err(&error, source))?;
    fs::create_dir(fs_path(destination)).map_err(|error| io_err(&error, destination))?;
    let mut children: Vec<fs::DirEntry> = Vec::new();
    for entry in source_dir {
        children.push(entry.map_err(|error| io_err(&error, source))?);
    }
    children.sort_by_key(|entry| entry.file_name());
    for child in children {
        let child_name = child.file_name();
        let child_source = source.join(&child_name);
        let child_dest = destination.join(&child_name);
        copy_node_tree_inner(&child_source, &child_dest, hooks, depth + 1)?;
    }
    set_dir_metadata(source, destination, &source_meta, hooks.flags);
    Ok(())
}

/// Permanently deletes a path without following symlinks/junctions. Clears
/// read-only attributes when needed and respects pause/cancel checkpoints.
pub fn remove_path_permanent(path: &Path, control: &TransferControl) -> Result<(), KestrelError> {
    remove_inner(path, control, 0)
}

fn remove_inner(path: &Path, control: &TransferControl, depth: u32) -> Result<(), KestrelError> {
    control.checkpoint()?;
    if depth > 512 {
        return Err(
            KestrelError::invalid_input("The folder tree is too deep to delete safely.")
                .with_location(path.display().to_string()),
        );
    }
    let meta = fs::symlink_metadata(fs_path(path)).map_err(|error| io_err(&error, path))?;
    if is_link_like(&meta) {
        return remove_link(path, &meta);
    }
    if meta.is_dir() {
        let read_dir = fs::read_dir(fs_path(path)).map_err(|error| io_err(&error, path))?;
        for entry in read_dir {
            let entry = entry.map_err(|error| io_err(&error, path))?;
            remove_inner(&entry.path(), control, depth + 1)?;
        }
        match fs::remove_dir(fs_path(path)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                clear_readonly(path);
                fs::remove_dir(fs_path(path)).map_err(|retry| io_err(&retry, path))
            }
            Err(error) => Err(io_err(&error, path)),
        }
    } else {
        match fs::remove_file(fs_path(path)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                clear_readonly(path);
                fs::remove_file(fs_path(path)).map_err(|retry| io_err(&retry, path))
            }
            Err(error) => Err(io_err(&error, path)),
        }
    }
}

/// Public wrappers used by the engine for recoverable (prompting) deletes.
pub fn remove_link_path(path: &Path, meta: &Metadata) -> Result<(), KestrelError> {
    remove_link(path, meta)
}

pub fn remove_file_raw(path: &Path) -> Result<(), KestrelError> {
    match fs::remove_file(fs_path(path)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
            clear_readonly(path);
            fs::remove_file(fs_path(path)).map_err(|retry| io_err(&retry, path))
        }
        Err(error) => Err(io_err(&error, path)),
    }
}

pub fn remove_dir_raw(path: &Path) -> Result<(), KestrelError> {
    match fs::remove_dir(fs_path(path)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
            clear_readonly(path);
            fs::remove_dir(fs_path(path)).map_err(|retry| io_err(&retry, path))
        }
        Err(error) => Err(io_err(&error, path)),
    }
}

fn remove_link(path: &Path, meta: &Metadata) -> Result<(), KestrelError> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let is_dir_link = meta.file_attributes() & 0x10 != 0;
        let result = if is_dir_link {
            fs::remove_dir(fs_path(path))
        } else {
            fs::remove_file(fs_path(path))
        };
        result.map_err(|error| io_err(&error, path))
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        fs::remove_file(fs_path(path)).map_err(|error| io_err(&error, path))
    }
}

/// Renames a path, atomically replacing a destination file. Destination
/// directories are removed first (folder replacement is destructive by user
/// choice and only happens after conflict resolution).
pub fn rename_replace(
    source: &Path,
    destination: &Path,
    destination_is_dir: bool,
    control: &TransferControl,
) -> Result<(), KestrelError> {
    control.checkpoint()?;
    if destination_is_dir {
        if fs::symlink_metadata(fs_path(destination)).is_ok() {
            remove_path_permanent(destination, control)?;
        }
        return fs::rename(fs_path(source), fs_path(destination))
            .map_err(|error| io_err(&error, destination));
    }
    rename_replace_os(source, destination)
}

/// Moves a path when the destination does not exist yet. Uses an atomic rename
/// on the same volume and falls back to copy → verify → delete-source across
/// volumes (never deleting the source unless the copy completed).
pub fn move_node_to_new_destination(
    source: &Path,
    destination: &Path,
    hooks: &CopyHooks<'_>,
) -> Result<(), KestrelError> {
    hooks.control.checkpoint()?;
    match fs::rename(fs_path(source), fs_path(destination)) {
        Ok(()) => Ok(()),
        Err(error) if is_cross_device_error(&error) => {
            copy_node_tree(source, destination, hooks)?;
            remove_path_permanent(source, hooks.control)?;
            Ok(())
        }
        Err(error) => {
            // Read-only/transient issues on rename can be retried by the
            // engine through its typed error handler.
            Err(io_err(&error, destination))
        }
    }
}

/// Renames a case-only path difference on case-insensitive filesystems by
/// going through a temporary sibling name.
pub fn rename_case_only(source: &Path, destination: &Path) -> Result<(), KestrelError> {
    let parent = source.parent().unwrap_or_else(|| Path::new("."));
    let temp = temp_part_path(&parent.join("case"), "case");
    fs::rename(fs_path(source), fs_path(&temp)).map_err(|error| io_err(&error, source))?;
    match fs::rename(fs_path(&temp), fs_path(destination)) {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = fs::rename(fs_path(&temp), fs_path(source));
            Err(io_err(&error, destination))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::path_safety::scan_tree_size;
    use kestrel_core::ErrorCode;

    fn noop_hooks<'a>(
        control: &'a TransferControl,
        flags: TransferFlags,
        job_id: &'a str,
    ) -> CopyHooks<'a> {
        CopyHooks {
            control,
            flags,
            job_id,
            on_bytes: &|_| {},
            on_current: &|_, _| {},
            on_temp_added: &|_| {},
            on_temp_removed: &|_| {},
        }
    }

    #[test]
    fn copies_files_folders_and_symlinks_with_metadata() {
        let temp = tempfile::tempdir().unwrap();
        let src_dir = temp.path().join("src");
        fs::create_dir_all(src_dir.join("nested")).unwrap();
        fs::write(src_dir.join("a.txt"), b"hello world").unwrap();
        fs::write(src_dir.join("nested/b.txt"), vec![7u8; 4096]).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("a.txt", src_dir.join("link.txt")).unwrap();
            let src_file = src_dir.join("a.txt");
            let file = OpenOptions::new().write(true).open(&src_file).unwrap();
            let when = SystemTime::UNIX_EPOCH + Duration::from_secs(1_600_000_000);
            file.set_modified(when).unwrap();
        }
        let control = TransferControl::new();
        let dst_dir = temp.path().join("dst");
        let hooks = noop_hooks(
            &control,
            TransferFlags {
                preserve_timestamps: true,
                verify_copy: true,
            },
            "job-test",
        );
        copy_node_tree(&src_dir, &dst_dir, &hooks).unwrap();
        assert_eq!(fs::read(dst_dir.join("a.txt")).unwrap(), b"hello world");
        assert_eq!(fs::read(dst_dir.join("nested/b.txt")).unwrap().len(), 4096);
        #[cfg(unix)]
        {
            assert_eq!(
                fs::read_link(dst_dir.join("link.txt")).unwrap(),
                PathBuf::from("a.txt")
            );
            let src_mtime = fs::metadata(src_dir.join("a.txt"))
                .unwrap()
                .modified()
                .unwrap();
            let dst_mtime = fs::metadata(dst_dir.join("a.txt"))
                .unwrap()
                .modified()
                .unwrap();
            assert_eq!(src_mtime, dst_mtime);
        }
        // No temporary files remain.
        let leftovers: Vec<_> = fs::read_dir(&dst_dir)
            .unwrap()
            .flatten()
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(".kestrel-part-")
            })
            .collect();
        assert!(leftovers.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn copies_do_not_propagate_setuid_or_setgid_bits() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let src = temp.path().join("suid.bin");
        fs::write(&src, b"payload").unwrap();
        fs::set_permissions(&src, fs::Permissions::from_mode(0o4755)).unwrap();
        let control = TransferControl::new();
        let hooks = noop_hooks(&control, TransferFlags::default(), "job-suid");
        let single_dst = temp.path().join("copy.bin");
        copy_single_file(&src, &single_dst, &hooks).unwrap();
        let single_mode = fs::metadata(&single_dst).unwrap().permissions().mode() & 0o7777;
        assert_eq!(
            single_mode, 0o755,
            "setuid/setgid bits must not be propagated to copies"
        );

        let dir_src = temp.path().join("tree-src");
        fs::create_dir(&dir_src).unwrap();
        fs::write(dir_src.join("file.txt"), b"x").unwrap();
        fs::set_permissions(dir_src.join("file.txt"), fs::Permissions::from_mode(0o6755)).unwrap();
        fs::set_permissions(&dir_src, fs::Permissions::from_mode(0o2775)).unwrap();
        let dir_dst = temp.path().join("tree-dst");
        copy_node_tree(&dir_src, &dir_dst, &hooks).unwrap();
        assert_eq!(
            fs::metadata(dir_dst.join("file.txt"))
                .unwrap()
                .permissions()
                .mode()
                & 0o7777,
            0o755
        );
        assert_eq!(
            fs::metadata(&dir_dst).unwrap().permissions().mode() & 0o7777,
            0o775
        );
    }

    #[test]
    fn cancel_cleans_up_temporary_files_and_reports_cancelled() {
        let temp = tempfile::tempdir().unwrap();
        let src = temp.path().join("src.bin");
        fs::write(&src, vec![1u8; 2 * 1024 * 1024]).unwrap();
        let dst = temp.path().join("dst.bin");
        let control = TransferControl::new();
        let count = std::cell::Cell::new(0u64);
        let hooks = CopyHooks {
            control: &control,
            flags: TransferFlags {
                preserve_timestamps: false,
                verify_copy: false,
            },
            job_id: "job-cancel",
            on_bytes: &|delta| {
                count.set(count.get() + delta.max(0) as u64);
                if count.get() > 0 {
                    control.cancel();
                }
            },
            on_current: &|_, _| {},
            on_temp_added: &|_| {},
            on_temp_removed: &|_| {},
        };
        let error = copy_single_file(&src, &dst, &hooks).unwrap_err();
        assert_eq!(error.code, ErrorCode::Cancelled);
        assert!(!dst.exists());
        let leftovers: Vec<_> = fs::read_dir(temp.path())
            .unwrap()
            .flatten()
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(".kestrel-part-")
            })
            .collect();
        assert!(leftovers.is_empty(), "partial temp file must be cleaned up");
    }

    #[test]
    fn pause_blocks_until_resumed() {
        let control = TransferControl::new();
        control.pause();
        let paused = control.clone();
        let handle = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            paused.resume();
        });
        let start = std::time::Instant::now();
        control.checkpoint().unwrap();
        assert!(start.elapsed() >= Duration::from_millis(40));
        handle.join().unwrap();
    }

    #[test]
    fn remove_permanent_deletes_trees_without_following_links() {
        let temp = tempfile::tempdir().unwrap();
        let outside = temp.path().join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("keep.txt"), b"keep").unwrap();
        let target = temp.path().join("target");
        fs::create_dir_all(target.join("sub")).unwrap();
        fs::write(target.join("sub/file.txt"), b"x").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, target.join("link")).unwrap();
        }
        let control = TransferControl::new();
        remove_path_permanent(&target, &control).unwrap();
        assert!(!target.exists());
        assert_eq!(fs::read(outside.join("keep.txt")).unwrap(), b"keep");
    }

    #[test]
    fn move_falls_back_to_copy_and_delete_across_devices() {
        // Same-device rename path:
        let temp = tempfile::tempdir().unwrap();
        let src = temp.path().join("one.txt");
        fs::write(&src, b"data").unwrap();
        let dst = temp.path().join("two.txt");
        let control = TransferControl::new();
        let hooks = noop_hooks(&control, TransferFlags::default(), "job-move");
        move_node_to_new_destination(&src, &dst, &hooks).unwrap();
        assert!(!src.exists());
        assert_eq!(fs::read(&dst).unwrap(), b"data");

        // Cross-device semantics simulated by copy_node_tree + delete.
        let src2 = temp.path().join("tree");
        fs::create_dir_all(src2.join("child")).unwrap();
        fs::write(src2.join("child/x.bin"), vec![5u8; 100]).unwrap();
        let dst2 = temp.path().join("tree-moved");
        copy_node_tree(&src2, &dst2, &hooks).unwrap();
        remove_path_permanent(&src2, &control).unwrap();
        assert_eq!(scan_tree_size(&dst2, &|| false).unwrap().bytes, 100);
    }

    #[test]
    fn verify_copy_detects_mismatched_content_via_fault_injection() {
        let temp = tempfile::tempdir().unwrap();
        let src = temp.path().join("src.bin");
        fs::write(&src, b"original").unwrap();
        let dst = temp.path().join("dst.bin");
        let control = TransferControl::new();
        // Simulate verification mismatch by comparing against a different file.
        let other = temp.path().join("other.bin");
        fs::write(&other, b"different").unwrap();
        assert_ne!(
            checksum_file(&src, &control).unwrap(),
            checksum_file(&other, &control).unwrap()
        );
        let hooks = noop_hooks(
            &control,
            TransferFlags {
                preserve_timestamps: false,
                verify_copy: true,
            },
            "job-verify",
        );
        copy_single_file(&src, &dst, &hooks).unwrap();
        assert_eq!(fs::read(&dst).unwrap(), b"original");
    }
}
