import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDownToLine,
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
import { SparkleIcon } from '../ui/SparkleIcon';
import { Tooltip } from '../ui/Controls';

function formatPeersLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} пир`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} пира`;
  return `${count} пиров`;
}

export function StatusBar() {
  const openTabs = useAppStore((s) => s.openTabs);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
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

  // Закрываем поповер при клике снаружи или по Escape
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
  const wordCount =
    activeTab && activeTab.kind === 'markdown'
      ? activeTab.content.trim().split(/\s+/).filter(Boolean).length
      : 0;
  const readingMin = Math.max(1, Math.ceil(wordCount / 190));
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
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      className="relative z-30 flex min-h-[40px] shrink-0 items-center justify-between gap-2 border-t border-line bg-canvas px-3 text-[12px] text-fg-3 md:min-h-[34px] md:gap-4 md:px-4"
    >
      {/* Слева: единая интерактивная капсула статуса + поповер Wi-Fi */}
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
          className={`inline-flex h-[30px] max-w-[230px] items-center gap-2 rounded-full px-3 text-[12px] font-medium outline-none transition-[background-color,color] duration-200 focus-visible:ring-2 focus-visible:ring-accent/60 md:h-[26px] md:max-w-none ${
            popoverOpen
              ? 'bg-pill text-pill-fg'
              : 'bg-surface text-fg-2 hover:bg-elevated hover:text-fg'
          }`}
        >
          {isSyncing ? (
            <SparkleIcon size={13} className="animate-sparkle" />
          ) : (
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{
                background: isError
                  ? '#F28B82'
                  : peersCount > 0
                  ? 'linear-gradient(135deg, #34A853 0%, #8AB4F8 100%)'
                  : '#8E918F',
              }}
            />
          )}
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
              className="absolute bottom-[calc(100%+10px)] left-0 z-50 w-[min(320px,calc(100vw-24px))] rounded-[20px] border border-line bg-elevated p-4 shadow-modal"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface text-accent">
                    <Wifi className="h-4 w-4" />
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
                <span className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 font-mono text-[11px] text-fg-2">
                  mDNS
                </span>
              </div>

              <div className="mt-3.5 space-y-2 rounded-[14px] bg-surface px-3.5 py-2.5 text-[12px]">
                <div className="flex items-center justify-between">
                  <span className="text-fg-3">Сохранение</span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-fg-2">
                    <CheckCircle2
                      className={`h-3.5 w-3.5 ${
                        activeTab?.dirty ? 'text-amber-400' : 'text-emerald-400'
                      }`}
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
                      isError ? 'text-rose-400' : isSyncing ? 'text-accent' : 'text-fg-2'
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
                  className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-pill px-3.5 text-[12.5px] font-medium text-pill-fg outline-none transition-[filter,transform] duration-200 hover:brightness-110 active:scale-95"
                >
                  <Laptop className="h-3.5 w-3.5" />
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
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface text-fg-2 outline-none transition-[background-color,color,transform] duration-200 hover:bg-active hover:text-fg active:scale-90 disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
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
                      ? 'bg-accent/15 text-accent hover:bg-accent/25'
                      : 'bg-surface text-fg-2 hover:bg-active hover:text-fg'
                  }`}
                >
                  <ArrowDownToLine
                    className={`h-3 w-3 ${updateChecking ? 'animate-pulse' : ''}`}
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

      {/* Справа: переключатель микро-звуков, кнопка обновления/версии и бейдж статистики */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {updateInfo?.update_available ? (
          <Tooltip label={`Доступна версия v${updateInfo.latest_version}`} side="top">
            <button
              type="button"
              onClick={() => {
                playPop();
                setUpdateModalOpen(true);
              }}
              className="inline-flex h-[30px] items-center gap-1.5 rounded-full bg-pill px-2.5 text-[11.5px] font-semibold text-pill-fg outline-none transition-[filter,transform] duration-200 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95 md:h-[26px]"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">v{updateInfo.latest_version}</span>
            </button>
          </Tooltip>
        ) : (
          <Tooltip label="Проверить обновления на GitHub" side="top">
            <button
              type="button"
              onClick={() => {
                playTick();
                setUpdateModalOpen(true);
                void checkForUpdates(true);
              }}
              className="hidden h-[26px] items-center rounded-full px-2 font-mono text-[11px] text-fg-3 outline-none transition-colors duration-200 hover:bg-surface hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/60 md:inline-flex"
            >
              v{appVersion}
            </button>
          </Tooltip>
        )}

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
            className="flex h-[26px] w-[26px] items-center justify-center rounded-full text-fg-2 outline-none transition-[background-color,color,transform] duration-200 hover:bg-surface hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-90"
          >
            {soundEnabled ? (
              <Volume2 className="h-3.5 w-3.5 text-accent" />
            ) : (
              <VolumeX className="h-3.5 w-3.5 text-fg-3" />
            )}
          </button>
        </Tooltip>

        <span className="inline-flex h-[30px] items-center rounded-full bg-surface px-3 font-mono text-[11.5px] text-fg-2 md:h-[26px]">
          {activeTab
            ? activeTab.kind === 'pdf'
              ? 'PDF-документ'
              : activeTab.kind === 'book'
              ? `Книга · ${docBadge ?? 'E-Book'}`
              : isMobile
              ? `${wordCount} слов`
              : `${wordCount} слов · ~${readingMin} мин чтения`
            : isMobile
            ? '—'
            : 'Нет открытой заметки'}
        </span>
      </div>
    </footer>
  );
}
