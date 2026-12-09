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

export interface PickDirectoryOptions {
  title?: string;
}

export async function pickDirectory(options: PickDirectoryOptions = {}): Promise<string | null> {
  if (isNative()) {
    if (isAndroid()) {
      return 'content://android-localnotes-vault';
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
    const existing = attachmentUrlCache.get(relPath);
    if (existing) {
      URL.revokeObjectURL(existing);
      attachmentUrlCache.delete(relPath);
    }
    attachmentPendingCache.delete(relPath);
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

export async function saveExportedPdf(fileName: string, pdfBytes: Uint8Array): Promise<string> {
  const cleanName = fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`;

  if (isNative()) {
    let targetPath: string | null = null;
    if (!isAndroid()) {
      try {
        const { save } = await import('@tauri-apps/plugin-dialog');
        const chosen = await save({
          defaultPath: cleanName,
          filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
        });
        if (typeof chosen === 'string' && chosen) {
          targetPath = chosen;
        }
      } catch {
        // Fallback to saving into Vault exports/
      }
    }
    return invoke<string>('save_exported_pdf', {
      fileName: cleanName,
      bytes: Array.from(pdfBytes),
      targetPath,
    });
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
