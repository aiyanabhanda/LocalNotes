import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  ExternalLink,
  List,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  ScrollText,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { parseBookBinary, type ParsedBook } from '../../lib/bookParser';
import { getReadingProgressMap, invoke, readVaultBinary, saveReadingProgress } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import { useUiPolishStore } from '../../store/useUiPolishStore';
import { BACKDROP_VARIANTS, M3_EMPHASIZED_EASE, SPRING_PANEL } from '../../styles/motion';
import { useDeviceProfile, type ReadingLayoutMode } from '../../utils/deviceProfile';
import { playPop, playTick } from '../../utils/sound';

type ReaderTheme = 'dark' | 'light' | 'sepia';
type ReaderFont = 'serif' | 'sans';

const READER_THEME_STYLES: Record<
  ReaderTheme,
  { bg: string; pageBg: string; fg: string; muted: string; border: string }
> = {
  dark: {
    bg: '#131314',
    pageBg: '#1b1c1d',
    fg: '#e3e3e3',
    muted: '#9aa0a6',
    border: 'rgba(255,255,255,0.08)',
  },
  light: {
    bg: '#f0f4f9',
    pageBg: '#ffffff',
    fg: '#1f1f1f',
    muted: '#5f6368',
    border: 'rgba(31,31,31,0.1)',
  },
  sepia: {
    bg: '#e9dec6',
    pageBg: '#f6eedc',
    fg: '#3b2f23',
    muted: '#786652',
    border: 'rgba(59,47,35,0.14)',
  },
};

export function BookReader({ relPath, title }: { relPath: string; title: string }) {
  const appTheme = useAppStore((s) => s.theme);
  const device = useDeviceProfile();
  const readerFullscreen = useUiPolishStore((s) => s.readerFullscreen);
  const toggleReaderFullscreen = useUiPolishStore((s) => s.toggleReaderFullscreen);
  const setReaderFullscreen = useUiPolishStore((s) => s.setReaderFullscreen);

  const [book, setBook] = useState<ParsedBook | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [chapterIndex, setChapterIndex] = useState(0);
  const [modeOverride, setModeOverride] = useState<ReadingLayoutMode | null>(null);
  const [readerTheme, setReaderTheme] = useState<ReaderTheme>(appTheme);
  const [fontFamily, setFontFamily] = useState<ReaderFont>('serif');
  const [fontSize, setFontSize] = useState(18);
  const [tocOpen, setTocOpen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);

  // Состояние постраничного разворота (spread)
  const [spreadPageIndex, setSpreadPageIndex] = useState(0);
  const [spreadTotalPages, setSpreadTotalPages] = useState(1);
  const [turnDir, setTurnDir] = useState<-1 | 1>(1);
  const [scrollPercent, setScrollPercent] = useState(0);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const spreadViewportRef = useRef<HTMLDivElement | null>(null);
  const spreadContentRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const effectiveMode: ReadingLayoutMode = modeOverride ?? device.defaultReadingMode;
  const twoPageSpread = effectiveMode === 'spread' && device.canTwoPageSpread;

  // Загружаем и парсим книгу + восстанавливаем позицию чтения из .localnotes/reading_progress.json
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setBook(null);

    void (async () => {
      try {
        const [bytes, progressMap] = await Promise.all([
          readVaultBinary(relPath),
          getReadingProgressMap(),
        ]);
        const parsed = await parseBookBinary(relPath, bytes);
        if (cancelled) return;
        setBook(parsed);
        const saved = progressMap[relPath];
        if (saved) {
          const ch = Math.max(0, Math.min(Math.max(0, parsed.chapters.length - 1), saved.chapter_index));
          setChapterIndex(ch);
          setSpreadPageIndex(Math.max(0, (saved.page || 1) - 1));
        } else {
          setChapterIndex(0);
          setSpreadPageIndex(0);
        }
      } catch (err) {
        if (!cancelled) setError(`Не удалось открыть книгу: ${String(err)}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [relPath]);

  const currentChapter = book?.chapters[chapterIndex] ?? null;

  // Разбиваем текущую главу на страницы для режима книжного разворота (1 или 2 страницы на экран)
  const [spreadPagesHtml, setSpreadPagesHtml] = useState<string[]>([]);
  const [spreadBox, setSpreadBox] = useState<{ w: number; h: number }>({ w: 860, h: 600 });

  useEffect(() => {
    const el = spreadViewportRef.current;
    if (!el || effectiveMode !== 'spread') return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 100 && r.height > 100) {
        setSpreadBox({ w: Math.round(r.width), h: Math.round(r.height) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [effectiveMode, readerFullscreen, book]);

  useEffect(() => {
    if (effectiveMode !== 'spread' || !currentChapter) {
      setSpreadPagesHtml([]);
      return;
    }
    // Делим HTML-блоки главы по реальной высоте/ширине колонки без обрезания строк и внутренних скроллбаров
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${currentChapter.html}</div>`, 'text/html');
    const root = doc.body.firstElementChild;
    const nodes = root ? Array.from(root.children) : [];

    const cardW = Math.min(1160, Math.max(320, spreadBox.w - 64));
    const colW = Math.max(200, (twoPageSpread ? cardW / 2 : Math.min(680, cardW)) - 84);
    const colH = Math.max(260, Math.min(820, spreadBox.h - 76) - 132);

    const charsPerLine = Math.max(18, Math.floor(colW / (fontSize * 0.58)));
    const linesPerPage = Math.max(7, Math.floor((colH / (fontSize * 1.72)) * 0.9));

    const pages: string[] = [];
    let accHtml = '';
    let accLines = 0;

    for (const el of nodes) {
      const html = el.outerHTML;
      const tag = el.tagName.toLowerCase();
      const textLen = el.textContent?.trim().length ?? 0;

      let elLines = 1;
      if (el.querySelector('img')) {
        elLines = Math.ceil(linesPerPage * 0.65);
      } else if (tag === 'h1' || tag === 'h2') {
        elLines = Math.ceil(textLen / Math.max(12, charsPerLine * 0.72)) * 1.55 + 1.1;
      } else if (tag === 'h3' || tag === 'h4') {
        elLines = Math.ceil(textLen / Math.max(14, charsPerLine * 0.85)) * 1.25 + 1.0;
      } else if (el.classList.contains('book-poem')) {
        const verses = el.querySelectorAll('.book-verse').length || 4;
        elLines = verses * 1.25 + 1.4;
      } else if (el.classList.contains('book-epigraph') || tag === 'blockquote') {
        elLines = Math.ceil(textLen / Math.max(14, charsPerLine * 0.78)) + 1.4;
      } else {
        elLines = Math.max(1, Math.ceil(textLen / charsPerLine)) + 0.85;
      }

      if (accLines > 0 && accLines + elLines > linesPerPage) {
        pages.push(accHtml);
        accHtml = html;
        accLines = elLines;
      } else {
        accHtml += html;
        accLines += elLines;
      }
    }
    if (accHtml.trim()) pages.push(accHtml);
    if (pages.length === 0) pages.push(currentChapter.html);

    setSpreadPagesHtml(pages);
    setSpreadTotalPages(pages.length);
    setSpreadPageIndex((prev) => Math.min(prev, Math.max(0, pages.length - 1)));
  }, [effectiveMode, currentChapter, fontSize, spreadBox.w, spreadBox.h, twoPageSpread]);

  // Автосохранение позиции чтения в .localnotes/reading_progress.json
  useEffect(() => {
    if (!book || book.chapters.length === 0) return;
    const totalChapters = book.chapters.length;
    const pct =
      effectiveMode === 'spread'
        ? Math.round(
            ((chapterIndex + (spreadPageIndex + 1) / Math.max(1, spreadTotalPages)) /
              totalChapters) *
              100
          )
        : Math.round(((chapterIndex + scrollPercent / 100) / totalChapters) * 100);

    const timer = window.setTimeout(() => {
      void saveReadingProgress(relPath, {
        page: spreadPageIndex + 1,
        total_pages: spreadTotalPages,
        chapter_index: chapterIndex,
        percent: Math.min(100, Math.max(0, pct)),
        scroll_top: scrollContainerRef.current?.scrollTop ?? 0,
        updated_at_ms: Date.now(),
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [relPath, book, chapterIndex, spreadPageIndex, spreadTotalPages, scrollPercent, effectiveMode]);

  const turnSpreadPage = useCallback(
    (dir: -1 | 1) => {
      if (!book) return;
      const step = twoPageSpread ? 2 : 1;
      setTurnDir(dir);
      playTick();

      if (dir === 1) {
        if (spreadPageIndex + step < spreadPagesHtml.length) {
          setSpreadPageIndex(spreadPageIndex + step);
        } else if (chapterIndex + 1 < book.chapters.length) {
          setChapterIndex(chapterIndex + 1);
          setSpreadPageIndex(0);
        }
      } else {
        if (spreadPageIndex - step >= 0) {
          setSpreadPageIndex(spreadPageIndex - step);
        } else if (spreadPageIndex > 0) {
          setSpreadPageIndex(0);
        } else if (chapterIndex > 0) {
          setChapterIndex(chapterIndex - 1);
          setSpreadPageIndex(0);
        }
      }
    },
    [book, twoPageSpread, spreadPageIndex, spreadPagesHtml.length, chapterIndex]
  );

  // Горячие клавиши: F (полный экран), Escape, стрелки, PgUp/PgDn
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
          turnSpreadPage(1);
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          turnSpreadPage(-1);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [effectiveMode, readerFullscreen, setReaderFullscreen, toggleReaderFullscreen, turnSpreadPage]);

  const tocOpenRef = useRef(tocOpen);
  tocOpenRef.current = tocOpen;

  useEffect(() => {
    const onBackClose = (e: Event) => {
      const ce = e as CustomEvent<{ handled: boolean }>;
      if (tocOpenRef.current) {
        setTocOpen(false);
        ce.detail.handled = true;
      }
    };
    window.addEventListener('localnotes:close-reader-overlay', onBackClose);
    return () => window.removeEventListener('localnotes:close-reader-overlay', onBackClose);
  }, []);

  useEffect(() => {
    setHudVisible(!readerFullscreen);
  }, [readerFullscreen]);

  const themePalette = READER_THEME_STYLES[readerTheme];
  const fontCss =
    fontFamily === 'serif'
      ? 'Georgia, "Times New Roman", "Palatino Linotype", serif'
      : 'var(--font-ui)';

  const leftIdx = twoPageSpread ? spreadPageIndex - (spreadPageIndex % 2) : spreadPageIndex;
  const leftHtml = spreadPagesHtml[leftIdx] ?? currentChapter?.html ?? '';
  const rightHtml = twoPageSpread ? spreadPagesHtml[leftIdx + 1] ?? '' : '';

  const totalChapters = book?.chapters.length ?? 0;
  const overallProgress = useMemo(() => {
    if (!totalChapters) return 0;
    if (effectiveMode === 'spread') {
      return Math.min(
        100,
        Math.round(
          ((chapterIndex + (leftIdx + (twoPageSpread ? 2 : 1)) / Math.max(1, spreadPagesHtml.length)) /
            totalChapters) *
            100
        )
      );
    }
    return Math.min(100, Math.round(((chapterIndex + scrollPercent / 100) / totalChapters) * 100));
  }, [totalChapters, effectiveMode, chapterIndex, leftIdx, twoPageSpread, spreadPagesHtml.length, scrollPercent]);

  const handleOpenExternal = async () => {
    try {
      await invoke('open_with_system_app', { relPath });
    } catch (err) {
      toast.info(String(err));
    }
  };

  return (
    <div
      data-book-format={book?.format ?? ''}
      data-reader-mode={effectiveMode}
      data-two-page={twoPageSpread ? 'true' : 'false'}
      data-reader-theme={readerTheme}
      data-fullscreen={readerFullscreen ? 'true' : 'false'}
      style={{ backgroundColor: themePalette.bg, color: themePalette.fg }}
      onMouseMove={(e) => {
        if (readerFullscreen && e.clientY < 68) setHudVisible(true);
      }}
      className="relative flex h-full w-full flex-col overflow-hidden transition-colors duration-250"
    >
      {/* Верхняя панель читалки / Парящая капсула в полноэкранном режиме */}
      <AnimatePresence initial={false}>
        {(!readerFullscreen || hudVisible) && (
          <motion.div
            key="book-toolbar"
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
            style={{ borderColor: themePalette.border }}
            className={`${
              readerFullscreen
                ? 'absolute inset-x-3 top-3 z-40 mx-auto max-w-[880px] rounded-full border bg-elevated/92 px-3 py-1.5 text-fg shadow-modal backdrop-blur-md'
                : 'flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-canvas/90 px-3 py-2 text-fg backdrop-blur-sm sm:px-4'
            } flex flex-wrap items-center justify-between gap-2`}
          >
            {/* Лево: Оглавление + название */}
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                aria-label="Оглавление книги"
                title="Оглавление"
                onClick={() => {
                  playTick();
                  setTocOpen((v) => !v);
                }}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition ${
                  tocOpen ? 'bg-pill text-pill-fg' : 'bg-surface text-fg-2 hover:bg-elevated hover:text-fg'
                }`}
              >
                <List className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Оглавление</span>
              </button>

              {book && (
                <span className="hidden items-center gap-1.5 truncate text-[12.5px] font-medium text-fg-2 xl:inline-flex">
                  <BookOpen className="h-3.5 w-3.5 text-accent" />
                  <span className="max-w-[170px] truncate">{book.title}</span>
                  <span className="rounded-full bg-surface px-2 py-0.5 font-mono text-[10.5px] text-fg-3">
                    {book.format}
                  </span>
                </span>
              )}
            </div>

            {/* Центр: Сегментированный переключатель [Прокрутка | Книга (2 стр.)] */}
            <div className="flex items-center rounded-full bg-surface p-0.5">
              <button
                type="button"
                aria-label="Режим прокрутки"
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
                <span>Прокрутка</span>
              </button>
              <button
                type="button"
                aria-label="Книжный разворот (2 страницы)"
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
                <span>Книга (2 стр.)</span>
              </button>
            </div>

            {/* Право: Размер шрифта, Serif/Sans, Тема (Тёмная/Светлая/Сепия), Полный экран */}
            <div className="flex flex-wrap items-center gap-1">
              {/* Шрифт A- / A+ */}
              <div className="flex items-center gap-0.5 rounded-full bg-surface p-0.5">
                <button
                  type="button"
                  aria-label="Уменьшить шрифт"
                  onClick={() => {
                    playTick();
                    setFontSize((s) => Math.max(14, s - 1));
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-fg-2 hover:bg-elevated hover:text-fg"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <span className="min-w-[28px] text-center font-mono text-[11px] text-fg-2">
                  {fontSize}
                </span>
                <button
                  type="button"
                  aria-label="Увеличить шрифт"
                  onClick={() => {
                    playTick();
                    setFontSize((s) => Math.min(28, s + 1));
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-fg-2 hover:bg-elevated hover:text-fg"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>

              {/* Serif / Sans */}
              <button
                type="button"
                aria-label="Сменить шрифт"
                onClick={() => {
                  playTick();
                  setFontFamily((f) => (f === 'serif' ? 'sans' : 'serif'));
                }}
                className="hidden h-8 items-center rounded-full bg-surface px-2.5 text-[11.5px] font-medium text-fg-2 hover:bg-elevated hover:text-fg sm:inline-flex"
              >
                {fontFamily === 'serif' ? 'Serif' : 'Sans'}
              </button>

              {/* Тема чтения: Тёмная / Светлая / Сепия */}
              <div className="flex items-center gap-1 rounded-full bg-surface p-1">
                {(
                  [
                    { id: 'dark', label: 'Тёмная тема чтения', swatch: '#131314' },
                    { id: 'light', label: 'Светлая тема чтения', swatch: '#ffffff' },
                    { id: 'sepia', label: 'Тема Сепия', swatch: '#f4ecd8' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    aria-label={t.label}
                    title={t.label}
                    onClick={() => {
                      playTick();
                      setReaderTheme(t.id);
                    }}
                    style={{ backgroundColor: t.swatch }}
                    className={`h-5 w-5 rounded-full border transition-transform ${
                      readerTheme === t.id
                        ? 'scale-110 border-[var(--accent-blue)] ring-2 ring-[var(--accent-blue)]/40'
                        : 'border-black/25 opacity-80 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>

              {/* Полноэкранный режим */}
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
                <span className="hidden md:inline">
                  {readerFullscreen ? 'Выйти' : 'На весь экран'}
                </span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Выдвижное оглавление */}
      <AnimatePresence>
        {tocOpen && book && (
          <>
            <motion.div
              key="toc-backdrop"
              variants={BACKDROP_VARIANTS}
              initial="hidden"
              animate="visible"
              exit="exit"
              onClick={() => setTocOpen(false)}
              className="fixed inset-0 z-40 bg-[var(--scrim)] backdrop-blur-sm"
            />
            <motion.aside
              key="toc-drawer"
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={SPRING_PANEL}
              aria-label="Оглавление"
              className="fixed inset-y-0 left-0 z-50 flex w-[82vw] max-w-[320px] flex-col rounded-r-[28px] bg-surface text-fg shadow-modal"
            >
              <div className="flex items-center justify-between px-5 pb-3 pt-5">
                <div className="min-w-0">
                  <div className="truncate text-[15.5px] font-semibold text-fg">{book.title}</div>
                  <div className="truncate text-[12px] text-fg-3">{book.author}</div>
                </div>
                <button
                  type="button"
                  aria-label="Закрыть оглавление"
                  onClick={() => setTocOpen(false)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fg-2 hover:bg-elevated hover:text-fg"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
                {book.chapters.map((ch, idx) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      playTick();
                      setChapterIndex(idx);
                      setSpreadPageIndex(0);
                      setTocOpen(false);
                      scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className={`mb-1 flex w-full items-center justify-between gap-2 rounded-full px-4 py-2.5 text-left text-[13.5px] transition ${
                      idx === chapterIndex
                        ? 'bg-pill font-semibold text-pill-fg'
                        : 'text-fg-2 hover:bg-elevated hover:text-fg'
                    }`}
                  >
                    <span className="truncate">{ch.title}</span>
                    <span className="shrink-0 font-mono text-[11px] opacity-65">{idx + 1}</span>
                  </button>
                ))}
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      {/* Тело читалки */}
      {loading ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3">
          <Loader2 className="h-7 w-7 animate-spin text-accent" />
          <span className="text-[13.5px] opacity-75">Открытие книги «{title}»…</span>
        </div>
      ) : error ? (
        <div className="m-auto max-w-md rounded-[22px] bg-rose-500/15 p-6 text-center text-[13.5px] text-rose-400">
          {error}
        </div>
      ) : book?.unsupportedReason ? (
        <div className="m-auto max-w-md rounded-[24px] bg-surface p-6 text-center text-fg shadow-float">
          <BookOpen className="mx-auto mb-3 h-10 w-10 text-accent" />
          <h3 className="text-[17px] font-semibold">{book.title}</h3>
          <p className="mt-2 text-[13.5px] leading-relaxed text-fg-2">
            {book.unsupportedReason}
          </p>
          <button
            type="button"
            onClick={() => void handleOpenExternal()}
            className="mt-5 inline-flex h-10 items-center gap-2 rounded-full bg-pill px-5 text-[13.5px] font-medium text-pill-fg hover:brightness-110 active:scale-95"
          >
            <ExternalLink className="h-4 w-4" />
            Открыть системным приложением
          </button>
        </div>
      ) : book && effectiveMode === 'scroll' ? (
        /* ---------- Режим непрерывной вертикальной прокрутки (ПК и смартфон) ---------- */
        <div
          ref={scrollContainerRef}
          onClick={() => {
            if (readerFullscreen) setHudVisible((v) => !v);
          }}
          onScroll={(e) => {
            const el = e.currentTarget;
            const max = Math.max(1, el.scrollHeight - el.clientHeight);
            setScrollPercent(Math.round((el.scrollTop / max) * 100));
          }}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-8 sm:px-8"
        >
          <article
            style={{
              fontFamily: fontCss,
              fontSize: `${fontSize}px`,
              lineHeight: 1.78,
              backgroundColor: themePalette.pageBg,
              borderColor: themePalette.border,
            }}
            className="book-prose mx-auto max-w-[740px] rounded-[24px] border px-6 py-8 shadow-float sm:px-10 sm:py-10"
          >
            {chapterIndex === 0 && (
              <header className="mb-8 border-b pb-6 text-center" style={{ borderColor: themePalette.border }}>
                {book.coverUrl && (
                  <img
                    src={book.coverUrl}
                    alt={book.title}
                    className="mx-auto mb-5 max-h-[260px] rounded-[14px] shadow-float"
                  />
                )}
                <h1 className="text-[1.55em] font-bold leading-tight">{book.title}</h1>
                <p className="mt-2 text-[0.85em]" style={{ color: themePalette.muted }}>
                  {book.author}
                </p>
              </header>
            )}

            <div dangerouslySetInnerHTML={{ __html: currentChapter?.html ?? '' }} />

            {/* Навигация между главами внизу */}
            {book.chapters.length > 1 && (
              <div
                className="mt-10 flex items-center justify-between gap-3 border-t pt-6"
                style={{ borderColor: themePalette.border }}
              >
                <button
                  type="button"
                  disabled={chapterIndex === 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    playTick();
                    setChapterIndex((i) => Math.max(0, i - 1));
                    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="inline-flex h-10 items-center gap-1.5 rounded-full bg-surface px-4 text-[13px] font-medium text-fg disabled:opacity-35"
                >
                  <ChevronLeft className="h-4 w-4" />
                  Пред. глава
                </button>
                <span className="font-mono text-[12px]" style={{ color: themePalette.muted }}>
                  Глава {chapterIndex + 1} / {book.chapters.length} · {overallProgress}%
                </span>
                <button
                  type="button"
                  disabled={chapterIndex >= book.chapters.length - 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    playTick();
                    setChapterIndex((i) => Math.min(book.chapters.length - 1, i + 1));
                    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="inline-flex h-10 items-center gap-1.5 rounded-full bg-pill px-4 text-[13px] font-medium text-pill-fg disabled:opacity-35"
                >
                  След. глава
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </article>
        </div>
      ) : book ? (
        /* ---------- Режим книжного разворота: 2 страницы на планшете / широком экране ---------- */
        <div
          ref={spreadViewportRef}
          onTouchStart={(e) => {
            const t = e.touches[0];
            touchStartRef.current = { x: t.clientX, y: t.clientY };
          }}
          onTouchEnd={(e) => {
            if (!touchStartRef.current) return;
            const t = e.changedTouches[0];
            const dx = t.clientX - touchStartRef.current.x;
            const dy = t.clientY - touchStartRef.current.y;
            touchStartRef.current = null;
            if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
              turnSpreadPage(dx < 0 ? 1 : -1);
            }
          }}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = (e.clientX - rect.left) / rect.width;
            if (relX < 0.22) {
              turnSpreadPage(-1);
            } else if (relX > 0.78) {
              turnSpreadPage(1);
            } else if (readerFullscreen) {
              setHudVisible((v) => !v);
            }
          }}
          className={`relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-4 sm:px-8 ${
            readerFullscreen && hudVisible ? 'pb-4 pt-16' : 'py-4 sm:py-5'
          }`}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={`${chapterIndex}-${leftIdx}-${twoPageSpread}`}
              ref={spreadContentRef}
              initial={{ opacity: 0, x: turnDir * 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: turnDir * -16 }}
              transition={{ duration: 0.16, ease: M3_EMPHASIZED_EASE }}
              style={{
                backgroundColor: themePalette.pageBg,
                borderColor: themePalette.border,
              }}
              className={`relative grid h-full max-h-[820px] w-full max-w-[1160px] overflow-hidden rounded-[22px] border shadow-modal ${
                twoPageSpread ? 'grid-cols-2' : 'max-w-[680px] grid-cols-1'
              }`}
            >
              {/* Левая страница */}
              <div
                style={{ fontFamily: fontCss, fontSize: `${fontSize}px`, lineHeight: 1.68 }}
                className="book-prose relative flex h-full flex-col overflow-hidden px-7 pb-6 pt-7 sm:px-10"
              >
                <div
                  className="min-h-0 flex-1 overflow-hidden"
                  dangerouslySetInnerHTML={{ __html: leftHtml }}
                />
                <div
                  className="mt-2 flex shrink-0 items-center justify-between pt-2 font-mono text-[11px]"
                  style={{ color: themePalette.muted }}
                >
                  <span className="truncate">{currentChapter?.title}</span>
                  <span>{leftIdx + 1}</span>
                </div>
              </div>

              {/* Деликатная тень книжного переплёта по центру + правая страница */}
              {twoPageSpread && (
                <>
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-1/2 z-10 w-8 -translate-x-1/2"
                    style={{
                      background:
                        'linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.12) 48%, rgba(0,0,0,0.22) 50%, rgba(0,0,0,0.09) 54%, transparent 100%)',
                    }}
                  />
                  <div
                    style={{ fontFamily: fontCss, fontSize: `${fontSize}px`, lineHeight: 1.68 }}
                    className="book-prose relative flex h-full flex-col overflow-hidden px-7 pb-6 pt-7 sm:px-10"
                  >
                    <div
                      className="min-h-0 flex-1 overflow-hidden"
                      dangerouslySetInnerHTML={{
                        __html:
                          rightHtml ||
                          '<p style="opacity:0.4;text-align:center;margin-top:40%;">Конец главы</p>',
                      }}
                    />
                    <div
                      className="mt-2 flex shrink-0 items-center justify-between pt-2 font-mono text-[11px]"
                      style={{ color: themePalette.muted }}
                    >
                      <span>{overallProgress}%</span>
                      <span>{rightHtml ? leftIdx + 2 : '—'}</span>
                    </div>
                  </div>
                </>
              )}
            </motion.div>
          </AnimatePresence>

          {/* Нижняя строка навигации разворота */}
          <div className="mt-3 flex items-center gap-3">
            <button
              type="button"
              aria-label="Предыдущий разворот"
              onClick={(e) => {
                e.stopPropagation();
                turnSpreadPage(-1);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-surface text-fg-2 shadow-float hover:bg-elevated hover:text-fg active:scale-90"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="font-mono text-[12px]" style={{ color: themePalette.muted }}>
              {twoPageSpread
                ? `Стр. ${leftIdx + 1}${rightHtml ? `–${leftIdx + 2}` : ''} / ${spreadPagesHtml.length}`
                : `Стр. ${leftIdx + 1} / ${spreadPagesHtml.length}`}{' '}
              · Глава {chapterIndex + 1}/{book.chapters.length} · {overallProgress}%
            </span>
            <button
              type="button"
              aria-label="Следующий разворот"
              onClick={(e) => {
                e.stopPropagation();
                turnSpreadPage(1);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-surface text-fg-2 shadow-float hover:bg-elevated hover:text-fg active:scale-90"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
