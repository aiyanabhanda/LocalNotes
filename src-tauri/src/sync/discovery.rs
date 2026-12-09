use crate::config::{now_ms, short_fingerprint, DeviceIdentity};
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

pub const SERVICE_TYPE: &str = "_localnotes._tcp.local.";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredPeer {
    pub device_id: String,
    pub device_name: String,
    pub host: String,
    pub port: u16,
    pub cert_fp_short: String,
    pub last_seen_ms: u64,
}

pub struct DiscoveryHandle {
    _daemon: ServiceDaemon,
}

fn sanitize_host_label(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        "localnotes-node".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn start_discovery(
    app_handle: AppHandle,
    identity: DeviceIdentity,
    listen_port: u16,
    peers_store: Arc<Mutex<HashMap<String, DiscoveredPeer>>>,
) -> Result<DiscoveryHandle, String> {
    let daemon = ServiceDaemon::new().map_err(|e| format!("Failed to start mDNS daemon: {e}"))?;

    let instance_name = format!("localnotes-{}", &identity.device_id[..8]);
    let host_label = sanitize_host_label(&identity.device_name);
    let host_name = format!("{host_label}.local.");
    let fp_short = short_fingerprint(&identity.cert_fingerprint);

    let props = [
        ("id", identity.device_id.as_str()),
        ("name", identity.device_name.as_str()),
        ("fp", fp_short.as_str()),
    ];

    let service_info = ServiceInfo::new(
        SERVICE_TYPE,
        &instance_name,
        &host_name,
        "",
        listen_port,
        &props[..],
    )
    .map_err(|e| format!("Failed to construct mDNS ServiceInfo: {e}"))?
    .enable_addr_auto();

    daemon
        .register(service_info)
        .map_err(|e| format!("Failed to register mDNS service: {e}"))?;

    let receiver = daemon
        .browse(SERVICE_TYPE)
        .map_err(|e| format!("Failed to browse mDNS service: {e}"))?;

    let self_id = identity.device_id.clone();

    tauri::async_runtime::spawn(async move {
        let mut fullname_to_id: HashMap<String, String> = HashMap::new();

        while let Ok(event) = receiver.recv_async().await {
            match event {
                ServiceEvent::ServiceResolved(info) => {
                    let Some(peer_id) = info.get_property_val_str("id").map(|s| s.to_string())
                    else {
                        continue;
                    };
                    if peer_id == self_id {
                        continue;
                    }

                    let peer_name = info
                        .get_property_val_str("name")
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| "Unknown Device".to_string());
                    let cert_fp_short = info
                        .get_property_val_str("fp")
                        .map(|s| s.to_string())
                        .unwrap_or_default();

                    let host = pick_best_ip(info.get_addresses());
                    let Some(host_str) = host else {
                        continue;
                    };

                    let peer = DiscoveredPeer {
                        device_id: peer_id.clone(),
                        device_name: peer_name,
                        host: host_str,
                        port: info.get_port(),
                        cert_fp_short,
                        last_seen_ms: now_ms(),
                    };

                    fullname_to_id.insert(info.get_fullname().to_string(), peer_id.clone());
                    if let Ok(mut map) = peers_store.lock() {
                        map.insert(peer_id, peer.clone());
                    }
                    let _ = app_handle.emit("peer-discovered", &peer);
                }
                ServiceEvent::ServiceRemoved(_ty, fullname) => {
                    if let Some(peer_id) = fullname_to_id.remove(&fullname) {
                        if let Ok(mut map) = peers_store.lock() {
                            map.remove(&peer_id);
                        }
                        let _ = app_handle.emit("peer-removed", &peer_id);
                    }
                }
                _ => {}
            }
        }
    });

    Ok(DiscoveryHandle { _daemon: daemon })
}

fn pick_best_ip(addrs: &std::collections::HashSet<IpAddr>) -> Option<String> {
    let mut fallback_v4: Option<String> = None;
    let mut fallback_v6: Option<String> = None;

    for addr in addrs {
        match addr {
            IpAddr::V4(v4) => {
                if !v4.is_loopback() && !v4.is_link_local() {
                    return Some(v4.to_string());
                }
                if fallback_v4.is_none() {
                    fallback_v4 = Some(v4.to_string());
                }
            }
            IpAddr::V6(v6) => {
                if !v6.is_loopback() && fallback_v6.is_none() {
                    fallback_v6 = Some(format!("[{v6}]"));
                }
            }
        }
    }
    fallback_v4.or(fallback_v6)
}
