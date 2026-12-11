use crate::ai::config::{sanitize_secret, AiProfile, AiProvider};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct ResolvedRequestConfig {
    pub endpoint_url: String,
    pub effective_model: String,
    pub headers: Vec<(String, String)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCallFunction {
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    #[serde(rename = "type", default = "default_function_type")]
    pub kind: String,
    pub function: ToolCallFunction,
}

fn default_function_type() -> String {
    "function".to_string()
}

#[derive(Debug, Clone)]
pub struct CompletionReply {
    pub content: String,
    pub tool_calls: Vec<ToolCall>,
}

#[derive(Debug, Clone)]
pub enum CompletionError {
    ToolsUnsupported(String),
    Other(String),
}

pub fn build_chat_completions_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/chat/completions")
    }
}

pub fn resolve_provider_request(profile: &AiProfile) -> Result<ResolvedRequestConfig, String> {
    let base = if profile.base_url.trim().is_empty() {
        profile.provider.default_base_url()
    } else {
        profile.base_url.trim()
    };

    if !(base.starts_with("https://") || base.starts_with("http://")) {
        return Err("Base URL должен начинаться с https:// или http://".to_string());
    }

    let raw_model = if profile.model.trim().is_empty() {
        profile.provider.default_model()
    } else {
        profile.model.trim()
    };

    let api_key = profile.api_key.trim();
    if profile.provider != AiProvider::Custom && api_key.is_empty() {
        return Err(format!(
            "Укажите API-ключ для провайдера {}.",
            profile.provider.display_name()
        ));
    }

    let mut headers: Vec<(String, String)> = Vec::new();
    if !api_key.is_empty() {
        headers.push(("Authorization".to_string(), format!("Bearer {api_key}")));
    }

    let effective_model = match profile.provider {
        AiProvider::Yandex => {
            let folder_id = profile
                .folder_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "Для Yandex Cloud необходимо указать ID каталога (Folder ID), например b1g...".to_string()
                })?;

            headers.push(("OpenAI-Project".to_string(), folder_id.to_string()));

            if raw_model.starts_with("gpt://") {
                raw_model.to_string()
            } else {
                format!("gpt://{folder_id}/{raw_model}")
            }
        }
        AiProvider::Openrouter => {
            headers.push((
                "HTTP-Referer".to_string(),
                "https://github.com/aiyanabhanda/LocalNotes".to_string(),
            ));
            headers.push(("X-Title".to_string(), "LocalNotes".to_string()));
            raw_model.to_string()
        }
        _ => raw_model.to_string(),
    };

    Ok(ResolvedRequestConfig {
        endpoint_url: build_chat_completions_url(base),
        effective_model,
        headers,
    })
}

pub fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(15))
        .user_agent("LocalNotes-AI/2.1")
        .build()
        .map_err(|e| format!("Не удалось инициализировать HTTP-клиент: {e}"))
}

pub fn is_tools_unsupported_error(status_code: u16, body: &str) -> bool {
    if status_code != 400 && status_code != 422 && status_code != 501 {
        return false;
    }
    let lower = body.to_ascii_lowercase();
    let mentions_tools = lower.contains("tool")
        || lower.contains("function_call")
        || lower.contains("function calling")
        || lower.contains("functions");
    let mentions_unsupported = lower.contains("not support")
        || lower.contains("unsupported")
        || lower.contains("does not support")
        || lower.contains("invalid")
        || lower.contains("unknown field")
        || lower.contains("unrecognized")
        || lower.contains("not allowed");
    mentions_tools && mentions_unsupported
}

fn extract_api_error_message(body: &str, status_code: u16, secret: &str) -> String {
    if let Ok(parsed) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = parsed
            .get("error")
            .and_then(|e| e.get("message").or_else(|| e.as_str().map(|_| e)))
            .and_then(|m| m.as_str())
        {
            return sanitize_secret(msg, secret);
        }
        if let Some(msg) = parsed.get("message").and_then(|m| m.as_str()) {
            return sanitize_secret(msg, secret);
        }
    }
    let snippet: String = body.trim().chars().take(260).collect();
    let friendly = match status_code {
        401 => "Неверный API-ключ или нет доступа (HTTP 401)".to_string(),
        403 => "Доступ запрещён — проверьте права ключа и ID каталога (HTTP 403)".to_string(),
        404 => "Эндпоинт или модель не найдены — проверьте Base URL и имя модели (HTTP 404)".to_string(),
        429 => "Превышен лимит запросов или исчерпан баланс у провайдера (HTTP 429)".to_string(),
        _ if snippet.is_empty() => format!("Сервер ИИ вернул HTTP {status_code}"),
        _ => format!("HTTP {status_code}: {snippet}"),
    };
    sanitize_secret(&friendly, secret)
}

fn extract_message_content(msg: &Value) -> String {
    match msg.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => {
            let mut buf = String::new();
            for p in parts {
                if let Some(txt) = p.get("text").and_then(|t| t.as_str()) {
                    if !buf.is_empty() {
                        buf.push('\n');
                    }
                    buf.push_str(txt);
                }
            }
            buf
        }
        _ => String::new(),
    }
}

pub async fn send_chat_completion(
    profile: &AiProfile,
    messages: &[Value],
    tools: Option<&[Value]>,
    max_tokens: Option<u32>,
    timeout_secs: u64,
) -> Result<CompletionReply, CompletionError> {
    let resolved = resolve_provider_request(profile).map_err(CompletionError::Other)?;
    let client = build_http_client(timeout_secs).map_err(CompletionError::Other)?;

    let mut header_map = HeaderMap::new();
    header_map.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    for (k, v) in &resolved.headers {
        let name = if k.eq_ignore_ascii_case("authorization") {
            AUTHORIZATION
        } else {
            HeaderName::from_bytes(k.as_bytes()).map_err(|e| {
                CompletionError::Other(format!("Некорректный HTTP-заголовок {k}: {e}"))
            })?
        };
        let val = HeaderValue::from_str(v).map_err(|_| {
            CompletionError::Other(format!(
                "Некорректные символы в значении заголовка {k} (проверьте ключ и ID каталога)"
            ))
        })?;
        header_map.insert(name, val);
    }

    let mut payload = json!({
        "model": resolved.effective_model,
        "messages": messages,
    });

    if let Some(limit) = max_tokens {
        payload["max_tokens"] = json!(limit);
    }

    if let Some(tool_list) = tools {
        if !tool_list.is_empty() {
            payload["tools"] = Value::Array(tool_list.to_vec());
            payload["tool_choice"] = json!("auto");
        }
    }

    let resp = client
        .post(&resolved.endpoint_url)
        .headers(header_map)
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            let safe = sanitize_secret(&e.to_string(), &profile.api_key);
            CompletionError::Other(format!("Ошибка сети при обращении к ИИ: {safe}"))
        })?;

    let status = resp.status().as_u16();
    let body = resp.text().await.unwrap_or_default();

    if !(200..300).contains(&status) {
        let msg = extract_api_error_message(&body, status, &profile.api_key);
        if tools.is_some() && is_tools_unsupported_error(status, &body) {
            return Err(CompletionError::ToolsUnsupported(msg));
        }
        return Err(CompletionError::Other(msg));
    }

    let parsed: Value = serde_json::from_str(&body).map_err(|e| {
        let safe = sanitize_secret(&e.to_string(), &profile.api_key);
        CompletionError::Other(format!("Не удалось разобрать ответ от API: {safe}"))
    })?;

    let choice_msg = parsed
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .and_then(|c| c.get("message"))
        .ok_or_else(|| {
            CompletionError::Other("API вернул пустой ответ (отсутствует choices[0].message)".to_string())
        })?;

    let content = extract_message_content(choice_msg);
    let mut tool_calls: Vec<ToolCall> = Vec::new();
    if let Some(arr) = choice_msg.get("tool_calls").and_then(|t| t.as_array()) {
        for (idx, item) in arr.iter().enumerate() {
            let id = item
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("call_{idx}"));
            let fn_obj = item.get("function");
            let name = fn_obj
                .and_then(|f| f.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let arguments = match fn_obj.and_then(|f| f.get("arguments")) {
                Some(Value::String(s)) => s.clone(),
                Some(other) => other.to_string(),
                None => "{}".to_string(),
            };
            if !name.is_empty() {
                tool_calls.push(ToolCall {
                    id,
                    kind: "function".to_string(),
                    function: ToolCallFunction { name, arguments },
                });
            }
        }
    }

    Ok(CompletionReply {
        content,
        tool_calls,
    })
}
