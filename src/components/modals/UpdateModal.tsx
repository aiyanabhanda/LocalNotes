import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDownToLine,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useEffect } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { GITHUB_RELEASES_URL, formatBytesRu } from '../../lib/updater';
import { useAppStore } from '../../store/useAppStore';
import { BACKDROP_VARIANTS, M3_EMPHASIZED_EASE, MODAL_VARIANTS } from '../../styles/motion';
import { playPop, playTick } from '../../utils/sound';
import { IconButton } from '../ui/Controls';
import { SparkleIcon } from '../ui/SparkleIcon';

function formatReleaseDate(iso: string): string {
  if (!iso) return 'Сегодня';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export function UpdateModal() {
  const open = useAppStore((s) => s.updateModalOpen);
  const setOpen = useAppStore((s) => s.setUpdateModalOpen);
  const appVersion = useAppStore((s) => s.appVersion);
  const updateInfo = useAppStore((s) => s.updateInfo);
  const updateChecking = useAppStore((s) => s.updateChecking);
  const updateProgress = useAppStore((s) => s.updateProgress);
  const updateError = useAppStore((s) => s.updateError);
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const startAppUpdate = useAppStore((s) => s.startAppUpdate);

  const isMobile = useIsMobile();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  const isDownloading = updateProgress.stage === 'downloading';
  const isReady =
    updateProgress.stage === 'ready' || updateProgress.stage === 'needs_permission';
  const hasUpdate = Boolean(updateInfo?.update_available);

  const releaseLines = (updateInfo?.release_notes || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="update-modal-backdrop"
          variants={BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={() => {
            if (!isDownloading) setOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-md md:items-center md:p-4"
        >
          <motion.div
            key="update-modal-card"
            variants={
              isMobile
                ? {
                    hidden: { opacity: 0, y: 40 },
                    visible: {
                      opacity: 1,
                      y: 0,
                      transition: { duration: 0.28, ease: M3_EMPHASIZED_EASE },
                    },
                    exit: { opacity: 0, y: 36, transition: { duration: 0.2 } },
                  }
                : MODAL_VARIANTS
            }
            initial="hidden"
            animate="visible"
            exit="exit"
            role="dialog"
            aria-modal="true"
            aria-label="Обновление LocalNotes"
            onClick={(e) => e.stopPropagation()}
            style={isMobile ? { paddingBottom: 'max(env(safe-area-inset-bottom), 16px)' } : undefined}
            className="flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-[28px] border border-line bg-elevated shadow-modal md:max-w-[540px] md:rounded-[28px]"
          >
            {isMobile && (
              <div className="flex justify-center pt-2.5 pb-1">
                <span className="h-1 w-10 rounded-full bg-fg-3/40" />
              </div>
            )}

            {/* Шапка */}
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface text-accent">
                  <SparkleIcon size={20} />
                </span>
                <div className="min-w-0">
                  <h2 className="truncate text-[16px] font-semibold tracking-tight text-fg">
                    {hasUpdate
                      ? `Обновление v${updateInfo?.latest_version}`
                      : 'Обновления LocalNotes'}
                  </h2>
                  <p className="truncate text-[12px] text-fg-3">
                    Текущая версия: v{appVersion} · GitHub Releases
                  </p>
                </div>
              </div>

              <IconButton
                label="Закрыть"
                onClick={() => {
                  playTick();
                  setOpen(false);
                }}
              >
                <X className="h-4 w-4" />
              </IconButton>
            </div>

            {/* Содержимое */}
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {updateInfo ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[18px] bg-surface px-4 py-3 text-[13px]">
                    <div className="flex items-center gap-2.5">
                      {hasUpdate ? (
                        <ArrowDownToLine className="h-4 w-4 text-accent" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      )}
                      <div>
                        <div className="font-medium text-fg">
                          {hasUpdate
                            ? updateInfo.release_title || `Версия v${updateInfo.latest_version}`
                            : `Установлена актуальная версия v${appVersion}`}
                        </div>
                        <div className="text-[11.5px] text-fg-3">
                          Опубликовано: {formatReleaseDate(updateInfo.published_at)}
                          {updateInfo.asset_size > 0
                            ? ` · ${formatBytesRu(updateInfo.asset_size)}`
                            : ''}
                        </div>
                      </div>
                    </div>

                    {updateInfo.asset_name && (
                      <span className="rounded-full bg-elevated px-2.5 py-0.5 font-mono text-[11px] text-fg-2">
                        {updateInfo.asset_name}
                      </span>
                    )}
                  </div>

                  {/* Прогресс скачивания */}
                  {(isDownloading || isReady || updateProgress.stage === 'installing') && (
                    <div className="space-y-2 rounded-[18px] bg-surface px-4 py-3">
                      <div className="flex items-center justify-between text-[12.5px]">
                        <span className="font-medium text-fg">
                          {updateProgress.stage === 'needs_permission'
                            ? 'Требуется разрешение на установку APK'
                            : updateProgress.stage === 'ready'
                            ? 'Установщик скачан и проверен'
                            : updateProgress.stage === 'installing'
                            ? 'Запуск установки...'
                            : 'Скачивание установщика с GitHub...'}
                        </span>
                        <span className="font-mono text-fg-2">{updateProgress.percent}%</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-canvas">
                        <div
                          className="h-full rounded-full bg-accent transition-[width] duration-200"
                          style={{ width: `${Math.max(4, updateProgress.percent)}%` }}
                        />
                      </div>
                      {updateProgress.total > 0 && (
                        <div className="text-[11px] text-fg-3">
                          {formatBytesRu(updateProgress.downloaded)} из{' '}
                          {formatBytesRu(updateProgress.total)}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Описание релиза */}
                  <div className="space-y-2">
                    <div className="text-[12px] font-semibold uppercase tracking-wider text-fg-3">
                      Список изменений
                    </div>
                    <div className="max-h-[220px] space-y-1.5 overflow-y-auto rounded-[18px] bg-surface p-4 text-[13px] leading-relaxed text-fg-2">
                      {releaseLines.length > 0 ? (
                        releaseLines.map((line, idx) => {
                          const isHeading = line.startsWith('#');
                          const cleanText = line.replace(/^#{1,4}\s*/, '');
                          return (
                            <p
                              key={idx}
                              className={
                                isHeading ? 'pt-1 font-semibold text-fg' : 'text-fg-2'
                              }
                            >
                              {cleanText}
                            </p>
                          );
                        })
                      ) : (
                        <p className="text-fg-3">Описание изменений не приложено к релизу.</p>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <div className="rounded-[18px] bg-surface px-4 py-6 text-center text-[13px] text-fg-2">
                  {updateChecking
                    ? 'Проверяем последний релиз в GitHub...'
                    : 'Нажмите «Проверить сейчас», чтобы запросить свежий релиз с GitHub.'}
                </div>
              )}

              {updateError && (
                <div className="rounded-[16px] bg-rose-500/15 px-3.5 py-2.5 text-[12.5px] text-rose-400">
                  {updateError}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 text-[11.5px] text-fg-3">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  Загружается по HTTPS напрямую из aiyanabhanda/LocalNotes
                </span>
                <a
                  href={updateInfo?.html_url || GITHUB_RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-accent hover:underline"
                >
                  <span>GitHub</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>

            {/* Нижние кнопки */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3.5">
              <button
                type="button"
                disabled={updateChecking || isDownloading}
                onClick={() => {
                  playTick();
                  void checkForUpdates(true);
                }}
                className="inline-flex h-10 items-center gap-2 rounded-full bg-surface px-4 text-[13px] font-medium text-fg-2 outline-none transition-colors duration-200 hover:bg-active hover:text-fg disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${updateChecking ? 'animate-spin' : ''}`} />
                <span>Проверить снова</span>
              </button>

              {hasUpdate && updateInfo?.download_url ? (
                <button
                  type="button"
                  disabled={isDownloading}
                  onClick={() => {
                    playPop();
                    void startAppUpdate();
                  }}
                  className="inline-flex h-10 items-center gap-2 rounded-full bg-pill px-5 text-[13px] font-semibold text-pill-fg outline-none transition-[filter,transform] duration-200 hover:brightness-110 active:scale-95 disabled:opacity-60"
                >
                  {isDownloading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Загрузка {updateProgress.percent}%</span>
                    </>
                  ) : (
                    <>
                      <ArrowDownToLine className="h-4 w-4" />
                      <span>
                        {isReady ? 'Установить обновление' : 'Скачать и установить'}
                      </span>
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="inline-flex h-10 items-center rounded-full bg-pill px-5 text-[13px] font-medium text-pill-fg"
                >
                  Закрыть
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
