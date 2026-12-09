import { AnimatePresence, motion } from 'framer-motion';
import { ArrowDownToLine, Info, Loader2, ShieldAlert, X } from 'lucide-react';
import { formatBytesRu } from '../../lib/updater';
import { useAppStore } from '../../store/useAppStore';
import { M3_EMPHASIZED_EASE } from '../../styles/motion';
import { playPop, playTick } from '../../utils/sound';
import { SparkleIcon } from './SparkleIcon';

export function UpdateBanner({ floating = false }: { floating?: boolean }) {
  const updateInfo = useAppStore((s) => s.updateInfo);
  const dismissedVersion = useAppStore((s) => s.updateBannerDismissedVersion);
  const updateProgress = useAppStore((s) => s.updateProgress);
  const updateError = useAppStore((s) => s.updateError);
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen);
  const dismissUpdateBanner = useAppStore((s) => s.dismissUpdateBanner);
  const startAppUpdate = useAppStore((s) => s.startAppUpdate);

  const visible =
    Boolean(updateInfo?.update_available) &&
    dismissedVersion !== updateInfo?.latest_version;

  const isDownloading = updateProgress.stage === 'downloading';
  const isReady =
    updateProgress.stage === 'ready' || updateProgress.stage === 'needs_permission';
  const needsPermission = updateProgress.stage === 'needs_permission';

  const subtitle = isDownloading
    ? `Загрузка обновления: ${updateProgress.percent}%${
        updateProgress.total > 0
          ? ` (${formatBytesRu(updateProgress.downloaded)} / ${formatBytesRu(
              updateProgress.total
            )})`
          : ''
      }`
    : needsPermission
    ? 'Разрешите установку из этого источника в настройках Android и вернитесь назад'
    : updateError
    ? updateError
    : updateInfo?.release_title || 'Новые улучшения и исправления уже на GitHub';

  return (
    <AnimatePresence>
      {visible && updateInfo && (
        <motion.div
          key={`update-banner-${updateInfo.latest_version}`}
          initial={{ opacity: 0, y: -12, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -10, scale: 0.985 }}
          transition={{ duration: 0.24, ease: M3_EMPHASIZED_EASE }}
          role="region"
          aria-label="Доступно обновление LocalNotes"
          className={
            floating
              ? 'mx-auto w-full max-w-[780px]'
              : 'shrink-0 border-b border-line bg-canvas/90 px-3 py-2 backdrop-blur-md sm:px-4'
          }
        >
          <div className="relative overflow-hidden rounded-[22px] border border-accent/25 bg-elevated/95 px-3.5 py-2.5 shadow-float sm:rounded-full sm:px-4 sm:py-2">
            {/* Фоновая полоса прогресса во время скачивания */}
            {isDownloading && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-0 bg-accent/12 transition-[width] duration-200"
                style={{ width: `${Math.max(4, updateProgress.percent)}%` }}
              />
            )}

            <div className="relative flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              {/* Верхняя строка (на телефоне с кнопкой ✕ справа; на десктопе — левая часть) */}
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-pill/15 text-accent">
                    {needsPermission ? (
                      <ShieldAlert className="h-4 w-4 text-amber-400" />
                    ) : isDownloading ? (
                      <Loader2 className="h-4 w-4 animate-spin text-accent" />
                    ) : (
                      <SparkleIcon size={16} />
                    )}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-fg">
                      <span className="truncate">Доступна версия v{updateInfo.latest_version}</span>
                      <span className="hidden rounded-full bg-surface px-2 py-0.5 font-mono text-[10.5px] text-fg-3 md:inline-flex">
                        v{updateInfo.current_version} → v{updateInfo.latest_version}
                      </span>
                      {updateInfo.asset_size > 0 && !isDownloading && (
                        <span className="hidden font-mono text-[11px] text-fg-3 lg:inline">
                          · {formatBytesRu(updateInfo.asset_size)}
                        </span>
                      )}
                    </div>

                    <p className="truncate text-[11.5px] text-fg-2">{subtitle}</p>
                  </div>
                </div>

                {!isDownloading && (
                  <button
                    type="button"
                    aria-label="Скрыть уведомление об обновлении"
                    title="Напомнить позже"
                    onClick={() => {
                      playTick();
                      dismissUpdateBanner();
                    }}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-fg-3 outline-none transition-colors duration-200 hover:bg-surface hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/60 sm:hidden"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* Кнопки действий (полноширинный ряд на телефоне, компактно справа на >= sm) */}
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    playPop();
                    setUpdateModalOpen(true);
                  }}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-full bg-surface px-3 text-[12px] font-medium text-fg-2 outline-none transition-colors duration-200 hover:bg-active hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/60 sm:flex-initial"
                >
                  <Info className="h-3.5 w-3.5 shrink-0" />
                  <span>Что нового</span>
                </button>

                <button
                  type="button"
                  disabled={isDownloading}
                  onClick={() => {
                    playPop();
                    void startAppUpdate();
                  }}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full bg-pill px-3.5 text-[12px] font-semibold text-pill-fg outline-none transition-[filter,transform] duration-200 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95 disabled:opacity-60 sm:flex-initial"
                >
                  {isDownloading ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{updateProgress.percent}%</span>
                    </>
                  ) : (
                    <>
                      <ArrowDownToLine className="h-3.5 w-3.5 shrink-0" />
                      <span>{isReady ? 'Установить' : 'Обновить'}</span>
                    </>
                  )}
                </button>

                {!isDownloading && (
                  <button
                    type="button"
                    aria-label="Скрыть уведомление об обновлении"
                    title="Напомнить позже"
                    onClick={() => {
                      playTick();
                      dismissUpdateBanner();
                    }}
                    className="hidden h-8 w-8 items-center justify-center rounded-full text-fg-3 outline-none transition-colors duration-200 hover:bg-surface hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/60 sm:flex"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
