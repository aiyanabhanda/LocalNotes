import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, animate, motion } from 'framer-motion';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import {
  Bold,
  Calendar,
  ChevronRight,
  Clock,
  Code,
  FilePlus2,
  Hash,
  Italic,
  KeyboardOff,
  Link2,
} from 'lucide-react';
import { useIsMobile, useVisualViewport } from '../../hooks/useIsMobile';
import { useAppStore } from '../../store/useAppStore';
import { useUiPolishStore } from '../../store/useUiPolishStore';
import { M3_EMPHASIZED_EASE, SPRING_SNAPPY } from '../../styles/motion';
import { playPop, playTick } from '../../utils/sound';
import { SparkleIcon } from '../ui/SparkleIcon';
import {
  createEditorTheme,
  createLivePreviewPlugin,
  createWikiLinkClickHandler,
  createWikiLinkCompletion,
  createZenFocusPlugin,
} from './extensions';

interface FloatingToolbarPos {
  top: number;
  left: number;
  from: number;
  to: number;
}

const RU_DATE = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

export function MarkdownEditor() {
  const openTabs = useAppStore((s) => s.openTabs);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
  const viewMode = useAppStore((s) => s.viewMode);
  const theme = useAppStore((s) => s.theme);
  const notes = useAppStore((s) => s.notes);
  const updateTabContent = useAppStore((s) => s.updateTabContent);
  const saveNote = useAppStore((s) => s.saveNote);
  const openNoteByWikiLink = useAppStore((s) => s.openNoteByWikiLink);
  const createNewNote = useAppStore((s) => s.createNewNote);
  const setQuickSwitcherOpen = useAppStore((s) => s.setQuickSwitcherOpen);

  const zenMode = useUiPolishStore((s) => s.zenMode);

  const activeTab = openTabs.find((t) => t.rel_path === activeTabPath) ?? null;
  const activeMeta = useMemo(
    () => notes.find((n) => n.rel_path === activeTabPath) ?? null,
    [notes, activeTabPath]
  );

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const fadeWrapRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartment = useRef(new Compartment());
  const previewCompartment = useRef(new Compartment());
  const zenCompartment = useRef(new Compartment());

  const activePathRef = useRef<string | null>(activeTabPath);
  const notesRef = useRef(notes);
  const viewModeRef = useRef(viewMode);
  const onOpenWikiLinkRef = useRef(openNoteByWikiLink);
  const updateTabContentRef = useRef(updateTabContent);
  const saveNoteRef = useRef(saveNote);
  const saveTimerRef = useRef<number | null>(null);
  const isInternalDocSyncRef = useRef(false);

  const [selectionBar, setSelectionBar] = useState<FloatingToolbarPos | null>(null);
  const [editorFocused, setEditorFocused] = useState(false);
  const isMobile = useIsMobile();
  const { keyboardOffset, keyboardOpen } = useVisualViewport();

  activePathRef.current = activeTabPath;
  notesRef.current = notes;
  viewModeRef.current = viewMode;
  onOpenWikiLinkRef.current = openNoteByWikiLink;
  updateTabContentRef.current = updateTabContent;
  saveNoteRef.current = saveNote;

  const updateSelectionToolbar = useCallback((view: EditorView) => {
    const sel = view.state.selection.main;
    if (sel.empty) {
      setSelectionBar(null);
      return;
    }
    const text = view.state.doc.sliceString(sel.from, sel.to);
    if (!text.trim()) {
      setSelectionBar(null);
      return;
    }
    const startCoords = view.coordsAtPos(sel.from);
    const endCoords = view.coordsAtPos(sel.to);
    if (!startCoords || !endCoords) {
      setSelectionBar(null);
      return;
    }

    const sameLine = Math.abs(startCoords.top - endCoords.top) < 8;
    const midX = sameLine ? (startCoords.left + endCoords.right) / 2 : startCoords.left + 84;
    const clampedLeft = Math.max(124, Math.min(window.innerWidth - 124, midX));
    const clampedTop = Math.max(60, startCoords.top - 50);

    setSelectionBar({
      top: clampedTop,
      left: clampedLeft,
      from: sel.from,
      to: sel.to,
    });
  }, []);

  const flushPendingSave = () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      if (activePathRef.current) {
        void saveNoteRef.current(activePathRef.current);
      }
    }
  };

  // Сохраняем отложенные правки при смене активной вкладки
  const prevPathRef = useRef<string | null>(activeTabPath);
  useEffect(() => {
    if (prevPathRef.current && prevPathRef.current !== activeTabPath) {
      setSelectionBar(null);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void saveNoteRef.current(prevPathRef.current);
      }
    }
    prevPathRef.current = activeTabPath;
  }, [activeTabPath]);

  // Создаём CodeMirror один раз, пока есть активная заметка
  useEffect(() => {
    const parent = editorHostRef.current;
    if (!parent || !activeTab) return;
    if (viewRef.current) return;

    const state = EditorState.create({
      doc: activeTab.content,
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        EditorView.lineWrapping,
        createWikiLinkCompletion(() => notesRef.current),
        createWikiLinkClickHandler(
          () => (target: string) => void onOpenWikiLinkRef.current(target),
          () => viewModeRef.current === 'live'
        ),
        themeCompartment.current.of(createEditorTheme(theme === 'dark')),
        previewCompartment.current.of(viewMode === 'live' ? createLivePreviewPlugin() : []),
        zenCompartment.current.of(zenMode ? createZenFocusPlugin() : []),
        EditorView.updateListener.of((update) => {
          if (update.focusChanged) {
            setEditorFocused(update.view.hasFocus);
          }
          if (update.selectionSet || update.docChanged || update.viewportChanged) {
            updateSelectionToolbar(update.view);
          }

          if (!update.docChanged || isInternalDocSyncRef.current) return;
          const path = activePathRef.current;
          if (!path) return;
          updateTabContentRef.current(path, update.state.doc.toString());

          if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = window.setTimeout(() => {
            saveTimerRef.current = null;
            void saveNoteRef.current(path);
          }, 400);
        }),
      ],
    });

    const view = new EditorView({ state, parent });
    viewRef.current = view;

    return () => {
      flushPendingSave();
      setSelectionBar(null);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(activeTab)]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.current.reconfigure(createEditorTheme(theme === 'dark')),
    });
  }, [theme]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: previewCompartment.current.reconfigure(
        viewMode === 'live' ? createLivePreviewPlugin() : []
      ),
    });
  }, [viewMode]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: zenCompartment.current.reconfigure(zenMode ? createZenFocusPlugin() : []),
    });
  }, [zenMode]);

  // Синхронизация документа при переключении вкладок и внешних правках
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeTab) return;

    const currentText = view.state.doc.toString();
    if (currentText !== activeTab.content) {
      isInternalDocSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: currentText.length, insert: activeTab.content },
      });
      isInternalDocSyncRef.current = false;
    }
  }, [activeTab?.rel_path, activeTab?.content]);

  // Micro-fade при переключении между заметками
  useEffect(() => {
    const el = fadeWrapRef.current;
    if (!el || !activeTab) return;
    const controls = animate(
      el,
      { opacity: [0, 1], transform: ['translateY(8px)', 'translateY(0px)'] },
      {
        duration: 0.28,
        ease: M3_EMPHASIZED_EASE,
        onComplete: () => {
          el.style.transform = '';
          el.style.opacity = '';
        },
      }
    );
    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.rel_path]);

  const applyFormat = useCallback((prefix: string, suffix: string) => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    if (sel.empty) return;

    const selectedText = view.state.doc.sliceString(sel.from, sel.to);
    const alreadyWrapped =
      selectedText.startsWith(prefix) &&
      selectedText.endsWith(suffix) &&
      selectedText.length > prefix.length + suffix.length;

    const replacement = alreadyWrapped
      ? selectedText.slice(prefix.length, selectedText.length - suffix.length)
      : `${prefix}${selectedText}${suffix}`;

    playTick();
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: replacement },
      selection: {
        anchor: sel.from,
        head: sel.from + replacement.length,
      },
    });
    view.focus();
    setSelectionBar(null);
  }, []);

  /** Мобильная панель быстрого форматирования (Accessory Bar): вставка или обёртка в редакторе. */
  const applyAccessoryAction = useCallback(
    (action: 'wiki' | 'tag' | 'task' | 'bold' | 'italic' | 'code' | 'heading') => {
      const view = viewRef.current;
      if (!view) return;
      const sel = view.state.selection.main;
      playTick();

      if (action === 'bold' || action === 'italic' || action === 'code' || action === 'wiki') {
        const [prefix, suffix] =
          action === 'bold'
            ? ['**', '**']
            : action === 'italic'
            ? ['*', '*']
            : action === 'code'
            ? ['`', '`']
            : ['[[', ']]'];

        if (!sel.empty) {
          const selectedText = view.state.doc.sliceString(sel.from, sel.to);
          const replacement = `${prefix}${selectedText}${suffix}`;
          view.dispatch({
            changes: { from: sel.from, to: sel.to, insert: replacement },
            selection: { anchor: sel.from + replacement.length },
          });
        } else {
          const insert = `${prefix}${suffix}`;
          view.dispatch({
            changes: { from: sel.from, to: sel.to, insert },
            selection: { anchor: sel.from + prefix.length },
          });
        }
        view.focus();
        return;
      }

      if (action === 'tag') {
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: '#' },
          selection: { anchor: sel.from + 1 },
        });
        view.focus();
        return;
      }

      const line = view.state.doc.lineAt(sel.from);
      if (action === 'task') {
        const insert = line.text.trim().length === 0 ? '- [ ] ' : '\n- [ ] ';
        const pos = line.text.trim().length === 0 ? line.from : sel.from;
        view.dispatch({
          changes: { from: pos, to: pos, insert },
          selection: { anchor: pos + insert.length },
        });
        view.focus();
        return;
      }

      if (action === 'heading') {
        const prefix = line.text.startsWith('## ') ? '' : '## ';
        if (prefix) {
          view.dispatch({
            changes: { from: line.from, to: line.from, insert: prefix },
            selection: { anchor: sel.from + prefix.length },
          });
        }
        view.focus();
      }
    },
    []
  );

  const dismissKeyboard = useCallback(() => {
    playTick();
    viewRef.current?.contentDOM.blur();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setEditorFocused(false);
  }, []);

  const searchTag = (tag: string) => {
    playPop();
    window.dispatchEvent(new CustomEvent<string>('localnotes:search', { detail: `#${tag}` }));
    setQuickSwitcherOpen(true);
  };

  if (!activeTab) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-6 bg-canvas px-6 text-center">
        <SparkleIcon size={44} className="animate-sparkle" />
        <div>
          <p className="text-[22px] font-semibold tracking-tight text-fg">Нет открытой заметки</p>
          <p className="mx-auto mt-2 max-w-sm text-[14px] leading-relaxed text-fg-3">
            Выберите файл слева, нажмите{' '}
            <span className="whitespace-nowrap">
              <kbd className="rounded-full bg-elevated px-2 py-0.5 font-mono text-[12px] text-fg-2">
                Ctrl+O
              </kbd>
            </span>{' '}
            для быстрого поиска или{' '}
            <span className="whitespace-nowrap">
              <kbd className="rounded-full bg-elevated px-2 py-0.5 font-mono text-[12px] text-fg-2">
                Ctrl+N
              </kbd>
            </span>{' '}
            для новой заметки.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            playPop();
            void createNewNote();
          }}
          className="inline-flex h-11 items-center gap-2 rounded-full bg-pill px-6 text-[14px] font-medium text-pill-fg outline-none transition-[transform,filter] duration-200 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95"
        >
          <FilePlus2 className="h-[18px] w-[18px]" />
          Создать заметку
        </button>
      </div>
    );
  }

  const breadcrumbs = activeTab.rel_path
    .replace(/\.md$/i, '')
    .split('/')
    .filter(Boolean);
  const words = activeTab.content.trim().split(/\s+/).filter(Boolean).length;
  const readingMin = Math.max(1, Math.ceil(words / 190));
  const updatedLabel = activeMeta?.modified_ms
    ? RU_DATE.format(new Date(activeMeta.modified_ms))
    : RU_DATE.format(new Date());
  const noteTags = activeMeta?.tags ?? [];

  return (
    <div className="relative h-full min-h-0 overflow-y-auto bg-canvas">
      <div ref={fadeWrapRef} className="min-h-full">
        {/* Журнальная шапка метаданных (Editorial Craft) */}
        <div
          className={`mx-auto max-w-[760px] px-4 pb-2 pt-5 transition-opacity duration-300 sm:px-6 sm:pt-7 ${
            zenMode ? 'opacity-40 hover:opacity-100' : 'opacity-100'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-fg-3">
            {/* Хлебные крошки пути */}
            <nav aria-label="Путь заметки" className="flex min-w-0 items-center gap-1">
              {breadcrumbs.map((segment, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <Fragment key={`${segment}-${idx}`}>
                    {idx > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" />}
                    <span
                      className={
                        isLast ? 'truncate font-medium text-fg-2' : 'truncate text-fg-3'
                      }
                    >
                      {segment}
                    </span>
                  </Fragment>
                );
              })}
            </nav>

            {/* Дата обновления и время чтения */}
            <div className="flex shrink-0 items-center gap-3 font-mono text-[11.5px] text-fg-3">
              <span className="inline-flex items-center gap-1">
                <Calendar className="h-3 w-3" />
                {updatedLabel}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" />
                ~{readingMin} мин чтения
              </span>
            </div>
          </div>

          {/* Кликабельные теги заметки */}
          {noteTags.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {noteTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => searchTag(tag)}
                  className="inline-flex items-center gap-1 rounded-full bg-elevated px-2.5 py-0.5 font-mono text-[11.5px] text-accent outline-none transition-[background-color,transform] duration-150 hover:bg-active focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95"
                >
                  <Hash className="h-3 w-3 opacity-75" />
                  {tag}
                </button>
              ))}
            </div>
          )}

          <div className="mt-4 h-px bg-line" />
        </div>

        {/* Редактор CodeMirror 6 */}
        <div ref={editorHostRef} />
      </div>

      {/* Плавающая капсула форматирования над выделенным текстом (Selection Toolbar на десктопе) */}
      <AnimatePresence>
        {selectionBar && !isMobile && (
          <motion.div
            key="selection-toolbar"
            initial={{ opacity: 0, x: '-50%', y: 8, scale: 0.92 }}
            animate={{ opacity: 1, x: '-50%', y: 0, scale: 1 }}
            exit={{ opacity: 0, x: '-50%', y: 6, scale: 0.94 }}
            transition={SPRING_SNAPPY}
            style={{
              position: 'fixed',
              top: selectionBar.top,
              left: selectionBar.left,
            }}
            role="toolbar"
            aria-label="Форматирование выделенного текста"
            className="z-50 flex items-center gap-1 rounded-full border border-line bg-elevated/95 p-1 shadow-modal backdrop-blur-md"
          >
            <button
              type="button"
              title="Жирный (**)"
              aria-label="Жирный"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('**', '**')}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-active hover:text-fg active:scale-90"
            >
              <Bold className="h-4 w-4" />
            </button>
            <button
              type="button"
              title="Курсив (*)"
              aria-label="Курсив"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('*', '*')}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-active hover:text-fg active:scale-90"
            >
              <Italic className="h-4 w-4" />
            </button>
            <button
              type="button"
              title="Код (`)"
              aria-label="Код"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('`', '`')}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-active hover:text-fg active:scale-90"
            >
              <Code className="h-4 w-4" />
            </button>
            <div className="mx-0.5 h-4 w-px bg-line" />
            <button
              type="button"
              title="Вики-ссылка ([[]])"
              aria-label="Вики-ссылка"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('[[', ']]')}
              className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium text-accent transition-colors hover:bg-active active:scale-95"
            >
              <Link2 className="h-3.5 w-3.5" />
              Ссылка
            </button>
          </motion.div>
        )}
      </AnimatePresence>
      {/* Мобильная панель быстрого форматирования в стиле Gemini (над клавиатурой) */}
      <AnimatePresence>
        {isMobile && (editorFocused || keyboardOpen) && (
          <motion.div
            key="mobile-accessory-bar"
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 14, scale: 0.96 }}
            transition={SPRING_SNAPPY}
            role="toolbar"
            aria-label="Панель быстрого форматирования"
            style={{
              bottom: keyboardOpen
                ? `${keyboardOffset + 8}px`
                : 'calc(env(safe-area-inset-bottom) + 50px)',
            }}
            className="fixed inset-x-2 z-40 flex items-center gap-1 rounded-full border border-line bg-elevated/95 p-1 shadow-float backdrop-blur-md"
          >
            <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pr-1">
              {[
                { id: 'wiki', label: '[[', title: 'Вики-ссылка' },
                { id: 'tag', label: '#', title: 'Тег' },
                { id: 'task', label: '- [ ]', title: 'Задача' },
                { id: 'bold', label: '**', title: 'Жирный' },
                { id: 'italic', label: '*', title: 'Курсив' },
                { id: 'code', label: '`', title: 'Код' },
                { id: 'heading', label: 'Заголовок', title: 'Заголовок ##' },
              ].map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  title={btn.title}
                  aria-label={btn.title}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    applyAccessoryAction(
                      btn.id as 'wiki' | 'tag' | 'task' | 'bold' | 'italic' | 'code' | 'heading'
                    )
                  }
                  className="inline-flex h-9 shrink-0 items-center justify-center rounded-full bg-surface px-2.5 font-mono text-[12px] font-medium text-fg transition-[background-color,transform] duration-150 active:scale-90 active:bg-pill active:text-pill-fg"
                >
                  {btn.label}
                </button>
              ))}
            </div>
            <div className="mx-0.5 h-5 w-px shrink-0 bg-line" />
            <button
              type="button"
              title="Скрыть клавиатуру"
              aria-label="Скрыть клавиатуру"
              onMouseDown={(e) => e.preventDefault()}
              onClick={dismissKeyboard}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface text-fg-2 transition-colors active:scale-90 active:bg-active"
            >
              <KeyboardOff className="h-4 w-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
