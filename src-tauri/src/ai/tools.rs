use crate::vault::scanner::{scan_vault, search_vault_notes};
use crate::vault::watcher::IgnoreWatcherSet;
use crate::vault::{
    is_ignored_system_rel, move_to_trash, normalize_rel_str, resolve_vault_path,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use std::time::Duration;

const MAX_READ_CHARS: usize = 32_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiActionCard {
    pub kind: String, // "created" | "edited" | "deleted"
    pub path: String,
    pub summary: String,
}

pub fn tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "type": "function",
            "function": {
                "name": "list_notes",
                "description": "Возвращает список папок и Markdown-заметок (.md) в текущем хранилище Vault (исключая скрытые системные папки с точкой).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "folder": {
                            "type": "string",
                            "description": "Необязательный относительный путь папки для фильтрации, например 'Учеба'."
                        }
                    },
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "search_notes",
                "description": "Поиск по названиям, тегам и тексту заметок в текущем хранилище Vault.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "Поисковый запрос (ключевые слова или #тег)."
                        }
                    },
                    "required": ["query"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "read_note",
                "description": "Читает содержимое указанной Markdown-заметки в текущем Vault.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {
                            "type": "string",
                            "description": "Относительный путь заметки, например 'Учеба/Конспект.md'."
                        }
                    },
                    "required": ["path"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "create_note",
                "description": "Создаёт новую Markdown-заметку (.md) в текущем Vault (автоматически добавляет .md и создаёт вложенные папки).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {
                            "type": "string",
                            "description": "Относительный путь новой заметки, например 'Идеи/План.md'."
                        },
                        "content": {
                            "type": "string",
                            "description": "Полный Markdown-текст новой заметки."
                        }
                    },
                    "required": ["path", "content"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "edit_note",
                "description": "Редактирует существующую Markdown-заметку: полная замена текста, добавление в конец или замена фрагмента.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {
                            "type": "string",
                            "description": "Относительный путь заметки, например 'Welcome.md'."
                        },
                        "mode": {
                            "type": "string",
                            "enum": ["replace_all", "append", "replace_snippet"],
                            "description": "Режим редактирования: replace_all, append или replace_snippet."
                        },
                        "content": {
                            "type": "string",
                            "description": "Новый текст (или добавляемый блок / замена фрагмента)."
                        },
                        "target_snippet": {
                            "type": "string",
                            "description": "Точный фрагмент для замены (обязателен при mode = 'replace_snippet')."
                        }
                    },
                    "required": ["path", "mode", "content"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "delete_note",
                "description": "Безопасно удаляет заметку, перемещая её в корзину .localnotes/trash/ (может запросить подтверждение пользователя).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {
                            "type": "string",
                            "description": "Относительный путь удаляемой заметки."
                        }
                    },
                    "required": ["path"],
                    "additionalProperties": false
                }
            }
        }),
    ]
}

pub fn normalize_md_path(raw: &str) -> String {
    let norm = normalize_rel_str(raw);
    if norm.is_empty() {
        return norm;
    }
    if norm.to_ascii_lowercase().ends_with(".md") {
        norm
    } else {
        format!("{norm}.md")
    }
}

pub fn exec_list_notes(vault_root: &Path, folder: Option<&str>) -> Result<Value, String> {
    let index = scan_vault(vault_root)?;
    let filter_folder = folder
        .map(normalize_rel_str)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    let mut folders: Vec<String> = Vec::new();
    let mut notes: Vec<Value> = Vec::new();

    fn collect_dirs(
        nodes: &[crate::vault::FileNode],
        filter: &Option<String>,
        out: &mut Vec<String>,
    ) {
        for n in nodes {
            if is_ignored_system_rel(&n.rel_path) {
                continue;
            }
            if n.is_dir {
                let lower = n.rel_path.to_ascii_lowercase();
                let matches = match filter {
                    Some(prefix) => lower == *prefix || lower.starts_with(&format!("{prefix}/")),
                    None => true,
                };
                if matches {
                    out.push(n.rel_path.clone());
                }
                if let Some(ref children) = n.children {
                    collect_dirs(children, filter, out);
                }
            }
        }
    }

    collect_dirs(&index.tree, &filter_folder, &mut folders);

    for n in &index.notes {
        if is_ignored_system_rel(&n.rel_path) {
            continue;
        }
        if !n.rel_path.to_ascii_lowercase().ends_with(".md") {
            continue;
        }
        if let Some(ref prefix) = filter_folder {
            let lower = n.rel_path.to_ascii_lowercase();
            if !(lower == *prefix || lower.starts_with(&format!("{prefix}/"))) {
                continue;
            }
        }
        notes.push(json!({
            "path": n.rel_path,
            "title": n.title,
            "tags": n.tags,
        }));
    }

    Ok(json!({
        "vault_name": index.vault_name,
        "folders": folders,
        "notes": notes,
        "total_notes": notes.len()
    }))
}

pub fn exec_search_notes(vault_root: &Path, query: &str) -> Result<Value, String> {
    let index = scan_vault(vault_root)?;
    let hits = search_vault_notes(vault_root, &index, query);
    let trimmed: Vec<Value> = hits
        .into_iter()
        .filter(|h| !is_ignored_system_rel(&h.rel_path))
        .take(20)
        .map(|h| {
            json!({
                "path": h.rel_path,
                "title": h.title,
                "score": h.score,
                "matched_line": h.matched_line,
                "line_number": h.line_number,
            })
        })
        .collect();
    Ok(json!({
        "query": query,
        "hits": trimmed,
        "count": trimmed.len(),
    }))
}

pub fn exec_read_note(vault_root: &Path, raw_path: &str) -> Result<Value, String> {
    let norm = normalize_rel_str(raw_path);
    let abs = resolve_vault_path(vault_root, &norm).or_else(|_| {
        let with_md = normalize_md_path(raw_path);
        resolve_vault_path(vault_root, &with_md)
    })?;

    let (actual_path, abs_path) = if abs.is_file() {
        (norm, abs)
    } else {
        let with_md = normalize_md_path(raw_path);
        let alt = resolve_vault_path(vault_root, &with_md)?;
        if alt.is_file() {
            (with_md, alt)
        } else {
            return Err(format!("Заметка не найдена: {raw_path}"));
        }
    };

    let content = fs::read_to_string(&abs_path)
        .map_err(|e| format!("Не удалось прочитать {actual_path}: {e}"))?;

    let truncated = content.chars().count() > MAX_READ_CHARS;
    let body: String = if truncated {
        let mut s: String = content.chars().take(MAX_READ_CHARS).collect();
        s.push_str("\n\n[...текст обрезан из-за большого размера...]");
        s
    } else {
        content
    };

    Ok(json!({
        "path": actual_path,
        "content": body,
        "truncated": truncated,
    }))
}

pub fn exec_create_note(
    vault_root: &Path,
    ignore_set: &IgnoreWatcherSet,
    raw_path: &str,
    content: &str,
) -> Result<(String, AiActionCard), String> {
    let norm = normalize_md_path(raw_path);
    if norm.is_empty() || is_ignored_system_rel(&norm) {
        return Err("Некорректный путь заметки".to_string());
    }
    let abs = resolve_vault_path(vault_root, &norm)?;
    if abs.exists() {
        return Err(format!(
            "Заметка уже существует: {norm}. Используйте edit_note для редактирования."
        ));
    }
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Не удалось создать папки для {norm}: {e}"))?;
    }
    ignore_set.ignore_for(&norm, Duration::from_millis(800));
    fs::write(&abs, content.as_bytes())
        .map_err(|e| format!("Не удалось записать заметку {norm}: {e}"))?;

    let card = AiActionCard {
        kind: "created".to_string(),
        path: norm.clone(),
        summary: format!("Создана заметка: {norm}"),
    };
    Ok((norm, card))
}

pub fn exec_edit_note(
    vault_root: &Path,
    ignore_set: &IgnoreWatcherSet,
    raw_path: &str,
    mode: &str,
    content: &str,
    target_snippet: Option<&str>,
) -> Result<(String, AiActionCard), String> {
    let norm = normalize_md_path(raw_path);
    if norm.is_empty() || is_ignored_system_rel(&norm) {
        return Err("Некорректный путь заметки".to_string());
    }
    let abs = resolve_vault_path(vault_root, &norm)?;
    if !abs.is_file() {
        return Err(format!("Заметка не найдена: {norm}"));
    }

    let existing = fs::read_to_string(&abs)
        .map_err(|e| format!("Не удалось прочитать {norm}: {e}"))?;

    let next_content = match mode {
        "replace_all" => content.to_string(),
        "append" => {
            if existing.trim_end().is_empty() {
                content.to_string()
            } else {
                format!("{}\n\n{}", existing.trim_end(), content)
            }
        }
        "replace_snippet" => {
            let needle = target_snippet
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "Для режима replace_snippet необходимо передать параметр target_snippet.".to_string()
                })?;
            if !existing.contains(needle) {
                return Err(format!(
                    "Фрагмент target_snippet не найден в заметке {norm}."
                ));
            }
            existing.replacen(needle, content, 1)
        }
        other => {
            return Err(format!(
                "Неизвестный режим редактирования '{other}'. Используйте replace_all, append или replace_snippet."
            ));
        }
    };

    ignore_set.ignore_for(&norm, Duration::from_millis(800));
    fs::write(&abs, next_content.as_bytes())
        .map_err(|e| format!("Не удалось сохранить изменения в {norm}: {e}"))?;

    let card = AiActionCard {
        kind: "edited".to_string(),
        path: norm.clone(),
        summary: format!("Обновлена заметка: {norm}"),
    };
    Ok((norm, card))
}

pub fn exec_delete_note(
    vault_root: &Path,
    ignore_set: &IgnoreWatcherSet,
    raw_path: &str,
) -> Result<(String, AiActionCard), String> {
    let norm = normalize_rel_str(raw_path);
    if norm.is_empty() || is_ignored_system_rel(&norm) {
        return Err("Некорректный путь удаляемой заметки".to_string());
    }
    let abs = resolve_vault_path(vault_root, &norm)?;
    let target_norm = if abs.exists() {
        norm
    } else {
        let with_md = normalize_md_path(raw_path);
        let alt = resolve_vault_path(vault_root, &with_md)?;
        if alt.exists() {
            with_md
        } else {
            return Err(format!("Заметка не найдена: {raw_path}"));
        }
    };

    ignore_set.ignore_for(&target_norm, Duration::from_millis(800));
    move_to_trash(vault_root, &target_norm)?;

    let card = AiActionCard {
        kind: "deleted".to_string(),
        path: target_norm.clone(),
        summary: format!("Перемещено в корзину: {target_norm}"),
    };
    Ok((target_norm, card))
}
