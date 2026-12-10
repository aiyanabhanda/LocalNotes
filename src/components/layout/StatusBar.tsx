import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDownToLine,
  AudioLines,
  CheckCircle2,
  Laptop,
  RefreshCw,
  Volume2,
  VolumeX,
  Wifi,
} from 'lucide-react';
import { toast } from 'sonner';
import { useIsMobile, useVisualViewport } from '../../hooks/useIsMobile';
import { getFileBadge } from '../../lib/paths';
import { useAppStore } from '../../store/useAppStore';
import { useUiPolishStore } from '../../store/useUiPolishStore';
import { M3_EMPHASIZED_EASE } from '../../styles/motion';
import { playPop, playTick } from '../../utils/sound';
import { Tooltip } from '../ui/Controls';

function formatPeersLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} пир`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} пира`;
  return `${count} пиров`;
}

function formatWordsLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} слово`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} слова`;
  return `${count} слов`;
}

function formatNotesLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} заметка`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} заметки`;
  return `${count} заметок`;
}

export function StatusBar() {
  const openTabs = useAppStore((s) => s.openTabs);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
  const viewMode = useAppStore((s) => s.viewMode);
  const notes = useAppStore((s) => s.notes);
  const deviceInfo = useAppStore((s) => s.deviceInfo);
  const discoveredPeers = useAppStore((s) => s.discoveredPeers);
  const pairedPeers = useAppStore((s) => s.pairedPeers);
  const syncStatus = useAppStore((s) => s.syncStatus);
  const setPairingModalOpen = useAppStore((s) => s.setPairingModalOpen);
  const triggerSyncNow = useAppStore((s) => s.triggerSyncNow);
  const appVersion = useAppStore((s) => s.appVersion);
  const updateInfo = useAppStore((s) => s.updateInfo);
  const updateChecking = useAppStore((s) => s.updateChecking);
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen);

  const soundEnabled = useUiPolishStore((s) => s.soundEnabled);
  const toggleSound = useUiPolishStore((s) => s.toggleSound);

  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverAnchorRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useIsMobile();
  const { keyboardOpen } = useVisualViewport();
  const popoverOpenRef = useRef(popoverOpen);
  popoverOpenRef.current = popoverOpen;

  useEffect(() => {
    const onBackClose = (e: Event) => {
      const ce = e as CustomEvent<{ handled: boolean }>;
      if (popoverOpenRef.current) {
        setPopoverOpen(false);
        ce.detail.handled = true;
      }
    };
    window.addEventListener('localnotes:close-statusbar-popover', onBackClose);
    return () => window.removeEventListener('localnotes:close-statusbar-popover', onBackClose);
  }, []);

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        popoverAnchorRef.current &&
        !popoverAnchorRef.current.contains(e.target as Node)
      ) {
        setPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [popoverOpen]);

  const activeTab = openTabs.find((t) => t.rel_path === activeTabPath) ?? null;
  const isEmptyHome = !activeTab && viewMode !== 'graph';
  const wordCount =
    activeTab && activeTab.kind === 'markdown'
      ? activeTab.content.trim().split(/\s+/).filter(Boolean).length
      : 0;
  const docBadge = activeTab ? getFileBadge(activeTab.rel_path) : null;

  const isSyncing = syncStatus.state === 'syncing';
  const isError = syncStatus.state === 'error';
  const peersCount = discoveredPeers.length;

  // Скрываем StatusBar при открытой экранной клавиатуре на смартфоне, чтобы не сжимать редактор
  if (isMobile && keyboardOpen) {
    return null;
  }

  return (
    <footer
      style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 4px)' }}
      className="relative z-30 flex min-h-[42px] shrink-0 items-center justify-between gap-2 border-t border-line bg-black/[0.10] px-3 text-[12px] text-fg-3 backdrop-blur-md md:min-h-[38px] md:gap-4 md:px-4"
    >
      {/* Слева: стеклянная пилл-капсула устройства + поповер Wi-Fi */}
      <div ref={popoverAnchorRef} className="relative flex min-w-0 items-center">
        <button
          type="button"
          onClick={() => {
            if (!popoverOpen) playPop();
            else playTick();
            setPopoverOpen((v) => !v);
          }}
          aria-expanded={popoverOpen}
          aria-label="Сетевой статус и устройства"
          className={`glass-pill inline-flex h-[28px] max-w-[230px] items-center gap-2 rounded-full px-3 text-[11.5px] font-medium outline-none transition-[background-color,color,transform] duration-150 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.98] md:max-w-none ${
            popoverOpen
              ? 'border-[var(--glass-border-strong)] bg-white/[0.14] text-fg'
              : 'text-fg-2 hover:bg-white/[0.09] hover:text-fg'
          }`}
        >
          <span
            className={`h-[7px] w-[7px] shrink-0 rounded-full ${isSyncing ? 'animate-pulse' : ''}`}
            style={{
              backgroundColor: isError
                ? '#F28B82'
                : isSyncing
                ? '#C8D0EA'
                : peersCount > 0
                ? '#86EFAC'
                : '#B8C0D0',
              boxShadow: isError
                ? '0 0 8px rgba(242, 139, 130, 0.65)'
                : peersCount > 0
                ? '0 0 8px rgba(134, 239, 172, 0.65)'
                : '0 0 7px rgba(200, 208, 234, 0.55)',
            }}
          />
          <span className="truncate">
            {deviceInfo?.device_name ?? 'LocalNotes'} · {formatPeersLabel(peersCount)}
          </span>
        </button>

        <AnimatePresence>
          {popoverOpen && (
            <motion.div
              key="network-popover"
              initial={{ opacity: 0, y: 10, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.97 }}
              transition={{ duration: 0.22, ease: M3_EMPHASIZED_EASE }}
              role="dialog"
              aria-label="Детали Wi-Fi синхронизации"
              className="glass-popover absolute bottom-[calc(100%+10px)] left-0 z-50 w-[min(320px,calc(100vw-24px))] rounded-[18px] p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-fg-2">
                    <Wifi className="h-4 w-4" strokeWidth={1.6} />
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[13.5px] font-semibold text-fg">
                      {deviceInfo?.device_name ?? 'Локальный узел'}
                    </div>
                    <div className="truncate font-mono text-[11px] text-fg-3">
                      {deviceInfo?.local_addr
                        ? deviceInfo.local_addr
                        : `WSS :${deviceInfo?.listen_port ?? '—'}`}{' '}
                      · TLS {deviceInfo?.cert_fp_short.slice(0, 8) ?? '—'}
                    </div>
                  </div>
                </div>
                <span className="glass-pill shrink-0 rounded-full px-2.5 py-0.5 font-mono text-[10.5px] text-fg-2">
                  mDNS
                </span>
              </div>

              <div className="mt-3.5 space-y-2 rounded-[14px] border border-line bg-white/[0.04] px-3.5 py-2.5 text-[12px]">
                <div className="flex items-center justify-between">
                  <span className="text-fg-3">Сохранение</span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-fg-2">
                    <CheckCircle2
                      className={`h-3.5 w-3.5 ${
                        activeTab?.dirty ? 'text-amber-300' : 'text-emerald-300'
                      }`}
                      strokeWidth={1.6}
                    />
                    {activeTab?.dirty ? 'Есть несохранённые правки' : 'Все изменения сохранены'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-fg-3">Обнаружено в Wi-Fi</span>
                  <span className="font-mono text-fg-2">{discoveredPeers.length}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-fg-3">Доверенные устройства</span>
                  <span className="font-mono text-fg-2">{pairedPeers.length}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-fg-3">Статус</span>
                  <span
                    className={`truncate text-right ${
                      isError ? 'text-rose-300' : isSyncing ? 'text-accent' : 'text-fg-2'
                    }`}
                  >
                    {syncStatus.message}
                  </span>
                </div>
              </div>

              <div className="mt-3.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPopoverOpen(false);
                    playPop();
                    setPairingModalOpen(true);
                  }}
                  className="glass-cta inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium outline-none transition-transform duration-150 active:scale-[0.97]"
                >
                  <Laptop className="h-3.5 w-3.5" strokeWidth={1.6} />
                  Подключить устройство
                </button>
                <button
                  type="button"
                  disabled={isSyncing}
                  onClick={() => {
                    playTick();
                    void triggerSyncNow().then(() => {
                      toast.success('Синхронизация завершена');
                    });
                  }}
                  title="Синхронизировать сейчас"
                  className="glass-pill inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-white/[0.12] hover:text-fg active:scale-90 disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} strokeWidth={1.6} />
                </button>
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-line pt-2.5 text-[11.5px]">
                <span className="font-mono text-fg-3">LocalNotes v{appVersion}</span>
                <button
                  type="button"
                  disabled={updateChecking}
                  onClick={() => {
                    setPopoverOpen(false);
                    playPop();
                    if (updateInfo?.update_available) {
                      setUpdateModalOpen(true);
                    } else {
                      void checkForUpdates(true).then(() => {
                        if (useAppStore.getState().updateInfo?.update_available) {
                          useAppStore.getState().setUpdateModalOpen(true);
                        }
                      });
                    }
                  }}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium outline-none transition-colors duration-200 ${
                    updateInfo?.update_available
                      ? 'glass-cta text-fg'
                      : 'glass-pill text-fg-2 hover:text-fg'
                  }`}
                >
                  <ArrowDownToLine
                    className={`h-3 w-3 ${updateChecking ? 'animate-pulse' : ''}`}
                    strokeWidth={1.6}
                  />
                  <span>
                    {updateInfo?.update_available
                      ? `Обновить до v${updateInfo.latest_version}`
                      : updateChecking
                      ? 'Проверка...'
                      : 'Проверить обновления'}
                  </span>
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Справа: на главном экране — звук и активность; в редакторе и графе — счётчик слов */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {updateInfo?.update_available && (
          <Tooltip label={`Доступна версия v${updateInfo.latest_version}`} side="top">
            <button
              type="button"
              onClick={() => {
                playPop();
                setUpdateModalOpen(true);
              }}
              className="glass-cta inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 text-[11px] font-medium outline-none transition-transform active:scale-95"
            >
              <ArrowDownToLine className="h-3 w-3" strokeWidth={1.6} />
              <span>v{updateInfo.latest_version}</span>
            </button>
          </Tooltip>
        )}

        {!updateInfo?.update_available && !isMobile && (
          <Tooltip label="Проверить обновления на GitHub" side="top">
            <button
              type="button"
              onClick={() => {
                playTick();
                setUpdateModalOpen(true);
                void checkForUpdates(true);
              }}
              className="inline-flex h-[26px] items-center rounded-full px-2 font-mono text-[11px] text-fg-3 outline-none transition-colors hover:bg-white/[0.06] hover:text-fg"
            >
              v{appVersion}
            </button>
          </Tooltip>
        )}

        {isEmptyHome ? (
          <div className="flex items-center gap-1">
            <Tooltip
              label={soundEnabled ? 'Выключить звуки интерфейса' : 'Включить звуки интерфейса'}
              side="top"
            >
              <button
                type="button"
                aria-label={soundEnabled ? 'Выключить звуки интерфейса' : 'Включить звуки интерфейса'}
                onClick={() => {
                  const wasEnabled = soundEnabled;
                  toggleSound();
                  if (!wasEnabled) {
                    playTick();
                  }
                }}
                className="flex h-7 w-7 items-center justify-center rounded-full text-fg-3 outline-none transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
              >
                {soundEnabled ? (
                  <Volume2 className="h-4 w-4 text-fg-2" strokeWidth={1.6} />
                ) : (
                  <VolumeX className="h-4 w-4 text-fg-3" strokeWidth={1.6} />
                )}
              </button>
            </Tooltip>
            <Tooltip label="Синхронизация и активность сети" side="top">
              <button
                type="button"
                aria-label="Синхронизация и активность сети"
                onClick={() => {
                  playTick();
                  setPairingModalOpen(true);
                }}
                className="glass-pill flex h-7 w-7 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-white/[0.12] hover:text-fg active:scale-90"
              >
                <AudioLines
                  className={`h-3.5 w-3.5 ${isSyncing ? 'animate-pulse text-fg' : ''}`}
                  strokeWidth={1.6}
                />
              </button>
            </Tooltip>
          </div>
        ) : (
          <span className="px-1 text-[11.5px] font-medium text-fg-3">
            {activeTab
              ? activeTab.kind === 'pdf'
                ? 'PDF'
                : activeTab.kind === 'book'
                ? docBadge ?? 'E-Book'
                : formatWordsLabel(wordCount)
              : formatNotesLabel(notes.length)}
          </span>
        )}
      </div>
    </footer>
  );
}
