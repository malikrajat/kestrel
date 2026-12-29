//! Shared bounded worker pool for small-file copy batches.
//!
//! Previously every directory spawned up to four OS threads for its small
//! files, so wide/deep trees created many short-lived threads. The pool reuses
//! a fixed set of workers (capped at four) for the whole process and bounds
//! the pending-job queue.

use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex, OnceLock};

type Job = Box<dyn FnOnce() + Send + 'static>;

const MAX_WORKERS: usize = 4;
const QUEUE_CAPACITY: usize = 64;

struct Pool {
    sender: Option<SyncSender<Job>>,
}

fn pool() -> &'static Pool {
    static POOL: OnceLock<Pool> = OnceLock::new();
    POOL.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel::<Job>(QUEUE_CAPACITY);
        let rx = Arc::new(Mutex::new(rx));
        let mut spawned = 0usize;
        for index in 0..MAX_WORKERS {
            let rx = Arc::clone(&rx);
            let result = std::thread::Builder::new()
                .name(format!("kestrel-small-copy-{index}"))
                .spawn(move || loop {
                    let job = {
                        let Ok(guard) = rx.lock() else { break };
                        match guard.recv() {
                            Ok(job) => job,
                            Err(_) => break,
                        }
                    };
                    // Keep the worker alive if a job panics; callers wrap
                    // their job body and convert panics into typed results.
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job));
                });
            if result.is_ok() {
                spawned += 1;
            }
        }
        Pool {
            sender: (spawned > 0).then_some(tx),
        }
    })
}

/// Runs `job` on a pooled worker. If the pool could not start, the job is
/// returned so the caller can run it inline instead of losing work.
pub fn execute(job: Job) -> Result<(), Job> {
    let Some(sender) = pool().sender.as_ref() else {
        return Err(job);
    };
    sender.send(job).map_err(|error| error.0)
}
