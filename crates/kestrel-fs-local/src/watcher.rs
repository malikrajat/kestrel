//! Filesystem watcher with debouncing/coalescing (Phase 2 item 2.05).

use kestrel_core::{KestrelError, LocationRef, WatchEvent, WatchEventKind, WatchHandle};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// Bounded queue depth between the notify callback and the debounce thread.
/// When the consumer falls behind, events are coalesced into one overflow
/// notification instead of growing memory without limit.
const WATCH_QUEUE_CAPACITY: usize = 4096;

struct LocalWatchHandle {
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl WatchHandle for LocalWatchHandle {
    fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

impl Drop for LocalWatchHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

fn map_event_kind(event: &Event) -> WatchEventKind {
    use notify::event::{EventKind, ModifyKind, RenameMode};
    match event.kind {
        EventKind::Create(_) => WatchEventKind::Created,
        EventKind::Remove(_) => WatchEventKind::Removed,
        EventKind::Modify(ModifyKind::Name(RenameMode::Both))
        | EventKind::Modify(ModifyKind::Name(RenameMode::From))
        | EventKind::Modify(ModifyKind::Name(RenameMode::To))
        | EventKind::Modify(ModifyKind::Name(RenameMode::Any)) => WatchEventKind::Renamed,
        EventKind::Modify(_) => WatchEventKind::Modified,
        EventKind::Access(_) => WatchEventKind::Modified,
        EventKind::Any | EventKind::Other => WatchEventKind::Overflow,
    }
}

fn merge_kind(current: Option<WatchEventKind>, incoming: WatchEventKind) -> WatchEventKind {
    match (current, incoming) {
        (Some(WatchEventKind::Overflow), _) | (_, WatchEventKind::Overflow) => {
            WatchEventKind::Overflow
        }
        (None, kind) => kind,
        (Some(a), b) if a == b => a,
        (Some(WatchEventKind::Renamed), _) | (_, WatchEventKind::Renamed) => {
            WatchEventKind::Renamed
        }
        (Some(WatchEventKind::Created), WatchEventKind::Modified) => WatchEventKind::Created,
        (Some(WatchEventKind::Modified), WatchEventKind::Created) => WatchEventKind::Created,
        (Some(_), _) => WatchEventKind::Modified,
    }
}

/// Watches a single directory (non-recursive) and invokes `on_event` with
/// debounced/coalesced [`WatchEvent`] batches. The returned handle stops the
/// watcher when dropped or when `stop()` is called.
pub fn watch_directory<F>(
    location: LocationRef,
    debounce: Duration,
    on_event: F,
) -> Result<Box<dyn WatchHandle>, KestrelError>
where
    F: Fn(WatchEvent) + Send + 'static,
{
    let path = PathBuf::from(&location.path);
    if !path.is_dir() {
        return Err(KestrelError::new(
            kestrel_core::ErrorCode::NotADirectory,
            "The location is not a folder.",
        )
        .with_location(location.path.clone()));
    }
    let (tx, rx) = sync_channel::<Result<Event, notify::Error>>(WATCH_QUEUE_CAPACITY);
    let overflow = Arc::new(AtomicBool::new(false));
    let overflow_for_callback = Arc::clone(&overflow);
    let mut watcher: RecommendedWatcher = notify::recommended_watcher(move |result| {
        if tx.try_send(result).is_err() {
            overflow_for_callback.store(true, Ordering::SeqCst);
        }
    })
    .map_err(|e| {
        KestrelError::internal("Unable to create the filesystem watcher.")
            .with_detail(e.to_string())
    })?;
    watcher
        .watch(&path, RecursiveMode::NonRecursive)
        .map_err(|e| {
            KestrelError::from_io(
                &std::io::Error::other(e.to_string()),
                Some(Path::new(&location.path)),
            )
        })?;

    let stop = Arc::new(AtomicBool::new(false));
    let stop_for_thread = Arc::clone(&stop);
    let join = thread::Builder::new()
        .name("kestrel-watch".into())
        .spawn(move || {
            // Keep the watcher alive for the lifetime of this thread.
            let _watcher = watcher;
            let debounce = if debounce.is_zero() {
                Duration::from_millis(120)
            } else {
                debounce
            };
            while !stop_for_thread.load(Ordering::SeqCst) {
                let first = match rx.recv_timeout(Duration::from_millis(80)) {
                    Ok(Ok(event)) => event,
                    Ok(Err(_)) => {
                        on_event(WatchEvent {
                            location: location.clone(),
                            kind: WatchEventKind::Overflow,
                            paths: Vec::new(),
                        });
                        continue;
                    }
                    Err(RecvTimeoutError::Timeout) => continue,
                    Err(RecvTimeoutError::Disconnected) => break,
                };
                let mut overflowed = overflow.swap(false, Ordering::SeqCst);
                let mut kind = Some(if overflowed {
                    WatchEventKind::Overflow
                } else {
                    map_event_kind(&first)
                });
                overflowed = false;
                let mut seen: HashSet<String> = first
                    .paths
                    .iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                // Coalesce everything that arrives within the debounce window.
                // A very large duration cannot overflow the clock.
                let deadline = Instant::now().checked_add(debounce);
                if let Some(deadline) = deadline {
                    loop {
                        let remaining = deadline.saturating_duration_since(Instant::now());
                        if remaining.is_zero() {
                            break;
                        }
                        match rx.recv_timeout(remaining) {
                            Ok(Ok(event)) => {
                                kind = Some(merge_kind(kind, map_event_kind(&event)));
                                for p in event.paths {
                                    seen.insert(p.to_string_lossy().to_string());
                                }
                                if overflow.swap(false, Ordering::SeqCst) {
                                    kind = Some(WatchEventKind::Overflow);
                                }
                            }
                            Ok(Err(_)) => kind = Some(WatchEventKind::Overflow),
                            Err(_) => break,
                        }
                    }
                }
                if overflow.swap(false, Ordering::SeqCst) {
                    kind = Some(WatchEventKind::Overflow);
                }
                let mut paths: Vec<String> = seen.into_iter().collect();
                paths.sort();
                on_event(WatchEvent {
                    location: location.clone(),
                    kind: kind.unwrap_or(WatchEventKind::Modified),
                    paths,
                });
            }
        })
        .map_err(|e| {
            KestrelError::internal("Unable to start the watcher thread.").with_detail(e.to_string())
        })?;

    Ok(Box::new(LocalWatchHandle {
        stop,
        join: Some(join),
    }))
}

struct PollingWatchHandle {
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl WatchHandle for PollingWatchHandle {
    fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

impl Drop for PollingWatchHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

type DirectorySnapshot = std::collections::BTreeMap<String, (Option<u64>, Option<i64>, bool)>;

fn snapshot_directory(path: &Path) -> Option<DirectorySnapshot> {
    let reader = std::fs::read_dir(path).ok()?;
    let mut snapshot = std::collections::BTreeMap::new();
    for entry in reader.filter_map(|item| item.ok()) {
        let name = entry.file_name().to_string_lossy().to_string();
        let metadata = entry.metadata().ok();
        let size = metadata.as_ref().map(|meta| meta.len());
        let modified = metadata
            .as_ref()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| {
                time.duration_since(std::time::UNIX_EPOCH)
                    .ok()
                    .map(|d| d.as_millis() as i64)
            });
        let is_dir = metadata.as_ref().map(|meta| meta.is_dir()).unwrap_or(false);
        snapshot.insert(name, (size, modified, is_dir));
    }
    Some(snapshot)
}

/// Polling watcher fallback for network/UNC/GVFS FUSE locations where native
/// filesystem notifications are unreliable or unavailable (item 10.03).
pub fn watch_directory_polling<F>(
    location: LocationRef,
    interval: Duration,
    on_event: F,
) -> Result<Box<dyn WatchHandle>, KestrelError>
where
    F: Fn(WatchEvent) + Send + 'static,
{
    let path = PathBuf::from(&location.path);
    if !path.is_dir() {
        return Err(KestrelError::new(
            kestrel_core::ErrorCode::NotADirectory,
            "The location is not a folder.",
        )
        .with_location(location.path.clone()));
    }
    let stop = Arc::new(AtomicBool::new(false));
    let stop_for_thread = Arc::clone(&stop);
    let interval = if interval.is_zero() {
        Duration::from_secs(2)
    } else {
        interval.max(Duration::from_millis(150))
    };
    // Capture the baseline before returning so changes made immediately after
    // the handle is created are never missed.
    let baseline = snapshot_directory(&path);
    let join = thread::Builder::new()
        .name("kestrel-watch-poll".into())
        .spawn(move || {
            let mut previous = baseline;
            while !stop_for_thread.load(Ordering::SeqCst) {
                let mut slept = Duration::ZERO;
                let step = Duration::from_millis(100);
                while slept < interval && !stop_for_thread.load(Ordering::SeqCst) {
                    thread::sleep(step.min(interval.saturating_sub(slept)));
                    slept += step;
                }
                if stop_for_thread.load(Ordering::SeqCst) {
                    break;
                }
                let current = snapshot_directory(&path);
                match (&previous, &current) {
                    (_, None) => {
                        on_event(WatchEvent {
                            location: location.clone(),
                            kind: WatchEventKind::Overflow,
                            paths: Vec::new(),
                        });
                    }
                    (None, Some(_)) => {
                        on_event(WatchEvent {
                            location: location.clone(),
                            kind: WatchEventKind::Overflow,
                            paths: Vec::new(),
                        });
                    }
                    (Some(before), Some(after)) if before != after => {
                        let mut paths = Vec::new();
                        let mut changed = false;
                        for (name, value) in after {
                            if before.get(name) != Some(value) {
                                paths.push(path.join(name).to_string_lossy().to_string());
                                changed = true;
                            }
                        }
                        for name in before.keys() {
                            if !after.contains_key(name) {
                                paths.push(path.join(name).to_string_lossy().to_string());
                                changed = true;
                            }
                        }
                        if changed {
                            paths.sort();
                            on_event(WatchEvent {
                                location: location.clone(),
                                kind: WatchEventKind::Modified,
                                paths,
                            });
                        }
                    }
                    _ => {}
                }
                previous = current;
            }
        })
        .map_err(|error| {
            KestrelError::internal("Unable to start the polling watcher thread.")
                .with_detail(error.to_string())
        })?;
    Ok(Box::new(PollingWatchHandle {
        stop,
        join: Some(join),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc;

    #[test]
    fn overflow_events_are_mapped_and_coalesced() {
        use notify::event::EventKind;
        assert_eq!(
            map_event_kind(&Event::new(EventKind::Other)),
            WatchEventKind::Overflow
        );
        assert_eq!(
            map_event_kind(&Event::new(EventKind::Any)),
            WatchEventKind::Overflow
        );
        assert_eq!(
            merge_kind(Some(WatchEventKind::Created), WatchEventKind::Overflow),
            WatchEventKind::Overflow
        );
        // A storm of overflow events collapses to one overflow kind.
        let coalesced = [
            WatchEventKind::Overflow,
            WatchEventKind::Modified,
            WatchEventKind::Overflow,
        ]
        .into_iter()
        .fold(None, |acc, kind| Some(merge_kind(acc, kind)));
        assert_eq!(coalesced, Some(WatchEventKind::Overflow));
    }

    #[test]
    fn emits_debounced_events_for_create_and_remove() {
        let dir = tempfile::tempdir().unwrap();
        let location = LocationRef::local(dir.path().to_string_lossy());
        let (tx, rx) = mpsc::channel::<WatchEvent>();
        let handle = watch_directory(location, Duration::from_millis(80), move |event| {
            let _ = tx.send(event);
        })
        .expect("watch starts");

        let file = dir.path().join("watched-file.txt");
        fs::write(&file, "hello").unwrap();
        let event = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("create event arrives");
        assert!(matches!(
            event.kind,
            WatchEventKind::Created | WatchEventKind::Modified
        ));
        assert!(event.paths.iter().any(|p| p.ends_with("watched-file.txt")));

        fs::remove_file(&file).unwrap();
        let mut saw_remove = false;
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(event) if event.kind == WatchEventKind::Removed => {
                    saw_remove = true;
                    break;
                }
                Ok(_) => continue,
                Err(_) => break,
            }
        }
        assert!(saw_remove, "remove event should be reported");

        handle.stop();
        drop(handle);
    }

    #[test]
    fn polling_watcher_emits_changes_for_network_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let location = LocationRef::local(dir.path().to_string_lossy());
        let (tx, rx) = mpsc::channel::<WatchEvent>();
        let handle = watch_directory_polling(location, Duration::from_millis(180), move |event| {
            let _ = tx.send(event);
        })
        .expect("polling watcher starts");
        let file = dir.path().join("remote-drop.txt");
        fs::write(&file, "hello").unwrap();
        let event = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("polling event arrives");
        assert_eq!(event.kind, WatchEventKind::Modified);
        assert!(event.paths.iter().any(|p| p.ends_with("remote-drop.txt")));
        handle.stop();
        drop(handle);

        let missing = dir.path().join("does-not-exist");
        let err = match watch_directory_polling(
            LocationRef::local(missing.to_string_lossy()),
            Duration::from_millis(150),
            |_| {},
        ) {
            Ok(_) => panic!("missing path should fail"),
            Err(error) => error,
        };
        assert_eq!(err.code, kestrel_core::ErrorCode::NotADirectory);
    }

    #[test]
    fn watching_a_missing_or_file_location_fails_with_typed_error() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("file.txt");
        fs::write(&file, "x").unwrap();
        let err = match watch_directory(
            LocationRef::local(file.to_string_lossy()),
            Duration::from_millis(50),
            |_| {},
        ) {
            Ok(_) => panic!("watching a file should fail"),
            Err(error) => error,
        };
        assert_eq!(err.code, kestrel_core::ErrorCode::NotADirectory);

        let missing = dir.path().join("missing");
        let err = match watch_directory(
            LocationRef::local(missing.to_string_lossy()),
            Duration::from_millis(50),
            |_| {},
        ) {
            Ok(_) => panic!("watching a missing folder should fail"),
            Err(error) => error,
        };
        assert_eq!(err.code, kestrel_core::ErrorCode::NotADirectory);
    }
}
