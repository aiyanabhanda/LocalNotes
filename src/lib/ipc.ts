import { invoke as tauriInvoke, isTauri } from '@tauri-apps/api/core';
import { listen as tauriListen, type EventCallback, type UnlistenFn } from '@tauri-apps/api/event';

/**
 * Слой IPC: в нативном окне Tauri — настоящие вызовы, в обычном браузере
 * (npm run dev) — безопасный fallback на мок-бэкенд с реалистичными данными.
 * Контракты команд не меняются.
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
      // On Android, system folder pickers return content:// URIs incompatible with std::fs;
      // pass an empty sentinel so Rust uses the app-managed native LocalNotesVault directory.
      return 'content://android-localnotes-vault';
    }
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({ directory: true, multiple: false, title: options.title });
    return typeof selected === 'string' && selected ? selected : null;
  }
  const mock = await loadMock();
  return mock.MOCK_VAULT_PATH;
}
