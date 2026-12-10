import { create } from 'zustand';
import { toast } from 'sonner';
import { invalidateAttachmentCache, invoke, isAndroid, isNative } from '../lib/ipc';
import {
  checkForAppUpdate,
  downloadAndInstallAppUpdate,
  getInstalledAppVersion,
  markUpdateCheckedNow,
  shouldRunAutoUpdateCheck,
} from '../lib/updater';
import { getDocumentKind, isBookPath, isPdfPath, stripDocumentExtension } from '../lib/paths';
import type {
  BacklinkItem,
  DeviceInfo,
  DiscoveredPeer,
  EditorViewMode,
  FileNode,
  NoteMeta,
  OpenTab,
  PairedPeer,
  PinSession,
  SyncResult,
  SyncStatus,
  ThemeMode,
  UpdateDownloadProgress,
  UpdateInfo,
  VaultIndex,
} from '../types';

function loadSavedTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('localnotes_theme');
    return saved === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function applyThemeClass(theme: ThemeMode) {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      meta.content = theme === 'dark' ? '#181A1F' : '#EEF1F6';
    }
    const nativeBridge = (
      window as Window & { LocalNotesNative?: { setSystemTheme?: (isDark: boolean) => void } }
    ).LocalNotesNative;
    nativeBridge?.setSystemTheme?.(theme === 'dark');
  }
  try {
    localStorage.setItem('localnotes_theme', theme);
  } catch {
    // ignore storage errors
  }
}

function titleFromRelPath(relPath: string): string {
  const parts = relPath.split('/');
  const fileName = parts[parts.length - 1] ?? relPath;
  return stripDocumentExtension(fileName);
}

function sanitizeNoteTarget(raw: string): string {
  const beforeAlias = raw.split('|')[0]?.split('#')[0]?.trim() ?? '';
  const cleaned = beforeAlias
    .replace(/\\/g, '/')
    .replace(/\.\./g, '')
    .replace(/^\/+|\/+$/g, '');
  return cleaned;
}

export interface AppStoreState {
  initialized: boolean;
  loading: boolean;
  errorMessage: string | null;
  vaultPath: string | null;
  vaultName: string;
  tree: FileNode[];
  notes: NoteMeta[];
  backlinks: Record<string, BacklinkItem[]>;
  allTags: string[];
  openTabs: OpenTab[];
  activeTabPath: string | null;
  viewMode: EditorViewMode;
  theme: ThemeMode;
  sidebarOpen: boolean;
  rightPanelOpen: boolean;
  sidebarFilter: string;
  quickSwitcherOpen: boolean;
  pairingModalOpen: boolean;
  deviceInfo: DeviceInfo | null;
  discoveredPeers: DiscoveredPeer[];
  pairedPeers: PairedPeer[];
  pinSession: PinSession | null;
  syncStatus: SyncStatus;

  initApp: () => Promise<void>;
  selectVault: (path: string, createWelcome: boolean) => Promise<void>;
  refreshVault: () => Promise<void>;
  openNote: (relPath: string) => Promise<void>;
  openNoteByWikiLink: (target: string) => Promise<void>;
  closeTab: (relPath: string) => void;
  setActiveTab: (relPath: string) => void;
  updateTabContent: (relPath: string, content: string) => void;
  saveNote: (relPath: string, contentOverride?: string) => Promise<void>;
  saveActiveNoteAndSync: () => Promise<void>;
  createNewNote: (folderPath?: string) => Promise<void>;
  createItem: (relPath: string, isDir: boolean, initialContent?: string) => Promise<void>;
  renameItem: (oldRelPath: string, newRelPath: string) => Promise<void>;
  deleteItem: (relPath: string) => Promise<void>;
  handleVaultChangedEvent: (index: VaultIndex) => void;
  handleFilesUpdatedEvent: (changedPaths: string[]) => Promise<void>;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setViewMode: (mode: EditorViewMode) => void;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  toggleRightPanel: () => void;
  setRightPanelOpen: (open: boolean) => void;
  setSidebarFilter: (filter: string) => void;
  setQuickSwitcherOpen: (open: boolean) => void;
  setPairingModalOpen: (open: boolean) => void;
  setErrorMessage: (msg: string | null) => void;

  // Network actions (activated in Stages 4-5)
  refreshNetworkState: () => Promise<void>;
  setDiscoveredPeers: (peers: DiscoveredPeer[]) => void;
  upsertDiscoveredPeer: (peer: DiscoveredPeer) => void;
  removeDiscoveredPeer: (deviceId: string) => void;
  setPairedPeers: (peers: PairedPeer[]) => void;
  setPinSession: (session: PinSession | null) => void;
  setSyncStatus: (status: SyncStatus) => void;
  triggerSyncNow: () => Promise<void>;

  // Self-updater (GitHub Releases)
  appVersion: string;
  updateInfo: UpdateInfo | null;
  updateChecking: boolean;
  updateBannerDismissedVersion: string | null;
  updateModalOpen: boolean;
  updateProgress: UpdateDownloadProgress;
  updateError: string | null;
  setUpdateModalOpen: (open: boolean) => void;
  dismissUpdateBanner: () => void;
  setUpdateProgress: (progress: UpdateDownloadProgress) => void;
  checkForUpdates: (manual?: boolean) => Promise<void>;
  startAppUpdate: () => Promise<void>;
}

const initialTheme = loadSavedTheme();
applyThemeClass(initialTheme);
const initialDesktop = typeof window === 'undefined' ? true : window.innerWidth >= 768;

export const useAppStore = create<AppStoreState>((set, get) => ({
  initialized: false,
  loading: false,
  errorMessage: null,
  vaultPath: null,
  vaultName: 'LocalNotes',
  tree: [],
  notes: [],
  backlinks: {},
  allTags: [],
  openTabs: [],
  activeTabPath: null,
  viewMode: 'live',
  theme: initialTheme,
  sidebarOpen: initialDesktop,
  rightPanelOpen: initialDesktop,
  sidebarFilter: '',
  quickSwitcherOpen: false,
  pairingModalOpen: false,
  deviceInfo: null,
  discoveredPeers: [],
  pairedPeers: [],
  pinSession: null,
  syncStatus: {
    state: 'idle',
    message: 'Офлайн / готов к синхронизации',
  },
  appVersion: '2.0.5',
  updateInfo: null,
  updateChecking: false,
  updateBannerDismissedVersion: null,
  updateModalOpen: false,
  updateProgress: {
    downloaded: 0,
    total: 0,
    percent: 0,
    stage: 'idle',
    file_path: null,
    error: null,
  },
  updateError: null,

  initApp: async () => {
    set({ loading: true, errorMessage: null });
    try {
      const [vaultIndex, appVersion] = await Promise.all([
        invoke<VaultIndex | null>('get_vault_bootstrap'),
        getInstalledAppVersion(),
      ]);
      set({ appVersion });
      if (vaultIndex) {
        set({
          vaultPath: vaultIndex.vault_path,
          vaultName: vaultIndex.vault_name,
          tree: vaultIndex.tree,
          notes: vaultIndex.notes,
          backlinks: vaultIndex.backlinks,
          allTags: vaultIndex.all_tags,
        });
        const firstNote =
          vaultIndex.notes.find((n) => n.rel_path === 'Welcome.md') ?? vaultIndex.notes[0];
        if (firstNote) {
          await get().openNote(firstNote.rel_path);
        }
      }
      await get().refreshNetworkState();
    } catch (err) {
      set({ errorMessage: String(err) });
    } finally {
      set({ initialized: true, loading: false });
    }
  },

  selectVault: async (path, createWelcome) => {
    set({ loading: true, errorMessage: null });
    try {
      const index = await invoke<VaultIndex>('select_vault', {
        path,
        createWelcome,
      });
      set({
        vaultPath: index.vault_path,
        vaultName: index.vault_name,
        tree: index.tree,
        notes: index.notes,
        backlinks: index.backlinks,
        allTags: index.all_tags,
        openTabs: [],
        activeTabPath: null,
        viewMode: 'live',
      });
      const starter = index.notes.find((n) => n.rel_path === 'Welcome.md') ?? index.notes[0];
      if (starter) {
        await get().openNote(starter.rel_path);
      }
    } catch (err) {
      set({ errorMessage: String(err) });
    } finally {
      set({ loading: false });
    }
  },

  refreshVault: async () => {
    if (!get().vaultPath) return;
    try {
      const index = await invoke<VaultIndex>('get_file_tree');
      get().handleVaultChangedEvent(index);
    } catch (err) {
      set({ errorMessage: String(err) });
    }
  },

  openNote: async (relPath) => {
    const existing = get().openTabs.find((t) => t.rel_path === relPath);
    if (existing) {
      set((s) => ({
        activeTabPath: relPath,
        viewMode: s.viewMode === 'graph' ? 'live' : s.viewMode,
      }));
      return;
    }

    try {
      const kind = getDocumentKind(relPath);
      const content = kind === 'markdown' ? await invoke<string>('read_note', { relPath }) : '';
      const newTab: OpenTab = {
        rel_path: relPath,
        title: titleFromRelPath(relPath),
        content,
        saved_content: content,
        dirty: false,
        is_markdown: kind === 'markdown',
        kind,
      };
      set((s) => ({
        openTabs: [...s.openTabs, newTab],
        activeTabPath: relPath,
        viewMode: s.viewMode === 'graph' ? 'live' : s.viewMode,
      }));
    } catch (err) {
      set({ errorMessage: String(err) });
    }
  },

  openNoteByWikiLink: async (target) => {
    const clean = sanitizeNoteTarget(target);
    if (!clean) return;
    const lower = clean.toLowerCase();
    const lowerNoMd = lower.replace(/\.md$/i, '');
    const lowerMd = `${lowerNoMd}.md`;

    const notes = get().notes;
    const found =
      notes.find((n) => n.rel_path.toLowerCase() === lower) ??
      notes.find((n) => n.rel_path.toLowerCase() === lowerMd) ??
      notes.find((n) => stripDocumentExtension(n.rel_path).toLowerCase() === lowerNoMd) ??
      notes.find((n) => (n.rel_path.split('/').pop() ?? '').toLowerCase() === lower) ??
      notes.find((n) => n.title.toLowerCase() === stripDocumentExtension(lower));

    if (found) {
      await get().openNote(found.rel_path);
      return;
    }

    // Не создаём .md-файл для несуществующего PDF или электронной книги
    if (isPdfPath(clean) || isBookPath(clean)) {
      set({ errorMessage: `Файл «${clean}» не найден в хранилище` });
      return;
    }

    const newRelPath = clean.toLowerCase().endsWith('.md') ? clean : `${clean}.md`;
    const heading = titleFromRelPath(newRelPath);
    try {
      const index = await invoke<VaultIndex>('create_item', {
        relPath: newRelPath,
        isDir: false,
        initialContent: `# ${heading}\n\n`,
      });
      get().handleVaultChangedEvent(index);
      await get().openNote(newRelPath);
    } catch (err) {
      set({ errorMessage: String(err) });
    }
  },

  closeTab: (relPath) => {
    const closing = get().openTabs.find((t) => t.rel_path === relPath);
    if (closing?.dirty && closing.kind === 'markdown') {
      void get().saveNote(relPath, closing.content);
    }
    set((s) => {
      const idx = s.openTabs.findIndex((t) => t.rel_path === relPath);
      if (idx === -1) return s;
      const nextTabs = s.openTabs.filter((t) => t.rel_path !== relPath);
      let nextActive = s.activeTabPath;
      if (s.activeTabPath === relPath) {
        if (nextTabs.length === 0) {
          nextActive = null;
        } else {
          const fallbackIdx = Math.min(idx, nextTabs.length - 1);
          nextActive = nextTabs[fallbackIdx].rel_path;
        }
      }
      return { openTabs: nextTabs, activeTabPath: nextActive };
    });
  },

  setActiveTab: (relPath) =>
    set((s) => ({
      activeTabPath: relPath,
      viewMode: s.viewMode === 'graph' ? 'live' : s.viewMode,
    })),

  updateTabContent: (relPath, content) =>
    set((s) => ({
      openTabs: s.openTabs.map((t) =>
        t.rel_path === relPath
          ? { ...t, content, dirty: content !== t.saved_content }
          : t
      ),
    })),

  saveNote: async (relPath, contentOverride) => {
    const tab = get().openTabs.find((t) => t.rel_path === relPath);
    const contentToSave = contentOverride ?? tab?.content;
    if (contentToSave === undefined) return;
    if (tab && tab.kind !== 'markdown') return;
    try {
      const index = await invoke<VaultIndex>('write_note', {
        relPath,
        content: contentToSave,
      });
      set((s) => ({
        vaultPath: index.vault_path,
        vaultName: index.vault_name,
        tree: index.tree,
        notes: index.notes,
        backlinks: index.backlinks,
        allTags: index.all_tags,
        openTabs: s.openTabs.map((t) =>
          t.rel_path === relPath
            ? {
                ...t,
                saved_content: contentToSave,
                dirty: t.content !== contentToSave,
              }
            : t
        ),
      }));
    } catch (err) {
      set({ errorMessage: String(err) });
    }
  },

  saveActiveNoteAndSync: async () => {
    const active = get().activeTabPath;
    if (active) {
      await get().saveNote(active);
    }
    await get().triggerSyncNow();
  },

  createNewNote: async (folderPath) => {
    const notes = get().notes;
    const prefix = folderPath ? `${folderPath.replace(/^\/+|\/+$/g, '')}/` : '';
    let counter = 1;
    let candidate = `${prefix}Untitled.md`;
    const existingSet = new Set(notes.map((n) => n.rel_path.toLowerCase()));
    while (existingSet.has(candidate.toLowerCase())) {
      counter += 1;
      candidate = `${prefix}Untitled ${counter}.md`;
    }
    const heading = titleFromRelPath(candidate);
    await get().createItem(candidate, false, `# ${heading}\n\n`);
    await get().openNote(candidate);
  },

  createItem: async (relPath, isDir, initialContent) => {
    try {
      const index = await invoke<VaultIndex>('create_item', {
        relPath,
        isDir,
        initialContent: initialContent ?? null,
      });
      get().handleVaultChangedEvent(index);
    } catch (err) {
      set({ errorMessage: String(err) });
    }
  },

  renameItem: async (oldRelPath, newRelPath) => {
    if (oldRelPath === newRelPath) return;
    try {
      const index = await invoke<VaultIndex>('rename_item', {
        oldRelPath,
        newRelPath,
      });
      set((s) => {
        const oldPrefix = `${oldRelPath}/`;
        const remap = (p: string) => {
          if (p === oldRelPath) return newRelPath;
          if (p.startsWith(oldPrefix)) return `${newRelPath}/${p.slice(oldPrefix.length)}`;
          return p;
        };
        return {
          vaultPath: index.vault_path,
          vaultName: index.vault_name,
          tree: index.tree,
          notes: index.notes,
          backlinks: index.backlinks,
          allTags: index.all_tags,
          openTabs: s.openTabs.map((t) => {
            const nextPath = remap(t.rel_path);
            return nextPath === t.rel_path
              ? t
              : { ...t, rel_path: nextPath, title: titleFromRelPath(nextPath) };
          }),
          activeTabPath: s.activeTabPath ? remap(s.activeTabPath) : null,
        };
      });
    } catch (err) {
      set({ errorMessage: String(err) });
    }
  },

  deleteItem: async (relPath) => {
    try {
      const index = await invoke<VaultIndex>('delete_item', { relPath });
      const prefix = `${relPath}/`;
      set((s) => {
        const nextTabs = s.openTabs.filter(
          (t) => t.rel_path !== relPath && !t.rel_path.startsWith(prefix)
        );
        const activeStillValid =
          s.activeTabPath && nextTabs.some((t) => t.rel_path === s.activeTabPath);
        return {
          vaultPath: index.vault_path,
          vaultName: index.vault_name,
          tree: index.tree,
          notes: index.notes,
          backlinks: index.backlinks,
          allTags: index.all_tags,
          openTabs: nextTabs,
          activeTabPath: activeStillValid
            ? s.activeTabPath
            : nextTabs[0]?.rel_path ?? null,
        };
      });
    } catch (err) {
      set({ errorMessage: String(err) });
    }
  },

  handleVaultChangedEvent: (index) => {
    set({
      vaultPath: index.vault_path,
      vaultName: index.vault_name,
      tree: index.tree,
      notes: index.notes,
      backlinks: index.backlinks,
      allTags: index.all_tags,
    });
  },

  handleFilesUpdatedEvent: async (changedPaths) => {
    for (const p of changedPaths) {
      invalidateAttachmentCache(p);
    }
    const changedSet = new Set(changedPaths);
    const tabs = get().openTabs;
    for (const tab of tabs) {
      if (!changedSet.has(tab.rel_path) || tab.dirty || tab.kind !== 'markdown') continue;
      try {
        const freshContent = await invoke<string>('read_note', { relPath: tab.rel_path });
        set((s) => ({
          openTabs: s.openTabs.map((t) =>
            t.rel_path === tab.rel_path && !t.dirty
              ? { ...t, content: freshContent, saved_content: freshContent }
              : t
          ),
        }));
      } catch {
        // File might have been deleted externally
      }
    }
  },

  setTheme: (theme) => {
    applyThemeClass(theme);
    set({ theme });
  },
  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    applyThemeClass(next);
    set({ theme: next });
  },
  setViewMode: (viewMode) => set({ viewMode }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  toggleRightPanel: () => set((s) => ({ rightPanelOpen: !s.rightPanelOpen })),
  setRightPanelOpen: (rightPanelOpen) => set({ rightPanelOpen }),
  setSidebarFilter: (sidebarFilter) => set({ sidebarFilter }),
  setQuickSwitcherOpen: (quickSwitcherOpen) => set({ quickSwitcherOpen }),
  setPairingModalOpen: (pairingModalOpen) => set({ pairingModalOpen }),
  setErrorMessage: (errorMessage) => set({ errorMessage }),

  refreshNetworkState: async () => {
    try {
      const [deviceInfo, discoveredPeers, pairedPeers] = await Promise.all([
        invoke<DeviceInfo>('get_sync_info'),
        invoke<DiscoveredPeer[]>('get_discovered_peers'),
        invoke<PairedPeer[]>('get_paired_peers'),
      ]);
      set({ deviceInfo, discoveredPeers, pairedPeers });
    } catch {
      // Network commands may be unavailable during early startup
    }
  },

  setDiscoveredPeers: (discoveredPeers) => set({ discoveredPeers }),
  upsertDiscoveredPeer: (peer) =>
    set((s) => {
      const idx = s.discoveredPeers.findIndex((p) => p.device_id === peer.device_id);
      if (idx === -1) return { discoveredPeers: [...s.discoveredPeers, peer] };
      const next = [...s.discoveredPeers];
      next[idx] = peer;
      return { discoveredPeers: next };
    }),
  removeDiscoveredPeer: (deviceId) =>
    set((s) => ({
      discoveredPeers: s.discoveredPeers.filter((p) => p.device_id !== deviceId),
    })),
  setPairedPeers: (pairedPeers) => set({ pairedPeers }),
  setPinSession: (pinSession) => set({ pinSession }),
  setSyncStatus: (syncStatus) => set({ syncStatus }),

  triggerSyncNow: async () => {
    if (!get().vaultPath) return;
    set({
      syncStatus: {
        state: 'syncing',
        message: 'Синхронизация по LAN...',
      },
    });
    try {
      const results = await invoke<SyncResult[]>('sync_now');
      await get().refreshVault();
      const summary =
        results.length === 0
          ? 'Нет подключённых пиров в сети'
          : `Синхронизировано пиров: ${results.length}`;
      set({
        syncStatus: {
          state: 'synced',
          message: summary,
          last_sync_ms: Date.now(),
        },
      });
    } catch (err) {
      const msg = String(err);
      if (msg.includes('Command sync_now not found')) {
        set({
          syncStatus: {
            state: 'idle',
            message: 'Сохранено локально',
            last_sync_ms: Date.now(),
          },
        });
      } else {
        set({
          syncStatus: {
            state: 'error',
            message: msg,
          },
        });
      }
    }
  },

  setUpdateModalOpen: (updateModalOpen) => set({ updateModalOpen }),

  dismissUpdateBanner: () =>
    set((s) => ({
      updateBannerDismissedVersion: s.updateInfo?.latest_version ?? s.updateBannerDismissedVersion,
    })),

  setUpdateProgress: (updateProgress) =>
    set((s) => ({
      updateProgress,
      updateError: updateProgress.stage === 'error' ? updateProgress.error ?? 'Ошибка обновления' : s.updateError,
    })),

  checkForUpdates: async (manual = false) => {
    const state = get();
    if (state.updateChecking) return;
    if (!manual && !shouldRunAutoUpdateCheck()) return;

    set({ updateChecking: true, ...(manual ? { updateError: null } : {}) });
    try {
      const info = await checkForAppUpdate();
      markUpdateCheckedNow();
      set((s) => ({
        updateInfo: info,
        appVersion: info.current_version || s.appVersion,
        updateChecking: false,
        updateError: null,
        updateBannerDismissedVersion: manual ? null : s.updateBannerDismissedVersion,
      }));
      if (manual) {
        if (info.update_available) {
          toast.success(`Найдено обновление v${info.latest_version}`);
        } else {
          toast.info(`У вас установлена последняя версия v${info.current_version}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({
        updateChecking: false,
        ...(manual ? { updateError: msg } : {}),
      });
      if (manual) {
        toast.error(`Не удалось проверить обновления: ${msg}`);
      }
    }
  },

  startAppUpdate: async () => {
    const state = get();
    const info = state.updateInfo;
    if (!info || !info.update_available || state.updateProgress.stage === 'downloading') return;

    set({
      updateError: null,
      updateProgress: {
        downloaded: 0,
        total: info.asset_size || 0,
        percent: 0,
        stage: 'downloading',
        file_path: state.updateProgress.file_path,
        error: null,
      },
    });

    try {
      // Сохраняем несохранённые заметки перед возможным перезапуском на Windows
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('localnotes:flush-active-save'));
      }
      const dirtyTabs = get().openTabs.filter((t) => t.dirty && t.kind === 'markdown');
      for (const tab of dirtyTabs) {
        await get().saveNote(tab.rel_path, tab.content);
      }

      const readyPath =
        state.updateProgress.stage === 'ready' ||
        state.updateProgress.stage === 'needs_permission'
          ? state.updateProgress.file_path
          : null;

      await downloadAndInstallAppUpdate(info, readyPath);

      if (!isNative()) {
        set((s) => ({
          updateProgress: {
            ...s.updateProgress,
            percent: 100,
            stage: 'ready',
          },
        }));
        toast.success(
          `Установщик v${info.latest_version} загружен (демо-режим браузера)`
        );
      } else if (!isAndroid()) {
        toast.success(`Установщик v${info.latest_version} запущен, выполняется обновление...`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({
        updateError: msg,
        updateProgress: {
          downloaded: 0,
          total: info.asset_size || 0,
          percent: 0,
          stage: 'error',
          file_path: null,
          error: msg,
        },
      });
      toast.error(`Ошибка обновления: ${msg}`);
    }
  },
}));
