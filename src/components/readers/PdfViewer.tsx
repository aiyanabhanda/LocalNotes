import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  Plus,
  ScrollText,
  Sun,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { getReadingProgressMap, readVaultBinary, saveReadingProgress } from '../../lib/ipc';
import { useUiPolishStore } from '../../store/useUiPolishStore';
import { M3_EMPHASIZED_EASE } from '../../styles/motion';
import { useDeviceProfile, type ReadingLayoutMode } from '../../utils/deviceProfile';
import { playPop, playTick } from '../../utils/sound';

// Строго локальный worker, бандлится через Vite без CDN
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type ZoomMode = 'custom' | 'fit-width' | 'fit-page';

function PdfPageCanvas({
  doc,
  pageNumber,
  scale,
  nightFilter,
}: {
  doc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  nightFilter: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    void (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const task = page.render({ canvasContext: ctx, viewport, canvas });
        renderTask = task as unknown as { cancel: () => void; promise: Promise<void> };
        await task.promise;
      } catch {
        // Render cancelled or page unavailable
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
    };
  }, [doc, pageNumber, scale]);

  return (
    <canvas
      ref={canvasRef}
      data-pdf-page={pageNumber}
      style={
        nightFilter
          ? { filter: 'invert(0.88) hue-rotate(180deg) contrast(0.95)' }
          : undefined
      }
      className="block rounded-[10px] bg-white shadow-float transition-[filter] duration-200"
    />
  );
}

export function PdfViewer({ relPath, title }: { relPath: string; title: string }) {
  const device = useDeviceProfile();
  const readerFullscreen = useUiPolishStore((s) => s.readerFullscreen);
  const toggleReaderFullscreen = useUiPolishStore((s) => s.toggleReaderFullscreen);
  const setReaderFullscreen = useUiPolishStore((s) => s.setReaderFullscreen);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modeOverride, setModeOverride] = useState<ReadingLayoutMode | null>(null);
  const effectiveMode: ReadingLayoutMode = modeOverride ?? device.defaultReadingMode;
  const twoPageActive = effectiveMode === 'spread' && device.canTwoPageSpread;

  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit-width');
  const [scale, setScale] = useState(1.15);
  const [nightFilter, setNightFilter] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  // Загружаем PDF и последнюю открытую страницу
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setLoading(true);
    setError(null);
    setPdfDoc(null);

    void (async () => {
      try {
        const [bytes, progressMap] = await Promise.all([
          readVaultBinary(relPath),
          getReadingProgressMap(),
        ]);
        if (cancelled) return;
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        activeTask = pdfjsLib.getDocument({ data: copy });
        loadedDoc = await activeTask.promise;
        if (cancelled) {
          void activeTask.destroy();
          return;
        }
        setPdfDoc(loadedDoc);
        setNumPages(loadedDoc.numPages);
        const saved = progressMap[relPath];
        const startPage =
          saved && saved.page >= 1 && saved.page <= loadedDoc.numPages ? saved.page : 1;
        setCurrentPage(startPage);
        setPageInput(String(startPage));
      } catch (err) {
        if (!cancelled) {
          setError(`Не удалось открыть PDF: ${String(err)}`);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (activeTask) {
        void activeTask.destroy();
      }
      if (loadedDoc) {
        void (loadedDoc as unknown as { destroy?: () => Promise<void> }).destroy?.();
      }
    };
  }, [relPath]);

  // Пересчёт масштаба для режимов «По ширине» и «По странице»
  useEffect(() => {
    if (!pdfDoc || zoomMode === 'custom') return;
    let cancelled = false;
    void (async () => {
      const page = await pdfDoc.getPage(Math.min(currentPage, pdfDoc.numPages));
      if (cancelled) return;
      const vp = page.getViewport({ scale: 1 });
      const box = viewportRef.current?.getBoundingClientRect();
      if (!box) return;
      const availW = twoPageActive ? (box.width - 72) / 2 : box.width - 48;
      const availH = box.height - 64;
      if (zoomMode === 'fit-width') {
        setScale(Math.max(0.5, Math.min(2.4, availW / vp.width)));
      } else {
        setScale(Math.max(0.5, Math.min(2.4, Math.min(availW / vp.width, availH / vp.height))));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, zoomMode, twoPageActive, device.width, device.height, currentPage, readerFullscreen]);

  // Автосохранение текущей страницы в .localnotes/reading_progress.json
  useEffect(() => {
    if (!numPages) return;
    const timer = window.setTimeout(() => {
      void saveReadingProgress(relPath, {
        page: currentPage,
        total_pages: numPages,
        chapter_index: 0,
        percent: Math.round((currentPage / numPages) * 100),
        scroll_top: 0,
        updated_at_ms: Date.now(),
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [relPath, currentPage, numPages]);

  const goToPage = useCallback(
    (next: number) => {
      if (!numPages) return;
      const clamped = Math.max(1, Math.min(numPages, next));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      if (effectiveMode === 'scroll') {
        const el = viewportRef.current?.querySelector<HTMLElement>(
          `[data-pdf-page="${clamped}"]`
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [numPages, effectiveMode]
  );

  const stepPage = useCallback(
    (dir: -1 | 1) => {
      const delta = twoPageActive ? dir * 2 : dir;
      playTick();
      goToPage(currentPage + delta);
    },
    [twoPageActive, currentPage, goToPage]
  );

  // Горячие клавиши: F (полный экран), стрелки / Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        playPop();
        toggleReaderFullscreen();
      } else if (e.key === 'Escape' && readerFullscreen) {
        setReaderFullscreen(false);
      } else if (effectiveMode === 'spread') {
        if (e.key === 'ArrowRight' || e.key === 'PageDown') {
          e.preventDefault();
          stepPage(1);
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          stepPage(-1);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [effectiveMode, readerFullscreen, setReaderFullscreen, stepPage, toggleReaderFullscreen]);

  // В полноэкранном режиме прячем верхнюю панель и показываем при движении к верхнему краю
  useEffect(() => {
    if (!readerFullscreen) {
      setHudVisible(true);
    } else {
      setHudVisible(false);
    }
  }, [readerFullscreen]);

  const leftPage = twoPageActive ? (currentPage % 2 === 0 ? currentPage - 1 : currentPage) : currentPage;
  const rightPage = twoPageActive && leftPage + 1 <= numPages ? leftPage + 1 : null;

  return (
    <div
      data-reader-mode={effectiveMode}
      data-two-page={twoPageActive ? 'true' : 'false'}
      data-fullscreen={readerFullscreen ? 'true' : 'false'}
      onMouseMove={(e) => {
        if (readerFullscreen && e.clientY < 64) setHudVisible(true);
      }}
      className="relative flex h-full w-full flex-col overflow-hidden bg-canvas"
    >
      {/* Панель инструментов PDF в стиле Google Gemini */}
      <AnimatePresence initial={false}>
        {(!readerFullscreen || hudVisible) && (
          <motion.div
            key="pdf-toolbar"
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
            className={`${
              readerFullscreen
                ? 'absolute inset-x-4 top-3 z-40 mx-auto max-w-[820px] rounded-full border border-line bg-elevated/92 px-3 py-1.5 shadow-modal backdrop-blur-md'
                : 'flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-canvas px-3 py-2 sm:px-4'
            } flex items-center justify-between gap-2`}
          >
            {/* Левая группа: название и навигация по страницам */}
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="hidden items-center gap-1.5 truncate text-[13px] font-semibold text-fg lg:inline-flex">
                <BookOpen className="h-4 w-4 text-rose-400" />
                <span className="max-w-[160px] truncate">{title}</span>
              </span>

              <div className="flex items-center gap-1 rounded-full bg-surface p-0.5">
                <button
                  type="button"
                  aria-label="Предыдущая страница"
                  disabled={currentPage <= 1}
                  onClick={() => stepPage(-1)}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 hover:bg-elevated hover:text-fg disabled:opacity-35"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const parsed = parseInt(pageInput, 10);
                    if (!Number.isNaN(parsed)) goToPage(parsed);
                  }}
                  className="flex items-center gap-1 px-1 font-mono text-[12px] text-fg-2"
                >
                  <input
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value)}
                    aria-label="Номер страницы PDF"
                    className="w-10 rounded-full bg-canvas py-0.5 text-center font-mono text-[12px] text-fg outline-none focus:ring-1 focus:ring-accent"
                  />
                  <span className="text-fg-3">/ {numPages || '—'}</span>
                </form>
                <button
                  type="button"
                  aria-label="Следующая страница"
                  disabled={currentPage >= numPages}
                  onClick={() => stepPage(1)}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 hover:bg-elevated hover:text-fg disabled:opacity-35"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Центр: сегментированный переключатель Прокрутка | Книга (2 стр.) */}
            <div className="flex items-center rounded-full bg-surface p-0.5">
              <button
                type="button"
                onClick={() => {
                  playTick();
                  setModeOverride('scroll');
                }}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors ${
                  effectiveMode === 'scroll'
                    ? 'bg-pill text-pill-fg'
                    : 'text-fg-2 hover:text-fg'
                }`}
              >
                <ScrollText className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Прокрутка</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  playTick();
                  setModeOverride('spread');
                }}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors ${
                  effectiveMode === 'spread'
                    ? 'bg-pill text-pill-fg'
                    : 'text-fg-2 hover:text-fg'
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Книга (2 стр.)</span>
              </button>
            </div>

            {/* Правая группа: зум, ночной фильтр, полноэкранный режим */}
            <div className="flex items-center gap-1">
              <div className="hidden items-center gap-0.5 rounded-full bg-surface p-0.5 md:flex">
                <button
                  type="button"
                  aria-label="Уменьшить масштаб PDF"
                  onClick={() => {
                    playTick();
                    setZoomMode('custom');
                    setScale((s) => Math.max(0.5, +(s - 0.15).toFixed(2)));
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-fg-2 hover:bg-elevated hover:text-fg"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="min-w-[42px] text-center font-mono text-[11px] text-fg-2">
                  {Math.round(scale * 100)}%
                </span>
                <button
                  type="button"
                  aria-label="Увеличить масштаб PDF"
                  onClick={() => {
                    playTick();
                    setZoomMode('custom');
                    setScale((s) => Math.min(2.6, +(s + 0.15).toFixed(2)));
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-fg-2 hover:bg-elevated hover:text-fg"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playTick();
                    setZoomMode((z) => (z === 'fit-width' ? 'fit-page' : 'fit-width'));
                  }}
                  className="rounded-full px-2 py-1 text-[11px] font-medium text-fg-2 hover:bg-elevated hover:text-fg"
                >
                  {zoomMode === 'fit-width' ? 'По странице' : 'По ширине'}
                </button>
              </div>

              <button
                type="button"
                aria-label="Ночной режим чтения PDF"
                title="Мягкий ночной фильтр"
                onClick={() => {
                  playTick();
                  setNightFilter((v) => !v);
                }}
                className={`flex h-8 w-8 items-center justify-center rounded-full transition ${
                  nightFilter ? 'bg-pill text-pill-fg' : 'bg-surface text-fg-2 hover:bg-elevated'
                }`}
              >
                {nightFilter ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>

              <button
                type="button"
                aria-label={readerFullscreen ? 'Выйти из полного экрана' : 'На весь экран'}
                title="На весь экран (F)"
                onClick={() => {
                  playPop();
                  toggleReaderFullscreen();
                }}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition active:scale-95 ${
                  readerFullscreen
                    ? 'bg-pill text-pill-fg'
                    : 'bg-surface text-fg-2 hover:bg-elevated hover:text-fg'
                }`}
              >
                {readerFullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">
                  {readerFullscreen ? 'Выйти' : 'На весь экран'}
                </span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Область просмотра PDF */}
      <div
        ref={viewportRef}
        onClick={(e) => {
          if (readerFullscreen) {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = (e.clientX - rect.left) / rect.width;
            if (effectiveMode === 'spread') {
              if (relX < 0.25) {
                stepPage(-1);
                return;
              }
              if (relX > 0.75) {
                stepPage(1);
                return;
              }
            }
            setHudVisible((v) => !v);
          }
        }}
        onTouchStart={(e) => {
          if (effectiveMode !== 'spread') return;
          const t = e.touches[0];
          touchStartRef.current = { x: t.clientX, y: t.clientY };
        }}
        onTouchEnd={(e) => {
          if (effectiveMode !== 'spread' || !touchStartRef.current) return;
          const t = e.changedTouches[0];
          const dx = t.clientX - touchStartRef.current.x;
          const dy = t.clientY - touchStartRef.current.y;
          touchStartRef.current = null;
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) {
            stepPage(dx < 0 ? 1 : -1);
          }
        }}
        className="min-h-0 flex-1 overflow-auto bg-canvas/95 p-4 sm:p-6"
      >
        {loading ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-fg-3">
            <Loader2 className="h-7 w-7 animate-spin text-accent" />
            <span className="text-[13.5px]">Загрузка PDF-документа…</span>
          </div>
        ) : error ? (
          <div className="mx-auto mt-12 max-w-md rounded-[20px] bg-rose-500/15 p-5 text-center text-[13.5px] text-rose-400">
            {error}
          </div>
        ) : pdfDoc && effectiveMode === 'scroll' ? (
          <div className="mx-auto flex flex-col items-center gap-5 pb-12">
            {Array.from({ length: numPages }, (_, idx) => {
              const pNum = idx + 1;
              return (
                <div key={pNum} className="flex flex-col items-center gap-1.5">
                  <PdfPageCanvas
                    doc={pdfDoc}
                    pageNumber={pNum}
                    scale={scale}
                    nightFilter={nightFilter}
                  />
                  <span className="font-mono text-[11px] text-fg-3">
                    Страница {pNum} из {numPages}
                  </span>
                </div>
              );
            })}
          </div>
        ) : pdfDoc ? (
          /* Книжный разворот (2 страницы рядом на планшете/широком экране, 1 страница на узком) */
          <div className="flex min-h-full flex-col items-center justify-center">
            <div className="relative flex items-center justify-center gap-0">
              <div className="relative">
                <PdfPageCanvas
                  doc={pdfDoc}
                  pageNumber={leftPage}
                  scale={scale}
                  nightFilter={nightFilter}
                />
              </div>
              {rightPage && (
                <>
                  {/* Деликатная тень переплёта по центру */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none z-10 -mx-2 h-[88%] w-4 self-stretch bg-gradient-to-r from-black/20 via-black/35 to-black/20 blur-[2px]"
                  />
                  <div className="relative">
                    <PdfPageCanvas
                      doc={pdfDoc}
                      pageNumber={rightPage}
                      scale={scale}
                      nightFilter={nightFilter}
                    />
                  </div>
                </>
              )}
            </div>
            <div className="mt-4 flex items-center gap-4 font-mono text-[11.5px] text-fg-3">
              <span>
                {rightPage ? `Стр. ${leftPage}–${rightPage} из ${numPages}` : `Стр. ${leftPage} из ${numPages}`}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
