use crate::config::{
    build_server_config, find_paired_peer, now_ms, upsert_paired_peer, DeviceIdentity, PairedPeer,
};
use crate::sync::client::handle_server_sync_session;
use crate::sync::pairing::PairingManager;
use crate::sync::protocol::SyncMessage;
use crate::vault::scanner::scan_vault;
use crate::vault::watcher::IgnoreWatcherSet;
use crate::AppState;
use futures_util::{SinkExt, StreamExt};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::tungstenite::Message;

pub struct ServerContext {
    pub identity: DeviceIdentity,
    pub app_data_dir: PathBuf,
    pub pairing: PairingManager,
    pub vault_path: Arc<Mutex<Option<PathBuf>>>,
    pub ignore_set: IgnoreWatcherSet,
    pub app_handle: Option<AppHandle>,
}

pub async fn start_wss_server(bind_addr: &str, ctx: Arc<ServerContext>) -> Result<u16, String> {
    let tls_cfg = build_server_config(&ctx.identity)?;
    let acceptor = TlsAcceptor::from(tls_cfg);

    let listener = TcpListener::bind(bind_addr)
        .await
        .map_err(|e| format!("Failed to bind WSS server on {bind_addr}: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read local WSS port: {e}"))?
        .port();

    tokio::spawn(async move {
        while let Ok((stream, _peer_addr)) = listener.accept().await {
            let acceptor = acceptor.clone();
            let ctx = ctx.clone();
            tokio::spawn(async move {
                let _ = handle_connection(stream, acceptor, ctx).await;
            });
        }
    });

    Ok(port)
}

async fn handle_connection(
    stream: TcpStream,
    acceptor: TlsAcceptor,
    ctx: Arc<ServerContext>,
) -> Result<(), String> {
    let tls_stream = acceptor
        .accept(stream)
        .await
        .map_err(|e| format!("TLS accept failed: {e}"))?;
    let mut ws = tokio_tungstenite::accept_async(tls_stream)
        .await
        .map_err(|e| format!("WebSocket accept failed: {e}"))?;

    let first_msg = match ws.next().await {
        Some(Ok(Message::Text(txt))) => serde_json::from_str::<SyncMessage>(&txt)
            .map_err(|e| format!("Invalid initial JSON message: {e}"))?,
        _ => return Err("Expected initial text handshake message".to_string()),
    };

    match first_msg {
        SyncMessage::PairRequest {
            device_id,
            device_name,
            pin,
            cert_fingerprint,
        } => {
            match ctx.pairing.verify_and_consume(&pin) {
                Ok(()) => {
                    let paired = PairedPeer {
                        device_id: device_id.clone(),
                        device_name: device_name.clone(),
                        cert_fingerprint: cert_fingerprint.clone(),
                        last_seen: now_ms(),
                        last_known_addr: None,
                    };
                    let _ = upsert_paired_peer(&ctx.app_data_dir, paired.clone());
                    if let Some(app) = &ctx.app_handle {
                        let _ = app.emit("pairing-completed", &paired);
                    }

                    let resp = SyncMessage::PairResponse {
                        accepted: true,
                        device_id: ctx.identity.device_id.clone(),
                        device_name: ctx.identity.device_name.clone(),
                        cert_fingerprint: ctx.identity.cert_fingerprint.clone(),
                        reason: None,
                    };
                    let json = serde_json::to_string(&resp).map_err(|e| e.to_string())?;
                    let _ = ws.send(Message::Text(json.into())).await;
                }
                Err(reason) => {
                    let resp = SyncMessage::PairResponse {
                        accepted: false,
                        device_id: ctx.identity.device_id.clone(),
                        device_name: ctx.identity.device_name.clone(),
                        cert_fingerprint: ctx.identity.cert_fingerprint.clone(),
                        reason: Some(reason),
                    };
                    let json = serde_json::to_string(&resp).map_err(|e| e.to_string())?;
                    let _ = ws.send(Message::Text(json.into())).await;
                }
            }
            let _ = ws.close(None).await;
            Ok(())
        }
        SyncMessage::Hello {
            device_id,
            device_name,
            cert_fingerprint,
        } => {
            let trusted = find_paired_peer(&ctx.app_data_dir, &device_id)
                .filter(|p| p.cert_fingerprint.eq_ignore_ascii_case(&cert_fingerprint));
            let Some(mut peer_record) = trusted else {
                let err_msg = SyncMessage::Error {
                    message: "Устройство не сопряжено или неверный отпечаток сертификата"
                        .to_string(),
                };
                let json = serde_json::to_string(&err_msg).map_err(|e| e.to_string())?;
                let _ = ws.send(Message::Text(json.into())).await;
                let _ = ws.close(None).await;
                return Err("Untrusted peer rejected".to_string());
            };

            let vault_root_opt = ctx.vault_path.lock().ok().and_then(|g| g.clone());
            let Some(vault_root) = vault_root_opt else {
                let err_msg = SyncMessage::Error {
                    message: "На удалённом устройстве не открыт Vault".to_string(),
                };
                let json = serde_json::to_string(&err_msg).map_err(|e| e.to_string())?;
                let _ = ws.send(Message::Text(json.into())).await;
                let _ = ws.close(None).await;
                return Err("No vault open on server".to_string());
            };

            let res = handle_server_sync_session(
                &mut ws,
                &ctx.identity,
                &vault_root,
                &ctx.ignore_set,
                &device_id,
                &device_name,
            )
            .await;

            match res {
                Ok(sync_res) => {
                    peer_record.device_name = sync_res.peer_name.clone();
                    peer_record.last_seen = now_ms();
                    let _ = upsert_paired_peer(&ctx.app_data_dir, peer_record);

                    if let Some(app) = &ctx.app_handle {
                        if let Ok(new_idx) = scan_vault(&vault_root) {
                            let state = app.state::<AppState>();
                            if let Ok(mut idx_guard) = state.vault_index.lock() {
                                *idx_guard = Some(new_idx.clone());
                            }
                            let _ = app.emit("vault-changed", &new_idx);
                        }
                        let _ = app.emit(
                            "sync-status",
                            serde_json::json!({
                                "state": "synced",
                                "message": format!("Синхронизировано с {}", sync_res.peer_name),
                                "last_sync_ms": now_ms(),
                                "active_peer": sync_res.peer_name
                            }),
                        );
                    }
                    Ok(())
                }
                Err(err) => {
                    if let Some(app) = &ctx.app_handle {
                        let _ = app.emit(
                            "sync-status",
                            serde_json::json!({
                                "state": "error",
                                "message": err
                            }),
                        );
                    }
                    Err(err)
                }
            }
        }
        _ => {
            let err_msg = SyncMessage::Error {
                message: "Unexpected handshake message".to_string(),
            };
            let json = serde_json::to_string(&err_msg).map_err(|e| e.to_string())?;
            let _ = ws.send(Message::Text(json.into())).await;
            let _ = ws.close(None).await;
            Err("Unexpected handshake message".to_string())
        }
    }
}
