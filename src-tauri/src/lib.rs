pub mod commands;
pub mod config;
pub mod sync;
pub mod updater;
pub mod vault;

use crate::config::{
    load_or_create_identity, load_paired_peers, load_settings, now_ms, DeviceIdentity,
};
#[cfg(target_os = "android")]
use crate::config::save_settings;
use crate::sync::client::sync_with_peer;
use crate::sync::discovery::{start_discovery, DiscoveredPeer, DiscoveryHandle};
use crate::sync::pairing::{parse_host_port, PairingManager};
use crate::sync::server::{start_wss_server, ServerContext};
use crate::vault::scanner::scan_vault;
use crate::vault::watcher::{start_vault_watcher, IgnoreWatcherSet, VaultWatcher};
use crate::vault::VaultIndex;
#[cfg(target_os = "android")]
use crate::vault::{
    ensure_vault_structure, generate_welcome_notes, save_sync_state, state_file_path,
    VaultSyncState,
};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager};

pub struct AppState {
    pub app_data_dir: PathBuf,
    pub android_document_dir: Option<PathBuf>,
    pub identity: DeviceIdentity,
    pub vault_path: Arc<Mutex<Option<PathBuf>>>,
    pub vault_index: Mutex<Option<VaultIndex>>,
    pub watcher: Mutex<Option<VaultWatcher>>,
    pub ignore_set: IgnoreWatcherSet,
    pub reading_progress_lock: Arc<Mutex<()>>,
    pub pairing: PairingManager,
    pub discovered_peers: Arc<Mutex<HashMap<String, DiscoveredPeer>>>,
    pub listen_port: Arc<Mutex<u16>>,
    pub discovery_handle: Arc<Mutex<Option<DiscoveryHandle>>>,
    pub downloaded_update: Mutex<Option<crate::updater::DownloadedUpdate>>,
}

impl AppState {
    pub fn new(
        app_data_dir: PathBuf,
        android_document_dir: Option<PathBuf>,
        identity: DeviceIdentity,
    ) -> Self {
        Self {
            app_data_dir,
            android_document_dir,
            identity,
            vault_path: Arc::new(Mutex::new(None)),
            vault_index: Mutex::new(None),
            watcher: Mutex::new(None),
            ignore_set: IgnoreWatcherSet::default(),
            reading_progress_lock: Arc::new(Mutex::new(())),
            pairing: PairingManager::default(),
            discovered_peers: Arc::new(Mutex::new(HashMap::new())),
            listen_port: Arc::new(Mutex::new(0)),
            discovery_handle: Arc::new(Mutex::new(None)),
            downloaded_update: Mutex::new(None),
        }
    }
}

pub fn resolve_android_default_vault(app_data_dir: &Path, doc_dir: Option<&Path>) -> PathBuf {
    let base_dir = doc_dir
        .filter(|dir| {
            let candidate = dir.join("LocalNotesVault");
            candidate.is_dir() || std::fs::create_dir_all(&candidate).is_ok()
        })
        .unwrap_or(app_data_dir);
    base_dir.join("LocalNotesVault")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();

    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from(".localnotes-data"));
            let _ = std::fs::create_dir_all(&app_data_dir);
            let android_document_dir = app.path().document_dir().ok();

            let identity = load_or_create_identity(&app_data_dir)
                .map_err(std::io::Error::other)?;

            let state = AppState::new(
                app_data_dir.clone(),
                android_document_dir.clone(),
                identity.clone(),
            );
            let settings = load_settings(&app_data_dir);

            if let Some(last_path) = settings.last_vault_path {
                let pb = PathBuf::from(&last_path);
                if pb.is_dir() {
                    if let Ok(idx) = scan_vault(&pb) {
                        if let Ok(mut vp) = state.vault_path.lock() {
                            *vp = Some(pb.clone());
                        }
                        if let Ok(mut vi) = state.vault_index.lock() {
                            *vi = Some(idx);
                        }
                        match start_vault_watcher(
                            app.handle().clone(),
                            pb,
                            state.ignore_set.clone(),
                        ) {
                            Ok(w) => {
                                if let Ok(mut wg) = state.watcher.lock() {
                                    *wg = Some(w);
                                }
                            }
                            Err(err) => {
                                eprintln!("Warning: file watcher failed to start on startup: {err}");
                            }
                        }
                    }
                }
            }

            // On Android, system folder pickers return content:// URIs incompatible with std::fs.
            // Automatically initialize a native filesystem Vault inside app-accessible storage on first launch.
            #[cfg(target_os = "android")]
            {
                let has_vault = state
                    .vault_path
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
                    .is_some();
                if !has_vault {
                    let android_vault = resolve_android_default_vault(
                        &app_data_dir,
                        android_document_dir.as_deref(),
                    );
                    if ensure_vault_structure(&android_vault).is_ok() {
                        let _ = generate_welcome_notes(&android_vault);
                        if !state_file_path(&android_vault).exists() {
                            let _ = save_sync_state(&android_vault, &VaultSyncState::default());
                        }
                        if let Ok(idx) = scan_vault(&android_vault) {
                            if let Ok(mut vp) = state.vault_path.lock() {
                                *vp = Some(android_vault.clone());
                            }
                            if let Ok(mut vi) = state.vault_index.lock() {
                                *vi = Some(idx);
                            }
                            match start_vault_watcher(
                                app.handle().clone(),
                                android_vault.clone(),
                                state.ignore_set.clone(),
                            ) {
                                Ok(w) => {
                                    if let Ok(mut wg) = state.watcher.lock() {
                                        *wg = Some(w);
                                    }
                                }
                                Err(err) => {
                                    eprintln!("Warning: Android file watcher failed to start: {err}");
                                }
                            }
                            let mut next_settings = load_settings(&app_data_dir);
                            next_settings.last_vault_path =
                                Some(android_vault.to_string_lossy().into_owned());
                            let _ = save_settings(&app_data_dir, &next_settings);
                        }
                    }
                }
            }

            let server_ctx = Arc::new(ServerContext {
                identity: identity.clone(),
                app_data_dir: app_data_dir.clone(),
                pairing: state.pairing.clone(),
                vault_path: state.vault_path.clone(),
                ignore_set: state.ignore_set.clone(),
                app_handle: Some(app.handle().clone()),
            });
            let listen_port_arc = state.listen_port.clone();
            let discovered_arc = state.discovered_peers.clone();
            let discovery_arc = state.discovery_handle.clone();
            let vault_path_arc = state.vault_path.clone();
            let ignore_set_clone = state.ignore_set.clone();
            let app_handle = app.handle().clone();

            app.manage(state);

            // Start WSS server + mDNS discovery
            let id_for_net = identity.clone();
            let app_for_net = app_handle.clone();
            let disc_for_net = discovered_arc.clone();
            tauri::async_runtime::spawn(async move {
                match start_wss_server("0.0.0.0:0", server_ctx).await {
                    Ok(port) => {
                        if let Ok(mut lp) = listen_port_arc.lock() {
                            *lp = port;
                        }
                        if let Ok(handle) =
                            start_discovery(app_for_net, id_for_net, port, disc_for_net)
                        {
                            if let Ok(mut dh) = discovery_arc.lock() {
                                *dh = Some(handle);
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!("Failed to start WSS server: {e}");
                    }
                }
            });

            // Periodic 30-second background LAN auto-sync loop
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_secs(30));
                interval.tick().await; // skip immediate first tick
                loop {
                    interval.tick().await;
                    let vault_root_opt = vault_path_arc.lock().ok().and_then(|g| g.clone());
                    let Some(vault_root) = vault_root_opt else {
                        continue;
                    };

                    let paired_peers = load_paired_peers(&app_data_dir);
                    if paired_peers.is_empty() {
                        continue;
                    }
                    let discovered_map = discovered_arc
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_default();

                    let mut synced_any = false;
                    for peer in paired_peers {
                        let target_addr: Option<(String, u16)> =
                            if let Some(disc) = discovered_map.get(&peer.device_id) {
                                Some((disc.host.clone(), disc.port))
                            } else if let Some(ref addr_str) = peer.last_known_addr {
                                parse_host_port(addr_str).ok()
                            } else {
                                None
                            };
                        let Some((host, port)) = target_addr else {
                            continue;
                        };
                        if let Ok(res) = sync_with_peer(
                            &identity,
                            &app_data_dir,
                            &vault_root,
                            &ignore_set_clone,
                            &peer,
                            &host,
                            port,
                        )
                        .await
                        {
                            if res.downloaded > 0
                                || res.uploaded > 0
                                || res.trashed > 0
                                || !res.conflicts.is_empty()
                            {
                                synced_any = true;
                            }
                        }
                    }

                    if synced_any {
                        if let Ok(new_idx) = scan_vault(&vault_root) {
                            let st = app_handle.state::<AppState>();
                            if let Ok(mut idx_guard) = st.vault_index.lock() {
                                *idx_guard = Some(new_idx.clone());
                            }
                            let _ = app_handle.emit("vault-changed", &new_idx);
                        }
                        let _ = app_handle.emit(
                            "sync-status",
                            serde_json::json!({
                                "state": "synced",
                                "message": "Автосинхронизация завершена",
                                "last_sync_ms": now_ms()
                            }),
                        );
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_vault_bootstrap,
            commands::select_vault,
            commands::get_file_tree,
            commands::read_note,
            commands::write_note,
            commands::create_item,
            commands::rename_item,
            commands::delete_item,
            commands::search_notes,
            commands::save_attachment,
            commands::read_vault_binary,
            commands::save_binary_file,
            commands::save_exported_pdf,
            commands::get_reading_progress,
            commands::save_reading_progress,
            commands::open_with_system_app,
            commands::get_device_info,
            commands::get_sync_info,
            commands::get_discovered_peers,
            commands::get_paired_peers,
            commands::remove_paired_peer,
            commands::generate_pairing_pin,
            commands::cancel_pairing_pin,
            commands::pair_with_peer,
            commands::pair_manual_peer,
            commands::sync_now,
            commands::get_app_version,
            commands::check_for_app_update,
            commands::parse_github_release_json,
            commands::download_app_update,
            commands::install_downloaded_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
