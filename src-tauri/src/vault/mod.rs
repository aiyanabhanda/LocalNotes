pub mod scanner;
pub mod watcher;

use crate::config::now_ms;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileNode {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub is_markdown: bool,
    pub is_conflict: bool,
    pub size: u64,
    pub modified_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<FileNode>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteMeta {
    pub rel_path: String,
    pub title: String,
    pub sha256: String,
    pub modified_ms: u64,
    pub size: u64,
    pub links: Vec<String>,
    pub tags: Vec<String>,
    pub snippet: String,
    pub is_conflict: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BacklinkItem {
    pub source_path: String,
    pub source_title: String,
    pub line_number: usize,
    pub context: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultIndex {
    pub vault_path: String,
    pub vault_name: String,
    pub tree: Vec<FileNode>,
    pub notes: Vec<NoteMeta>,
    pub backlinks: HashMap<String, Vec<BacklinkItem>>,
    pub all_tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub rel_path: String,
    pub title: String,
    pub score: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_line: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_number: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StateEntry {
    pub rel_path: String,
    pub sha256: String,
    #[serde(default)]
    pub last_synced_sha256: Option<String>,
    pub updated_at_ms: u64,
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct VaultSyncState {
    pub entries: HashMap<String, StateEntry>,
}

pub fn normalize_rel_path(path: &Path) -> String {
    path.components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

pub fn normalize_rel_str(raw: &str) -> String {
    raw.replace('\\', "/")
        .trim_start_matches("./")
        .trim_matches('/')
        .to_string()
}

pub fn is_hidden_dot_name(name: &str) -> bool {
    name.starts_with('.')
}

pub fn is_syncable_reading_progress(rel_path: &str) -> bool {
    normalize_rel_str(rel_path) == ".localnotes/reading_progress.json"
}

pub fn is_ignored_system_rel(rel_path: &str) -> bool {
    let norm = normalize_rel_str(rel_path);
    if norm.is_empty() {
        return true;
    }
    norm.split('/').any(|seg| seg.starts_with('.'))
}

pub fn resolve_vault_path(vault_root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let cleaned = rel_path.replace('\\', "/");
    if cleaned.trim().is_empty() {
        return Err("Empty relative path".to_string());
    }
    if cleaned.contains('\0') {
        return Err("Invalid null byte in path".to_string());
    }
    let allow_reading_progress = is_syncable_reading_progress(&cleaned);
    let p = Path::new(&cleaned);
    let mut normalized_parts = Vec::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => {
                let seg_str = seg.to_string_lossy();
                if seg_str == ".localnotes" && !allow_reading_progress {
                    return Err("Access to .localnotes system directory is forbidden".to_string());
                }
                normalized_parts.push(seg_str.into_owned());
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Unsafe path rejected: {rel_path}"));
            }
        }
    }
    if normalized_parts.is_empty() {
        return Err("Empty relative path".to_string());
    }
    let mut out = vault_root.to_path_buf();
    for part in normalized_parts {
        out.push(part);
    }
    Ok(out)
}

pub fn ensure_vault_structure(vault_root: &Path) -> Result<(), String> {
    fs::create_dir_all(vault_root).map_err(|e| format!("Failed to create vault dir: {e}"))?;
    fs::create_dir_all(vault_root.join(".localnotes").join("trash"))
        .map_err(|e| format!("Failed to create .localnotes/trash: {e}"))?;
    fs::create_dir_all(vault_root.join("attachments"))
        .map_err(|e| format!("Failed to create attachments dir: {e}"))?;
    Ok(())
}

pub fn state_file_path(vault_root: &Path) -> PathBuf {
    vault_root.join(".localnotes").join("state.json")
}

pub fn load_sync_state(vault_root: &Path) -> VaultSyncState {
    let path = state_file_path(vault_root);
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => VaultSyncState::default(),
    }
}

pub fn save_sync_state(vault_root: &Path, state: &VaultSyncState) -> Result<(), String> {
    ensure_vault_structure(vault_root)?;
    let path = state_file_path(vault_root);
    let json = serde_json::to_string_pretty(state)
        .map_err(|e| format!("Failed to serialize state.json: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Failed to write state.json: {e}"))
}

pub fn move_to_trash(vault_root: &Path, rel_path: &str) -> Result<(), String> {
    ensure_vault_structure(vault_root)?;
    let norm = normalize_rel_str(rel_path);
    let abs = resolve_vault_path(vault_root, &norm)?;
    if !abs.exists() {
        return Ok(());
    }

    let ts = now_ms();
    let flattened = norm.replace('/', "__");
    let trash_target = vault_root
        .join(".localnotes")
        .join("trash")
        .join(format!("{ts}_{flattened}"));

    if fs::rename(&abs, &trash_target).is_err() {
        if abs.is_dir() {
            copy_dir_recursive(&abs, &trash_target)?;
            fs::remove_dir_all(&abs).map_err(|e| format!("Failed to remove dir: {e}"))?;
        } else {
            fs::copy(&abs, &trash_target).map_err(|e| format!("Failed to copy to trash: {e}"))?;
            fs::remove_file(&abs).map_err(|e| format!("Failed to remove file: {e}"))?;
        }
    }

    let mut state = load_sync_state(vault_root);
    let prefix = format!("{norm}/");
    for (k, entry) in state.entries.iter_mut() {
        if k == &norm || k.starts_with(&prefix) {
            entry.deleted = true;
            entry.updated_at_ms = ts;
        }
    }
    save_sync_state(vault_root, &state)?;
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Failed to create dir {dst:?}: {e}"))?;
    let entries = fs::read_dir(src).map_err(|e| format!("Failed to read dir {src:?}: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            fs::copy(&src_path, &dst_path)
                .map_err(|e| format!("Failed to copy {src_path:?}: {e}"))?;
        }
    }
    Ok(())
}

pub fn generate_welcome_notes(vault_root: &Path) -> Result<(), String> {
    ensure_vault_structure(vault_root)?;

    let welcome_path = vault_root.join("Welcome.md");
    if !welcome_path.exists() {
        let welcome = r#"# Добро пожаловать в LocalNotes

LocalNotes — это быстрый, полностью автономный редактор заметок в формате Markdown с прямой **P2P-синхронизацией по локальной Wi-Fi сети** (LAN) без облачных серверов.

## Основные возможности

- Все заметки хранятся как обычные `.md` файлы в кодировке UTF-8 прямо на вашем диске.
- Поддержка двунаправленных вики-ссылок: перейдите в [[Shortcuts & Sync]] чтобы узнать о горячих клавишах и синхронизации.
- Нажмите `Ctrl/Cmd + O`, чтобы открыть быстрый поиск (Quick Switcher), или введите `[[` в редакторе для автодополнения заметок.
- Откройте **Граф связей** на левой панели или в шапке вкладок, чтобы увидеть карту ваших идей.

## Чеклист первого запуска

- [x] Создать или открыть папку Vault
- [ ] Создать новую заметку с помощью `Ctrl/Cmd + N`
- [ ] Попробовать [[Shortcuts & Sync]] и настроить сопряжение по PIN в локальной сети
- [ ] Проверить панель **Backlinks** справа

#welcome #getting-started #localfirst
"#;
        fs::write(&welcome_path, welcome)
            .map_err(|e| format!("Failed to write Welcome.md: {e}"))?;
    }

    let shortcuts_path = vault_root.join("Shortcuts & Sync.md");
    if !shortcuts_path.exists() {
        let shortcuts = r#"# Горячие клавиши и LAN-синхронизация

Эта заметка связана с [[Welcome]] и демонстрирует работу **Live Preview** и графа связей.

## Горячие клавиши

- `Ctrl/Cmd + O` — Quick Switcher (поиск по названиям и тексту)
- `Ctrl/Cmd + N` — создать новую заметку
- `Ctrl/Cmd + W` — закрыть текущую вкладку
- `Ctrl/Cmd + S` — принудительно сохранить и запустить LAN-синхронизацию
- `Ctrl/Cmd + Click` (или клик в режиме Live Preview) — перейти по [[вики-ссылке]]

## Как работает Wi-Fi P2P синхронизация

1. Приложения автоматически находят друг друга в локальной сети через **mDNS** (`_localnotes._tcp.local.`).
2. Соединение защищено **TLS (WSS)** с самоподписанными сертификатами и проверкой SHA-256 отпечатка.
3. Новое устройство привязывается одноразовым **6-значным PIN-кодом** (действует 120 секунд).
4. При одновременном редактировании одной заметки данные никогда не теряются: более старая версия сохраняется рядом как `*.conflict-*.md`.

#sync #shortcuts #p2p
"#;
        fs::write(&shortcuts_path, shortcuts)
            .map_err(|e| format!("Failed to write Shortcuts & Sync.md: {e}"))?;
    }

    Ok(())
}
