//! Phase 1 spike S6 benchmark: stream a real 50k-file folder in batches and
//! verify cooperative cancellation. Run with:
//!   cargo run --release -p kestrel-fs-local --example bench_stream -- 50000

use kestrel_fs_local::{stream_directory, StreamOptions};
use std::fs::File;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

fn main() {
    let count: usize = std::env::args()
        .nth(1)
        .and_then(|value| value.parse().ok())
        .unwrap_or(50_000);
    let dir = tempfile::tempdir().expect("create temp dir");

    let create_started = Instant::now();
    for i in 0..count {
        File::create(dir.path().join(format!("item-{i:06}.txt"))).expect("create empty file");
    }
    let create_ms = create_started.elapsed().as_millis();
    println!("fixture: {count} empty files created in {create_ms} ms");

    let options = StreamOptions {
        batch_size: 500,
        max_items: None,
    };
    let mut batches_seen = 0usize;
    let summary = stream_directory(dir.path(), &options, &|| false, |_batch, _is_final| {
        batches_seen += 1;
        true
    })
    .expect("stream directory");
    println!(
        "full stream: items={} batches={} (callbacks={}) first_batch_ms={:.2} elapsed_ms={:.2} skipped_errors={}",
        summary.items,
        summary.batches,
        batches_seen,
        summary.first_batch_ms.unwrap_or(-1.0),
        summary.elapsed_ms,
        summary.skipped_errors
    );

    // Cancellation check: stop after the first batch of 500 items.
    let cancel = AtomicBool::new(false);
    let mut cancel_batches = 0usize;
    let cancel_summary = stream_directory(
        dir.path(),
        &options,
        &|| cancel.load(Ordering::SeqCst),
        |_batch, _is_final| {
            cancel_batches += 1;
            cancel.store(true, Ordering::SeqCst);
            true
        },
    )
    .expect("cancellable stream");
    println!(
        "cancelled stream: cancelled={} items={} batches={} (callbacks={}) elapsed_ms={:.2}",
        cancel_summary.cancelled,
        cancel_summary.items,
        cancel_summary.batches,
        cancel_batches,
        cancel_summary.elapsed_ms
    );
    assert_eq!(summary.items as usize, count);
    assert!(summary.first_batch_ms.unwrap_or(f64::MAX) < 200.0);
    assert!(cancel_summary.cancelled);
    assert_eq!(cancel_summary.items, 500);
    println!("S6 PASS");
}
