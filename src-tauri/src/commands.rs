use crate::config::{
    get_local_ipv4, load_paired_peers, load_settings, now_ms, remove_paired_peer_from_disk,
    save_settings, short_fingerprint, upsert_paired_peer, DeviceInfo, PairedPeer,
};
use crate::sync::client::{sync_with_peer, SyncResult};
use crate::sync::discovery::DiscoveredPeer;
use crate::sync::pairing::{
    pair_manual_peer_over_wss, pair_with_peer_over_wss, parse_host_port, PinSession,
};
use crate::vault::scanner::{scan_vault, search_vault_notes};
use crate::vault::watcher::start_vault_watcher;
use crate::vault::{
    ensure_vault_structure, generate_welcome_notes, load_sync_state, move_to_trash,
    normalize_rel_str, resolve_vault_path, save_sync_state, state_file_path, SearchHit, VaultIndex,
    VaultSyncState,
};
use crate::AppState;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

fn decode_base64_payload(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        if b.is_ascii_whitespace() || b == b'=' {
            continue;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("Invalid base64 byte in payload".to_string()),
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

fn resolve_payload_bytes(
    bytes: Option<Vec<u8>>,
    bytes_base64: Option<String>,
) -> Result<Vec<u8>, String> {
    if let Some(b64) = bytes_base64 {
        return decode_base64_payload(&b64);
    }
    bytes.ok_or_else(|| "Missing binary payload".to_string())
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ReadingProgress {
    pub page: usize,
    pub total_pages: usize,
    #[serde(default)]
    pub chapter_index: usize,
    #[serde(default)]
    pub percent: f64,
    #[serde(default)]
    pub scroll_top: f64,
    pub updated_at_ms: u64,
}

pub const DEFAULT_VAULT_SENTINEL: &str = "localnotes://default-vault";

pub fn resolve_vault_path_input(default_vault_dir: &Path, path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed == DEFAULT_VAULT_SENTINEL {
        return Ok(default_vault_dir.to_path_buf());
    }
    if trimmed.is_empty() {
        return Err("Путь к хранилищу не указан".to_string());
    }
    if trimmed.starts_with("content://") {
        return Err(
            "Не удалось преобразовать Android content:// URI в путь на устройстве. Выберите папку во внутренней памяти."
                .to_string(),
        );
    }
    Ok(PathBuf::from(trimmed))
}

fn current_vault_root(state: &State<AppState>) -> Result<PathBuf, String> {
    let guard = state
        .vault_path
        .lock()
        .map_err(|_| "Vault mutex poisoned".to_string())?;
    guard
        .clone()
        .ok_or_else(|| "Vault is not selected".to_string())
}

fn rescan_and_store(
    app: &AppHandle,
    state: &State<AppState>,
    vault_root: &Path,
) -> Result<VaultIndex, String> {
    let index = scan_vault(vault_root)?;
    if let Ok(mut idx_guard) = state.vault_index.lock() {
        *idx_guard = Some(index.clone());
    }
    let _ = app.emit("vault-changed", &index);
    Ok(index)
}

fn refresh_file_tree_sync(state: &State<AppState>) -> Result<VaultIndex, String> {
    let vault_root = current_vault_root(state)?;
    let index = scan_vault(&vault_root)?;
    if let Ok(mut idx_guard) = state.vault_index.lock() {
        *idx_guard = Some(index.clone());
    }
    Ok(index)
}

#[tauri::command]
pub async fn get_vault_bootstrap(state: State<'_, AppState>) -> Result<Option<VaultIndex>, String> {
    state.wait_bootstrap_ready().await?;
    let guard = state
        .vault_index
        .lock()
        .map_err(|_| "Vault index mutex poisoned".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
pub async fn select_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    create_welcome: bool,
) -> Result<VaultIndex, String> {
    let (app_data_dir, _) = state.wait_core_ready().await?;
    let doc_dir = state
        .android_document_dir
        .get()
        .and_then(|opt| opt.as_deref());
    let default_dir = crate::resolve_android_default_vault(app_data_dir, doc_dir);
    let vault_root = resolve_vault_path_input(&default_dir, &path)?;

    let vault_root_for_scan = vault_root.clone();
    let index = tokio::task::spawn_blocking(move || -> Result<VaultIndex, String> {
        ensure_vault_structure(&vault_root_for_scan)?;
        if create_welcome {
            generate_welcome_notes(&vault_root_for_scan)?;
        }
        if !state_file_path(&vault_root_for_scan).exists() {
            let _ = save_sync_state(&vault_root_for_scan, &VaultSyncState::default());
        }
        scan_vault(&vault_root_for_scan)
    })
    .await
    .map_err(|e| format!("Failed to initialize vault: {e}"))??;

    {
        let mut vp = state
            .vault_path
            .lock()
            .map_err(|_| "Vault mutex poisoned".to_string())?;
        *vp = Some(vault_root.clone());
    }
    {
        let mut vi = state
            .vault_index
            .lock()
            .map_err(|_| "Vault index mutex poisoned".to_string())?;
        *vi = Some(index.clone());
    }

    if let Ok(mut wg) = state.watcher.lock() {
        *wg = None;
    }
    match start_vault_watcher(app.clone(), vault_root.clone(), state.ignore_set.clone()) {
        Ok(watcher) => {
            if let Ok(mut wg) = state.watcher.lock() {
                *wg = Some(watcher);
            }
        }
        Err(err) => {
            eprintln!("Warning: file watcher failed to start: {err}");
        }
    }

    let mut settings = load_settings(app_data_dir);
    settings.last_vault_path = Some(vault_root.to_string_lossy().into_owned());
    let _ = save_settings(app_data_dir, &settings);

    let _ = app.emit("vault-changed", &index);
    Ok(index)
}

#[tauri::command]
pub async fn get_file_tree(state: State<'_, AppState>) -> Result<VaultIndex, String> {
    state.wait_bootstrap_ready().await?;
    refresh_file_tree_sync(&state)
}

#[tauri::command]
pub async fn read_note(state: State<'_, AppState>, rel_path: String) -> Result<String, String> {
    state.wait_bootstrap_ready().await?;
    let vault_root = current_vault_root(&state)?;
    let abs = resolve_vault_path(&vault_root, &rel_path)?;
    fs::read_to_string(&abs).map_err(|e| format!("Failed to read {rel_path}: {e}"))
}

#[tauri::command]
pub fn write_note(
    app: AppHandle,
    state: State<AppState>,
    rel_path: String,
    content: String,
) -> Result<VaultIndex, String> {
    let vault_root = current_vault_root(&state)?;
    let norm = normalize_rel_str(&rel_path);
    let abs = resolve_vault_path(&vault_root, &norm)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dirs: {e}"))?;
    }

    state.ignore_set.ignore_for(&norm, Duration::from_millis(600));
    fs::write(&abs, content.as_bytes()).map_err(|e| format!("Failed to write {norm}: {e}"))?;
    rescan_and_store(&app, &state, &vault_root)
}

#[tauri::command]
pub fn create_item(
    app: AppHandle,
    state: State<AppState>,
    rel_path: String,
    is_dir: bool,
    initial_content: Option<String>,
) -> Result<VaultIndex, String> {
    let vault_root = current_vault_root(&state)?;
    let norm = normalize_rel_str(&rel_path);
    let abs = resolve_vault_path(&vault_root, &norm)?;
    if abs.exists() {
        return Err(format!("Item already exists: {norm}"));
    }

    state.ignore_set.ignore_for(&norm, Duration::from_millis(600));
    if is_dir {
        fs::create_dir_all(&abs).map_err(|e| format!("Failed to create folder {norm}: {e}"))?;
    } else {
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dirs: {e}"))?;
        }
        let body = initial_content.unwrap_or_default();
        fs::write(&abs, body.as_bytes()).map_err(|e| format!("Failed to create {norm}: {e}"))?;
    }

    rescan_and_store(&app, &state, &vault_root)
}

#[tauri::command]
pub fn rename_item(
    app: AppHandle,
    state: State<AppState>,
    old_rel_path: String,
    new_rel_path: String,
) -> Result<VaultIndex, String> {
    let vault_root = current_vault_root(&state)?;
    let old_norm = normalize_rel_str(&old_rel_path);
    let new_norm = normalize_rel_str(&new_rel_path);

    if old_norm == new_norm {
        return refresh_file_tree_sync(&state);
    }

    let old_abs = resolve_vault_path(&vault_root, &old_norm)?;
    let new_abs = resolve_vault_path(&vault_root, &new_norm)?;
    if !old_abs.exists() {
        return Err(format!("Source does not exist: {old_norm}"));
    }
    let is_case_only_rename = old_norm.eq_ignore_ascii_case(&new_norm) && old_norm != new_norm;
    if new_abs.exists() && !is_case_only_rename {
        return Err(format!("Target already exists: {new_norm}"));
    }
    if let Some(parent) = new_abs.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create target parent: {e}"))?;
    }

    state
        .ignore_set
        .ignore_for(&old_norm, Duration::from_millis(600));
    state
        .ignore_set
        .ignore_for(&new_norm, Duration::from_millis(600));

    if is_case_only_rename {
        let tmp_name = format!(
            ".__rename_tmp_{}_{}",
            now_ms(),
            old_abs
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "item".to_string())
        );
        let tmp_abs = old_abs
            .parent()
            .unwrap_or(&vault_root)
            .join(tmp_name);
        fs::rename(&old_abs, &tmp_abs)
            .map_err(|e| format!("Failed to rename {old_norm} -> {new_norm}: {e}"))?;
        if let Err(e) = fs::rename(&tmp_abs, &new_abs) {
            let _ = fs::rename(&tmp_abs, &old_abs);
            return Err(format!("Failed to rename {old_norm} -> {new_norm}: {e}"));
        }
    } else {
        fs::rename(&old_abs, &new_abs)
            .map_err(|e| format!("Failed to rename {old_norm} -> {new_norm}: {e}"))?;
    }

    let mut sync_state = load_sync_state(&vault_root);
    let ts = now_ms();
    let old_prefix = format!("{old_norm}/");
    let keys: Vec<String> = sync_state.entries.keys().cloned().collect();
    for k in keys {
        if k == old_norm || k.starts_with(&old_prefix) {
            if let Some(entry) = sync_state.entries.get_mut(&k) {
                entry.deleted = true;
                entry.updated_at_ms = ts;
            }
        }
    }
    let _ = save_sync_state(&vault_root, &sync_state);

    rescan_and_store(&app, &state, &vault_root)
}

#[tauri::command]
pub fn delete_item(
    app: AppHandle,
    state: State<AppState>,
    rel_path: String,
) -> Result<VaultIndex, String> {
    let vault_root = current_vault_root(&state)?;
    let norm = normalize_rel_str(&rel_path);
    state.ignore_set.ignore_for(&norm, Duration::from_millis(600));
    move_to_trash(&vault_root, &norm)?;
    rescan_and_store(&app, &state, &vault_root)
}

#[tauri::command]
pub fn search_notes(state: State<AppState>, query: String) -> Result<Vec<SearchHit>, String> {
    let vault_root = current_vault_root(&state)?;
    let index = {
        let guard = state
            .vault_index
            .lock()
            .map_err(|_| "Vault index mutex poisoned".to_string())?;
        match guard.clone() {
            Some(i) => i,
            None => scan_vault(&vault_root)?,
        }
    };
    Ok(search_vault_notes(&vault_root, &index, &query))
}

#[tauri::command]
pub fn save_attachment(
    app: AppHandle,
    state: State<AppState>,
    file_name: String,
    bytes: Option<Vec<u8>>,
    bytes_base64: Option<String>,
) -> Result<String, String> {
    let payload = resolve_payload_bytes(bytes, bytes_base64)?;
    let vault_root = current_vault_root(&state)?;
    let safe_name: String = file_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed_name = safe_name.trim_matches('.').trim_end_matches(' ');
    let base_name = if trimmed_name.is_empty() {
        format!("attachment_{}.bin", now_ms())
    } else {
        safe_name.trim_end_matches(['.', ' ']).to_string()
    };
    let mut candidate = format!("attachments/{base_name}");
    if resolve_vault_path(&vault_root, &candidate)?.exists() {
        candidate = format!("attachments/{}_{}", now_ms(), base_name);
    }

    let abs = resolve_vault_path(&vault_root, &candidate)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create attachments dir: {e}"))?;
    }
    state
        .ignore_set
        .ignore_for(&candidate, Duration::from_millis(600));
    fs::write(&abs, &payload).map_err(|e| format!("Failed to write attachment: {e}"))?;
    rescan_and_store(&app, &state, &vault_root)?;
    Ok(candidate)
}

#[tauri::command]
pub fn read_vault_binary(
    state: State<AppState>,
    rel_path: String,
) -> Result<tauri::ipc::Response, String> {
    let vault_root = current_vault_root(&state)?;
    let abs = resolve_vault_path(&vault_root, &rel_path)?;
    let data = fs::read(&abs).map_err(|e| format!("Failed to read binary {rel_path}: {e}"))?;
    Ok(tauri::ipc::Response::new(data))
}

#[tauri::command]
pub fn save_binary_file(
    app: AppHandle,
    state: State<AppState>,
    rel_path: String,
    bytes: Option<Vec<u8>>,
    bytes_base64: Option<String>,
) -> Result<String, String> {
    let payload = resolve_payload_bytes(bytes, bytes_base64)?;
    let vault_root = current_vault_root(&state)?;
    let norm = normalize_rel_str(&rel_path);
    let abs = resolve_vault_path(&vault_root, &norm)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dirs: {e}"))?;
    }
    state.ignore_set.ignore_for(&norm, Duration::from_millis(600));
    fs::write(&abs, &payload).map_err(|e| format!("Failed to write binary {norm}: {e}"))?;
    rescan_and_store(&app, &state, &vault_root)?;
    Ok(norm)
}

#[tauri::command]
pub fn save_exported_pdf(
    app: AppHandle,
    state: State<AppState>,
    file_name: String,
    bytes: Option<Vec<u8>>,
    bytes_base64: Option<String>,
    target_path: Option<String>,
) -> Result<String, String> {
    let payload = resolve_payload_bytes(bytes, bytes_base64)?;
    if let Some(custom) = target_path.filter(|s| !s.trim().is_empty()) {
        let abs = PathBuf::from(&custom);
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create export dir: {e}"))?;
        }
        fs::write(&abs, &payload).map_err(|e| format!("Failed to write PDF to {custom}: {e}"))?;
        return Ok(custom);
    }

    let vault_root = current_vault_root(&state)?;
    let safe: String = file_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = safe.trim_matches([' ', '.']);
    let stem = trimmed
        .strip_suffix(".pdf")
        .or_else(|| trimmed.strip_suffix(".PDF"))
        .unwrap_or(trimmed)
        .trim_end_matches([' ', '.']);
    let pdf_name = if stem.is_empty() {
        format!("LocalNotes_{}.pdf", now_ms())
    } else {
        format!("{stem}.pdf")
    };
    let rel = format!("exports/{pdf_name}");
    let abs = resolve_vault_path(&vault_root, &rel)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create exports dir: {e}"))?;
    }
    state.ignore_set.ignore_for(&rel, Duration::from_millis(600));
    fs::write(&abs, &payload).map_err(|e| format!("Failed to write exported PDF: {e}"))?;
    rescan_and_store(&app, &state, &vault_root)?;
    Ok(abs.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn get_reading_progress(
    state: State<AppState>,
) -> Result<HashMap<String, ReadingProgress>, String> {
    let _guard = state
        .reading_progress_lock
        .lock()
        .map_err(|_| "Reading progress mutex poisoned".to_string())?;
    let vault_root = current_vault_root(&state)?;
    let path = vault_root.join(".localnotes").join("reading_progress.json");
    match fs::read_to_string(&path) {
        Ok(raw) => Ok(serde_json::from_str(&raw).unwrap_or_default()),
        Err(_) => Ok(HashMap::new()),
    }
}

#[tauri::command]
pub fn save_reading_progress(
    state: State<AppState>,
    rel_path: String,
    progress: ReadingProgress,
) -> Result<(), String> {
    let _guard = state
        .reading_progress_lock
        .lock()
        .map_err(|_| "Reading progress mutex poisoned".to_string())?;
    let vault_root = current_vault_root(&state)?;
    ensure_vault_structure(&vault_root)?;
    let path = vault_root.join(".localnotes").join("reading_progress.json");
    let tmp_path = vault_root.join(".localnotes").join("reading_progress.json.tmp");
    let mut map: HashMap<String, ReadingProgress> = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    map.insert(normalize_rel_str(&rel_path), progress);
    let json = serde_json::to_string_pretty(&map)
        .map_err(|e| format!("Failed to serialize reading_progress.json: {e}"))?;
    fs::write(&tmp_path, json).map_err(|e| format!("Failed to write reading_progress.json: {e}"))?;
    fs::rename(&tmp_path, &path).map_err(|e| format!("Failed to commit reading_progress.json: {e}"))
}

#[tauri::command]
pub fn open_with_system_app(state: State<AppState>, rel_path: String) -> Result<(), String> {
    let vault_root = current_vault_root(&state)?;
    let abs = resolve_vault_path(&vault_root, &rel_path)?;
    if !abs.exists() {
        return Err(format!("Файл не найден: {rel_path}"));
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &abs.to_string_lossy()])
            .spawn()
            .map_err(|e| format!("Не удалось открыть файл: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&abs)
            .spawn()
            .map_err(|e| format!("Не удалось открыть файл: {e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&abs)
            .spawn()
            .map_err(|e| format!("Не удалось открыть файл: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "android")]
    {
        Err(format!(
            "Файл сохранён в хранилище: {}. Откройте его через системный файловый менеджер.",
            abs.to_string_lossy()
        ))
    }
}

async fn build_device_info(state: &State<'_, AppState>) -> Result<DeviceInfo, String> {
    let (_, identity) = state.wait_core_ready().await?;
    let port = *state
        .listen_port
        .lock()
        .map_err(|_| "Port mutex poisoned".to_string())?;
    let local_ip = get_local_ipv4();
    let local_addr = local_ip
        .as_ref()
        .filter(|_| port > 0)
        .map(|ip| format!("{ip}:{port}"));

    Ok(DeviceInfo {
        device_id: identity.device_id.clone(),
        device_name: identity.device_name.clone(),
        cert_fingerprint: identity.cert_fingerprint.clone(),
        cert_fp_short: short_fingerprint(&identity.cert_fingerprint),
        listen_port: port,
        local_ip,
        local_addr,
    })
}

#[tauri::command]
pub async fn get_device_info(state: State<'_, AppState>) -> Result<DeviceInfo, String> {
    build_device_info(&state).await
}

#[tauri::command]
pub async fn get_sync_info(state: State<'_, AppState>) -> Result<DeviceInfo, String> {
    build_device_info(&state).await
}

#[tauri::command]
pub fn get_discovered_peers(state: State<AppState>) -> Result<Vec<DiscoveredPeer>, String> {
    let guard = state
        .discovered_peers
        .lock()
        .map_err(|_| "Discovered peers mutex poisoned".to_string())?;
    let mut list: Vec<DiscoveredPeer> = guard.values().cloned().collect();
    list.sort_by(|a, b| a.device_name.cmp(&b.device_name));
    Ok(list)
}

#[tauri::command]
pub async fn get_paired_peers(state: State<'_, AppState>) -> Result<Vec<PairedPeer>, String> {
    let (app_data_dir, _) = state.wait_core_ready().await?;
    Ok(load_paired_peers(app_data_dir))
}

#[tauri::command]
pub async fn remove_paired_peer(
    state: State<'_, AppState>,
    device_id: String,
) -> Result<Vec<PairedPeer>, String> {
    let (app_data_dir, _) = state.wait_core_ready().await?;
    remove_paired_peer_from_disk(app_data_dir, &device_id)
}

#[tauri::command]
pub fn generate_pairing_pin(state: State<AppState>) -> PinSession {
    state.pairing.generate_pin()
}

#[tauri::command]
pub fn cancel_pairing_pin(state: State<AppState>) {
    state.pairing.cancel();
}

async fn trigger_post_pair_sync(
    app: &AppHandle,
    state: &State<'_, AppState>,
    paired: &PairedPeer,
    host: &str,
    port: u16,
) {
    let Ok((app_data_dir, identity)) = state.wait_core_ready().await else {
        return;
    };
    let vault_root_opt = state.vault_path.lock().ok().and_then(|g| g.clone());
    if let Some(vault_root) = vault_root_opt {
        if let Ok(sync_res) = sync_with_peer(
            identity,
            app_data_dir,
            &vault_root,
            &state.ignore_set,
            paired,
            host,
            port,
        )
        .await
        {
            if let Ok(new_idx) = scan_vault(&vault_root) {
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
    }
}

#[tauri::command]
pub async fn pair_with_peer(
    app: AppHandle,
    state: State<'_, AppState>,
    host: String,
    port: u16,
    cert_fp_short: String,
    pin: String,
) -> Result<PairedPeer, String> {
    let (app_data_dir, identity) = state.wait_core_ready().await?;
    let paired =
        pair_with_peer_over_wss(identity, &host, port, &cert_fp_short, &pin).await?;
    upsert_paired_peer(app_data_dir, paired.clone())?;
    let _ = app.emit("pairing-completed", &paired);

    trigger_post_pair_sync(&app, &state, &paired, &host, port).await;
    Ok(paired)
}

#[tauri::command]
pub async fn pair_manual_peer(
    app: AppHandle,
    state: State<'_, AppState>,
    host_port: String,
    pin: String,
) -> Result<PairedPeer, String> {
    let (app_data_dir, identity) = state.wait_core_ready().await?;
    let (host, port) = parse_host_port(&host_port)?;
    let paired = pair_manual_peer_over_wss(identity, &host, port, &pin).await?;
    upsert_paired_peer(app_data_dir, paired.clone())?;
    let _ = app.emit("pairing-completed", &paired);

    trigger_post_pair_sync(&app, &state, &paired, &host, port).await;
    Ok(paired)
}

#[tauri::command]
pub async fn sync_now(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<SyncResult>, String> {
    let (app_data_dir, identity) = state.wait_core_ready().await?;
    let vault_root = current_vault_root(&state)?;
    let paired_peers = load_paired_peers(app_data_dir);
    let discovered_map = state
        .discovered_peers
        .lock()
        .map_err(|_| "Discovered peers mutex poisoned".to_string())?
        .clone();

    let mut results = Vec::new();
    let mut errors = Vec::new();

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

        match sync_with_peer(
            identity,
            app_data_dir,
            &vault_root,
            &state.ignore_set,
            &peer,
            &host,
            port,
        )
        .await
        {
            Ok(res) => results.push(res),
            Err(e) => errors.push(format!("{}: {e}", peer.device_name)),
        }
    }

    let index = scan_vault(&vault_root)?;
    if let Ok(mut idx_guard) = state.vault_index.lock() {
        *idx_guard = Some(index.clone());
    }
    let _ = app.emit("vault-changed", &index);

    if !errors.is_empty() && results.is_empty() {
        return Err(errors.join("; "));
    }

    Ok(results)
}

#[tauri::command]
pub fn get_app_version(app: AppHandle) -> String {
    crate::updater::normalize_version(&app.package_info().version.to_string())
}

#[tauri::command]
pub async fn check_for_app_update(app: AppHandle) -> Result<crate::updater::UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    crate::updater::check_for_release(&current).await
}

#[tauri::command]
pub fn parse_github_release_json(
    app: AppHandle,
    json: String,
) -> Result<crate::updater::UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    crate::updater::parse_github_release_raw(&json, &current)
}

#[tauri::command]
pub async fn download_app_update(
    app: AppHandle,
    state: State<'_, AppState>,
    download_url: String,
    asset_name: String,
    version: String,
    expected_size: u64,
) -> Result<String, String> {
    crate::updater::download_update_installer(
        &app,
        &state,
        &download_url,
        &asset_name,
        &version,
        expected_size,
    )
    .await
}

#[tauri::command]
pub fn install_downloaded_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    crate::updater::install_downloaded_update(&app, &state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::generate_device_identity;
    use std::sync::Arc;

    #[test]
    fn test_resolve_vault_path_input_variants() {
        let default_dir = PathBuf::from("/data/user/0/com.localnotes.app/files/LocalNotesVault");

        assert_eq!(
            resolve_vault_path_input(&default_dir, DEFAULT_VAULT_SENTINEL).unwrap(),
            default_dir
        );
        assert_eq!(
            resolve_vault_path_input(&default_dir, "/storage/emulated/0/Documents/MyNotes")
                .unwrap(),
            PathBuf::from("/storage/emulated/0/Documents/MyNotes")
        );
        assert!(
            resolve_vault_path_input(
                &default_dir,
                "content://com.android.externalstorage.documents/tree/primary:Notes"
            )
            .is_err()
        );
        assert!(resolve_vault_path_input(&default_dir, "   ").is_err());
    }

    #[tokio::test]
    async fn test_app_state_wait_bootstrap_ready_synchronizes() {
        let state = Arc::new(AppState::new());
        let state_bg = state.clone();

        let waiter = tokio::spawn(async move { state.wait_bootstrap_ready().await });
        tokio::task::yield_now().await;

        let id = generate_device_identity(Some("TestNode".to_string())).unwrap();
        let _ = state_bg.app_data_dir.set(PathBuf::from("/tmp/localnotes-test"));
        let _ = state_bg.android_document_dir.set(None);
        let _ = state_bg.identity.set(id);
        state_bg.mark_core_ready();
        state_bg.mark_bootstrap_done();

        let res = waiter.await.unwrap();
        assert!(res.is_ok());
    }

    #[tokio::test]
    async fn test_app_state_wait_core_ready_propagates_init_error() {
        let state = Arc::new(AppState::new());
        let state_bg = state.clone();

        let waiter = tokio::spawn(async move { state.wait_bootstrap_ready().await });
        tokio::task::yield_now().await;

        state_bg.mark_core_error("simulated init error".to_string());

        let res = waiter.await.unwrap();
        assert_eq!(res.unwrap_err(), "simulated init error");
    }
}
