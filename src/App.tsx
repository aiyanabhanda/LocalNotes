import { useEffect, useRef } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { ArrowRight, FileText, FolderOpen, FolderPlus, Moon, Sun, X } from 'lucide-react';
import { Toaster, toast } from 'sonner';
import { useIsMobile } from './hooks/useIsMobile';
import { DEFAULT_ANDROID_VAULT_PATH, isAndroid, listen, pickDirectory } from './lib/ipc';
import { toggleThemeSmooth } from './lib/theme';
import { subscribeUpdateProgress } from './lib/updater';
import { playPop } from './utils/sound';
import { Sidebar } from './components/layout/Sidebar';
import { TabBar } from './components/layout/TabBar';
import { RightPanel } from './components/layout/RightPanel';
import { StatusBar } from './components/layout/StatusBar';
import { MarkdownEditor } from './components/editor/MarkdownEditor';
import { GraphView } from './components/graph/GraphView';
import { PdfViewer } from './components/readers/PdfViewer';
import { BookReader } from './components/readers/BookReader';
import { QuickSwitcher } from './components/modals/QuickSwitcher';
import { PairingModal } from './components/modals/PairingModal';
import { UpdateModal } from './components/modals/UpdateModal';
import { AiChatPanel } from './components/ai/AiChatPanel';
import { AiSettingsModal } from './components/ai/AiSettingsModal';
import { Tooltip } from './components/ui/Controls';
import { UpdateBanner } from './components/ui/UpdateBanner';
import { useAiStore } from './store/useAiStore';
import { useAppStore } from './store/useAppStore';
import { useUiPolishStore } from './store/useUiPolishStore';
import { FADE_UP, FADE_UP_STAGGER, M3_EMPHASIZED_EASE } from './styles/motion';
import type { DiscoveredPeer, PairedPeer, SyncStatus, VaultIndex } from './types';

function OnboardingScreen({
  theme,
  android,
  loading,
  errorMessage,
  onSelectDesktop,
  onPickAndroidFolder,
  onCreateDefaultAndroidVault,
}: {
  theme: 'dark' | 'light';
  android: boolean;
  loading: boolean;
  errorMessage: string | null;
  onSelectDesktop: (createWelcome: boolean) => void;
  onPickAndroidFolder: () => void;
  onCreateDefaultAndroidVault: () => void;
}) {
  return (
    <div
      className="ambient-canvas relative flex h-[100dvh] w-full flex-col items-center justify-center overflow-y-auto overflow-x-hidden px-4 text-fg sm:px-6"
      style={{
        paddingTop: 'max(env(safe-area-inset-top), 20px)',
        paddingBottom: 'max(env(safe-area-inset-bottom), 20px)',
      }}
    >
      {/* Плашка обновления + кнопка смены темы без наложения на любых экранах */}
      <div
        className="pointer-events-none absolute inset-x-0 z-20 flex items-start justify-end gap-2 px-3 sm:px-6"
        style={{ top: 'max(env(safe-area-inset-top), 12px)' }}
      >
        <div className="pointer-events-auto min-w-0 flex-1">
          <UpdateBanner floating />
        </div>
        <div className="pointer-events-auto shrink-0 pt-1">
          <Tooltip label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'} side="left">
            <button
              type="button"
              aria-label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
              onClick={(e) => toggleThemeSmooth(e)}
              className="glass-pill flex h-10 w-10 items-center justify-center rounded-full text-fg-2 outline-none transition-[background-color,color,transform] duration-200 hover:bg-active hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-90"
            >
              {theme === 'dark' ? (
                <Moon className="h-[18px] w-[18px]" strokeWidth={1.6} />
              ) : (
                <Sun className="h-[18px] w-[18px]" strokeWidth={1.6} />
              )}
            </button>
          </Tooltip>
        </div>
      </div>

      <motion.div
        variants={FADE_UP_STAGGER}
        initial="hidden"
        animate="visible"
        className="relative z-10 flex w-full max-w-[680px] flex-col items-center py-6 text-center"
      >
        <motion.div
          variants={FADE_UP}
          className="glass-card mb-5 flex h-16 w-16 items-center justify-center rounded-[20px] sm:mb-6"
        >
          <FileText className="h-7 w-7 text-fg-2" strokeWidth={1.5} />
        </motion.div>

        <motion.h1
          variants={FADE_UP}
          className="text-[30px] font-bold leading-[1.16] tracking-[-0.03em] text-fg sm:text-[42px]"
        >
          LocalNotes
        </motion.h1>

        <motion.p
          variants={FADE_UP}
          className="mt-3 max-w-[520px] text-[14.5px] leading-[1.65] text-fg-2 sm:mt-3.5 sm:text-[15.5px]"
        >
          Ваши заметки в чистом Markdown — локально на диске с{' '}
          <span className="whitespace-nowrap">
            <span className="glass-pill rounded-full px-2.5 py-0.5 text-[13.5px] font-medium text-fg">
              P2P-синхронизацией
            </span>,
          </span>{' '}
          без облачных серверов.
          {!android && (
            <>
              {' '}
              Нажмите{' '}
              <span className="whitespace-nowrap">
                <kbd className="glass-pill rounded-full px-2 py-0.5 font-mono text-[12px] text-fg">
                  Ctrl+O
                </kbd>,
              </span>{' '}
              чтобы мгновенно перейти к любой заметке.
            </>
          )}
        </motion.p>

        {/* Две стеклянные карточки выбора хранилища */}
        <motion.div
          variants={FADE_UP}
          className="mt-7 grid w-full grid-cols-1 gap-3 sm:mt-9 sm:grid-cols-2 sm:gap-3.5"
        >
          {android ? (
            <>
              <motion.button
                type="button"
                disabled={loading}
                whileHover={{ y: -3 }}
                whileTap={{ scale: 0.97 }}
                transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
                onClick={() => {
                  playPop();
                  onPickAndroidFolder();
                }}
                className="glass-card-interactive group flex flex-col justify-between rounded-[24px] p-5 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-60 sm:p-6"
                style={{ borderColor: 'var(--glass-cta-border)' }}
              >
                <div className="flex items-center justify-between">
                  <span className="glass-cta flex h-11 w-11 items-center justify-center rounded-full">
                    <FolderOpen className="h-5 w-5" strokeWidth={1.6} />
                  </span>
                  <ArrowRight className="h-4 w-4 text-fg-2 transition-transform duration-200 group-hover:translate-x-1 group-hover:text-fg" strokeWidth={1.6} />
                </div>
                <div className="mt-5 sm:mt-6">
                  <div className="text-[16px] font-semibold tracking-tight text-fg">
                    Выбрать папку на устройстве
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-fg-3">
                    Откроет любую папку в памяти телефона (например, Documents или существующее хранилище .md).
                  </p>
                </div>
              </motion.button>

              <motion.button
                type="button"
                disabled={loading}
                whileHover={{ y: -3 }}
                whileTap={{ scale: 0.97 }}
                transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
                onClick={() => {
                  playPop();
                  onCreateDefaultAndroidVault();
                }}
                className="glass-card-interactive group flex flex-col justify-between rounded-[24px] p-5 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-60 sm:p-6"
              >
                <div className="flex items-center justify-between">
                  <span className="glass-pill flex h-11 w-11 items-center justify-center rounded-full text-fg-2">
                    <FolderPlus className="h-5 w-5" strokeWidth={1.6} />
                  </span>
                  <ArrowRight className="h-4 w-4 text-fg-3 transition-transform duration-200 group-hover:translate-x-1 group-hover:text-fg" strokeWidth={1.6} />
                </div>
                <div className="mt-5 sm:mt-6">
                  <div className="text-[16px] font-semibold tracking-tight text-fg">
                    Создать стандартное хранилище (LocalNotesVault)
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-fg-3">
                    Быстрый старт в памяти приложения со стартовыми заметками и примером графа связей.
                  </p>
                </div>
              </motion.button>
            </>
          ) : (
            <>
              <motion.button
                type="button"
                disabled={loading}
                whileHover={{ y: -3 }}
                whileTap={{ scale: 0.97 }}
                transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
                onClick={() => {
                  playPop();
                  onSelectDesktop(true);
                }}
                className="glass-card-interactive group flex flex-col justify-between rounded-[24px] p-5 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-60 sm:p-6"
                style={{ borderColor: 'var(--glass-cta-border)' }}
              >
                <div className="flex items-center justify-between">
                  <span className="glass-cta flex h-11 w-11 items-center justify-center rounded-full">
                    <FolderPlus className="h-5 w-5" strokeWidth={1.6} />
                  </span>
                  <ArrowRight className="h-4 w-4 text-fg-2 transition-transform duration-200 group-hover:translate-x-1 group-hover:text-fg" strokeWidth={1.6} />
                </div>
                <div className="mt-5 sm:mt-6">
                  <div className="text-[16px] font-semibold tracking-tight text-fg">
                    Создать новое хранилище
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-fg-3">
                    Подготовит стартовые заметки с вики-ссылками, тегами и примером графа связей.
                  </p>
                </div>
              </motion.button>

              <motion.button
                type="button"
                disabled={loading}
                whileHover={{ y: -3 }}
                whileTap={{ scale: 0.97 }}
                transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
                onClick={() => {
                  playPop();
                  onSelectDesktop(false);
                }}
                className="glass-card-interactive group flex flex-col justify-between rounded-[24px] p-5 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-60 sm:p-6"
              >
                <div className="flex items-center justify-between">
                  <span className="glass-pill flex h-11 w-11 items-center justify-center rounded-full text-fg-2">
                    <FolderOpen className="h-5 w-5" strokeWidth={1.6} />
                  </span>
                  <ArrowRight className="h-4 w-4 text-fg-3 transition-transform duration-200 group-hover:translate-x-1 group-hover:text-fg" strokeWidth={1.6} />
                </div>
                <div className="mt-5 sm:mt-6">
                  <div className="text-[16px] font-semibold tracking-tight text-fg">
                    Открыть папку
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-fg-3">
                    Подключит существующую папку с вашими файлами .md и проиндексирует связи.
                  </p>
                </div>
              </motion.button>
            </>
          )}
        </motion.div>

        {errorMessage && (
          <motion.div
            variants={FADE_UP}
            className="mt-6 rounded-[18px] border border-rose-500/25 bg-rose-500/15 px-4 py-2.5 text-[13px] text-rose-300"
          >
            {errorMessage}
          </motion.div>
        )}
      </motion.div>
    </div>
  );
}

export default function App() {
  const initialized = useAppStore((s) => s.initialized);
  const loading = useAppStore((s) => s.loading);
  const vaultPath = useAppStore((s) => s.vaultPath);
  const viewMode = useAppStore((s) => s.viewMode);
  const theme = useAppStore((s) => s.theme);
  const errorMessage = useAppStore((s) => s.errorMessage);
  const openTabs = useAppStore((s) => s.openTabs);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
  const readerFullscreen = useUiPolishStore((s) => s.readerFullscreen);
  const setReaderFullscreen = useUiPolishStore((s) => s.setReaderFullscreen);
  const android = isAndroid();

  const activeTab = openTabs.find((t) => t.rel_path === activeTabPath) ?? null;
  const isReaderTab =
    viewMode !== 'graph' && (activeTab?.kind === 'pdf' || activeTab?.kind === 'book');
  const hideChrome = readerFullscreen && isReaderTab;

  const initApp = useAppStore((s) => s.initApp);
  const selectVault = useAppStore((s) => s.selectVault);
  const setErrorMessage = useAppStore((s) => s.setErrorMessage);
  const isMobile = useIsMobile();
  const resumeSyncTimerRef = useRef<number | null>(null);
  const lastResumeSyncRef = useRef<number>(0);
  const preMobilePanelsRef = useRef<{ sidebar: boolean; right: boolean } | null>(null);
  const wasMobileRef = useRef<boolean>(isMobile);

  // Автоматически выходим из полноэкранного режима читалки при переключении на редактор/граф
  useEffect(() => {
    if (!isReaderTab && readerFullscreen) {
      setReaderFullscreen(false);
    }
  }, [isReaderTab, readerFullscreen, setReaderFullscreen]);

  // Закрываем шторки в мобильном режиме и восстанавливаем при возврате на широкий экран
  useEffect(() => {
    const store = useAppStore.getState();
    if (isMobile && !wasMobileRef.current) {
      preMobilePanelsRef.current = {
        sidebar: store.sidebarOpen,
        right: store.rightPanelOpen,
      };
      store.setSidebarOpen(false);
      store.setRightPanelOpen(false);
    } else if (!isMobile && wasMobileRef.current) {
      if (preMobilePanelsRef.current) {
        store.setSidebarOpen(preMobilePanelsRef.current.sidebar);
        store.setRightPanelOpen(preMobilePanelsRef.current.right);
        preMobilePanelsRef.current = null;
      }
    } else if (isMobile) {
      store.setSidebarOpen(false);
      store.setRightPanelOpen(false);
    }
    wasMobileRef.current = isMobile;
  }, [isMobile]);

  // Android аппаратная кнопка / жест «Назад»: приоритетное закрытие модалок, шторок, Lightbox и Fullscreen
  useEffect(() => {
    const handleBack = (): boolean => {
      const editorDetail = { handled: false };
      window.dispatchEvent(
        new CustomEvent('localnotes:close-editor-overlay', { detail: editorDetail })
      );
      if (editorDetail.handled) return true;

      const aiStore = useAiStore.getState();
      if (aiStore.settingsOpen) {
        aiStore.setSettingsOpen(false);
        return true;
      }
      if (window.innerWidth < 768 && aiStore.chatOpen) {
        aiStore.setChatOpen(false);
        return true;
      }

      const store = useAppStore.getState();
      if (store.updateModalOpen) {
        store.setUpdateModalOpen(false);
        return true;
      }
      if (store.pairingModalOpen) {
        store.setPairingModalOpen(false);
        return true;
      }
      if (store.quickSwitcherOpen) {
        store.setQuickSwitcherOpen(false);
        return true;
      }

      const statusDetail = { handled: false };
      window.dispatchEvent(
        new CustomEvent('localnotes:close-statusbar-popover', { detail: statusDetail })
      );
      if (statusDetail.handled) return true;

      const readerDetail = { handled: false };
      window.dispatchEvent(
        new CustomEvent('localnotes:close-reader-overlay', { detail: readerDetail })
      );
      if (readerDetail.handled) return true;

      const ui = useUiPolishStore.getState();
      if (ui.readerFullscreen) {
        ui.setReaderFullscreen(false);
        return true;
      }

      if (window.innerWidth < 768) {
        if (store.rightPanelOpen) {
          store.setRightPanelOpen(false);
          return true;
        }
        if (store.sidebarOpen) {
          store.setSidebarOpen(false);
          return true;
        }
      }

      if (store.viewMode === 'graph') {
        store.setViewMode('live');
        return true;
      }

      return false;
    };

    const win = window as Window & { __localnotesHandleBack?: () => boolean };
    win.__localnotesHandleBack = handleBack;
    return () => {
      delete win.__localnotesHandleBack;
    };
  }, []);

  // Mobile Lifecycle: мягкий триггер LAN-синхронизации при возврате из фона (debounce 3 сек)
  useEffect(() => {
    const scheduleResumeSync = () => {
      if (document.visibilityState !== 'visible') return;
      const aiStore = useAiStore.getState();
      if (aiStore.settingsOpen) {
        aiStore.setSettingsOpen(false);
        return true;
      }
      if (window.innerWidth < 768 && aiStore.chatOpen) {
        aiStore.setChatOpen(false);
        return true;
      }

      const store = useAppStore.getState();
      if (!store.vaultPath || store.syncStatus.state === 'syncing') return;

      const now = Date.now();
      if (now - lastResumeSyncRef.current < 3000) return;

      if (resumeSyncTimerRef.current !== null) {
        window.clearTimeout(resumeSyncTimerRef.current);
      }
      resumeSyncTimerRef.current = window.setTimeout(() => {
        resumeSyncTimerRef.current = null;
        const latest = useAppStore.getState();
        if (!latest.vaultPath || latest.syncStatus.state === 'syncing') return;
        lastResumeSyncRef.current = Date.now();
        void latest.checkForUpdates(false);
        void latest.refreshNetworkState().then(() => {
          if (useAppStore.getState().pairedPeers.length > 0) {
            void useAppStore.getState().triggerSyncNow();
          }
        });
      }, 3000);
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        scheduleResumeSync();
      }
    };
    const onFocus = () => scheduleResumeSync();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      if (resumeSyncTimerRef.current !== null) {
        window.clearTimeout(resumeSyncTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    void initApp();
    void useAiStore.getState().loadConfig();

    const initialUpdateTimer = window.setTimeout(() => {
      void useAppStore.getState().checkForUpdates(false);
    }, 2200);

    let disposed = false;
    const unsubs: Array<() => void> = [];
    void (async () => {
      const list = await Promise.all([
        listen<VaultIndex>('vault-changed', (ev) => {
          useAppStore.getState().handleVaultChangedEvent(ev.payload);
        }),
        listen<string[]>('file-updated', (ev) => {
          void useAppStore.getState().handleFilesUpdatedEvent(ev.payload);
        }),
        listen<DiscoveredPeer>('peer-discovered', (ev) => {
          useAppStore.getState().upsertDiscoveredPeer(ev.payload);
        }),
        listen<string>('peer-removed', (ev) => {
          useAppStore.getState().removeDiscoveredPeer(ev.payload);
        }),
        listen<SyncStatus>('sync-status', (ev) => {
          useAppStore.getState().setSyncStatus(ev.payload);
        }),
        listen<PairedPeer>('pairing-completed', () => {
          void useAppStore.getState().refreshNetworkState();
        }),
        listen<number>('device-info-updated', () => {
          void useAppStore.getState().refreshNetworkState();
        }),
        subscribeUpdateProgress((progress) => {
          useAppStore.getState().setUpdateProgress(progress);
        }),
      ]);
      if (disposed) {
        list.forEach((u) => u());
      } else {
        unsubs.push(...list);
      }
    })();

    return () => {
      window.clearTimeout(initialUpdateTimer);
      disposed = true;
      for (const unsub of unsubs) unsub();
    };
  }, [initApp]);

  // Глобальные горячие клавиши (Ctrl/Cmd + O, N, W, S)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const aiStore = useAiStore.getState();
      if (aiStore.settingsOpen) {
        aiStore.setSettingsOpen(false);
        return true;
      }
      if (window.innerWidth < 768 && aiStore.chatOpen) {
        aiStore.setChatOpen(false);
        return true;
      }

      const store = useAppStore.getState();
      if (!store.vaultPath) return;

      const key = e.key.toLowerCase();
      if (key === 'o') {
        e.preventDefault();
        if (!store.quickSwitcherOpen) playPop();
        store.setQuickSwitcherOpen(!store.quickSwitcherOpen);
      } else if (key === 'n') {
        e.preventDefault();
        playPop();
        void store.createNewNote();
      } else if (key === 'w') {
        e.preventDefault();
        if (store.activeTabPath) store.closeTab(store.activeTabPath);
      } else if (key === 's') {
        e.preventDefault();
        void store.saveActiveNoteAndSync();
        toast.success('Сохранено и отправлено на синхронизацию');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleChooseVault = async (createWelcome: boolean) => {
    try {
      setErrorMessage(null);
      const selected = await pickDirectory({
        title: createWelcome
          ? 'Выберите папку для нового хранилища'
          : 'Выберите существующую папку хранилища',
      });
      if (selected) {
        await selectVault(selected, createWelcome);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePickAndroidFolder = async () => {
    try {
      setErrorMessage(null);
      const selected = await pickDirectory({
        title: 'Выберите папку на устройстве',
      });
      if (selected) {
        await selectVault(selected, false);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateDefaultAndroidVault = async () => {
    try {
      setErrorMessage(null);
      await selectVault(DEFAULT_ANDROID_VAULT_PATH, true);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  if (!initialized) {
    return <div className="ambient-canvas h-[100dvh] w-full" />;
  }

  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence mode="wait">
        {!vaultPath ? (
          <motion.div
            key="onboarding"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, scale: 0.985 }}
            transition={{ duration: 0.28, ease: M3_EMPHASIZED_EASE }}
          >
            <OnboardingScreen
              theme={theme}
              android={android}
              loading={loading}
              errorMessage={errorMessage}
              onSelectDesktop={(createWelcome) => void handleChooseVault(createWelcome)}
              onPickAndroidFolder={() => void handlePickAndroidFolder()}
              onCreateDefaultAndroidVault={() => void handleCreateDefaultAndroidVault()}
            />
          </motion.div>
        ) : (
          <motion.div
            key="workspace"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3, ease: M3_EMPHASIZED_EASE }}
            className="ambient-canvas flex h-[100dvh] w-full flex-col overflow-hidden text-fg"
          >
            {errorMessage && (
              <div className="flex items-center justify-between border-b border-rose-400/20 bg-rose-500/85 px-4 py-1.5 text-[12.5px] text-white backdrop-blur-md">
                <span>{errorMessage}</span>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  className="rounded-full p-1 hover:bg-white/15"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.6} />
                </button>
              </div>
            )}

            <div className="flex min-h-0 flex-1 overflow-hidden">
              {!hideChrome && <Sidebar />}
              <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-transparent">
                {!hideChrome && <UpdateBanner />}
                {!hideChrome && <TabBar />}
                <div className="min-h-0 flex-1 overflow-hidden">
                  {viewMode === 'graph' ? (
                    <GraphView />
                  ) : activeTab?.kind === 'pdf' ? (
                    <PdfViewer
                      key={activeTab.rel_path}
                      relPath={activeTab.rel_path}
                      title={activeTab.title}
                    />
                  ) : activeTab?.kind === 'book' ? (
                    <BookReader
                      key={activeTab.rel_path}
                      relPath={activeTab.rel_path}
                      title={activeTab.title}
                    />
                  ) : (
                    <MarkdownEditor />
                  )}
                </div>
              </main>
              {!hideChrome && !isReaderTab && <RightPanel />}
              {!hideChrome && <AiChatPanel />}
            </div>

            {!hideChrome && <StatusBar />}
            <QuickSwitcher />
            <PairingModal />
          </motion.div>
        )}
      </AnimatePresence>

      <AiSettingsModal />
      <UpdateModal />
      <Toaster
        position="bottom-right"
        offset={44}
        theme={theme}
        toastOptions={{
          style: {
            background: 'var(--glass-elevated)',
            color: 'var(--text-primary)',
            border: '1px solid var(--glass-border-strong)',
            borderRadius: '18px',
            boxShadow: 'var(--elevation-modal)',
            backdropFilter: 'blur(24px)',
            fontFamily: 'var(--font-ui)',
          },
        }}
      />
    </MotionConfig>
  );
}
