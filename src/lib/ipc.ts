import { invoke as tauriInvoke, isTauri } from '@tauri-apps/api/core';
import { listen as tauriListen, type EventCallback, type UnlistenFn } from '@tauri-apps/api/event';
import type { ReadingProgress } from '../types';

/**
 * Слой IPC: в нативном окне Tauri — настоящие вызовы, в обычном браузере
 * (npm run dev) — безопасный fallback на мок-бэкенд с реалистичными данными.
 */

export const isNative = (): boolean => {
  try {
    return isTauri();
  } catch {
    return false;
  }
};

type MockModule = typeof import('./mockBackend');
let mockPromise: Promise<MockModule> | null = null;
const loadMock = (): Promise<MockModule> => {
  if (!mockPromise) mockPromise = import('./mockBackend');
  return mockPromise;
};

export async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isNative()) {
    return tauriInvoke<T>(cmd, args);
  }
  const mock = await loadMock();
  return mock.mockInvoke<T>(cmd, args ?? {});
}

export async function listen<T>(event: string, handler: EventCallback<T>): Promise<UnlistenFn> {
  if (isNative()) {
    return tauriListen<T>(event, handler);
  }
  const mock = await loadMock();
  return mock.mockListen<T>(event, handler as (e: { payload: T }) => void);
}

export const isAndroid = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent);
};

/** Быстрое конвертирование Uint8Array -> base64 без переполнения стека и Array.from. */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export async function saveAttachmentBytes(fileName: string, bytes: Uint8Array): Promise<string> {
  if (isNative()) {
    return invoke<string>('save_attachment', {
      fileName,
      bytesBase64: bytesToBase64(bytes),
    });
  }
  return invoke<string>('save_attachment', {
    fileName,
    bytes,
  });
}

export const DEFAULT_ANDROID_VAULT_PATH = 'localnotes://default-vault';
const ANDROID_FOLDER_RESULT_EVENT = 'localnotes:android-folder-result';

interface AndroidFolderResultDetail {
  callbackId?: string;
  status?: 'ok' | 'cancelled' | 'permission_denied' | 'error';
  path?: string;
  error?: string;
}

interface AndroidNativeVaultBridge {
  hasAllFilesAccess?: () => boolean;
  requestAllFilesAccess?: (callbackId: string) => void;
  pickVaultFolder?: (callbackId: string) => void;
}

async function pickAndroidDirectory(): Promise<string | null> {
  const bridge =
    typeof window !== 'undefined'
      ? (window as Window & { LocalNotesNative?: AndroidNativeVaultBridge }).LocalNotesNative
      : undefined;

  if (!bridge?.pickVaultFolder) {
    throw new Error('Нативный модуль выбора папки Android не инициализирован');
  }

  return await new Promise<string | null>((resolve, reject) => {
    const callbackId = `folder_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const onResult = (ev: Event) => {
      const detail = (ev as CustomEvent<AndroidFolderResultDetail>).detail;
      if (!detail || detail.callbackId !== callbackId) return;
      window.removeEventListener(ANDROID_FOLDER_RESULT_EVENT, onResult);

      if (detail.status === 'ok') {
        resolve(detail.path ?? null);
      } else if (detail.status === 'cancelled') {
        resolve(null);
      } else {
        reject(
          new Error(
            detail.error || 'Не удалось выбрать папку на устройстве или получить доступ к файлам.'
          )
        );
      }
    };

    window.addEventListener(ANDROID_FOLDER_RESULT_EVENT, onResult);
    try {
      bridge.pickVaultFolder!(callbackId);
    } catch (err) {
      window.removeEventListener(ANDROID_FOLDER_RESULT_EVENT, onResult);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export interface PickDirectoryOptions {
  title?: string;
}

export async function pickDirectory(options: PickDirectoryOptions = {}): Promise<string | null> {
  if (isNative()) {
    if (isAndroid()) {
      return pickAndroidDirectory();
    }
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({ directory: true, multiple: false, title: options.title });
    return typeof selected === 'string' && selected ? selected : null;
  }
  const mock = await loadMock();
  return mock.MOCK_VAULT_PATH;
}

/** Эффективное чтение бинарного файла из Vault (ArrayBuffer без JSON-сериализации в Tauri v2). */
export async function readVaultBinary(relPath: string): Promise<Uint8Array> {
  if (isNative()) {
    const raw = await tauriInvoke<ArrayBuffer | number[]>('read_vault_binary', { relPath });
    if (raw instanceof ArrayBuffer) {
      return new Uint8Array(raw);
    }
    if (ArrayBuffer.isView(raw)) {
      return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    }
    return new Uint8Array(raw);
  }
  const mock = await loadMock();
  return mock.mockReadBinary(relPath);
}

export function guessMimeType(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.webm')) return 'audio/webm';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  return 'application/octet-stream';
}

const attachmentUrlCache = new Map<string, string>();
const attachmentPendingCache = new Map<string, Promise<string>>();

export function invalidateAttachmentCache(relPath?: string): void {
  if (relPath) {
    const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const existing = attachmentUrlCache.get(norm);
    if (existing) {
      URL.revokeObjectURL(existing);
      attachmentUrlCache.delete(norm);
    }
    attachmentPendingCache.delete(norm);
    return;
  }
  attachmentUrlCache.forEach((url) => URL.revokeObjectURL(url));
  attachmentUrlCache.clear();
  attachmentPendingCache.clear();
}

export async function getAttachmentObjectUrl(relPath: string): Promise<string> {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const cached = attachmentUrlCache.get(norm);
  if (cached) return cached;

  const inflight = attachmentPendingCache.get(norm);
  if (inflight) return inflight;

  const promise = (async () => {
    const bytes = await readVaultBinary(norm);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: guessMimeType(norm) });
    const url = URL.createObjectURL(blob);
    attachmentUrlCache.set(norm, url);
    attachmentPendingCache.delete(norm);
    return url;
  })().catch((err) => {
    attachmentPendingCache.delete(norm);
    throw err;
  });

  attachmentPendingCache.set(norm, promise);
  return promise;
}

/**
 * На десктопе заранее запрашивает место сохранения PDF (до рендера),
 * возвращая null, если пользователь отменил диалог.
 */
export async function pickPdfSaveTarget(fileName: string): Promise<{ cancelled: boolean; targetPath: string | null }> {
  const cleanName = fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  if (!isNative() || isAndroid()) {
    return { cancelled: false, targetPath: null };
  }
  try {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const chosen = await save({
      defaultPath: cleanName,
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
    });
    if (chosen === null) {
      return { cancelled: true, targetPath: null };
    }
    return { cancelled: false, targetPath: typeof chosen === 'string' && chosen ? chosen : null };
  } catch {
    return { cancelled: false, targetPath: null };
  }
}

export async function saveExportedPdf(
  fileName: string,
  pdfBytes: Uint8Array,
  presetTargetPath: string | null = null
): Promise<string> {
  const cleanName = fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`;

  if (isNative()) {
    const savedPath = await invoke<string>('save_exported_pdf', {
      fileName: cleanName,
      bytesBase64: bytesToBase64(pdfBytes),
      targetPath: presetTargetPath,
    });

    // На Android дополнительно предлагаем системное меню «Поделиться» чтобы сохранить в Загрузки / открыть в PDF-ридере
    if (isAndroid() && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        const copy = new Uint8Array(pdfBytes.byteLength);
        copy.set(pdfBytes);
        const file = new File([copy], cleanName, { type: 'application/pdf' });
        if (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] })) {
          await navigator.share({ title: cleanName, files: [file] });
        }
      } catch {
        // Игнорируем отмену Share Sheet — файл всё равно уже сохранён в Vault/exports
      }
    }
    return savedPath;
  }

  // Browser fallback: trigger genuine downloadable PDF file
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = cleanName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  return cleanName;
}

export async function getReadingProgressMap(): Promise<Record<string, ReadingProgress>> {
  try {
    return await invoke<Record<string, ReadingProgress>>('get_reading_progress');
  } catch {
    return {};
  }
}

export async function saveReadingProgress(
  relPath: string,
  progress: ReadingProgress
): Promise<void> {
  try {
    await invoke('save_reading_progress', { relPath, progress });
  } catch {
    // Ignore storage errors gracefully
  }
}
