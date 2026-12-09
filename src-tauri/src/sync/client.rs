use crate::commands::ReadingProgress;
use crate::config::{
    build_client_config, now_ms, upsert_paired_peer, CertVerifyMode, DeviceIdentity, PairedPeer,
};
use crate::sync::protocol::{
    decode_binary_chunk, encode_binary_chunk, FileChunkMeta, ManifestEntry, SyncMessage,
};
use crate::vault::scanner::{file_modified_ms, scan_vault, sha256_bytes, sha256_file};
use crate::vault::watcher::IgnoreWatcherSet;
use crate::vault::{
    ensure_vault_structure, is_ignored_system_rel, is_syncable_reading_progress, load_sync_state,
    move_to_trash, normalize_rel_path, resolve_vault_path, save_sync_state, StateEntry,
    VaultSyncState,
};
use chrono::{DateTime, Utc};
use futures_util::{SinkExt, StreamExt};
use rustls::pki_types::ServerName;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::Path;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;
use walkdir::WalkDir;

pub const CHUNK_SIZE: usize = 256 * 1024;
pub const LOOP_IGNORE_DURATION: Duration = Duration::from_millis(1000);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncResult {
    pub peer_id: String,
    pub peer_name: String,
    pub downloaded: usize,
    pub uploaded: usize,
    pub trashed: usize,
    pub conflicts: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncAction {
    NoOp { rel_path: String },
    RequestDownload { rel_path: String, remote: ManifestEntry },
    MoveLocalToTrash { rel_path: String },
    KeepLocal { rel_path: String },
    ResolveConflictRemoteNewer { rel_path: String, remote: ManifestEntry },
    ResolveConflictLocalNewer { rel_path: String, remote: ManifestEntry },
}

pub fn format_conflict_path(rel_path: &str, device_name: &str, timestamp_ms: u64) -> String {
    let clean_device: String = device_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let clean_device = clean_device.trim_matches('-');
    let dev = if clean_device.is_empty() {
        "peer"
    } else {
        clean_device
    };

    let dt = DateTime::<Utc>::from_timestamp_millis(timestamp_ms as i64).unwrap_or_else(Utc::now);
    let ts_str = dt.format("%Y%m%d-%H%M%S").to_string();

    let (dir_prefix, file_name) = match rel_path.rfind('/') {
        Some(idx) => (&rel_path[..=idx], &rel_path[idx + 1..]),
        None => ("", rel_path),
    };

    let (stem, ext) = if file_name.to_ascii_lowercase().ends_with(".fb2.zip") && file_name.len() > 8 {
        (&file_name[..file_name.len() - 8], &file_name[file_name.len() - 8..])
    } else {
        match file_name.rfind('.') {
            Some(dot) if dot > 0 => (&file_name[..dot], &file_name[dot..]),
            _ => (file_name, ""),
        }
    };

    format!("{dir_prefix}{stem}.conflict-{dev}-{ts_str}{ext}")
}

/// Умное по-ключевое слияние JSON-прогресса чтения (без создания `.conflict-*` в `.localnotes/`).
pub fn merge_reading_progress_json(local_bytes: &[u8], remote_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut merged: BTreeMap<String, ReadingProgress> =
        serde_json::from_slice::<BTreeMap<String, ReadingProgress>>(local_bytes).unwrap_or_default();
    let remote_map: BTreeMap<String, ReadingProgress> =
        serde_json::from_slice::<BTreeMap<String, ReadingProgress>>(remote_bytes).unwrap_or_default();

    for (key, r_prog) in remote_map {
        match merged.get(&key) {
            Some(l_prog) if l_prog.updated_at_ms > r_prog.updated_at_ms => {}
            _ => {
                merged.insert(key, r_prog);
            }
        }
    }

    serde_json::to_vec_pretty(&merged)
        .map_err(|e| format!("Failed to serialize merged reading_progress.json: {e}"))
}

pub fn compute_sync_plan(
    local_manifest: &[ManifestEntry],
    remote_manifest: &[ManifestEntry],
    sync_state: &VaultSyncState,
    local_device_id: &str,
    remote_device_id: &str,
) -> Vec<SyncAction> {
    let mut local_map: HashMap<&str, &ManifestEntry> = HashMap::new();
    for entry in local_manifest {
        local_map.insert(entry.rel_path.as_str(), entry);
    }

    let mut remote_map: HashMap<&str, &ManifestEntry> = HashMap::new();
    for entry in remote_manifest {
        remote_map.insert(entry.rel_path.as_str(), entry);
    }

    let mut all_paths = BTreeSet::new();
    for entry in local_manifest {
        if !is_ignored_system_rel(&entry.rel_path) || is_syncable_reading_progress(&entry.rel_path) {
            all_paths.insert(entry.rel_path.clone());
        }
    }
    for entry in remote_manifest {
        if !is_ignored_system_rel(&entry.rel_path) || is_syncable_reading_progress(&entry.rel_path) {
            all_paths.insert(entry.rel_path.clone());
        }
    }

    let mut actions = Vec::with_capacity(all_paths.len());
    for rel_path in all_paths {
        let local_opt = local_map.get(rel_path.as_str()).copied();
        let remote_opt = remote_map.get(rel_path.as_str()).copied();
        let state_entry = sync_state.entries.get(rel_path.as_str());
        let base_sha = state_entry.and_then(|s| s.last_synced_sha256.as_deref());

        let local_alive = local_opt.filter(|l| !l.deleted);
        let remote_alive = remote_opt.filter(|r| !r.deleted);

        let action = match (local_alive, remote_alive) {
            (None, None) => SyncAction::NoOp { rel_path },
            (None, Some(remote)) => {
                // Local does not exist (never existed or locally deleted).
                let locally_deleted_since_sync = local_opt
                    .map(|l| l.deleted)
                    .unwrap_or_else(|| state_entry.map(|s| s.deleted).unwrap_or(false));

                if locally_deleted_since_sync && base_sha == Some(remote.sha256.as_str()) {
                    // Local deleted an unchanged file; preserve deletion so remote moves to trash on its pull turn.
                    SyncAction::KeepLocal { rel_path }
                } else {
                    SyncAction::RequestDownload {
                        rel_path,
                        remote: remote.clone(),
                    }
                }
            }
            (Some(local), None) => {
                let remote_deleted = remote_opt.map(|r| r.deleted).unwrap_or(false);
                if remote_deleted {
                    if base_sha == Some(local.sha256.as_str()) {
                        SyncAction::MoveLocalToTrash { rel_path }
                    } else {
                        // Local modified since last sync (or never synced) while remote deleted -> keep local!
                        SyncAction::KeepLocal { rel_path }
                    }
                } else {
                    SyncAction::KeepLocal { rel_path }
                }
            }
            (Some(local), Some(remote)) => {
                if local.sha256 == remote.sha256 {
                    SyncAction::NoOp { rel_path }
                } else if base_sha == Some(local.sha256.as_str()) {
                    // Only remote changed since last sync -> fast-forward download
                    SyncAction::RequestDownload {
                        rel_path,
                        remote: remote.clone(),
                    }
                } else if base_sha == Some(remote.sha256.as_str()) {
                    // Only local changed since last sync -> keep local
                    SyncAction::KeepLocal { rel_path }
                } else {
                    // Both modified independently (or created independently with same path) -> Conflict!
                    let remote_newer = if remote.modified_ms != local.modified_ms {
                        remote.modified_ms > local.modified_ms
                    } else {
                        remote_device_id > local_device_id
                    };

                    if remote_newer {
                        SyncAction::ResolveConflictRemoteNewer {
                            rel_path,
                            remote: remote.clone(),
                        }
                    } else {
                        SyncAction::ResolveConflictLocalNewer {
                            rel_path,
                            remote: remote.clone(),
                        }
                    }
                }
            }
        };

        actions.push(action);
    }

    actions
}

pub fn build_local_manifest(vault_root: &Path) -> Result<(Vec<ManifestEntry>, VaultSyncState), String> {
    ensure_vault_structure(vault_root)?;
    let _ = scan_vault(vault_root)?;
    let mut state = load_sync_state(vault_root);

    let mut present_entries: HashMap<String, ManifestEntry> = HashMap::new();
    for entry in WalkDir::new(vault_root)
        .into_iter()
        .filter_entry(|e| {
            e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.')
        })
    {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let rel = match path.strip_prefix(vault_root) {
            Ok(r) => normalize_rel_path(r),
            Err(_) => continue,
        };
        if rel.is_empty() || is_ignored_system_rel(&rel) {
            continue;
        }
        let sha256 = sha256_file(path)?;
        let meta = entry
            .metadata()
            .map_err(|e| format!("Metadata error for {rel}: {e}"))?;
        let modified_ms = file_modified_ms(&meta);
        let size = meta.len();

        let state_row = state.entries.entry(rel.clone()).or_insert_with(|| StateEntry {
            rel_path: rel.clone(),
            sha256: sha256.clone(),
            last_synced_sha256: None,
            updated_at_ms: modified_ms,
            deleted: false,
        });
        state_row.sha256 = sha256.clone();
        state_row.updated_at_ms = modified_ms;
        state_row.deleted = false;

        present_entries.insert(
            rel.clone(),
            ManifestEntry {
                rel_path: rel,
                sha256,
                modified_ms,
                size,
                deleted: false,
            },
        );
    }

    // Also include .localnotes/reading_progress.json so reading positions sync across PC/Tablet/Phone
    let rp_abs = vault_root.join(".localnotes").join("reading_progress.json");
    if rp_abs.is_file() {
        if let (Ok(bytes), Ok(meta)) = (fs::read(&rp_abs), fs::metadata(&rp_abs)) {
            let rel = ".localnotes/reading_progress.json".to_string();
            let sha256 = sha256_bytes(&bytes);
            let modified_ms = file_modified_ms(&meta);
            let size = meta.len();
            let state_row = state.entries.entry(rel.clone()).or_insert_with(|| StateEntry {
                rel_path: rel.clone(),
                sha256: sha256.clone(),
                last_synced_sha256: None,
                updated_at_ms: modified_ms,
                deleted: false,
            });
            state_row.sha256 = sha256.clone();
            state_row.updated_at_ms = modified_ms;
            state_row.deleted = false;
            present_entries.insert(
                rel.clone(),
                ManifestEntry {
                    rel_path: rel,
                    sha256,
                    modified_ms,
                    size,
                    deleted: false,
                },
            );
        }
    }

    let now = now_ms();
    let mut manifest: Vec<ManifestEntry> = present_entries.values().cloned().collect();
    for (rel, st) in state.entries.iter_mut() {
        if !present_entries.contains_key(rel) {
            if !st.deleted {
                st.deleted = true;
                st.updated_at_ms = now;
            }
            manifest.push(ManifestEntry {
                rel_path: rel.clone(),
                sha256: st.sha256.clone(),
                modified_ms: st.updated_at_ms,
                size: 0,
                deleted: true,
            });
        }
    }

    manifest.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    save_sync_state(vault_root, &state)?;
    Ok((manifest, state))
}

async fn send_json_msg<S>(ws: &mut WebSocketStream<S>, msg: &SyncMessage) -> Result<(), String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let txt = serde_json::to_string(msg).map_err(|e| format!("Serialize error: {e}"))?;
    ws.send(Message::Text(txt.into()))
        .await
        .map_err(|e| format!("WebSocket send error: {e}"))
}

async fn recv_json_msg<S>(ws: &mut WebSocketStream<S>) -> Result<SyncMessage, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    while let Some(item) = ws.next().await {
        let msg = item.map_err(|e| format!("WebSocket recv error: {e}"))?;
        match msg {
            Message::Text(txt) => {
                let parsed: SyncMessage = serde_json::from_str(&txt)
                    .map_err(|e| format!("Invalid SyncMessage JSON: {e}"))?;
                if let SyncMessage::Error { message } = parsed {
                    return Err(format!("Remote peer error: {message}"));
                }
                return Ok(parsed);
            }
            Message::Close(_) => return Err("Peer closed WebSocket connection".to_string()),
            Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => continue,
            Message::Binary(_) => {
                return Err("Unexpected binary frame while awaiting JSON message".to_string())
            }
        }
    }
    Err("WebSocket stream ended unexpectedly".to_string())
}

async fn request_and_receive_file<S>(
    ws: &mut WebSocketStream<S>,
    rel_path: &str,
) -> Result<(Vec<u8>, FileChunkMeta), String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    send_json_msg(
        ws,
        &SyncMessage::FileRequest {
            rel_path: rel_path.to_string(),
        },
    )
    .await?;

    let mut assembled = Vec::new();
    let mut expected_offset = 0u64;

    while let Some(item) = ws.next().await {
        let msg = item.map_err(|e| format!("WebSocket recv chunk error: {e}"))?;
        match msg {
            Message::Binary(frame) => {
                let (meta, payload) = decode_binary_chunk(&frame)?;
                if meta.rel_path != rel_path {
                    return Err(format!(
                        "Chunk path mismatch: expected {rel_path}, got {}",
                        meta.rel_path
                    ));
                }
                if meta.offset != expected_offset {
                    return Err(format!(
                        "Chunk offset mismatch for {rel_path}: expected {expected_offset}, got {}",
                        meta.offset
                    ));
                }
                assembled.extend_from_slice(payload);
                expected_offset += payload.len() as u64;

                if meta.is_last {
                    if assembled.len() as u64 != meta.total_size {
                        return Err(format!(
                            "Size mismatch for {rel_path}: expected {}, got {}",
                            meta.total_size,
                            assembled.len()
                        ));
                    }
                    let actual_sha = sha256_bytes(&assembled);
                    if actual_sha != meta.sha256 {
                        return Err(format!(
                            "SHA-256 mismatch for {rel_path}: expected {}, got {actual_sha}",
                            meta.sha256
                        ));
                    }
                    return Ok((assembled, meta));
                }
            }
            Message::Text(txt) => {
                if let Ok(SyncMessage::Error { message }) = serde_json::from_str::<SyncMessage>(&txt)
                {
                    return Err(format!("Remote error sending {rel_path}: {message}"));
                }
                return Err(format!("Unexpected text frame during transfer of {rel_path}"));
            }
            Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => continue,
            Message::Close(_) => return Err(format!("Connection closed during transfer of {rel_path}")),
        }
    }

    Err(format!("Stream ended before receiving {rel_path}"))
}

#[derive(Default)]
pub struct PullOutcome {
    pub downloaded: usize,
    pub trashed: usize,
    pub conflicts: Vec<String>,
}

pub async fn run_pull_phase<S>(
    ws: &mut WebSocketStream<S>,
    vault_root: &Path,
    ignore_set: &IgnoreWatcherSet,
    local_identity: &DeviceIdentity,
    remote_device_id: &str,
    remote_device_name: &str,
    remote_manifest: &[ManifestEntry],
) -> Result<PullOutcome, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (local_manifest, mut sync_state) = build_local_manifest(vault_root)?;
    let plan = compute_sync_plan(
        &local_manifest,
        remote_manifest,
        &sync_state,
        &local_identity.device_id,
        remote_device_id,
    );

    let mut outcome = PullOutcome::default();

    for action in plan {
        match action {
            SyncAction::NoOp { rel_path } => {
                if let Some(entry) = sync_state.entries.get_mut(&rel_path) {
                    if !entry.deleted {
                        entry.last_synced_sha256 = Some(entry.sha256.clone());
                    }
                }
            }
            SyncAction::KeepLocal { .. } => {}
            SyncAction::MoveLocalToTrash { rel_path } => {
                ignore_set.ignore_for(&rel_path, LOOP_IGNORE_DURATION);
                let prev_sha = sync_state
                    .entries
                    .get(&rel_path)
                    .map(|e| e.sha256.clone())
                    .unwrap_or_default();
                move_to_trash(vault_root, &rel_path)?;
                sync_state = load_sync_state(vault_root);
                if let Some(entry) = sync_state.entries.get_mut(&rel_path) {
                    entry.deleted = true;
                    entry.last_synced_sha256 = Some(prev_sha);
                    entry.updated_at_ms = now_ms();
                }
                save_sync_state(vault_root, &sync_state)?;
                outcome.trashed += 1;
            }
            SyncAction::RequestDownload { rel_path, remote: _ } => {
                let (bytes, meta) = request_and_receive_file(ws, &rel_path).await?;
                let abs = resolve_vault_path(vault_root, &rel_path)?;
                if let Some(parent) = abs.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Failed to create parent dirs for {rel_path}: {e}"))?;
                }
                ignore_set.ignore_for(&rel_path, LOOP_IGNORE_DURATION);
                fs::write(&abs, &bytes)
                    .map_err(|e| format!("Failed to write synced file {rel_path}: {e}"))?;

                sync_state.entries.insert(
                    rel_path.clone(),
                    StateEntry {
                        rel_path: rel_path.clone(),
                        sha256: meta.sha256.clone(),
                        last_synced_sha256: Some(meta.sha256.clone()),
                        updated_at_ms: meta.modified_ms.max(now_ms()),
                        deleted: false,
                    },
                );
                save_sync_state(vault_root, &sync_state)?;
                send_json_msg(
                    ws,
                    &SyncMessage::Ack {
                        rel_path,
                        sha256: meta.sha256,
                    },
                )
                .await?;
                outcome.downloaded += 1;
            }
            SyncAction::ResolveConflictRemoteNewer { rel_path, remote: _ }
            | SyncAction::ResolveConflictLocalNewer { rel_path, remote: _ }
                if is_syncable_reading_progress(&rel_path) =>
            {
                let (remote_bytes, meta) = request_and_receive_file(ws, &rel_path).await?;
                let abs = resolve_vault_path(vault_root, &rel_path)?;
                let local_bytes = fs::read(&abs).unwrap_or_default();
                let merged_bytes = merge_reading_progress_json(&local_bytes, &remote_bytes)?;
                let merged_sha = sha256_bytes(&merged_bytes);

                let tmp_abs = abs.with_extension("json.tmp");
                ignore_set.ignore_for(&rel_path, LOOP_IGNORE_DURATION);
                fs::write(&tmp_abs, &merged_bytes)
                    .map_err(|e| format!("Failed to write merged {rel_path}: {e}"))?;
                fs::rename(&tmp_abs, &abs)
                    .map_err(|e| format!("Failed to commit merged {rel_path}: {e}"))?;

                sync_state.entries.insert(
                    rel_path.clone(),
                    StateEntry {
                        rel_path: rel_path.clone(),
                        sha256: merged_sha.clone(),
                        // Acknowledge remote's sha256 if local also contributed changes so Turn 2 fast-forwards cleanly
                        last_synced_sha256: Some(if merged_sha == meta.sha256 {
                            merged_sha
                        } else {
                            meta.sha256.clone()
                        }),
                        updated_at_ms: now_ms(),
                        deleted: false,
                    },
                );
                save_sync_state(vault_root, &sync_state)?;
                send_json_msg(
                    ws,
                    &SyncMessage::Ack {
                        rel_path,
                        sha256: meta.sha256,
                    },
                )
                .await?;
            }
            SyncAction::ResolveConflictRemoteNewer { rel_path, remote: _ } => {
                let (remote_bytes, meta) = request_and_receive_file(ws, &rel_path).await?;
                let abs = resolve_vault_path(vault_root, &rel_path)?;
                let local_bytes = fs::read(&abs)
                    .map_err(|e| format!("Failed to read local conflict file {rel_path}: {e}"))?;
                let local_meta = fs::metadata(&abs).ok();
                let local_mtime = local_meta
                    .as_ref()
                    .map(file_modified_ms)
                    .unwrap_or_else(now_ms);
                let local_sha = sha256_bytes(&local_bytes);

                let conflict_rel =
                    format_conflict_path(&rel_path, &local_identity.device_name, local_mtime);
                let conflict_abs = resolve_vault_path(vault_root, &conflict_rel)?;
                if let Some(parent) = conflict_abs.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Failed to create parent dirs: {e}"))?;
                }

                // 1. Write older local version to conflict file
                ignore_set.ignore_for(&conflict_rel, LOOP_IGNORE_DURATION);
                fs::write(&conflict_abs, &local_bytes)
                    .map_err(|e| format!("Failed to write conflict file {conflict_rel}: {e}"))?;

                // 2. Write newer remote version to primary file
                ignore_set.ignore_for(&rel_path, LOOP_IGNORE_DURATION);
                fs::write(&abs, &remote_bytes)
                    .map_err(|e| format!("Failed to write remote winner {rel_path}: {e}"))?;

                let ts = now_ms();
                sync_state.entries.insert(
                    conflict_rel.clone(),
                    StateEntry {
                        rel_path: conflict_rel.clone(),
                        sha256: local_sha,
                        last_synced_sha256: None,
                        updated_at_ms: ts,
                        deleted: false,
                    },
                );
                sync_state.entries.insert(
                    rel_path.clone(),
                    StateEntry {
                        rel_path: rel_path.clone(),
                        sha256: meta.sha256.clone(),
                        last_synced_sha256: Some(meta.sha256.clone()),
                        updated_at_ms: meta.modified_ms.max(ts),
                        deleted: false,
                    },
                );
                save_sync_state(vault_root, &sync_state)?;

                send_json_msg(
                    ws,
                    &SyncMessage::Ack {
                        rel_path,
                        sha256: meta.sha256,
                    },
                )
                .await?;
                outcome.downloaded += 1;
                outcome.conflicts.push(conflict_rel);
            }
            SyncAction::ResolveConflictLocalNewer { rel_path, remote: _ } => {
                let (remote_bytes, meta) = request_and_receive_file(ws, &rel_path).await?;
                let abs = resolve_vault_path(vault_root, &rel_path)?;
                let local_bytes = fs::read(&abs)
                    .map_err(|e| format!("Failed to read local winner file {rel_path}: {e}"))?;
                let local_sha = sha256_bytes(&local_bytes);

                let conflict_rel =
                    format_conflict_path(&rel_path, remote_device_name, meta.modified_ms);
                let conflict_abs = resolve_vault_path(vault_root, &conflict_rel)?;
                if let Some(parent) = conflict_abs.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Failed to create parent dirs: {e}"))?;
                }

                // Write older remote version to conflict file; keep newer local primary file
                ignore_set.ignore_for(&conflict_rel, LOOP_IGNORE_DURATION);
                fs::write(&conflict_abs, &remote_bytes)
                    .map_err(|e| format!("Failed to write conflict file {conflict_rel}: {e}"))?;

                let ts = now_ms();
                sync_state.entries.insert(
                    conflict_rel.clone(),
                    StateEntry {
                        rel_path: conflict_rel.clone(),
                        sha256: meta.sha256.clone(),
                        last_synced_sha256: None,
                        updated_at_ms: ts,
                        deleted: false,
                    },
                );
                sync_state.entries.insert(
                    rel_path.clone(),
                    StateEntry {
                        rel_path: rel_path.clone(),
                        sha256: local_sha,
                        last_synced_sha256: Some(meta.sha256.clone()),
                        updated_at_ms: ts,
                        deleted: false,
                    },
                );
                save_sync_state(vault_root, &sync_state)?;

                // Acknowledge remote's sha256 so remote fast-forwards to our newer file on Turn 2
                send_json_msg(
                    ws,
                    &SyncMessage::Ack {
                        rel_path,
                        sha256: meta.sha256,
                    },
                )
                .await?;
                outcome.conflicts.push(conflict_rel);
            }
        }
    }

    save_sync_state(vault_root, &sync_state)?;
    send_json_msg(ws, &SyncMessage::SyncComplete).await?;
    Ok(outcome)
}

pub async fn run_serve_phase<S>(
    ws: &mut WebSocketStream<S>,
    vault_root: &Path,
) -> Result<usize, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let mut uploaded_count = 0usize;

    loop {
        let msg = recv_json_msg(ws).await?;
        match msg {
            SyncMessage::FileRequest { rel_path } => {
                let abs = resolve_vault_path(vault_root, &rel_path)?;
                let sha256 = sha256_file(&abs)?;
                let file = File::open(&abs)
                    .map_err(|e| format!("Failed to open requested file {rel_path}: {e}"))?;
                let meta_fs = file.metadata().ok();
                let modified_ms = meta_fs
                    .as_ref()
                    .map(file_modified_ms)
                    .unwrap_or_else(now_ms);
                let total_size = meta_fs.map(|m| m.len()).unwrap_or(0);

                if total_size == 0 {
                    let chunk_meta = FileChunkMeta {
                        rel_path: rel_path.clone(),
                        offset: 0,
                        total_size: 0,
                        sha256,
                        modified_ms,
                        is_last: true,
                    };
                    let frame = encode_binary_chunk(&chunk_meta, &[])?;
                    ws.send(Message::Binary(frame.into()))
                        .await
                        .map_err(|e| format!("Failed to send empty chunk: {e}"))?;
                } else {
                    let mut reader = BufReader::with_capacity(CHUNK_SIZE, file);
                    let mut buf = vec![0u8; CHUNK_SIZE];
                    let mut offset = 0u64;
                    loop {
                        let mut filled = 0usize;
                        while filled < CHUNK_SIZE {
                            let n = reader
                                .read(&mut buf[filled..])
                                .map_err(|e| format!("Failed to read chunk for {rel_path}: {e}"))?;
                            if n == 0 {
                                break;
                            }
                            filled += n;
                        }
                        if filled == 0 {
                            break;
                        }
                        let next_offset = offset + filled as u64;
                        let is_last = next_offset >= total_size;
                        let chunk_meta = FileChunkMeta {
                            rel_path: rel_path.clone(),
                            offset,
                            total_size,
                            sha256: sha256.clone(),
                            modified_ms,
                            is_last,
                        };
                        let frame = encode_binary_chunk(&chunk_meta, &buf[..filled])?;
                        ws.send(Message::Binary(frame.into()))
                            .await
                            .map_err(|e| format!("Failed to send file chunk: {e}"))?;
                        offset = next_offset;
                        if is_last {
                            break;
                        }
                    }
                }
                uploaded_count += 1;
            }
            SyncMessage::Ack { rel_path, sha256 } => {
                let mut state = load_sync_state(vault_root);
                if let Some(entry) = state.entries.get_mut(&rel_path) {
                    entry.last_synced_sha256 = Some(sha256);
                    let _ = save_sync_state(vault_root, &state);
                }
            }
            SyncMessage::SyncComplete => {
                return Ok(uploaded_count);
            }
            other => {
                return Err(format!("Unexpected message in serve phase: {other:?}"));
            }
        }
    }
}

pub async fn sync_with_peer(
    identity: &DeviceIdentity,
    app_data_dir: &Path,
    vault_root: &Path,
    ignore_set: &IgnoreWatcherSet,
    peer: &PairedPeer,
    host: &str,
    port: u16,
) -> Result<SyncResult, String> {
    let addr = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    let tcp = tokio::time::timeout(Duration::from_secs(6), TcpStream::connect(&addr))
        .await
        .map_err(|_| format!("Таймаут подключения к {} ({addr})", peer.device_name))?
        .map_err(|e| format!("Не удалось подключиться к {} ({addr}): {e}", peer.device_name))?;

    let (client_cfg, _) =
        build_client_config(CertVerifyMode::Exact(peer.cert_fingerprint.clone()));
    let connector = TlsConnector::from(client_cfg);
    let server_name = ServerName::try_from("localhost")
        .map_err(|e| format!("Invalid server name: {e}"))?
        .to_owned();

    let tls_stream = connector
        .connect(server_name, tcp)
        .await
        .map_err(|e| format!("TLS verification failed for {}: {e}", peer.device_name))?;

    let (mut ws, _) = tokio_tungstenite::client_async("wss://localhost/sync", tls_stream)
        .await
        .map_err(|e| format!("WebSocket handshake failed: {e}"))?;

    // 1. Exchange Hello
    send_json_msg(
        &mut ws,
        &SyncMessage::Hello {
            device_id: identity.device_id.clone(),
            device_name: identity.device_name.clone(),
            cert_fingerprint: identity.cert_fingerprint.clone(),
        },
    )
    .await?;

    let (remote_id, remote_name) = match recv_json_msg(&mut ws).await? {
        SyncMessage::Hello {
            device_id,
            device_name,
            ..
        } => (device_id, device_name),
        other => return Err(format!("Expected Hello from peer, got {other:?}")),
    };

    // 2. Exchange initial Manifests
    let (local_manifest, _) = build_local_manifest(vault_root)?;
    send_json_msg(
        &mut ws,
        &SyncMessage::Manifest {
            entries: local_manifest,
        },
    )
    .await?;

    let remote_manifest = match recv_json_msg(&mut ws).await? {
        SyncMessage::Manifest { entries } => entries,
        other => return Err(format!("Expected Manifest from peer, got {other:?}")),
    };

    // 3. Turn 1: Client pulls from Server
    let pull_outcome = run_pull_phase(
        &mut ws,
        vault_root,
        ignore_set,
        identity,
        &remote_id,
        &remote_name,
        &remote_manifest,
    )
    .await?;

    // 4. Turn 2: Send refreshed manifest (so Server receives conflict files / changes), then serve Server
    let (refreshed_manifest, _) = build_local_manifest(vault_root)?;
    send_json_msg(
        &mut ws,
        &SyncMessage::Manifest {
            entries: refreshed_manifest,
        },
    )
    .await?;

    let uploaded = run_serve_phase(&mut ws, vault_root).await?;
    let _ = ws.close(None).await;

    let mut updated_peer = peer.clone();
    updated_peer.device_name = remote_name.clone();
    updated_peer.last_seen = now_ms();
    updated_peer.last_known_addr = Some(addr);
    let _ = upsert_paired_peer(app_data_dir, updated_peer);

    Ok(SyncResult {
        peer_id: remote_id,
        peer_name: remote_name,
        downloaded: pull_outcome.downloaded,
        uploaded,
        trashed: pull_outcome.trashed,
        conflicts: pull_outcome.conflicts,
    })
}

pub async fn handle_server_sync_session<S>(
    ws: &mut WebSocketStream<S>,
    identity: &DeviceIdentity,
    vault_root: &Path,
    ignore_set: &IgnoreWatcherSet,
    remote_device_id: &str,
    remote_device_name: &str,
) -> Result<SyncResult, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    // 1. Send Server Hello
    send_json_msg(
        ws,
        &SyncMessage::Hello {
            device_id: identity.device_id.clone(),
            device_name: identity.device_name.clone(),
            cert_fingerprint: identity.cert_fingerprint.clone(),
        },
    )
    .await?;

    // 2. Receive Client initial Manifest and send Server Manifest
    let _client_initial_manifest = match recv_json_msg(ws).await? {
        SyncMessage::Manifest { entries } => entries,
        other => return Err(format!("Expected initial Manifest from client, got {other:?}")),
    };
    let (server_manifest, _) = build_local_manifest(vault_root)?;
    send_json_msg(
        ws,
        &SyncMessage::Manifest {
            entries: server_manifest,
        },
    )
    .await?;

    // 3. Turn 1: Server serves Client's pull phase
    let uploaded = run_serve_phase(ws, vault_root).await?;

    // 4. Turn 2: Receive Client's refreshed Manifest and pull from Client
    let client_refreshed_manifest = match recv_json_msg(ws).await? {
        SyncMessage::Manifest { entries } => entries,
        other => {
            return Err(format!(
                "Expected refreshed Manifest from client, got {other:?}"
            ))
        }
    };

    let pull_outcome = run_pull_phase(
        ws,
        vault_root,
        ignore_set,
        identity,
        remote_device_id,
        remote_device_name,
        &client_refreshed_manifest,
    )
    .await?;

    let _ = ws.close(None).await;

    Ok(SyncResult {
        peer_id: remote_device_id.to_string(),
        peer_name: remote_device_name.to_string(),
        downloaded: pull_outcome.downloaded,
        uploaded,
        trashed: pull_outcome.trashed,
        conflicts: pull_outcome.conflicts,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::generate_device_identity;
    use crate::sync::pairing::{pair_with_peer_over_wss, PairingManager};
    use crate::sync::server::{start_wss_server, ServerContext};
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use uuid::Uuid;

    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("localnotes_sync_test_{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn make_entry(rel_path: &str, sha: &str, modified_ms: u64, deleted: bool) -> ManifestEntry {
        ManifestEntry {
            rel_path: rel_path.to_string(),
            sha256: sha.to_string(),
            modified_ms,
            size: 100,
            deleted,
        }
    }

    #[test]
    fn test_diff_identical_hashes_noop() {
        let local = vec![make_entry("note.md", "aaa", 1000, false)];
        let remote = vec![make_entry("note.md", "aaa", 1000, false)];
        let state = VaultSyncState::default();

        let plan = compute_sync_plan(&local, &remote, &state, "devA", "devB");
        assert_eq!(
            plan,
            vec![SyncAction::NoOp {
                rel_path: "note.md".to_string()
            }]
        );
    }

    #[test]
    fn test_diff_new_remote_file_requests_download() {
        let local = vec![];
        let remote_entry = make_entry("new.md", "bbb", 2000, false);
        let remote = vec![remote_entry.clone()];
        let state = VaultSyncState::default();

        let plan = compute_sync_plan(&local, &remote, &state, "devA", "devB");
        assert_eq!(
            plan,
            vec![SyncAction::RequestDownload {
                rel_path: "new.md".to_string(),
                remote: remote_entry
            }]
        );
    }

    #[test]
    fn test_diff_remote_deleted_local_unchanged_moves_to_trash() {
        let local = vec![make_entry("old.md", "base123", 1000, false)];
        let remote = vec![make_entry("old.md", "base123", 2000, true)];
        let mut state = VaultSyncState::default();
        state.entries.insert(
            "old.md".to_string(),
            StateEntry {
                rel_path: "old.md".to_string(),
                sha256: "base123".to_string(),
                last_synced_sha256: Some("base123".to_string()),
                updated_at_ms: 1000,
                deleted: false,
            },
        );

        let plan = compute_sync_plan(&local, &remote, &state, "devA", "devB");
        assert_eq!(
            plan,
            vec![SyncAction::MoveLocalToTrash {
                rel_path: "old.md".to_string()
            }]
        );
    }

    #[test]
    fn test_diff_remote_deleted_local_modified_keeps_local() {
        let local = vec![make_entry("edited.md", "newlocal", 3000, false)];
        let remote = vec![make_entry("edited.md", "base123", 2000, true)];
        let mut state = VaultSyncState::default();
        state.entries.insert(
            "edited.md".to_string(),
            StateEntry {
                rel_path: "edited.md".to_string(),
                sha256: "newlocal".to_string(),
                last_synced_sha256: Some("base123".to_string()),
                updated_at_ms: 3000,
                deleted: false,
            },
        );

        let plan = compute_sync_plan(&local, &remote, &state, "devA", "devB");
        assert_eq!(
            plan,
            vec![SyncAction::KeepLocal {
                rel_path: "edited.md".to_string()
            }]
        );
    }

    #[test]
    fn test_diff_remote_fast_forward_downloads() {
        let local = vec![make_entry("doc.md", "base1", 1000, false)];
        let remote_entry = make_entry("doc.md", "remote2", 2000, false);
        let remote = vec![remote_entry.clone()];
        let mut state = VaultSyncState::default();
        state.entries.insert(
            "doc.md".to_string(),
            StateEntry {
                rel_path: "doc.md".to_string(),
                sha256: "base1".to_string(),
                last_synced_sha256: Some("base1".to_string()),
                updated_at_ms: 1000,
                deleted: false,
            },
        );

        let plan = compute_sync_plan(&local, &remote, &state, "devA", "devB");
        assert_eq!(
            plan,
            vec![SyncAction::RequestDownload {
                rel_path: "doc.md".to_string(),
                remote: remote_entry
            }]
        );
    }

    #[test]
    fn test_diff_local_only_modified_keeps_local() {
        let local = vec![make_entry("doc.md", "local2", 2500, false)];
        let remote = vec![make_entry("doc.md", "base1", 1000, false)];
        let mut state = VaultSyncState::default();
        state.entries.insert(
            "doc.md".to_string(),
            StateEntry {
                rel_path: "doc.md".to_string(),
                sha256: "local2".to_string(),
                last_synced_sha256: Some("base1".to_string()),
                updated_at_ms: 2500,
                deleted: false,
            },
        );

        let plan = compute_sync_plan(&local, &remote, &state, "devA", "devB");
        assert_eq!(
            plan,
            vec![SyncAction::KeepLocal {
                rel_path: "doc.md".to_string()
            }]
        );
    }

    #[test]
    fn test_diff_conflict_remote_newer_and_local_newer() {
        let mut state = VaultSyncState::default();
        state.entries.insert(
            "shared.md".to_string(),
            StateEntry {
                rel_path: "shared.md".to_string(),
                sha256: "local_mod".to_string(),
                last_synced_sha256: Some("base_sha".to_string()),
                updated_at_ms: 2000,
                deleted: false,
            },
        );

        // Remote newer
        let local = vec![make_entry("shared.md", "local_mod", 2000, false)];
        let remote_newer = make_entry("shared.md", "remote_mod", 3000, false);
        let plan1 = compute_sync_plan(&local, &[remote_newer.clone()], &state, "devA", "devB");
        assert_eq!(
            plan1,
            vec![SyncAction::ResolveConflictRemoteNewer {
                rel_path: "shared.md".to_string(),
                remote: remote_newer
            }]
        );

        // Local newer
        let local_newer = vec![make_entry("shared.md", "local_mod", 5000, false)];
        let remote_older = make_entry("shared.md", "remote_mod", 3000, false);
        let plan2 =
            compute_sync_plan(&local_newer, &[remote_older.clone()], &state, "devA", "devB");
        assert_eq!(
            plan2,
            vec![SyncAction::ResolveConflictLocalNewer {
                rel_path: "shared.md".to_string(),
                remote: remote_older
            }]
        );
    }

    #[test]
    fn test_conflict_filename_formatting() {
        let ts = 1_765_200_000_000u64; // 2025-12-08 13:20:00 UTC
        let p1 = format_conflict_path("folder/my note.md", "MacBook Pro", ts);
        assert!(p1.starts_with("folder/my note.conflict-MacBook-Pro-"));
        assert!(p1.ends_with(".md"));
        assert_eq!(p1, "folder/my note.conflict-MacBook-Pro-20251208-132000.md");

        let p2 = format_conflict_path("README", "Linux/PC", ts);
        assert_eq!(p2, "README.conflict-Linux-PC-20251208-132000");
    }

    #[test]
    fn test_loop_prevention_ignore_set_1000ms() {
        let ignore = IgnoreWatcherSet::default();
        assert!(!ignore.is_ignored("notes/test.md"));
        ignore.ignore_for("notes\\test.md", Duration::from_millis(1000));
        assert!(ignore.is_ignored("notes/test.md"));
        assert!(!ignore.is_ignored("notes/other.md"));
    }

    #[tokio::test]
    async fn test_e2e_wss_pair_and_bidirectional_sync_with_conflict_and_delete() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();

        let app_data_a = TestDir::new();
        let app_data_b = TestDir::new();
        let vault_a = TestDir::new();
        let vault_b = TestDir::new();
        ensure_vault_structure(vault_a.path()).unwrap();
        ensure_vault_structure(vault_b.path()).unwrap();

        let id_a = generate_device_identity(Some("LaptopA".to_string())).unwrap();
        let id_b = generate_device_identity(Some("DesktopB".to_string())).unwrap();
        let pairing_a = PairingManager::default();
        let ignore_a = IgnoreWatcherSet::default();
        let ignore_b = IgnoreWatcherSet::default();

        let vault_path_a = Arc::new(Mutex::new(Some(vault_a.path().to_path_buf())));
        let ctx_a = Arc::new(ServerContext {
            identity: id_a.clone(),
            app_data_dir: app_data_a.path().to_path_buf(),
            pairing: pairing_a.clone(),
            vault_path: vault_path_a,
            ignore_set: ignore_a.clone(),
            app_handle: None,
        });
        let port_a = start_wss_server("127.0.0.1:0", ctx_a).await.unwrap();

        // 1. Pair B with A using 6-digit PIN
        let pin_session = pairing_a.generate_pin();
        let fp_short_a: String = id_a.cert_fingerprint.chars().take(16).collect();
        let paired_a_on_b =
            pair_with_peer_over_wss(&id_b, "127.0.0.1", port_a, &fp_short_a, &pin_session.pin)
                .await
                .unwrap();
        upsert_paired_peer(app_data_b.path(), paired_a_on_b.clone()).unwrap();

        // 2. Populate Vault A (note + binary attachment) and Vault B (another note)
        fs::write(vault_a.path().join("Alpha.md"), "# Alpha\nFrom A").unwrap();
        fs::write(vault_a.path().join("ToDelete.md"), "# Delete me later").unwrap();
        fs::write(
            vault_a.path().join("attachments").join("blob.bin"),
            vec![42u8; 300_000], // > CHUNK_SIZE to verify multi-chunk transfer
        )
        .unwrap();
        fs::write(vault_b.path().join("Beta.md"), "# Beta\nFrom B").unwrap();

        // Initial bidirectional sync
        let res1 = sync_with_peer(
            &id_b,
            app_data_b.path(),
            vault_b.path(),
            &ignore_b,
            &paired_a_on_b,
            "127.0.0.1",
            port_a,
        )
        .await
        .unwrap();
        assert_eq!(res1.downloaded, 3);
        assert_eq!(res1.uploaded, 1);
        assert!(res1.conflicts.is_empty());

        // Loop prevention was populated for received files
        assert!(ignore_b.is_ignored("Alpha.md"));
        assert!(ignore_b.is_ignored("attachments/blob.bin"));
        assert!(ignore_a.is_ignored("Beta.md"));

        assert_eq!(
            fs::read_to_string(vault_b.path().join("Alpha.md")).unwrap(),
            "# Alpha\nFrom A"
        );
        assert_eq!(
            fs::read_to_string(vault_a.path().join("Beta.md")).unwrap(),
            "# Beta\nFrom B"
        );
        assert_eq!(
            fs::read(vault_b.path().join("attachments").join("blob.bin")).unwrap(),
            vec![42u8; 300_000]
        );

        // 3. Test remote deletion: A deletes ToDelete.md -> B moves it to .localnotes/trash/
        move_to_trash(vault_a.path(), "ToDelete.md").unwrap();
        let res2 = sync_with_peer(
            &id_b,
            app_data_b.path(),
            vault_b.path(),
            &ignore_b,
            &paired_a_on_b,
            "127.0.0.1",
            port_a,
        )
        .await
        .unwrap();
        assert_eq!(res2.trashed, 1);
        assert!(!vault_b.path().join("ToDelete.md").exists());
        let trash_entries: Vec<_> = fs::read_dir(vault_b.path().join(".localnotes").join("trash"))
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert!(!trash_entries.is_empty());

        // 4. Test 3-way conflict: both A and B edit Alpha.md; ensure B's edit has strictly newer mtime
        fs::write(vault_a.path().join("Alpha.md"), "# Alpha\nEdited earlier on A").unwrap();
        std::thread::sleep(Duration::from_millis(50));
        fs::write(vault_b.path().join("Alpha.md"), "# Alpha\nEdited newer on B").unwrap();

        let res3 = sync_with_peer(
            &id_b,
            app_data_b.path(),
            vault_b.path(),
            &ignore_b,
            &paired_a_on_b,
            "127.0.0.1",
            port_a,
        )
        .await
        .unwrap();

        assert_eq!(res3.conflicts.len(), 1);
        let conflict_name = &res3.conflicts[0];
        assert!(conflict_name.starts_with("Alpha.conflict-"));
        assert!(conflict_name.ends_with(".md"));

        // Newer version wins on BOTH Vault A and Vault B
        assert_eq!(
            fs::read_to_string(vault_b.path().join("Alpha.md")).unwrap(),
            "# Alpha\nEdited newer on B"
        );
        assert_eq!(
            fs::read_to_string(vault_a.path().join("Alpha.md")).unwrap(),
            "# Alpha\nEdited newer on B"
        );

        // Older version is preserved in conflict file on BOTH Vault A and Vault B
        assert_eq!(
            fs::read_to_string(vault_b.path().join(conflict_name)).unwrap(),
            "# Alpha\nEdited earlier on A"
        );
        assert_eq!(
            fs::read_to_string(vault_a.path().join(conflict_name)).unwrap(),
            "# Alpha\nEdited earlier on A"
        );

        // 5. Subsequent sync should converge with 0 transfers and 0 new conflicts
        let res4 = sync_with_peer(
            &id_b,
            app_data_b.path(),
            vault_b.path(),
            &ignore_b,
            &paired_a_on_b,
            "127.0.0.1",
            port_a,
        )
        .await
        .unwrap();
        assert_eq!(res4.downloaded, 0);
        assert_eq!(res4.uploaded, 0);
        assert_eq!(res4.trashed, 0);
        assert!(res4.conflicts.is_empty());
    }

    #[tokio::test]
    async fn test_e2e_reading_progress_concurrent_merge() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();

        let app_data_a = TestDir::new();
        let app_data_b = TestDir::new();
        let vault_a = TestDir::new();
        let vault_b = TestDir::new();
        ensure_vault_structure(vault_a.path()).unwrap();
        ensure_vault_structure(vault_b.path()).unwrap();

        let id_a = generate_device_identity(Some("TabletA".to_string())).unwrap();
        let id_b = generate_device_identity(Some("PhoneB".to_string())).unwrap();
        let pairing_a = PairingManager::default();
        let ignore_a = IgnoreWatcherSet::default();
        let ignore_b = IgnoreWatcherSet::default();

        let vault_path_a = Arc::new(Mutex::new(Some(vault_a.path().to_path_buf())));
        let ctx_a = Arc::new(ServerContext {
            identity: id_a.clone(),
            app_data_dir: app_data_a.path().to_path_buf(),
            pairing: pairing_a.clone(),
            vault_path: vault_path_a,
            ignore_set: ignore_a.clone(),
            app_handle: None,
        });
        let port_a = start_wss_server("127.0.0.1:0", ctx_a).await.unwrap();
        let pin = pairing_a.generate_pin();
        let fp_short_a: String = id_a.cert_fingerprint.chars().take(16).collect();
        let paired_a_on_b =
            pair_with_peer_over_wss(&id_b, "127.0.0.1", port_a, &fp_short_a, &pin.pin)
                .await
                .unwrap();

        // Both devices independently record reading progress for different books (and one overlapping older/newer)
        fs::write(
            vault_a.path().join(".localnotes").join("reading_progress.json"),
            r#"{"bookA.fb2":{"page":12,"total_pages":50,"chapter_index":1,"percent":24.0,"scroll_top":0.0,"updated_at_ms":2000},"shared.pdf":{"page":5,"total_pages":10,"chapter_index":0,"percent":50.0,"scroll_top":0.0,"updated_at_ms":1000}}"#,
        )
        .unwrap();
        fs::write(
            vault_b.path().join(".localnotes").join("reading_progress.json"),
            r#"{"bookB.epub":{"page":4,"total_pages":20,"chapter_index":2,"percent":20.0,"scroll_top":0.0,"updated_at_ms":2500},"shared.pdf":{"page":9,"total_pages":10,"chapter_index":0,"percent":90.0,"scroll_top":0.0,"updated_at_ms":3000}}"#,
        )
        .unwrap();

        let res = sync_with_peer(
            &id_b,
            app_data_b.path(),
            vault_b.path(),
            &ignore_b,
            &paired_a_on_b,
            "127.0.0.1",
            port_a,
        )
        .await
        .unwrap();

        assert!(res.conflicts.is_empty());

        let raw_a = fs::read_to_string(vault_a.path().join(".localnotes").join("reading_progress.json")).unwrap();
        let raw_b = fs::read_to_string(vault_b.path().join(".localnotes").join("reading_progress.json")).unwrap();
        let map_a: BTreeMap<String, ReadingProgress> = serde_json::from_str(&raw_a).unwrap();
        let map_b: BTreeMap<String, ReadingProgress> = serde_json::from_str(&raw_b).unwrap();

        assert_eq!(map_a.len(), 3);
        assert_eq!(map_b.len(), 3);
        assert_eq!(map_a["bookA.fb2"].page, 12);
        assert_eq!(map_a["bookB.epub"].page, 4);
        assert_eq!(map_a["shared.pdf"].page, 9);
        assert_eq!(map_b["bookA.fb2"].page, 12);
        assert_eq!(map_b["bookB.epub"].page, 4);
        assert_eq!(map_b["shared.pdf"].page, 9);
    }
}
