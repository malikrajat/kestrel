//! Two-machine LAN smoke helper for Nearby Transfer (Phase 13.05 matrix).
//!
//! Usage:
//!   lan_smoke receiver <dest_dir> <discovery_port> [device_id] [device_name] [platform]
//!   lan_smoke sender <receiver_ip> <discovery_port> <pairing_code> <path> [device_id] [device_name] [platform]
//!
//! The receiver prints `PAIRING_CODE=<6 digits>` once listening, auto-accepts
//! the first incoming offer into `<dest_dir>`, and waits for completion. The
//! sender discovers the receiver by unicast (real UDP/TCP over LAN), confirms
//! the receiver's pairing code, sends the file/folder, and waits for completion.

use kestrel_transfer::{DeviceIdentity, IncomingDecision, NearbyConfig, NearbyEvent, NearbyNode};
use parking_lot::Mutex;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let result = match args.get(1).map(String::as_str) {
        Some("receiver") => receiver(&args).await,
        Some("sender") => sender(&args).await,
        _ => Err("usage: lan_smoke <receiver|sender> ...".to_string()),
    };
    if let Err(error) = result {
        eprintln!("LAN_SMOKE_ERROR {error}");
        std::process::exit(1);
    }
}

async fn receiver(args: &[String]) -> Result<(), String> {
    let dest = PathBuf::from(args.get(2).ok_or("receiver: missing dest dir")?);
    let discovery_port: u16 = args
        .get(3)
        .ok_or("receiver: missing discovery port")?
        .parse()
        .map_err(|_| "receiver: invalid discovery port")?;
    let device_id = args
        .get(4)
        .cloned()
        .unwrap_or_else(|| "lan-receiver".to_string());
    let device_name = args
        .get(5)
        .cloned()
        .unwrap_or_else(|| "LAN Receiver".to_string());
    let platform = args
        .get(6)
        .cloned()
        .unwrap_or_else(|| std::env::consts::OS.to_string());
    std::fs::create_dir_all(&dest).map_err(|error| error.to_string())?;
    let identity = DeviceIdentity {
        device_id,
        name: device_name,
        platform,
    };
    let events: Arc<Mutex<Vec<NearbyEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let sink_events = Arc::clone(&events);
    let sink: kestrel_transfer::EventSink = Arc::new(move |event| {
        sink_events.lock().push(event);
    });
    let node = NearbyNode::new(identity.clone(), sink).map_err(|error| error.to_string())?;
    node.configure(NearbyConfig {
        device: identity,
        discoverable: true,
        discovery_port,
        transfer_port: 0,
        bind_host: "0.0.0.0".to_string(),
        discovery_target: None,
        default_destination: dest.clone(),
        allowed_device_ids: Vec::new(),
    })
    .await
    .map_err(|error| error.to_string())?;
    let status = node.status();
    println!("PAIRING_CODE={}", status.pairing_code);
    println!(
        "LISTENING discovery={} transfer={}",
        status.discovery_port, status.transfer_port
    );

    let deadline = Instant::now() + Duration::from_secs(90);
    let offer = loop {
        let found = events.lock().iter().find_map(|event| match event {
            NearbyEvent::IncomingOffer { offer } => Some(offer.clone()),
            _ => None,
        });
        if let Some(offer) = found {
            break offer;
        }
        if Instant::now() >= deadline {
            return Err("receiver: timed out waiting for incoming offer".to_string());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    println!(
        "OFFER sender_id={} sender_name={} sender_code={} items={} bytes={}",
        offer.sender_device_id,
        offer.sender_name,
        offer.sender_code,
        offer.item_count,
        offer.total_bytes
    );
    node.respond_incoming(
        &offer.pairing_id,
        IncomingDecision {
            accept: true,
            destination: Some(dest.to_string_lossy().to_string()),
        },
    )
    .map_err(|error| error.to_string())?;
    loop {
        if let Some(job) = node
            .list_jobs()
            .into_iter()
            .find(|job| job.id == offer.pairing_id)
        {
            if matches!(
                job.status.as_str(),
                "completed" | "failed" | "cancelled" | "declined"
            ) {
                println!(
                    "RECEIVER_JOB status={} bytes={} items={}/{}",
                    job.status, job.transferred_bytes, job.completed_items, job.total_items
                );
                return if job.status == "completed" {
                    Ok(())
                } else {
                    Err(format!("receiver: job finished with {}", job.status))
                };
            }
        }
        if Instant::now() >= deadline {
            return Err("receiver: timed out waiting for transfer completion".to_string());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn sender(args: &[String]) -> Result<(), String> {
    let ip = args.get(2).ok_or("sender: missing receiver ip")?;
    let discovery_port: u16 = args
        .get(3)
        .ok_or("sender: missing discovery port")?
        .parse()
        .map_err(|_| "sender: invalid discovery port")?;
    let pairing_code = args.get(4).ok_or("sender: missing pairing code")?;
    let source = args.get(5).ok_or("sender: missing source path")?;
    let device_id = args
        .get(6)
        .cloned()
        .unwrap_or_else(|| "lan-sender".to_string());
    let device_name = args
        .get(7)
        .cloned()
        .unwrap_or_else(|| "LAN Sender".to_string());
    let platform = args
        .get(8)
        .cloned()
        .unwrap_or_else(|| std::env::consts::OS.to_string());
    let identity = DeviceIdentity {
        device_id,
        name: device_name,
        platform,
    };
    let events: Arc<Mutex<Vec<NearbyEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let sink_events = Arc::clone(&events);
    let sink: kestrel_transfer::EventSink = Arc::new(move |event| {
        sink_events.lock().push(event);
    });
    let node = NearbyNode::new(identity.clone(), sink).map_err(|error| error.to_string())?;
    node.configure(NearbyConfig {
        device: identity,
        discoverable: false,
        discovery_port,
        transfer_port: 0,
        bind_host: "0.0.0.0".to_string(),
        discovery_target: Some(format!("{ip}:{discovery_port}")),
        default_destination: std::env::current_dir().map_err(|error| error.to_string())?,
        allowed_device_ids: Vec::new(),
    })
    .await
    .map_err(|error| error.to_string())?;
    let devices = node
        .discover(2000)
        .await
        .map_err(|error| error.to_string())?;
    let device = devices
        .into_iter()
        .next()
        .ok_or("sender: no receiver discovered")?;
    println!(
        "DISCOVERED id={} name={} platform={} address={} port={}",
        device.device_id, device.name, device.platform, device.address, device.port
    );
    let session = node
        .begin_send(device, vec![source.clone()])
        .await
        .map_err(|error| error.to_string())?;
    println!(
        "SESSION id={} receiver={} items={} bytes={}",
        session.id, session.receiver_name, session.item_count, session.total_bytes
    );
    node.confirm_sender_code(&session.id, pairing_code)
        .map_err(|error| error.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(90);
    loop {
        if let Some(job) = node
            .list_jobs()
            .into_iter()
            .find(|job| job.id == session.id)
        {
            if matches!(
                job.status.as_str(),
                "completed" | "failed" | "cancelled" | "declined"
            ) {
                println!(
                    "SENDER_JOB status={} bytes={} items={}/{}",
                    job.status, job.transferred_bytes, job.completed_items, job.total_items
                );
                return if job.status == "completed" {
                    Ok(())
                } else {
                    Err(format!("sender: job finished with {}", job.status))
                };
            }
        }
        if Instant::now() >= deadline {
            return Err("sender: timed out waiting for transfer completion".to_string());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}
