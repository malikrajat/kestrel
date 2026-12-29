// Simple copy-throughput benchmark for Phase 5 evidence (item 5.15).
// Run: cargo run --release --example bench_copy -p kestrel-ops --offline
use kestrel_ops::engine::{EngineConfig, OperationEngine};
use kestrel_ops::{OperationKind, OperationRequest};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::time::Instant;

fn main() {
    let temp = tempfile::tempdir().expect("tempdir");
    let source = temp.path().join("bench-source.bin");
    let size_mib: u64 = std::env::var("BENCH_SIZE_MB")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(256);
    let size = size_mib * 1024 * 1024;
    {
        let mut file = File::create(&source).expect("create source");
        let chunk = vec![0x5au8; 1024 * 1024];
        let mut written = 0u64;
        while written < size {
            file.write_all(&chunk).expect("write source");
            written += chunk.len() as u64;
        }
        file.sync_all().ok();
    }

    let skip_native = std::env::var_os("BENCH_SKIP_NATIVE").is_some();
    let native_elapsed = if skip_native {
        None
    } else {
        // Native baseline (std::fs::copy).
        let native_dest = temp.path().join("native.bin");
        let start = Instant::now();
        fs::copy(&source, &native_dest).expect("native copy");
        let elapsed = start.elapsed();
        drop(fs::remove_file(&native_dest));
        Some(elapsed)
    };

    // Native sequential read/write baseline (buffered 1 MiB loop).
    let seq_elapsed = if skip_native {
        None
    } else {
        let seq_dest = temp.path().join("seq.bin");
        let start = Instant::now();
        {
            let mut input = File::open(&source).expect("open source");
            let mut output = File::create(&seq_dest).expect("create seq");
            let mut buffer = vec![0u8; 1024 * 1024];
            loop {
                let read = input.read(&mut buffer).expect("read");
                if read == 0 {
                    break;
                }
                output.write_all(&buffer[..read]).expect("write");
            }
            output.flush().ok();
        }
        let elapsed = start.elapsed();
        drop(fs::remove_file(&seq_dest));
        Some(elapsed)
    };

    // Kestrel engine copy (in-process verification + temp + rename).
    let dest_dir = temp.path().join("engine-dest");
    fs::create_dir_all(&dest_dir).expect("dest dir");
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Copy,
            sources: vec![source.to_string_lossy().to_string()],
            destination: Some(dest_dir.to_string_lossy().to_string()),
            preserve_timestamps: Some(true),
            verify_copy: None,
            name: None,
            template: None,
            ..OperationRequest::default()
        })
        .expect("start copy");
    let start = Instant::now();
    loop {
        let snapshot = engine.get_job(&job.id).expect("job");
        if snapshot.status.is_terminal() {
            assert_eq!(snapshot.status, kestrel_ops::JobStatus::Completed);
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let engine_elapsed = start.elapsed();
    let copied_size = fs::metadata(dest_dir.join("bench-source.bin"))
        .expect("copied metadata")
        .len();
    assert_eq!(copied_size, size);

    let mib = size as f64 / (1024.0 * 1024.0);
    let native_text = native_elapsed
        .map(|elapsed| format!("{:.1} MiB/s ({elapsed:?})", mib / elapsed.as_secs_f64()))
        .unwrap_or_else(|| "skipped".to_string());
    let seq_text = seq_elapsed
        .map(|elapsed| format!("{:.1} MiB/s ({elapsed:?})", mib / elapsed.as_secs_f64()))
        .unwrap_or_else(|| "skipped".to_string());
    println!(
        "copy throughput ({size_mib} MiB): std::fs::copy {native_text}; buffered 1 MiB {seq_text}; kestrel-ops engine {:.1} MiB/s ({engine_elapsed:?})",
        mib / engine_elapsed.as_secs_f64(),
    );
}
