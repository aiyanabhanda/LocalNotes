use crate::vault::scanner::scan_vault;
use crate::vault::{is_ignored_system_rel, normalize_rel_path};
use crate::AppState;
use notify::RecursiveMode;
use notify_debouncer_mini::{new_debouncer, DebouncedEventKind, Debouncer};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Default)]
pub struct IgnoreWatcherSet {
    entries: Arc<Mutex<HashMap<String, Instant>>>,
}

impl IgnoreWatcherSet {
    pub fn ignore_for(&self, rel_path: &str, duration: Duration) {
        let norm = rel_path.replace('\\', "/").trim_matches('/').to_lowercase();
        if norm.is_empty() {
            return;
        }
        if let Ok(mut map) = self.entries.lock() {
            let now = Instant::now();
            map.retain(|_, exp| *exp > now);
            map.insert(norm, now + duration);
        }
    }

    pub fn is_ignored(&self, rel_path: &str) -> bool {
        let norm = rel_path.replace('\\', "/").trim_matches('/').to_lowercase();
        if let Ok(mut map) = self.entries.lock() {
            let now = Instant::now();
            map.retain(|_, exp| *exp > now);
            if let Some(exp) = map.get(&norm) {
                return *exp > now;
            }
        }
        false
    }
}

pub struct VaultWatcher {
    _debouncer: Debouncer<notify::RecommendedWatcher>,
}

pub fn start_vault_watcher(
    app_handle: AppHandle,
    vault_root: PathBuf,
    ignore_set: IgnoreWatcherSet,
) -> Result<VaultWatcher, String> {
    let root_clone = vault_root.clone();
    let mut debouncer = new_debouncer(
        Duration::from_millis(300),
        move |res: notify_debouncer_mini::DebounceEventResult| {
            let events = match res {
                Ok(ev) => ev,
                Err(_) => return,
            };

            let mut changed_paths = Vec::new();
            for ev in events {
                if ev.kind != DebouncedEventKind::Any {
                    continue;
                }
                let rel = match ev.path.strip_prefix(&root_clone) {
                    Ok(r) => normalize_rel_path(r),
                    Err(_) => continue,
                };
                if rel.is_empty() || is_ignored_system_rel(&rel) {
                    continue;
                }
                if ignore_set.is_ignored(&rel) {
                    continue;
                }
                if !changed_paths.contains(&rel) {
                    changed_paths.push(rel);
                }
            }

            if changed_paths.is_empty() {
                return;
            }

            if let Ok(new_index) = scan_vault(&root_clone) {
                let state = app_handle.state::<AppState>();
                if let Ok(mut idx_guard) = state.vault_index.lock() {
                    *idx_guard = Some(new_index.clone());
                }
                let _ = app_handle.emit("vault-changed", &new_index);
                let _ = app_handle.emit("file-updated", &changed_paths);
            }
        },
    )
    .map_err(|e| format!("Failed to create debounced watcher: {e}"))?;

    debouncer
        .watcher()
        .watch(&vault_root, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed to watch vault dir: {e}"))?;

    Ok(VaultWatcher {
        _debouncer: debouncer,
    })
}
