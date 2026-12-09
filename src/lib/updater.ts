import { invoke, isAndroid, isNative, listen } from './ipc';
import type { UpdateDownloadProgress, UpdateInfo } from '../types';

export const GITHUB_RELEASES_URL = 'https://github.com/aiyanabhanda/LocalNotes/releases';
const ANDROID_RELEASE_EVENT = 'localnotes:android-release-json';
const ANDROID_PROGRESS_EVENT = 'localnotes:android-update-progress';
const UPDATE_LAST_CHECK_KEY = 'localnotes_update_last_check_ms';
export const AUTO_CHECK_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 часов

interface AndroidNativeUpdater {
  fetchLatestReleaseJson?: (requestId: string) => void;
  downloadAndInstallApk?: (
    downloadUrl: string,
    version: string,
    assetName: string,
    expectedSizeStr: string
  ) => void;
  installApk?: (apkPath: string) => void;
}

function getAndroidBridge(): AndroidNativeUpdater | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { LocalNotesNative?: AndroidNativeUpdater }).LocalNotesNative;
}

export function formatBytesRu(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function shouldRunAutoUpdateCheck(): boolean {
  try {
    if (
      typeof window !== 'undefined' &&
      !isNative() &&
      new URLSearchParams(window.location.search).has('mockUpdate')
    ) {
      return true;
    }
    const raw = localStorage.getItem(UPDATE_LAST_CHECK_KEY);
    if (!raw) return true;
    const prev = Number(raw);
    if (!Number.isFinite(prev) || prev <= 0) return true;
    return Date.now() - prev >= AUTO_CHECK_COOLDOWN_MS;
  } catch {
    return true;
  }
}

export function markUpdateCheckedNow(): void {
  try {
    localStorage.setItem(UPDATE_LAST_CHECK_KEY, String(Date.now()));
  } catch {
    // ignore storage limits
  }
}

async function fetchReleaseJsonViaAndroidBridge(): Promise<string> {
  const bridge = getAndroidBridge();
  if (!bridge?.fetchLatestReleaseJson) {
    const resp = await fetch('https://api.github.com/repos/aiyanabhanda/LocalNotes/releases/latest', {
      headers: {
        Accept: 'application/vnd.github+json',
      },
    });
    if (!resp.ok) {
      throw new Error(`GitHub API вернул статус ${resp.status}`);
    }
    return await resp.text();
  }

  return await new Promise<string>((resolve, reject) => {
    const reqId = `upd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timer = window.setTimeout(() => {
      window.removeEventListener(ANDROID_RELEASE_EVENT, onResult);
      reject(new Error('Таймаут проверки обновлений на GitHub'));
    }, 22_000);

    const onResult = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        requestId?: string;
        ok?: boolean;
        json?: string;
        error?: string;
      }>).detail;
      if (!detail || detail.requestId !== reqId) return;
      window.clearTimeout(timer);
      window.removeEventListener(ANDROID_RELEASE_EVENT, onResult);
      if (detail.ok && detail.json) {
        resolve(detail.json);
      } else {
        reject(new Error(detail.error || 'Не удалось получить данные релиза'));
      }
    };

    window.addEventListener(ANDROID_RELEASE_EVENT, onResult);
    bridge.fetchLatestReleaseJson!(reqId);
  });
}

export async function getInstalledAppVersion(): Promise<string> {
  try {
    return await invoke<string>('get_app_version');
  } catch {
    return '2.0.2';
  }
}

export async function checkForAppUpdate(): Promise<UpdateInfo> {
  if (isNative() && isAndroid()) {
    const rawJson = await fetchReleaseJsonViaAndroidBridge();
    return await invoke<UpdateInfo>('parse_github_release_json', { json: rawJson });
  }
  return await invoke<UpdateInfo>('check_for_app_update');
}

export async function downloadAndInstallAppUpdate(
  info: UpdateInfo,
  existingReadyFilePath?: string | null
): Promise<string | null> {
  if (!info.download_url) {
    throw new Error('В релизе не найден установочный файл для вашей платформы');
  }

  if (isNative() && isAndroid()) {
    const bridge = getAndroidBridge();
    if (existingReadyFilePath && bridge?.installApk) {
      bridge.installApk(existingReadyFilePath);
      return existingReadyFilePath;
    }
    if (!bridge?.downloadAndInstallApk) {
      throw new Error('Нативный загрузчик Android недоступен');
    }
    bridge.downloadAndInstallApk(
      info.download_url,
      info.latest_version,
      info.asset_name || 'LocalNotes-Android-arm64.apk',
      String(info.asset_size || 0)
    );
    return null;
  }

  if (existingReadyFilePath) {
    await invoke('install_downloaded_update');
    return existingReadyFilePath;
  }

  const downloadedPath = await invoke<string>('download_app_update', {
    downloadUrl: info.download_url,
    assetName: info.asset_name || 'LocalNotes-Windows-Setup.exe',
    version: info.latest_version,
    expectedSize: info.asset_size || 0,
  });
  await invoke('install_downloaded_update');
  return downloadedPath;
}

export async function subscribeUpdateProgress(
  handler: (progress: UpdateDownloadProgress) => void
): Promise<() => void> {
  const unlistenTauri = await listen<UpdateDownloadProgress>('app-update-progress', (ev) => {
    handler(ev.payload);
  });

  const onAndroidProgress = (ev: Event) => {
    const detail = (ev as CustomEvent<UpdateDownloadProgress>).detail;
    if (detail) {
      handler(detail);
    }
  };
  window.addEventListener(ANDROID_PROGRESS_EVENT, onAndroidProgress);

  return () => {
    unlistenTauri();
    window.removeEventListener(ANDROID_PROGRESS_EVENT, onAndroidProgress);
  };
}
