use crate::ai::config::{sanitize_secret, AiProfile, AiProvider};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct ResolvedRequestConfig {
    pub endpoint_url: String,
    pub effective_model: String,
    pub headers: Vec<(String, String)>,
}

fn deserialize_arguments_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(Value::String(s)) => s,
        Some(other) => other.to_string(),
        None => "{}".to_string(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCallFunction {
    pub name: String,
    #[serde(default, deserialize_with = "deserialize_arguments_string")]
    pub arguments: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

fn default_function_type() -> String {
    "function".to_string()
}

/// OpenAI-compatible tool call object preserving vendor-specific fields verbatim
/// (such as Gemini 3/3.5 `extra_content.google.thought_signature`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    #[serde(rename = "type", default = "default_function_type")]
    pub kind: String,
    pub function: ToolCallFunction,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Raw OpenAI-compatible `choices[0].message` preserving all vendor-specific fields verbatim.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantMessage {
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub content: Option<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<ToolCall>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone)]
pub struct CompletionReply {
    pub content: String,
    pub tool_calls: Vec<ToolCall>,
    pub message_extra: Map<String, Value>,
}

impl CompletionReply {
    /// Serializes the assistant message back into an OpenAI-compatible history entry,
    /// keeping `tool_calls` (including `extra_content.google.thought_signature`) and
    /// message-level extra fields intact verbatim.
    pub fn to_history_message(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("role".to_string(), Value::String("assistant".to_string()));

        if self.content.is_empty() && !self.tool_calls.is_empty() {
            obj.insert("content".to_string(), Value::Null);
        } else {
            obj.insert("content".to_string(), Value::String(self.content.clone()));
        }

        if !self.tool_calls.is_empty() {
            if let Ok(tc_val) = serde_json::to_value(&self.tool_calls) {
                obj.insert("tool_calls".to_string(), tc_val);
            }
        }

        for (k, v) in &self.message_extra {
            if !obj.contains_key(k) {
                obj.insert(k.clone(), v.clone());
            }
        }

        Value::Object(obj)
    }
}

#[derive(Debug, Clone)]
pub enum CompletionError {
    ToolsUnsupported(String),
    InvalidThoughtSignature(String),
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

pub fn is_invalid_thought_signature_error(status_code: u16, body: &str) -> bool {
    if status_code != 400 && status_code != 422 {
        return false;
    }
    let lower = body.to_ascii_lowercase();
    lower.contains("thought_signature")
        || lower.contains("thought signature")
        || (lower.contains("extra_content")
            && (lower.contains("invalid") || lower.contains("unknown") || lower.contains("unrecognized")))
}

/// Strips `extra_content` from older history turns when retrying after a cross-model/key
/// `thought_signature` mismatch.
pub fn strip_extra_content_from_messages(messages: &[Value]) -> Vec<Value> {
    messages
        .iter()
        .map(|msg| {
            let mut cloned = msg.clone();
            if let Some(obj) = cloned.as_object_mut() {
                obj.remove("extra_content");
                if let Some(Value::Array(calls)) = obj.get_mut("tool_calls") {
                    for call in calls.iter_mut() {
                        if let Some(call_obj) = call.as_object_mut() {
                            call_obj.remove("extra_content");
                            if let Some(Value::Object(fn_obj)) = call_obj.get_mut("function") {
                                fn_obj.remove("extra_content");
                            }
                        }
                    }
                }
            }
            cloned
        })
        .collect()
}

pub fn is_tools_unsupported_error(status_code: u16, body: &str) -> bool {
    if status_code != 400 && status_code != 422 && status_code != 501 {
        return false;
    }
    if is_invalid_thought_signature_error(status_code, body) {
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

fn extract_content_text(content: Option<&Value>) -> String {
    match content {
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

/// Parses an OpenAI-compatible `/chat/completions` JSON response into `CompletionReply`,
/// preserving all vendor-specific fields (`extra_content.google.thought_signature`, etc.).
pub fn parse_chat_completion_response(body: &str, secret: &str) -> Result<CompletionReply, String> {
    let parsed: Value = serde_json::from_str(body).map_err(|e| {
        let safe = sanitize_secret(&e.to_string(), secret);
        format!("Не удалось разобрать ответ от API: {safe}")
    })?;

    let choice_msg = parsed
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .and_then(|c| c.get("message"))
        .ok_or_else(|| {
            "API вернул пустой ответ (отсутствует choices[0].message)".to_string()
        })?;

    let mut assistant_msg: AssistantMessage =
        serde_json::from_value(choice_msg.clone()).map_err(|e| {
            let safe = sanitize_secret(&e.to_string(), secret);
            format!("Не удалось разобрать сообщение от API: {safe}")
        })?;

    for (idx, tc) in assistant_msg.tool_calls.iter_mut().enumerate() {
        if tc.id.trim().is_empty() {
            tc.id = format!("call_{idx}");
        }
        if tc.kind.trim().is_empty() {
            tc.kind = "function".to_string();
        }
    }
    assistant_msg
        .tool_calls
        .retain(|tc| !tc.function.name.trim().is_empty());

    let content = extract_content_text(assistant_msg.content.as_ref());

    Ok(CompletionReply {
        content,
        tool_calls: assistant_msg.tool_calls,
        message_extra: assistant_msg.extra,
    })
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
        if is_invalid_thought_signature_error(status, &body) {
            return Err(CompletionError::InvalidThoughtSignature(msg));
        }
        if tools.is_some() && is_tools_unsupported_error(status, &body) {
            return Err(CompletionError::ToolsUnsupported(msg));
        }
        return Err(CompletionError::Other(msg));
    }

    parse_chat_completion_response(&body, &profile.api_key).map_err(CompletionError::Other)
}

#[cfg(test)]
mod tests {
    use super::{
        is_invalid_thought_signature_error, is_tools_unsupported_error,
        parse_chat_completion_response, strip_extra_content_from_messages,
    };
    use serde_json::{json, Value};

    #[test]
    fn test_gemini_thought_signature_preserved_verbatim_in_roundtrip() {
        let signature = "EosBCogBAXLI2ny0FakeBase64ThoughtSignature+/==1234567890";
        let response_json = json!({
            "id": "chatcmpl-gemini-3",
            "choices": [
                {
                    "index": 0,
                    "message": {
                        "role": "assistant",
                        "content": null,
                        "extra_content": {
                            "google": {
                                "reasoning_meta": "keep-me-verbatim"
                            }
                        },
                        "tool_calls": [
                            {
                                "id": "call_gemini_1",
                                "type": "function",
                                "function": {
                                    "name": "create_note",
                                    "arguments": "{\"path\":\"Учеба/Тест.md\",\"content\":\"# Тест\"}"
                                },
                                "extra_content": {
                                    "google": {
                                        "thought_signature": signature
                                    }
                                }
                            }
                        ]
                    }
                }
            ]
        })
        .to_string();

        let reply = parse_chat_completion_response(&response_json, "").unwrap();
        assert_eq!(reply.tool_calls.len(), 1);
        assert_eq!(reply.tool_calls[0].id, "call_gemini_1");
        assert_eq!(reply.tool_calls[0].function.name, "create_note");

        // Re-serialize into next-turn history message
        let history_msg: Value = reply.to_history_message();
        let serialized_back = serde_json::to_string(&history_msg).unwrap();
        let reparsed: Value = serde_json::from_str(&serialized_back).unwrap();

        assert_eq!(reparsed["role"], "assistant");
        assert_eq!(
            reparsed["tool_calls"][0]["extra_content"]["google"]["thought_signature"],
            signature
        );
        assert_eq!(
            reparsed["extra_content"]["google"]["reasoning_meta"],
            "keep-me-verbatim"
        );
    }

    #[test]
    fn test_invalid_thought_signature_detection_and_history_strip() {
        let err_body = r#"{"error":{"message":"Function call is missing a thought_signature in functionCall parts"}}"#;
        assert!(is_invalid_thought_signature_error(400, err_body));
        assert!(!is_tools_unsupported_error(400, err_body));

        let history = vec![
            json!({"role": "system", "content": "sys"}),
            json!({
                "role": "assistant",
                "content": null,
                "extra_content": {"google": {"trace": "abc"}},
                "tool_calls": [
                    {
                        "id": "call_1",
                        "type": "function",
                        "function": {"name": "list_notes", "arguments": "{}"},
                        "extra_content": {"google": {"thought_signature": "OLD_SIG"}}
                    }
                ]
            }),
            json!({"role": "tool", "tool_call_id": "call_1", "content": "{}"}),
        ];

        let stripped = strip_extra_content_from_messages(&history);
        assert!(stripped[1].get("extra_content").is_none());
        assert!(stripped[1]["tool_calls"][0].get("extra_content").is_none());
        assert_eq!(stripped[1]["tool_calls"][0]["function"]["name"], "list_notes");
    }
}
