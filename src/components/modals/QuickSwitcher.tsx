import { AnimatePresence, motion } from 'framer-motion';
import { BookOpen, FileText, Hash, Plus, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { invoke } from '../../lib/ipc';
import { getFileBadge, isBookPath, isHiddenPath, isPdfPath } from '../../lib/paths';
import { useAppStore } from '../../store/useAppStore';
import type { SearchHit } from '../../types';
import {
  BACKDROP_VARIANTS,
  LIST_ITEM,
  LIST_STAGGER,
  M3_EMPHASIZED_EASE,
  MODAL_VARIANTS,
  SPRING_SNAPPY,
} from '../../styles/motion';

function cleanSnippet(raw: string): string {
  return raw
    .replace(/\r?\n+/g, ' ')
    .replace(/\[\[([^\[\]\n]+?)\|([^\[\]\n]+?)\]\]/g, '$2')
    .replace(/\[\[([^\[\]\n]+?)\]\]/g, '$1')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~)([\s\S]*?)\1/g, '$2')
    .replace(/(^|[\s(])(\*|_)([^\s*_][^*_]*?)\2/g, '$1$3')
    .replace(/(?:^|\s)#{1,6}\s+/g, ' ')
    .replace(/(?:^|[\s(\[{,;:])#[\p{L}_][\p{L}\p{N}_\-/]*/gu, ' ')
    .replace(/(?:^|\s)[-*+]\s+(?:\[[ xX]\]\s+)?/g, ' ')
    .replace(/^\s*>\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function QuickSwitcher() {
  const isOpen = useAppStore((s) => s.quickSwitcherOpen);
  const notes = useAppStore((s) => s.notes);
  const setOpen = useAppStore((s) => s.setQuickSwitcherOpen);
  const openNote = useAppStore((s) => s.openNote);
  const openNoteByWikiLink = useAppStore((s) => s.openNoteByWikiLink);

  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  const isMobile = useIsMobile();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const pendingQuery = useRef('');
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  // Предзаполнение запроса снаружи (клик по тегу в правой панели)
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail ?? '';
      if (isOpenRef.current) {
        setQuery(detail);
        setSelectedIndex(0);
      } else {
        pendingQuery.current = detail;
      }
    };
    window.addEventListener('localnotes:search', handler);
    return () => window.removeEventListener('localnotes:search', handler);
  }, []);

  useEffect(() => {
    if (isOpen) {
      setQuery(pendingQuery.current);
      pendingQuery.current = '';
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [isOpen]);

  const visibleNotes = useMemo(() => notes.filter((n) => !isHiddenPath(n.rel_path)), [notes]);

  const instantHits = useMemo<SearchHit[]>(() => {
    const q = query.trim().toLowerCase().replace(/^#/, '');
    if (!q) {
      return visibleNotes
        .slice()
        .sort((a, b) => b.modified_ms - a.modified_ms)
        .slice(0, 30)
        .map((n) => ({
          rel_path: n.rel_path,
          title: n.title,
          score: n.modified_ms,
          matched_line: n.snippet || undefined,
        }));
    }
    return visibleNotes
      .filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.rel_path.toLowerCase().includes(q) ||
          n.tags.some((t) => t.toLowerCase().includes(q))
      )
      .slice(0, 30)
      .map((n) => ({
        rel_path: n.rel_path,
        title: n.title,
        score: n.title.toLowerCase().startsWith(q) ? 500 : 250,
        matched_line: n.snippet || undefined,
      }));
  }, [visibleNotes, query]);

  useEffect(() => {
    if (!isOpen) return;
    setHits(instantHits);
    const timer = window.setTimeout(async () => {
      try {
        const backend = await invoke<SearchHit[]>('search_notes', { query });
        setHits(backend.filter((h) => !isHiddenPath(h.rel_path)).slice(0, 40));
      } catch {
        setHits(instantHits);
      }
    }, 100);
    return () => window.clearTimeout(timer);
  }, [isOpen, query, instantHits]);

  // Прокрутка выбранного пункта в видимую область
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, hits]);

  const trimmed = query.trim();
  const hasExact =
    trimmed.length > 0 && visibleNotes.some((n) => n.title.toLowerCase() === trimmed.toLowerCase());
  const showCreate = trimmed.length > 0 && !trimmed.startsWith('#') && !hasExact;
  const total = hits.length + (showCreate ? 1 : 0);
  const safeIndex = Math.min(selectedIndex, Math.max(total - 1, 0));

  const choose = async (idx: number) => {
    if (idx < hits.length) {
      setOpen(false);
      await openNote(hits[idx].rel_path);
    } else if (showCreate) {
      setOpen(false);
      await openNoteByWikiLink(trimmed);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="quick-backdrop"
          variants={BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={() => setOpen(false)}
          className={`fixed inset-0 z-50 flex justify-center bg-[var(--scrim)] backdrop-blur-md ${
            isMobile ? 'items-end p-0' : 'items-start px-4 pt-[12vh]'
          }`}
        >
          <motion.div
            variants={isMobile ? undefined : MODAL_VARIANTS}
            initial={isMobile ? { y: '100%' } : 'hidden'}
            animate={isMobile ? { y: 0 } : 'visible'}
            exit={isMobile ? { y: '100%' } : 'exit'}
            transition={isMobile ? { duration: 0.28, ease: M3_EMPHASIZED_EASE } : undefined}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Быстрый поиск"
            className={`relative w-full ${isMobile ? '' : 'max-w-[600px]'}`}
          >
            {/* Градиентное свечение при фокусе */}
            {!isMobile && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-[3px] rounded-[31px] blur-xl transition-opacity duration-500"
                style={{ background: 'var(--accent-gradient)', opacity: focused ? 0.34 : 0 }}
              />
            )}

            <div
              style={isMobile ? { paddingBottom: 'env(safe-area-inset-bottom)' } : undefined}
              className={`relative flex flex-col overflow-hidden bg-elevated/95 shadow-modal backdrop-blur-md ${
                isMobile ? 'max-h-[88dvh] rounded-t-[28px]' : 'rounded-[28px]'
              }`}
            >
              {isMobile && (
                <div className="flex shrink-0 justify-center pt-2.5">
                  <div className="h-1 w-10 rounded-full bg-fg-3/40" />
                </div>
              )}

              <div className="flex h-[58px] shrink-0 items-center gap-3 px-5 sm:h-[60px] sm:px-6">
                <Search className="h-5 w-5 shrink-0 text-accent" />
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setSelectedIndex(0);
                  }}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setOpen(false);
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setSelectedIndex((i) => (total > 0 ? (i + 1) % total : 0));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setSelectedIndex((i) => (total > 0 ? (i - 1 + total) % total : 0));
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      void choose(safeIndex);
                    }
                  }}
                  placeholder="Найти заметку по названию, тегу или тексту…"
                  className="w-full bg-transparent text-[16px] text-fg outline-none placeholder:text-fg-3"
                />
                {isMobile ? (
                  <button
                    type="button"
                    aria-label="Закрыть поиск"
                    onClick={() => setOpen(false)}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-fg-3 active:scale-90"
                  >
                    <X className="h-5 w-5" />
                  </button>
                ) : (
                  <kbd className="hidden shrink-0 rounded-full bg-surface px-2.5 py-1 font-mono text-[11px] text-fg-3 sm:block">
                    Esc
                  </kbd>
                )}
              </div>

              <ul
                ref={listRef}
                className={`min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-1 ${
                  isMobile ? 'max-h-[70dvh]' : 'max-h-[360px]'
                }`}
              >
                <motion.div variants={LIST_STAGGER} initial="hidden" animate="visible">
                  {hits.map((hit, idx) => {
                    const active = idx === safeIndex;
                    const badge = getFileBadge(hit.rel_path);
                    const isPdf = isPdfPath(hit.rel_path);
                    const isBook = isBookPath(hit.rel_path);
                    return (
                      <motion.li key={hit.rel_path} variants={LIST_ITEM} data-index={idx}>
                        <button
                          type="button"
                          onMouseMove={() => setSelectedIndex(idx)}
                          onClick={() => void choose(idx)}
                          className={`relative flex w-full items-center gap-3 rounded-full px-4 py-2.5 text-left outline-none transition-colors duration-150 ${
                            active ? 'text-pill-fg' : 'text-fg-2'
                          }`}
                        >
                          {active && (
                            <motion.div
                              layoutId="quick-active-pill"
                              transition={SPRING_SNAPPY}
                              className="absolute inset-0 rounded-full bg-pill"
                            />
                          )}
                          {isBook ? (
                            <BookOpen
                              className={`relative z-10 h-[18px] w-[18px] shrink-0 ${
                                active ? '' : 'text-amber-400'
                              }`}
                            />
                          ) : (
                            <FileText
                              className={`relative z-10 h-[18px] w-[18px] shrink-0 ${
                                active ? '' : isPdf ? 'text-rose-400' : 'text-fg-3'
                              }`}
                            />
                          )}
                          <div className="relative z-10 min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="truncate text-[14.5px] font-medium">{hit.title}</span>
                                {badge && (
                                  <span
                                    className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-wide ${
                                      active
                                        ? 'bg-black/15 text-pill-fg'
                                        : isPdf
                                        ? 'bg-rose-500/15 text-rose-400'
                                        : 'bg-amber-500/15 text-amber-400'
                                    }`}
                                  >
                                    {badge}
                                  </span>
                                )}
                              </div>
                              <span
                                className={`hidden shrink-0 font-mono text-[11px] sm:inline ${active ? 'opacity-70' : 'text-fg-3'}`}
                              >
                                {hit.rel_path}
                              </span>
                            </div>
                            {hit.matched_line && (
                              <p
                                className={`mt-0.5 truncate text-[12.5px] ${active ? 'opacity-80' : 'text-fg-3'}`}
                              >
                                {hit.line_number ? `стр. ${hit.line_number} · ` : ''}
                                {cleanSnippet(hit.matched_line)}
                              </p>
                            )}
                          </div>
                        </button>
                      </motion.li>
                    );
                  })}

                  {showCreate && (
                    <motion.li variants={LIST_ITEM} data-index={hits.length}>
                      <button
                        type="button"
                        onMouseMove={() => setSelectedIndex(hits.length)}
                        onClick={() => void choose(hits.length)}
                        className={`relative mt-1 flex w-full items-center gap-3 rounded-full px-4 py-2.5 text-left text-[14px] outline-none transition-colors duration-150 ${
                          safeIndex === hits.length ? 'text-pill-fg' : 'text-fg-2'
                        }`}
                      >
                        {safeIndex === hits.length && (
                          <motion.div
                            layoutId="quick-active-pill"
                            transition={SPRING_SNAPPY}
                            className="absolute inset-0 rounded-full bg-pill"
                          />
                        )}
                        <Plus className="relative z-10 h-[18px] w-[18px]" />
                        <span className="relative z-10">
                          Создать заметку <strong className="font-semibold">«{trimmed}»</strong>
                        </span>
                      </button>
                    </motion.li>
                  )}
                </motion.div>

                {total === 0 && (
                  <li className="flex flex-col items-center gap-2 py-8 text-[13px] text-fg-3">
                    <Hash className="h-5 w-5" />
                    Ничего не найдено
                  </li>
                )}
              </ul>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
