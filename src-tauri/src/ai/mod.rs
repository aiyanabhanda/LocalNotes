pub mod client;
pub mod config;
pub mod tools;

use crate::ai::client::{
    resolve_provider_request, send_chat_completion, strip_extra_content_from_messages,
    CompletionError,
};
use crate::ai::config::{
    load_ai_config, resolve_input_profile_with_saved, save_ai_config, upsert_profile_in_config,
    AiConfigPublic, AiProfileInput,
};
use crate::ai::tools::{
    exec_create_note, exec_delete_note, exec_edit_note, exec_list_notes, exec_read_note,
    exec_search_notes, normalize_md_path, tool_definitions, AiActionCard,
};
use crate::vault::scanner::scan_vault;
use crate::vault::{normalize_rel_str, resolve_vault_path};
use crate::AppState;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

const MAX_TOOL_STEPS: usize = 6;

#[derive(Debug, Clone)]
pub struct PendingAiAction {
    pub action_id: String,
    pub kind: String,
    pub path: String,
}

#[derive(Default)]
pub struct PendingActionStore {
    inner: Mutex<HashMap<String, PendingAiAction>>,
}

impl PendingActionStore {
    pub fn insert(&self, action: PendingAiAction) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.insert(action.action_id.clone(), action);
        }
    }

    pub fn take(&self, action_id: &str) -> Option<PendingAiAction> {
        self.inner
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(action_id))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiPendingActionPublic {
    pub action_id: String,
    pub kind: String,
    pub path: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiTestResult {
    pub ok: bool,
    pub message: String,
    pub resolved_model: String,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatHistoryItem {
    pub role: String, // "user" | "assistant"
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiNoteContext {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatRequest {
    #[serde(default)]
    pub profile_id: Option<String>,
    pub message: String,
    #[serde(default)]
    pub history: Vec<AiChatHistoryItem>,
    /// Full OpenAI-compatible prior messages including `tool_calls` (with `extra_content`)
    /// and `tool` responses so multi-turn Gemini 3/3.5 conversations never lose `thought_signature`.
    #[serde(default)]
    pub raw_history: Vec<Value>,
    #[serde(default)]
    pub active_note: Option<AiNoteContext>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatResponse {
    pub reply: String,
    pub action_cards: Vec<AiActionCard>,
    pub pending_actions: Vec<AiPendingActionPublic>,
    pub tools_unsupported_hint: Option<String>,
    pub model_used: String,
    pub profile_name: String,
    /// Full raw OpenAI-compatible conversation history (excluding the system prompt)
    /// to pass back on subsequent turns so `tool_calls` + `extra_content` stay intact.
    #[serde(default)]
    pub raw_messages: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiConfirmResult {
    pub action_id: String,
    pub approved: bool,
    pub path: String,
    pub message: String,
    pub action_card: Option<AiActionCard>,
}

fn current_vault_root_opt(state: &State<'_, AppState>) -> Option<PathBuf> {
    state.vault_path.lock().ok().and_then(|g| g.clone())
}

fn emit_vault_refresh(app: &AppHandle, state: &State<'_, AppState>, vault_root: &PathBuf, changed_paths: &[String]) {
    if let Ok(index) = scan_vault(vault_root) {
        if let Ok(mut idx_guard) = state.vault_index.lock() {
            *idx_guard = Some(index.clone());
        }
        let _ = app.emit("vault-changed", &index);
    }
    if !changed_paths.is_empty() {
        let _ = app.emit("file-updated", changed_paths);
    }
}

#[tauri::command]
pub async fn get_ai_config(state: State<'_, AppState>) -> Result<AiConfigPublic, String> {
    let (app_data_dir, _) = state.wait_core_ready().await?;
    let cfg = load_ai_config(app_data_dir);
    Ok(cfg.to_public())
}

#[tauri::command]
pub async fn save_ai_profile(
    state: State<'_, AppState>,
    profile: AiProfileInput,
) -> Result<AiConfigPublic, String> {
    let (app_data_dir, _) = state.wait_core_ready().await?;
    let mut cfg = load_ai_config(app_data_dir);
    upsert_profile_in_config(&mut cfg, profile)?;
    save_ai_config(app_data_dir, &cfg)?;
    Ok(cfg.to_public())
}

#[tauri::command]
pub async fn delete_ai_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<AiConfigPublic, String> {
    let (app_data_dir, _) = state.wait_core_ready().await?;
    let mut cfg = load_ai_config(app_data_dir);
    cfg.profiles.retain(|p| p.id != profile_id);
    if cfg.active_profile_id.as_deref() == Some(profile_id.as_str()) {
        cfg.active_profile_id = cfg.profiles.first().map(|p| p.id.clone());
    }
    save_ai_config(app_data_dir, &cfg)?;
    Ok(cfg.to_public())
}

#[tauri::command]
pub async fn set_active_ai_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<AiConfigPublic, String> {
    let (app_data_dir, _) = state.wait_core_ready().await?;
    let mut cfg = load_ai_config(app_data_dir);
    if !cfg.profiles.iter().any(|p| p.id == profile_id) {
        return Err("Выбранный профиль ИИ не найден.".to_string());
    }
    cfg.active_profile_id = Some(profile_id);
    save_ai_config(app_data_dir, &cfg)?;
    Ok(cfg.to_public())
}

#[tauri::command]
pub async fn test_ai_connection(
    state: State<'_, AppState>,
    profile: AiProfileInput,
) -> Result<AiTestResult, String> {
    let (app_data_dir, _) = state.wait_core_ready().await?;
    let cfg = load_ai_config(app_data_dir);
    let resolved_profile = resolve_input_profile_with_saved(&cfg, &profile);
    let req_cfg = resolve_provider_request(&resolved_profile)?;

    let started = Instant::now();
    let messages = vec![
        json!({
            "role": "system",
            "content": "Ответь максимально коротко на русском."
        }),
        json!({
            "role": "user",
            "content": "Ответь одним словом: ОК"
        }),
    ];

    match send_chat_completion(&resolved_profile, &messages, None, Some(24), 25).await {
        Ok(reply) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            let sample: String = reply.content.trim().chars().take(48).collect();
            let message = if sample.is_empty() {
                format!(
                    "Подключение успешно ({}, {} мс)",
                    resolved_profile.provider.display_name(),
                    latency_ms
                )
            } else {
                format!(
                    "Подключение успешно ({} мс): «{}»",
                    latency_ms, sample
                )
            };
            Ok(AiTestResult {
                ok: true,
                message,
                resolved_model: req_cfg.effective_model,
                latency_ms,
            })
        }
        Err(CompletionError::ToolsUnsupported(err))
        | Err(CompletionError::InvalidThoughtSignature(err))
        | Err(CompletionError::Other(err)) => {
            Ok(AiTestResult {
                ok: false,
                message: err,
                resolved_model: req_cfg.effective_model,
                latency_ms: started.elapsed().as_millis() as u64,
            })
        }
    }
}

#[tauri::command]
pub async fn ai_chat_send(
    app: AppHandle,
    state: State<'_, AppState>,
    request: AiChatRequest,
) -> Result<AiChatResponse, String> {
    let (app_data_dir, _) = state.wait_core_ready().await?;
    let cfg = load_ai_config(app_data_dir);
    let profile = cfg
        .active_profile(request.profile_id.as_deref())
        .cloned()
        .ok_or_else(|| "Сначала добавьте API-ключ ИИ в настройках ассистента.".to_string())?;

    let req_cfg = resolve_provider_request(&profile)?;
    let vault_root_opt = current_vault_root_opt(&state);

    let mut system_prompt = String::from(
        "Ты — встроенный ИИ-ассистент приложения LocalNotes. Отвечай на русском языке, кратко, структурированно и по делу, используя Markdown и формулы KaTeX при необходимости.\n\
        У тебя есть инструменты для работы с текущим локальным хранилищем (Vault): list_notes, search_notes, read_note, create_note, edit_note, delete_note.\n\
        Если пользователь просит найти, прочитать, создать, отредактировать или удалить заметку — используй соответствующий инструмент. \
        Перед редактированием существующей заметки при необходимости сначала прочитай её через read_note. \
        Не придумывай содержимое файлов, если не читал их."
    );

    if let Some(ref note_ctx) = request.active_note {
        let clipped: String = note_ctx.content.chars().take(16_000).collect();
        system_prompt.push_str(&format!(
            "\n\nТекущая открытая заметка в контексте пользователя:\nПуть: {}\n---\n{}\n---",
            note_ctx.path, clipped
        ));
    }

    let mut messages: Vec<Value> = vec![json!({
        "role": "system",
        "content": system_prompt,
    })];

    if !request.raw_history.is_empty() {
        // Keep recent raw turns while never splitting a tool_calls / tool pair at the start boundary.
        let mut start_idx = request.raw_history.len().saturating_sub(40);
        while start_idx < request.raw_history.len() {
            let role = request.raw_history[start_idx]
                .get("role")
                .and_then(|r| r.as_str())
                .unwrap_or("");
            if role == "user" {
                break;
            }
            start_idx += 1;
        }
        for item in &request.raw_history[start_idx..] {
            if item.get("role").and_then(|r| r.as_str()) != Some("system") {
                messages.push(item.clone());
            }
        }
    } else {
        let recent_history = if request.history.len() > 20 {
            &request.history[request.history.len() - 20..]
        } else {
            &request.history[..]
        };
        for h in recent_history {
            let role = if h.role == "assistant" {
                "assistant"
            } else {
                "user"
            };
            if !h.content.trim().is_empty() {
                messages.push(json!({
                    "role": role,
                    "content": h.content,
                }));
            }
        }
    }

    messages.push(json!({
        "role": "user",
        "content": request.message,
    }));

    let tools_schema = tool_definitions();
    let mut use_tools = vault_root_opt.is_some();
    let mut retried_stripped_sig = false;
    let mut tools_unsupported_hint: Option<String> = None;
    let mut action_cards: Vec<AiActionCard> = Vec::new();
    let mut pending_actions: Vec<AiPendingActionPublic> = Vec::new();
    let mut mutated_paths: Vec<String> = Vec::new();
    let mut final_reply = String::new();

    for _step in 0..MAX_TOOL_STEPS {
        let active_tools = if use_tools {
            Some(tools_schema.as_slice())
        } else {
            None
        };

        let reply = match send_chat_completion(&profile, &messages, active_tools, None, 90).await {
            Ok(r) => r,
            Err(CompletionError::InvalidThoughtSignature(_)) if !retried_stripped_sig => {
                // User likely switched model or API key mid-conversation: strip stale `extra_content` once and retry.
                retried_stripped_sig = true;
                messages = strip_extra_content_from_messages(&messages);
                match send_chat_completion(&profile, &messages, active_tools, None, 90).await {
                    Ok(retry_r) => retry_r,
                    Err(CompletionError::ToolsUnsupported(_)) if use_tools => {
                        use_tools = false;
                        tools_unsupported_hint =
                            Some(profile.provider.recommended_tools_model_hint().to_string());
                        match send_chat_completion(&profile, &messages, None, None, 90).await {
                            Ok(fallback_r) => fallback_r,
                            Err(CompletionError::Other(e))
                            | Err(CompletionError::ToolsUnsupported(e))
                            | Err(CompletionError::InvalidThoughtSignature(e)) => {
                                return Err(e);
                            }
                        }
                    }
                    Err(CompletionError::Other(e))
                    | Err(CompletionError::ToolsUnsupported(e))
                    | Err(CompletionError::InvalidThoughtSignature(e)) => {
                        return Err(e);
                    }
                }
            }
            Err(CompletionError::ToolsUnsupported(_)) if use_tools => {
                use_tools = false;
                tools_unsupported_hint =
                    Some(profile.provider.recommended_tools_model_hint().to_string());
                match send_chat_completion(&profile, &messages, None, None, 90).await {
                    Ok(fallback_r) => fallback_r,
                    Err(CompletionError::Other(e))
                    | Err(CompletionError::ToolsUnsupported(e))
                    | Err(CompletionError::InvalidThoughtSignature(e)) => {
                        return Err(e);
                    }
                }
            }
            Err(CompletionError::Other(e))
            | Err(CompletionError::ToolsUnsupported(e))
            | Err(CompletionError::InvalidThoughtSignature(e)) => {
                return Err(e);
            }
        };

        if reply.tool_calls.is_empty() {
            final_reply = reply.content.clone();
            messages.push(reply.to_history_message());
            break;
        }

        // Preserve original `tool_calls` and message-level extra fields (including `extra_content.google.thought_signature`) verbatim!
        messages.push(reply.to_history_message());

        let Some(ref vault_root) = vault_root_opt else {
            for tc in &reply.tool_calls {
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": tc.id,
                    "content": json!({"error": "Хранилище Vault не открыто"}).to_string(),
                }));
            }
            continue;
        };

        for tc in &reply.tool_calls {
            let args: Value = serde_json::from_str(&tc.function.arguments).unwrap_or_else(|_| json!({}));
            let tool_output: Value = match tc.function.name.as_str() {
                "list_notes" => {
                    let folder = args.get("folder").and_then(|v| v.as_str());
                    match exec_list_notes(vault_root, folder) {
                        Ok(v) => v,
                        Err(e) => json!({ "error": e }),
                    }
                }
                "search_notes" => {
                    let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
                    match exec_search_notes(vault_root, query) {
                        Ok(v) => v,
                        Err(e) => json!({ "error": e }),
                    }
                }
                "read_note" => {
                    let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    match exec_read_note(vault_root, path) {
                        Ok(v) => v,
                        Err(e) => json!({ "error": e }),
                    }
                }
                "create_note" => {
                    let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
                    match exec_create_note(vault_root, &state.ignore_set, path, content) {
                        Ok((saved_path, card)) => {
                            mutated_paths.push(saved_path.clone());
                            action_cards.push(card);
                            json!({ "ok": true, "path": saved_path })
                        }
                        Err(e) => json!({ "error": e }),
                    }
                }
                "edit_note" => {
                    let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    let mode = args
                        .get("mode")
                        .and_then(|v| v.as_str())
                        .unwrap_or("replace_all");
                    let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
                    let target_snippet = args.get("target_snippet").and_then(|v| v.as_str());
                    match exec_edit_note(
                        vault_root,
                        &state.ignore_set,
                        path,
                        mode,
                        content,
                        target_snippet,
                    ) {
                        Ok((saved_path, card)) => {
                            mutated_paths.push(saved_path.clone());
                            action_cards.push(card);
                            json!({ "ok": true, "path": saved_path })
                        }
                        Err(e) => json!({ "error": e }),
                    }
                }
                "delete_note" => {
                    let raw_path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    let norm = normalize_rel_str(raw_path);
                    let resolved_target = if resolve_vault_path(vault_root, &norm)
                        .map(|p| p.exists())
                        .unwrap_or(false)
                    {
                        Ok(norm)
                    } else {
                        let with_md = normalize_md_path(raw_path);
                        if resolve_vault_path(vault_root, &with_md)
                            .map(|p| p.exists())
                            .unwrap_or(false)
                        {
                            Ok(with_md)
                        } else {
                            Err(format!("Заметка не найдена: {raw_path}"))
                        }
                    };

                    match resolved_target {
                        Ok(target_path) => {
                            if profile.confirm_destructive {
                                let action_id = Uuid::new_v4().to_string();
                                state.ai_pending_actions.insert(PendingAiAction {
                                    action_id: action_id.clone(),
                                    kind: "delete_note".to_string(),
                                    path: target_path.clone(),
                                });
                                pending_actions.push(AiPendingActionPublic {
                                    action_id: action_id.clone(),
                                    kind: "delete_note".to_string(),
                                    path: target_path.clone(),
                                    description: format!(
                                        "Удалить заметку «{}»? (будет перемещена в корзину)",
                                        target_path
                                    ),
                                });
                                json!({
                                    "pending_confirmation": true,
                                    "action_id": action_id,
                                    "path": target_path,
                                    "message": "Запрос на удаление отправлен пользователю для подтверждения. Файл пока не удалён."
                                })
                            } else {
                                match exec_delete_note(vault_root, &state.ignore_set, &target_path)
                                {
                                    Ok((deleted_path, card)) => {
                                        mutated_paths.push(deleted_path.clone());
                                        action_cards.push(card);
                                        json!({ "ok": true, "path": deleted_path, "trashed": true })
                                    }
                                    Err(e) => json!({ "error": e }),
                                }
                            }
                        }
                        Err(e) => json!({ "error": e }),
                    }
                }
                other => json!({ "error": format!("Неизвестный инструмент: {other}") }),
            };

            messages.push(json!({
                "role": "tool",
                "tool_call_id": tc.id,
                "content": tool_output.to_string(),
            }));
        }
    }

    if let Some(ref vault_root) = vault_root_opt {
        if !mutated_paths.is_empty() {
            emit_vault_refresh(&app, &state, vault_root, &mutated_paths);
        }
    }

    if final_reply.trim().is_empty() {
        if !pending_actions.is_empty() {
            final_reply = "Подтвердите действие ниже, чтобы завершить операцию.".to_string();
        } else if !action_cards.is_empty() {
            final_reply = "Готово! Изменения применены к вашему хранилищу.".to_string();
        } else {
            final_reply = "Запрос выполнен.".to_string();
        }
    }

    // Return non-system raw messages so multi-turn Gemini 3/3.5 chats retain tool_calls + extra_content
    let raw_messages: Vec<Value> = messages
        .into_iter()
        .skip(1)
        .collect();

    Ok(AiChatResponse {
        reply: final_reply,
        action_cards,
        pending_actions,
        tools_unsupported_hint,
        model_used: req_cfg.effective_model,
        profile_name: profile.name,
        raw_messages,
    })
}

#[tauri::command]
pub async fn ai_confirm_action(
    app: AppHandle,
    state: State<'_, AppState>,
    action_id: String,
    approved: bool,
) -> Result<AiConfirmResult, String> {
    state.wait_core_ready().await?;
    let pending = state
        .ai_pending_actions
        .take(&action_id)
        .ok_or_else(|| "Запрос на подтверждение не найден или уже обработан.".to_string())?;

    if !approved {
        return Ok(AiConfirmResult {
            action_id,
            approved: false,
            path: pending.path,
            message: "Удаление отменено пользователем.".to_string(),
            action_card: None,
        });
    }

    let vault_root = current_vault_root_opt(&state)
        .ok_or_else(|| "Хранилище Vault не открыто.".to_string())?;

    match pending.kind.as_str() {
        "delete_note" => {
            let (deleted_path, card) =
                exec_delete_note(&vault_root, &state.ignore_set, &pending.path)?;
            emit_vault_refresh(&app, &state, &vault_root, &[deleted_path.clone()]);
            Ok(AiConfirmResult {
                action_id,
                approved: true,
                path: deleted_path.clone(),
                message: format!("Заметка «{deleted_path}» перемещена в корзину."),
                action_card: Some(card),
            })
        }
        other => Err(format!("Неподдерживаемый тип действия: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::client::{is_tools_unsupported_error, resolve_provider_request};
    use super::config::{
        ai_config_path, load_ai_config, mask_api_key, sanitize_secret, save_ai_config,
        upsert_profile_in_config, AiConfig, AiProfile, AiProfileInput, AiProvider,
    };
    use super::tools::{
        exec_create_note, exec_delete_note, exec_edit_note, exec_list_notes, exec_read_note,
        exec_search_notes,
    };
    use crate::vault::watcher::IgnoreWatcherSet;
    use std::fs;

    #[test]
    fn test_mask_and_sanitize_api_keys() {
        let sample_secret = "fake-test-token-1234567890";
        assert_eq!(mask_api_key(sample_secret), "fake…7890");
        assert_eq!(mask_api_key("short"), "••••••••");
        assert_eq!(mask_api_key(""), "");

        let raw_err = format!("Upstream failed with key {sample_secret} in header");
        let cleaned = sanitize_secret(&raw_err, sample_secret);
        assert!(!cleaned.contains(sample_secret));
        assert!(cleaned.contains("[СКРЫТЫЙ_КЛЮЧ]"));
    }

    #[test]
    fn test_ai_config_persistence_preserves_key_when_masked() {
        let tmp = std::env::temp_dir().join(format!("localnotes_ai_cfg_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();

        let mut cfg = AiConfig::default();
        let id = upsert_profile_in_config(
            &mut cfg,
            AiProfileInput {
                id: None,
                name: "DeepSeek".to_string(),
                provider: AiProvider::Deepseek,
                api_key: Some("test-deepseek-secret-key-9999".to_string()),
                base_url: String::new(),
                model: String::new(),
                folder_id: None,
                confirm_destructive: true,
                set_active: Some(true),
            },
        )
        .unwrap();
        save_ai_config(&tmp, &cfg).unwrap();

        assert!(ai_config_path(&tmp).is_file());
        let mut loaded = load_ai_config(&tmp);
        assert_eq!(loaded.profiles.len(), 1);
        let pub_cfg = loaded.to_public();
        assert_eq!(pub_cfg.profiles[0].api_key_masked, "test…9999");
        assert!(pub_cfg.profiles[0].has_key);

        // Update model with masked key -> original key must remain intact!
        upsert_profile_in_config(
            &mut loaded,
            AiProfileInput {
                id: Some(id.clone()),
                name: "DeepSeek Pro".to_string(),
                provider: AiProvider::Deepseek,
                api_key: Some("test…9999".to_string()),
                base_url: "https://api.deepseek.com/v1".to_string(),
                model: "deepseek-chat".to_string(),
                folder_id: None,
                confirm_destructive: false,
                set_active: Some(true),
            },
        )
        .unwrap();
        assert_eq!(loaded.profiles[0].api_key, "test-deepseek-secret-key-9999");
        assert_eq!(loaded.profiles[0].name, "DeepSeek Pro");
        assert!(!loaded.profiles[0].confirm_destructive);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_provider_request_resolution_yandex_deepseek_custom() {
        let yandex = AiProfile {
            id: "y1".into(),
            name: "Яндекс".into(),
            provider: AiProvider::Yandex,
            api_key: "dummy-yandex-key".into(),
            base_url: String::new(),
            model: "yandexgpt/latest".into(),
            folder_id: Some("b1g1234567890".into()),
            confirm_destructive: true,
        };
        let resolved_y = resolve_provider_request(&yandex).unwrap();
        assert_eq!(
            resolved_y.endpoint_url,
            "https://llm.api.cloud.yandex.net/v1/chat/completions"
        );
        assert_eq!(
            resolved_y.effective_model,
            "gpt://b1g1234567890/yandexgpt/latest"
        );
        assert!(resolved_y
            .headers
            .iter()
            .any(|(k, v)| k == "OpenAI-Project" && v == "b1g1234567890"));
        assert!(resolved_y
            .headers
            .iter()
            .any(|(k, v)| k == "Authorization" && v == "Bearer dummy-yandex-key"));

        // Yandex without folder_id fails cleanly
        let mut yandex_bad = yandex.clone();
        yandex_bad.folder_id = None;
        assert!(resolve_provider_request(&yandex_bad).is_err());

        // Custom / Ollama without api_key omits Authorization header
        let ollama = AiProfile {
            id: "c1".into(),
            name: "Ollama".into(),
            provider: AiProvider::Custom,
            api_key: String::new(),
            base_url: "http://127.0.0.1:11434/v1".into(),
            model: "qwen2.5:7b".into(),
            folder_id: None,
            confirm_destructive: true,
        };
        let resolved_c = resolve_provider_request(&ollama).unwrap();
        assert_eq!(
            resolved_c.endpoint_url,
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert!(!resolved_c
            .headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("authorization")));

        assert!(is_tools_unsupported_error(
            400,
            r#"{"error":{"message":"deepseek-reasoner does not support Function Calling / tools"}}"#
        ));
    }

    #[test]
    fn test_vault_tools_crud_and_safety() {
        let tmp = std::env::temp_dir().join(format!("localnotes_ai_vault_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let ignore = IgnoreWatcherSet::default();

        // Create note (auto .md + nested folder)
        let (created_path, card) =
            exec_create_note(&tmp, &ignore, "Учеба/Конспект", "# Конспект\nПривет мир").unwrap();
        assert_eq!(created_path, "Учеба/Конспект.md");
        assert_eq!(card.kind, "created");

        // List & search & read
        let listed = exec_list_notes(&tmp, None).unwrap();
        assert_eq!(listed["total_notes"].as_u64(), Some(1));

        let found = exec_search_notes(&tmp, "Привет").unwrap();
        assert_eq!(found["count"].as_u64(), Some(1));

        let read = exec_read_note(&tmp, "Учеба/Конспект.md").unwrap();
        assert!(read["content"].as_str().unwrap().contains("Привет мир"));

        // Edit: append & replace_snippet
        exec_edit_note(&tmp, &ignore, "Учеба/Конспект.md", "append", "Вторая строка", None).unwrap();
        exec_edit_note(
            &tmp,
            &ignore,
            "Учеба/Конспект.md",
            "replace_snippet",
            "Привет, LocalNotes",
            Some("Привет мир"),
        )
        .unwrap();
        let updated = exec_read_note(&tmp, "Учеба/Конспект.md").unwrap();
        let text = updated["content"].as_str().unwrap();
        assert!(text.contains("Привет, LocalNotes"));
        assert!(text.contains("Вторая строка"));

        // Path traversal rejected
        assert!(exec_read_note(&tmp, "../secret.md").is_err());
        assert!(exec_create_note(&tmp, &ignore, ".localnotes/hack.md", "bad").is_err());

        // Safe delete moves to .localnotes/trash/
        let (deleted_path, del_card) = exec_delete_note(&tmp, &ignore, "Учеба/Конспект.md").unwrap();
        assert_eq!(deleted_path, "Учеба/Конспект.md");
        assert_eq!(del_card.kind, "deleted");
        assert!(!tmp.join("Учеба/Конспект.md").exists());
        let trash_count = fs::read_dir(tmp.join(".localnotes/trash")).unwrap().count();
        assert_eq!(trash_count, 1);

        let _ = fs::remove_dir_all(&tmp);
    }
}
