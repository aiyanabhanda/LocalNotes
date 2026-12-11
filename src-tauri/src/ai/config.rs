use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiProvider {
    Deepseek,
    Yandex,
    Gemini,
    Openrouter,
    Openai,
    Custom,
}

impl Default for AiProvider {
    fn default() -> Self {
        Self::Deepseek
    }
}

impl AiProvider {
    pub fn default_base_url(&self) -> &'static str {
        match self {
            Self::Deepseek => "https://api.deepseek.com/v1",
            Self::Yandex => "https://llm.api.cloud.yandex.net/v1",
            Self::Gemini => "https://generativelanguage.googleapis.com/v1beta/openai",
            Self::Openrouter => "https://openrouter.ai/api/v1",
            Self::Openai => "https://api.openai.com/v1",
            Self::Custom => "http://localhost:11434/v1",
        }
    }

    pub fn default_model(&self) -> &'static str {
        match self {
            Self::Deepseek => "deepseek-chat",
            Self::Yandex => "yandexgpt/latest",
            Self::Gemini => "gemini-2.5-flash",
            Self::Openrouter => "deepseek/deepseek-chat-v3-0324:free",
            Self::Openai => "gpt-4o-mini",
            Self::Custom => "llama3.2",
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::Deepseek => "DeepSeek",
            Self::Yandex => "Yandex Cloud",
            Self::Gemini => "Google Gemini",
            Self::Openrouter => "OpenRouter",
            Self::Openai => "OpenAI",
            Self::Custom => "Свой API",
        }
    }

    pub fn recommended_tools_model_hint(&self) -> &'static str {
        match self {
            Self::Deepseek => "Для работы с файлами и заметками рекомендуем модель deepseek-chat.",
            Self::Yandex => "Для работы с заметками рекомендуем модель yandexgpt/latest (или yandexgpt-lite/latest).",
            Self::Gemini => "Для работы с заметками рекомендуем модель gemini-2.5-flash.",
            Self::Openrouter => "Для работы с заметками выберите модель с поддержкой Function Calling, например google/gemini-2.5-flash или openai/gpt-4o-mini.",
            Self::Openai => "Для работы с заметками рекомендуем модель gpt-4o-mini или gpt-4o.",
            Self::Custom => "Текущая модель не поддерживает вызов инструментов (Tools); выбран режим обычного текстового ответа.",
        }
    }
}

fn default_confirm_destructive() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProfile {
    pub id: String,
    pub name: String,
    pub provider: AiProvider,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default = "default_confirm_destructive")]
    pub confirm_destructive: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AiConfig {
    #[serde(default)]
    pub profiles: Vec<AiProfile>,
    #[serde(default)]
    pub active_profile_id: Option<String>,
}

/// Public representation returned to the frontend: raw `api_key` is NEVER sent back.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProfilePublic {
    pub id: String,
    pub name: String,
    pub provider: AiProvider,
    pub api_key_masked: String,
    pub has_key: bool,
    pub base_url: String,
    pub model: String,
    pub folder_id: Option<String>,
    pub confirm_destructive: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AiConfigPublic {
    pub profiles: Vec<AiProfilePublic>,
    pub active_profile_id: Option<String>,
}

/// Input payload from UI when creating/updating or testing a profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProfileInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub provider: AiProvider,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default = "default_confirm_destructive")]
    pub confirm_destructive: bool,
    #[serde(default)]
    pub set_active: Option<bool>,
}

pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "••••••••".to_string();
    }
    let prefix: String = chars.iter().take(4).collect();
    let suffix: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{prefix}…{suffix}")
}

/// Removes any accidental occurrence of the API key from logs or error messages.
pub fn sanitize_secret(text: &str, secret: &str) -> String {
    let key = secret.trim();
    if key.len() < 4 {
        return text.to_string();
    }
    text.replace(key, "[СКРЫТЫЙ_КЛЮЧ]")
}

impl AiProfile {
    pub fn to_public(&self) -> AiProfilePublic {
        let trimmed = self.api_key.trim();
        AiProfilePublic {
            id: self.id.clone(),
            name: self.name.clone(),
            provider: self.provider.clone(),
            api_key_masked: mask_api_key(trimmed),
            has_key: !trimmed.is_empty(),
            base_url: if self.base_url.trim().is_empty() {
                self.provider.default_base_url().to_string()
            } else {
                self.base_url.clone()
            },
            model: if self.model.trim().is_empty() {
                self.provider.default_model().to_string()
            } else {
                self.model.clone()
            },
            folder_id: self.folder_id.clone(),
            confirm_destructive: self.confirm_destructive,
        }
    }
}

impl AiConfig {
    pub fn to_public(&self) -> AiConfigPublic {
        AiConfigPublic {
            profiles: self.profiles.iter().map(AiProfile::to_public).collect(),
            active_profile_id: self.active_profile_id.clone(),
        }
    }

    pub fn active_profile(&self, override_id: Option<&str>) -> Option<&AiProfile> {
        if let Some(id) = override_id {
            if let Some(found) = self.profiles.iter().find(|p| p.id == id) {
                return Some(found);
            }
        }
        if let Some(ref active_id) = self.active_profile_id {
            if let Some(found) = self.profiles.iter().find(|p| &p.id == active_id) {
                return Some(found);
            }
        }
        self.profiles.first()
    }
}

/// Always stored strictly inside `app_data_dir` (NEVER inside Vault).
pub fn ai_config_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("ai_config.json")
}

pub fn load_ai_config(app_data_dir: &Path) -> AiConfig {
    let path = ai_config_path(app_data_dir);
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => AiConfig::default(),
    }
}

pub fn save_ai_config(app_data_dir: &Path, config: &AiConfig) -> Result<(), String> {
    fs::create_dir_all(app_data_dir)
        .map_err(|e| format!("Не удалось создать системную папку настроек: {e}"))?;
    let path = ai_config_path(app_data_dir);
    let tmp = app_data_dir.join("ai_config.json.tmp");
    let json = serde_json::to_string_pretty(config)
        .map_err(|e| format!("Ошибка сериализации настроек ИИ: {e}"))?;
    fs::write(&tmp, json.as_bytes())
        .map_err(|e| format!("Ошибка записи временного файла настроек ИИ: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        fs::write(&path, json.as_bytes())
            .map_err(|e| format!("Ошибка сохранения ai_config.json: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

pub fn is_masked_placeholder(raw: &str) -> bool {
    let t = raw.trim();
    t.is_empty() || t.contains('…') || t.contains("••")
}

pub fn upsert_profile_in_config(
    config: &mut AiConfig,
    input: AiProfileInput,
) -> Result<String, String> {
    let clean_name = input.name.trim();
    let final_name = if clean_name.is_empty() {
        input.provider.display_name().to_string()
    } else {
        clean_name.to_string()
    };

    let clean_base_url = if input.base_url.trim().is_empty() {
        input.provider.default_base_url().to_string()
    } else {
        input.base_url.trim().trim_end_matches('/').to_string()
    };

    let clean_model = if input.model.trim().is_empty() {
        input.provider.default_model().to_string()
    } else {
        input.model.trim().to_string()
    };

    let clean_folder_id = input
        .folder_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let incoming_key = input.api_key.unwrap_or_default().trim().to_string();

    if let Some(ref existing_id) = input.id {
        if let Some(existing) = config.profiles.iter_mut().find(|p| &p.id == existing_id) {
            existing.name = final_name;
            existing.provider = input.provider;
            if !is_masked_placeholder(&incoming_key) {
                existing.api_key = incoming_key;
            }
            existing.base_url = clean_base_url;
            existing.model = clean_model;
            existing.folder_id = clean_folder_id;
            existing.confirm_destructive = input.confirm_destructive;
            let id = existing.id.clone();
            if input.set_active.unwrap_or(false) || config.active_profile_id.is_none() {
                config.active_profile_id = Some(id.clone());
            }
            return Ok(id);
        }
    }

    let new_id = input
        .id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let final_key = if is_masked_placeholder(&incoming_key) {
        String::new()
    } else {
        incoming_key
    };

    config.profiles.push(AiProfile {
        id: new_id.clone(),
        name: final_name,
        provider: input.provider,
        api_key: final_key,
        base_url: clean_base_url,
        model: clean_model,
        folder_id: clean_folder_id,
        confirm_destructive: input.confirm_destructive,
    });

    if input.set_active.unwrap_or(true) || config.active_profile_id.is_none() {
        config.active_profile_id = Some(new_id.clone());
    }

    Ok(new_id)
}

pub fn resolve_input_profile_with_saved(config: &AiConfig, input: &AiProfileInput) -> AiProfile {
    let saved = input
        .id
        .as_deref()
        .and_then(|id| config.profiles.iter().find(|p| p.id == id));

    let incoming_key = input.api_key.as_deref().unwrap_or("").trim();
    let api_key = if !is_masked_placeholder(incoming_key) {
        incoming_key.to_string()
    } else if let Some(s) = saved {
        s.api_key.clone()
    } else {
        String::new()
    };

    let base_url = if input.base_url.trim().is_empty() {
        saved
            .map(|s| s.base_url.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| input.provider.default_base_url().to_string())
    } else {
        input.base_url.trim().trim_end_matches('/').to_string()
    };

    let model = if input.model.trim().is_empty() {
        saved
            .map(|s| s.model.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| input.provider.default_model().to_string())
    } else {
        input.model.trim().to_string()
    };

    let folder_id = input
        .folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| saved.and_then(|s| s.folder_id.clone()));

    AiProfile {
        id: input
            .id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string()),
        name: if input.name.trim().is_empty() {
            input.provider.display_name().to_string()
        } else {
            input.name.trim().to_string()
        },
        provider: input.provider.clone(),
        api_key,
        base_url,
        model,
        folder_id,
        confirm_destructive: input.confirm_destructive,
    }
}
