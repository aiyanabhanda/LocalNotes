use crate::AppState;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::path::PathBuf;
use tauri::AppHandle;
#[cfg(not(target_os = "android"))]
use tauri::{Emitter, Manager};

pub const GITHUB_LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/aiyanabhanda/LocalNotes/releases/latest";
pub const GITHUB_RELEASES_PAGE_URL: &str = "https://github.com/aiyanabhanda/LocalNotes/releases";
pub const WINDOWS_ASSET_NAME: &str = "LocalNotes-Windows-Setup.exe";
pub const ANDROID_ASSET_NAME: &str = "LocalNotes-Android-arm64.apk";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub update_available: bool,
    pub current_version: String,
    pub latest_version: String,
    pub release_title: String,
    pub release_notes: String,
    pub published_at: String,
    pub html_url: String,
    pub platform: String,
    pub asset_name: String,
    pub download_url: String,
    pub asset_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateDownloadProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: u8,
    pub stage: String,
    pub file_path: Option<String>,
}

#[derive(Debug, Clone)]
#[cfg_attr(target_os = "android", allow(dead_code))]
pub struct DownloadedUpdate {
    pub version: String,
    pub path: PathBuf,
    pub asset_name: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubReleaseAsset {
    pub name: String,
    pub browser_download_url: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubReleaseResponse {
    pub tag_name: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub html_url: String,
    #[serde(default)]
    pub published_at: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    #[serde(default)]
    pub assets: Vec<GitHubReleaseAsset>,
}

pub fn normalize_version(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_v = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    without_v.split('+').next().unwrap_or(without_v).to_string()
}

fn parse_semver(raw: &str) -> Option<([u64; 3], Option<String>)> {
    let clean = normalize_version(raw);
    if clean.is_empty() {
        return None;
    }
    let (core, pre) = match clean.split_once('-') {
        Some((c, p)) => (c, if p.is_empty() { None } else { Some(p.to_string()) }),
        None => (clean.as_str(), None),
    };
    let mut nums = [0u64; 3];
    let parts: Vec<&str> = core.split('.').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    for (idx, part) in parts.iter().enumerate() {
        let parsed = part.parse::<u64>().ok()?;
        nums[idx] = parsed;
    }
    Some((nums, pre))
}

pub fn compare_versions(a: &str, b: &str) -> Ordering {
    match (parse_semver(a), parse_semver(b)) {
        (Some((na, pa)), Some((nb, pb))) => {
            let core_ord = na.cmp(&nb);
            if core_ord != Ordering::Equal {
                return core_ord;
            }
            match (pa, pb) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(sa), Some(sb)) => {
                    let ta: Vec<&str> = sa.split('.').collect();
                    let tb: Vec<&str> = sb.split('.').collect();
                    let max_len = ta.len().max(tb.len());
                    for i in 0..max_len {
                        match (ta.get(i), tb.get(i)) {
                            (None, Some(_)) => return Ordering::Less,
                            (Some(_), None) => return Ordering::Greater,
                            (Some(xa), Some(xb)) => {
                                let ord = match (xa.parse::<u64>(), xb.parse::<u64>()) {
                                    (Ok(va), Ok(vb)) => va.cmp(&vb),
                                    _ => xa.cmp(xb),
                                };
                                if ord != Ordering::Equal {
                                    return ord;
                                }
                            }
                            (None, None) => break,
                        }
                    }
                    Ordering::Equal
                }
            }
        }
        _ => normalize_version(a).cmp(&normalize_version(b)),
    }
}

pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    compare_versions(candidate, current) == Ordering::Greater
}

pub fn current_target_platform() -> &'static str {
    #[cfg(target_os = "android")]
    {
        "android"
    }
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(not(any(target_os = "android", target_os = "windows")))]
    {
        "desktop"
    }
}

pub fn is_allowed_github_url(raw_url: &str) -> bool {
    let trimmed = raw_url.trim();
    let Some(rest) = trimmed.strip_prefix("https://") else {
        return false;
    };
    let (host, path) = match rest.split_once('/') {
        Some((h, p)) => (h.to_ascii_lowercase(), p),
        None => (rest.to_ascii_lowercase(), ""),
    };
    match host.as_str() {
        "api.github.com" => path.starts_with("repos/aiyanabhanda/LocalNotes/"),
        "github.com" => path.starts_with("aiyanabhanda/LocalNotes/"),
        "objects.githubusercontent.com"
        | "release-assets.githubusercontent.com"
        | "github-releases.githubusercontent.com" => !path.is_empty(),
        _ => false,
    }
}

pub fn select_asset_for_platform<'a>(
    assets: &'a [GitHubReleaseAsset],
    platform: &str,
) -> Option<&'a GitHubReleaseAsset> {
    match platform {
        "android" => assets
            .iter()
            .find(|a| a.name.eq_ignore_ascii_case(ANDROID_ASSET_NAME))
            .or_else(|| {
                assets
                    .iter()
                    .find(|a| a.name.to_ascii_lowercase().ends_with(".apk"))
            }),
        "windows" => assets
            .iter()
            .find(|a| a.name.eq_ignore_ascii_case(WINDOWS_ASSET_NAME))
            .or_else(|| {
                assets
                    .iter()
                    .find(|a| a.name.to_ascii_lowercase().ends_with("-setup.exe"))
            })
            .or_else(|| {
                assets
                    .iter()
                    .find(|a| a.name.to_ascii_lowercase().ends_with(".exe"))
            }),
        _ => None,
    }
}

pub fn parse_github_release(
    release: GitHubReleaseResponse,
    current_version: &str,
    platform: &str,
) -> UpdateInfo {
    let clean_current = normalize_version(current_version);
    let clean_latest = normalize_version(&release.tag_name);
    let selected_asset = select_asset_for_platform(&release.assets, platform);
    let update_available =
        !release.draft && !release.prerelease && is_newer_version(&clean_current, &clean_latest);

    UpdateInfo {
        update_available,
        current_version: clean_current,
        latest_version: clean_latest,
        release_title: if release.name.trim().is_empty() {
            release.tag_name.clone()
        } else {
            release.name
        },
        release_notes: release.body,
        published_at: release.published_at,
        html_url: if release.html_url.trim().is_empty() {
            GITHUB_RELEASES_PAGE_URL.to_string()
        } else {
            release.html_url
        },
        platform: platform.to_string(),
        asset_name: selected_asset
            .map(|a| a.name.clone())
            .unwrap_or_default(),
        download_url: selected_asset
            .map(|a| a.browser_download_url.clone())
            .unwrap_or_default(),
        asset_size: selected_asset.map(|a| a.size).unwrap_or(0),
    }
}

#[cfg(not(target_os = "android"))]
fn build_http_client(current_version: &str) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .connect_timeout(std::time::Duration::from_secs(10))
        .user_agent(format!("LocalNotes/{}", normalize_version(current_version)))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

pub fn parse_github_release_raw(
    json: &str,
    current_version: &str,
) -> Result<UpdateInfo, String> {
    let release: GitHubReleaseResponse =
        serde_json::from_str(json).map_err(|e| format!("Ошибка разбора ответа GitHub: {e}"))?;
    Ok(parse_github_release(
        release,
        current_version,
        current_target_platform(),
    ))
}

#[cfg(not(target_os = "android"))]
pub async fn check_for_release(current_version: &str) -> Result<UpdateInfo, String> {
    let client = build_http_client(current_version)?;
    let resp = client
        .get(GITHUB_LATEST_RELEASE_URL)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("Не удалось связаться с GitHub: {e}"))?;

    let status = resp.status();
    if status.as_u16() == 404 {
        return Err("Релизы в репозитории пока не опубликованы".to_string());
    }
    if status.as_u16() == 403 || status.as_u16() == 429 {
        return Err("Превышен лимит запросов к GitHub API, попробуйте позже".to_string());
    }
    if !status.is_success() {
        return Err(format!("GitHub API вернул статус {status}"));
    }

    let release: GitHubReleaseResponse = resp
        .json()
        .await
        .map_err(|e| format!("Ошибка разбора ответа GitHub: {e}"))?;
    Ok(parse_github_release(
        release,
        current_version,
        current_target_platform(),
    ))
}

#[cfg(target_os = "android")]
pub async fn check_for_release(current_version: &str) -> Result<UpdateInfo, String> {
    // На Android сетевой запрос выполняет нативный HttpURLConnection в MainActivity (LocalNotesNative),
    // чтобы использовать системный хранилище сертификатов Android и нативные редиректы.
    let clean_current = normalize_version(current_version);
    Ok(UpdateInfo {
        update_available: false,
        current_version: clean_current.clone(),
        latest_version: clean_current,
        release_title: String::new(),
        release_notes: String::new(),
        published_at: String::new(),
        html_url: GITHUB_RELEASES_PAGE_URL.to_string(),
        platform: "android".to_string(),
        asset_name: String::new(),
        download_url: String::new(),
        asset_size: 0,
    })
}

#[cfg(not(target_os = "android"))]
fn sanitize_asset_filename(raw: &str, version: &str) -> String {
    let base: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let ver: String = normalize_version(version)
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if base.is_empty() {
        format!("LocalNotes-{ver}-Setup.exe")
    } else {
        format!("v{ver}-{base}")
    }
}

#[cfg(not(target_os = "android"))]
fn verify_installer_magic(path: &PathBuf) -> Result<(), String> {
    use std::io::Read;
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let meta = f.metadata().map_err(|e| e.to_string())?;
    if meta.len() < 100_000 {
        return Err("Скачанный файл обновления слишком мал или повреждён".to_string());
    }
    let mut header = [0u8; 2];
    f.read_exact(&mut header).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    if &header != b"MZ" {
        return Err("Скачанный файл не является корректным Windows-установщиком (.exe)".to_string());
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
pub async fn download_update_installer(
    app: &AppHandle,
    state: &AppState,
    download_url: &str,
    asset_name: &str,
    version: &str,
    expected_size: u64,
) -> Result<String, String> {
    use futures_util::StreamExt;
    use std::io::Write;
    use std::time::Instant;

    if !is_allowed_github_url(download_url) {
        return Err("Неразрешённый URL для загрузки обновления".to_string());
    }

    let (app_data_dir, _) = state.wait_core_ready().await?;
    let cache_root = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| app_data_dir.join("cache"));
    let updates_dir = cache_root.join("updates");
    std::fs::create_dir_all(&updates_dir).map_err(|e| e.to_string())?;

    let safe_name = sanitize_asset_filename(asset_name, version);
    let final_path = updates_dir.join(&safe_name);

    // Если файл уже был скачан целиком — не качаем повторно
    if final_path.is_file() {
        let len_ok = std::fs::metadata(&final_path)
            .map(|m| expected_size == 0 || m.len() == expected_size)
            .unwrap_or(false);
        if len_ok && verify_installer_magic(&final_path).is_ok() {
            let final_str = final_path.to_string_lossy().into_owned();
            if let Ok(mut g) = state.downloaded_update.lock() {
                *g = Some(DownloadedUpdate {
                    version: normalize_version(version),
                    path: final_path.clone(),
                    asset_name: safe_name,
                });
            }
            let _ = app.emit(
                "app-update-progress",
                UpdateDownloadProgress {
                    downloaded: expected_size,
                    total: expected_size,
                    percent: 100,
                    stage: "ready".to_string(),
                    file_path: Some(final_str.clone()),
                },
            );
            return Ok(final_str);
        }
    }

    // Удаляем устаревшие кэшированные установщики, чтобы не копить мусор
    if let Ok(entries) = std::fs::read_dir(&updates_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p != final_path {
                let _ = std::fs::remove_file(p);
            }
        }
    }

    let part_path = updates_dir.join(format!("{safe_name}.part"));
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(600))
        .user_agent(format!(
            "LocalNotes/{}",
            app.package_info().version
        ))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp = client
        .get(download_url)
        .send()
        .await
        .map_err(|e| format!("Ошибка загрузки обновления: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Сервер загрузки вернул ошибку {}", resp.status()));
    }
    if !is_allowed_github_url(resp.url().as_str()) {
        return Err("Перенаправление на недоверенный домен отклонено".to_string());
    }

    let total = resp.content_length().unwrap_or(expected_size);
    let mut file = std::fs::File::create(&part_path).map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let mut last_percent: u8 = 0;

    let _ = app.emit(
        "app-update-progress",
        UpdateDownloadProgress {
            downloaded: 0,
            total,
            percent: 0,
            stage: "downloading".to_string(),
            file_path: None,
        },
    );

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| {
            let _ = std::fs::remove_file(&part_path);
            format!("Обрыв загрузки: {e}")
        })?;
        file.write_all(&chunk).map_err(|e| {
            let _ = std::fs::remove_file(&part_path);
            e.to_string()
        })?;
        downloaded += chunk.len() as u64;

        let percent = downloaded
            .saturating_mul(100)
            .checked_div(total)
            .unwrap_or(0)
            .min(100) as u8;
        if percent != last_percent && (last_emit.elapsed().as_millis() >= 120 || percent == 100) {
            last_emit = Instant::now();
            last_percent = percent;
            let _ = app.emit(
                "app-update-progress",
                UpdateDownloadProgress {
                    downloaded,
                    total,
                    percent,
                    stage: "downloading".to_string(),
                    file_path: None,
                },
            );
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);

    if expected_size > 0 && downloaded != expected_size {
        let _ = std::fs::remove_file(&part_path);
        return Err(format!(
            "Размер файла не совпадает (получено {downloaded}, ожидалось {expected_size})"
        ));
    }

    if let Err(err) = verify_installer_magic(&part_path) {
        let _ = std::fs::remove_file(&part_path);
        return Err(err);
    }

    if final_path.exists() {
        let _ = std::fs::remove_file(&final_path);
    }
    std::fs::rename(&part_path, &final_path).map_err(|e| e.to_string())?;

    let final_str = final_path.to_string_lossy().into_owned();
    if let Ok(mut g) = state.downloaded_update.lock() {
        *g = Some(DownloadedUpdate {
            version: normalize_version(version),
            path: final_path,
            asset_name: safe_name,
        });
    }

    let _ = app.emit(
        "app-update-progress",
        UpdateDownloadProgress {
            downloaded,
            total: if total > 0 { total } else { downloaded },
            percent: 100,
            stage: "ready".to_string(),
            file_path: Some(final_str.clone()),
        },
    );

    Ok(final_str)
}

#[cfg(target_os = "android")]
pub async fn download_update_installer(
    _app: &AppHandle,
    _state: &AppState,
    _download_url: &str,
    _asset_name: &str,
    _version: &str,
    _expected_size: u64,
) -> Result<String, String> {
    Err("На Android загрузка выполняется через нативный загрузчик LocalNotesNative".to_string())
}

pub fn install_downloaded_update(app: &AppHandle, state: &AppState) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

        let downloaded = state
            .downloaded_update
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| "Установочный файл обновления ещё не загружен".to_string())?;

        let cache_root = app
            .path()
            .app_cache_dir()
            .unwrap_or_else(|_| {
                state
                    .app_data_dir
                    .get()
                    .cloned()
                    .unwrap_or_else(|| PathBuf::from(".localnotes-data"))
                    .join("cache")
            });
        let updates_dir = cache_root.join("updates");
        let canon_dir = updates_dir
            .canonicalize()
            .map_err(|e| format!("Папка обновлений недоступна: {e}"))?;
        let canon_file = downloaded
            .path
            .canonicalize()
            .map_err(|e| format!("Установщик не найден: {e}"))?;

        if !canon_file.starts_with(&canon_dir)
            || !canon_file
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("exe"))
                .unwrap_or(false)
        {
            return Err("Недопустимый путь установщика обновления".to_string());
        }

        verify_installer_magic(&canon_file)?;

        std::process::Command::new(&canon_file)
            .args(["/P", "/UPDATE", "/R"])
            .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
            .spawn()
            .map_err(|e| format!("Не удалось запустить установщик: {e}"))?;

        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(160)).await;
            app_clone.exit(0);
        });
        let _ = downloaded.version;
        let _ = downloaded.asset_name;
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, state);
        Err("Прямая установка EXE поддерживается только на Windows".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_comparison_handles_v_prefix_and_prerelease() {
        assert!(is_newer_version("2.0.1", "v2.0.2"));
        assert!(is_newer_version("v2.0.1", "2.1.0"));
        assert!(is_newer_version("2.0.9", "2.0.10"));
        assert!(!is_newer_version("2.0.1", "v2.0.1"));
        assert!(!is_newer_version("2.0.2", "v2.0.1"));
        assert!(is_newer_version("2.0.2-beta.1", "v2.0.2"));
        assert!(!is_newer_version("2.0.2", "v2.0.2-beta.1"));
    }

    #[test]
    fn test_github_url_allowlist() {
        assert!(is_allowed_github_url(
            "https://github.com/aiyanabhanda/LocalNotes/releases/download/v2.0.2/LocalNotes-Windows-Setup.exe"
        ));
        assert!(is_allowed_github_url(
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/abc"
        ));
        assert!(is_allowed_github_url(
            "https://release-assets.githubusercontent.com/github-production-release-asset/123"
        ));
        assert!(!is_allowed_github_url(
            "http://github.com/aiyanabhanda/LocalNotes/releases/download/v2.0.2/a.exe"
        ));
        assert!(!is_allowed_github_url(
            "https://github.com/otheruser/LocalNotes/releases/download/v2.0.2/a.exe"
        ));
        assert!(!is_allowed_github_url("https://evil.example.com/a.exe"));
    }

    #[test]
    fn test_parse_github_release_selects_platform_assets() {
        let json = r#"{
            "tag_name": "v2.0.2",
            "name": "LocalNotes v2.0.2",
            "body": "Исправления и автообновление",
            "html_url": "https://github.com/aiyanabhanda/LocalNotes/releases/tag/v2.0.2",
            "published_at": "2026-12-09T20:30:00Z",
            "draft": false,
            "prerelease": false,
            "assets": [
                {
                    "name": "LocalNotes-Android-arm64.apk",
                    "browser_download_url": "https://github.com/aiyanabhanda/LocalNotes/releases/download/v2.0.2/LocalNotes-Android-arm64.apk",
                    "size": 24424133
                },
                {
                    "name": "LocalNotes-Windows-Setup.exe",
                    "browser_download_url": "https://github.com/aiyanabhanda/LocalNotes/releases/download/v2.0.2/LocalNotes-Windows-Setup.exe",
                    "size": 8937206
                }
            ]
        }"#;
        let parsed: GitHubReleaseResponse = serde_json::from_str(json).unwrap();
        let win = parse_github_release(parsed.clone(), "2.0.1", "windows");
        assert!(win.update_available);
        assert_eq!(win.latest_version, "2.0.2");
        assert_eq!(win.asset_name, "LocalNotes-Windows-Setup.exe");
        assert_eq!(win.asset_size, 8937206);

        let droid = parse_github_release(parsed, "2.0.2", "android");
        assert!(!droid.update_available);
        assert_eq!(droid.asset_name, "LocalNotes-Android-arm64.apk");
    }
}
