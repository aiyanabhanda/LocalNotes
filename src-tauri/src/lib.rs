pub mod ai;
pub mod commands;
pub mod config;
pub mod sync;
pub mod updater;
pub mod vault;

use crate::config::{
    load_or_create_identity, load_paired_peers, load_settings, now_ms, DeviceIdentity,
};
use crate::sync::client::sync_with_peer;
use crate::sync::discovery::{start_discovery, DiscoveredPeer, DiscoveryHandle};
use crate::sync::pairing::{parse_host_port, PairingManager};
use crate::sync::server::{start_wss_server, ServerContext};
use crate::vault::scanner::scan_vault;
use crate::vault::watcher::{start_vault_watcher, IgnoreWatcherSet, VaultWatcher};
use crate::vault::VaultIndex;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{Emitter, Manager};
use tokio::sync::Notify;

pub struct AppState {
    pub app_data_dir: OnceLock<PathBuf>,
    pub android_document_dir: OnceLock<Option<PathBuf>>,
    pub identity: OnceLock<DeviceIdentity>,
    pub init_error: Mutex<Option<String>>,
    pub core_ready: AtomicBool,
    pub core_notify: Notify,
    pub bootstrap_done: AtomicBool,
    pub bootstrap_notify: Notify,
    pub vault_path: Arc<Mutex<Option<PathBuf>>>,
    pub vault_index: Arc<Mutex<Option<VaultIndex>>>,
    pub watcher: Mutex<Option<VaultWatcher>>,
    pub ignore_set: IgnoreWatcherSet,
    pub reading_progress_lock: Arc<Mutex<()>>,
    pub pairing: PairingManager,
    pub discovered_peers: Arc<Mutex<HashMap<String, DiscoveredPeer>>>,
    pub listen_port: Arc<Mutex<u16>>,
    pub discovery_handle: Arc<Mutex<Option<DiscoveryHandle>>>,
    pub downloaded_update: Mutex<Option<crate::updater::DownloadedUpdate>>,
    pub ai_pending_actions: crate::ai::PendingActionStore,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    /// Creates an immediately-manageable application state before any window or WebView exists.
    pub fn new() -> Self {
        Self {
            app_data_dir: OnceLock::new(),
            android_document_dir: OnceLock::new(),
            identity: OnceLock::new(),
            init_error: Mutex::new(None),
            core_ready: AtomicBool::new(false),
            core_notify: Notify::new(),
            bootstrap_done: AtomicBool::new(false),
            bootstrap_notify: Notify::new(),
            vault_path: Arc::new(Mutex::new(None)),
            vault_index: Arc::new(Mutex::new(None)),
            watcher: Mutex::new(None),
            ignore_set: IgnoreWatcherSet::default(),
            reading_progress_lock: Arc::new(Mutex::new(())),
            pairing: PairingManager::default(),
            discovered_peers: Arc::new(Mutex::new(HashMap::new())),
            listen_port: Arc::new(Mutex::new(0)),
            discovery_handle: Arc::new(Mutex::new(None)),
            downloaded_update: Mutex::new(None),
            ai_pending_actions: crate::ai::PendingActionStore::default(),
        }
    }

    pub fn mark_core_ready(&self) {
        self.core_ready.store(true, Ordering::Release);
        self.core_notify.notify_waiters();
    }

    pub fn mark_core_error(&self, err: String) {
        if let Ok(mut guard) = self.init_error.lock() {
            *guard = Some(err);
        }
        self.core_ready.store(true, Ordering::Release);
        self.core_notify.notify_waiters();
        self.bootstrap_done.store(true, Ordering::Release);
        self.bootstrap_notify.notify_waiters();
    }

    pub fn mark_bootstrap_done(&self) {
        self.bootstrap_done.store(true, Ordering::Release);
        self.bootstrap_notify.notify_waiters();
    }

    /// Waits until `app_data_dir` and `identity` have finished initializing.
    pub async fn wait_core_ready(&self) -> Result<(&PathBuf, &DeviceIdentity), String> {
        loop {
            let notified = self.core_notify.notified();
            if self.core_ready.load(Ordering::Acquire) {
                break;
            }
            notified.await;
        }
        if let Ok(guard) = self.init_error.lock() {
            if let Some(ref err) = *guard {
                return Err(err.clone());
            }
        }
        let app_data_dir = self
            .app_data_dir
            .get()
            .ok_or_else(|| "App data directory is not initialized".to_string())?;
        let identity = self
            .identity
            .get()
            .ok_or_else(|| "Device identity is not initialized".to_string())?;
        Ok((app_data_dir, identity))
    }

    /// Waits until the initial startup disk scan has finished.
    pub async fn wait_bootstrap_ready(&self) -> Result<(), String> {
        self.wait_core_ready().await?;
        loop {
            let notified = self.bootstrap_notify.notified();
            if self.bootstrap_done.load(Ordering::Acquire) {
                break;
            }
            notified.await;
        }
        Ok(())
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
        // Register AppState synchronously before any plugin, window, or WebView can run IPC.
        .manage(AppState::new())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from(".localnotes-data"));
            let android_document_dir = app.path().document_dir().ok();

            let state = app.state::<AppState>();
            let _ = state.app_data_dir.set(app_data_dir.clone());
            let _ = state.android_document_dir.set(android_document_dir);

            let pairing = state.pairing.clone();
            let vault_path_arc = state.vault_path.clone();
            let ignore_set_clone = state.ignore_set.clone();
            let listen_port_arc = state.listen_port.clone();
            let discovered_arc = state.discovered_peers.clone();
            let discovery_arc = state.discovery_handle.clone();
            let app_handle = app.handle().clone();

            // Perform identity loading, initial vault scan, WSS server, mDNS, and auto-sync
            // asynchronously after AppState is already managed.
            tauri::async_runtime::spawn(async move {
                let app_data_for_id = app_data_dir.clone();
                let id_res = tokio::task::spawn_blocking(move || {
                    std::fs::create_dir_all(&app_data_for_id)
                        .map_err(|e| format!("Failed to create app_data_dir: {e}"))?;
                    load_or_create_identity(&app_data_for_id)
                })
                .await
                .map_err(|e| format!("Identity initialization task failed: {e}"))
                .and_then(|r| r);

                let st = app_handle.state::<AppState>();
                let identity = match id_res {
                    Ok(id) => {
                        let _ = st.identity.set(id.clone());
                        st.mark_core_ready();
                        id
                    }
                    Err(err) => {
                        eprintln!("Failed to initialize device identity: {err}");
                        st.mark_core_error(err);
                        return;
                    }
                };

                // Start WSS server + mDNS discovery in background
                let server_ctx = Arc::new(ServerContext {
                    identity: identity.clone(),
                    app_data_dir: app_data_dir.clone(),
                    pairing,
                    vault_path: vault_path_arc.clone(),
                    ignore_set: ignore_set_clone.clone(),
                    app_handle: Some(app_handle.clone()),
                });
                let id_for_net = identity.clone();
                let app_for_net = app_handle.clone();
                let disc_for_net = discovered_arc.clone();
                tauri::async_runtime::spawn(async move {
                    match start_wss_server("0.0.0.0:0", server_ctx).await {
                        Ok(port) => {
                            if let Ok(mut lp) = listen_port_arc.lock() {
                                *lp = port;
                            }
                            if let Ok(handle) = start_discovery(
                                app_for_net.clone(),
                                id_for_net,
                                port,
                                disc_for_net,
                            ) {
                                if let Ok(mut dh) = discovery_arc.lock() {
                                    *dh = Some(handle);
                                }
                            }
                            let _ = app_for_net.emit("device-info-updated", port);
                        }
                        Err(e) => {
                            eprintln!("Failed to start WSS server: {e}");
                        }
                    }
                });

                // Initial disk scan for previously selected Vault (never auto-skip Onboarding on Android)
                let app_data_for_scan = app_data_dir.clone();
                let scan_res = tokio::task::spawn_blocking(move || {
                    let settings = load_settings(&app_data_for_scan);
                    if let Some(last_path) = settings.last_vault_path {
                        let pb = PathBuf::from(&last_path);
                        if pb.is_dir() {
                            match scan_vault(&pb) {
                                Ok(idx) => return Some((pb, idx)),
                                Err(err) => {
                                    eprintln!(
                                        "Warning: initial vault scan failed for {last_path}: {err}"
                                    );
                                }
                            }
                        }
                    }
                    None
                })
                .await;

                if let Ok(Some((pb, idx))) = scan_res {
                    if let Ok(mut vp) = st.vault_path.lock() {
                        *vp = Some(pb.clone());
                    }
                    if let Ok(mut vi) = st.vault_index.lock() {
                        *vi = Some(idx.clone());
                    }
                    match start_vault_watcher(app_handle.clone(), pb, st.ignore_set.clone()) {
                        Ok(w) => {
                            if let Ok(mut wg) = st.watcher.lock() {
                                *wg = Some(w);
                            }
                        }
                        Err(err) => {
                            eprintln!("Warning: file watcher failed to start on startup: {err}");
                        }
                    }
                    let _ = app_handle.emit("vault-changed", &idx);
                }
                st.mark_bootstrap_done();

                // Periodic 30-second background LAN auto-sync loop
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
            ai::get_ai_config,
            ai::save_ai_profile,
            ai::delete_ai_profile,
            ai::set_active_ai_profile,
            ai::test_ai_connection,
            ai::ai_chat_send,
            ai::ai_confirm_action,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
