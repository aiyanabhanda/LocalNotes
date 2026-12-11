import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, animate, motion } from 'framer-motion';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import {
  ArrowDownToLine,
  Bold,
  Calendar,
  Camera,
  CheckSquare,
  Clock,
  Code,
  Code2,
  FileDown,
  Folder,
  Highlighter,
  Italic,
  KeyboardOff,
  Link2,
  List,
  Loader2,
  Mic,
  Plus,
  Share2,
  Sigma,
  Sparkles,
  Tag,
} from 'lucide-react';
import { toast } from 'sonner';
import { useIsMobile, useVisualViewport } from '../../hooks/useIsMobile';
import { exportNoteToPdf } from '../../lib/exportPdf';
import { invalidateAttachmentCache, pickDirectory, saveAttachmentBytes } from '../../lib/ipc';
import { useAiStore } from '../../store/useAiStore';
import { useAppStore } from '../../store/useAppStore';
import { useUiPolishStore } from '../../store/useUiPolishStore';
import { M3_EMPHASIZED_EASE, SPRING_SNAPPY } from '../../styles/motion';
import { playPop, playSuccess, playTick } from '../../utils/sound';
import { ImageCropModal, type CropRequest } from '../modals/ImageCropModal';
import { ImageLightbox, type LightboxImage } from '../modals/ImageLightbox';
import {
  createEditorTheme,
  createLivePreviewPlugin,
  createWikiLinkClickHandler,
  createWikiLinkCompletion,
  createZenFocusPlugin,
} from './extensions';
import { VoiceRecorderPill } from './VoiceRecorderPill';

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

function formatTimestampTag(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}`;
}

/** Объёмная полупрозрачная стеклянная иконка документа с загнутым уголком. */
function FrostedDocumentIcon() {
  return (
    <svg
      width="56"
      height="56"
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="drop-shadow-[0_10px_22px_rgba(0,0,0,0.35)]"
    >
      <defs>
        <linearGradient id="docBackGrad" x1="16" y1="8" x2="52" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#8E97AB" stopOpacity="0.06" />
        </linearGradient>
        <linearGradient id="docFrontGrad" x1="10" y1="10" x2="48" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F2F5FC" stopOpacity="0.46" />
          <stop offset="55%" stopColor="#B8C0D0" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#7C8598" stopOpacity="0.14" />
        </linearGradient>
        <linearGradient id="docFoldGrad" x1="34" y1="12" x2="46" y2="24" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.58" />
          <stop offset="100%" stopColor="#9FA8BC" stopOpacity="0.24" />
        </linearGradient>
      </defs>

      {/* Задний мягкий стеклянный лист */}
      <rect
        x="21"
        y="12"
        width="30"
        height="39"
        rx="6"
        transform="rotate(6 21 12)"
        fill="url(#docBackGrad)"
        stroke="rgba(255,255,255,0.16)"
        strokeWidth="1"
      />

      {/* Основной матовый стеклянный документ с загнутым уголком */}
      <path
        d="M15 15C15 11.6863 17.6863 9 21 9H34.5L47 21.5V47C47 50.3137 44.3137 53 41 53H21C17.6863 53 15 50.3137 15 47V15Z"
        fill="url(#docFrontGrad)"
        stroke="rgba(255,255,255,0.34)"
        strokeWidth="1.2"
      />

      {/* Загнутый уголок */}
      <path
        d="M34.5 9V17.5C34.5 19.7091 36.2909 21.5 38.5 21.5H47L34.5 9Z"
        fill="url(#docFoldGrad)"
        stroke="rgba(255,255,255,0.38)"
        strokeWidth="1"
        strokeLinejoin="round"
      />

      {/* Тонкие полупрозрачные строки текста */}
      <rect x="22" y="29" width="18" height="2.4" rx="1.2" fill="rgba(255,255,255,0.34)" />
      <rect x="22" y="36" width="14" height="2.4" rx="1.2" fill="rgba(255,255,255,0.22)" />
      <rect x="22" y="43" width="10" height="2.4" rx="1.2" fill="rgba(255,255,255,0.16)" />
    </svg>
  );
}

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
  const createItem = useAppStore((s) => s.createItem);
  const selectVault = useAppStore((s) => s.selectVault);
  const setErrorMessage = useAppStore((s) => s.setErrorMessage);
  const setQuickSwitcherOpen = useAppStore((s) => s.setQuickSwitcherOpen);

  const zenMode = useUiPolishStore((s) => s.zenMode);
  const setAiChatOpen = useAiStore((s) => s.setChatOpen);
  const openChatWithActiveNote = useAiStore((s) => s.openChatWithActiveNote);

  const activeTab = openTabs.find((t) => t.rel_path === activeTabPath) ?? null;
  const activeMeta = useMemo(
    () => notes.find((n) => n.rel_path === activeTabPath) ?? null,
    [notes, activeTabPath]
  );

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const fadeWrapRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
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
  const pendingLaunchRef = useRef<'voice' | 'photo' | null>(null);

  const [selectionBar, setSelectionBar] = useState<FloatingToolbarPos | null>(null);
  const [cropRequest, setCropRequest] = useState<CropRequest | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LightboxImage | null>(null);
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [dragOverMedia, setDragOverMedia] = useState(false);
  const isMobile = useIsMobile();
  const { keyboardOpen } = useVisualViewport();

  activePathRef.current = activeTabPath;
  notesRef.current = notes;
  viewModeRef.current = viewMode;
  onOpenWikiLinkRef.current = openNoteByWikiLink;
  updateTabContentRef.current = updateTabContent;
  saveNoteRef.current = saveNote;

  const cropRequestRef = useRef<CropRequest | null>(null);
  const lightboxImageRef = useRef<LightboxImage | null>(null);
  const recordingVoiceRef = useRef(false);
  cropRequestRef.current = cropRequest;
  lightboxImageRef.current = lightboxImage;
  recordingVoiceRef.current = recordingVoice;

  // Подписки на события виджетов изображений (Обрезать / Увеличить) и Android Back
  useEffect(() => {
    const onCrop = (e: Event) => {
      const detail = (e as CustomEvent<CropRequest>).detail;
      if (detail) setCropRequest(detail);
    };
    const onLightbox = (e: Event) => {
      const detail = (e as CustomEvent<LightboxImage>).detail;
      if (detail) setLightboxImage(detail);
    };
    const onBackClose = (e: Event) => {
      const ce = e as CustomEvent<{ handled: boolean }>;
      if (lightboxImageRef.current) {
        setLightboxImage(null);
        ce.detail.handled = true;
      } else if (cropRequestRef.current) {
        setCropRequest(null);
        ce.detail.handled = true;
      } else if (recordingVoiceRef.current) {
        setRecordingVoice(false);
        ce.detail.handled = true;
      }
    };
    window.addEventListener('localnotes:crop-image', onCrop);
    window.addEventListener('localnotes:lightbox-image', onLightbox);
    window.addEventListener('localnotes:close-editor-overlay', onBackClose);
    return () => {
      window.removeEventListener('localnotes:crop-image', onCrop);
      window.removeEventListener('localnotes:lightbox-image', onLightbox);
      window.removeEventListener('localnotes:close-editor-overlay', onBackClose);
    };
  }, []);

  const insertBlockAtCursor = useCallback((snippet: string) => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    const doc = view.state.doc;
    const line = doc.lineAt(sel.to);
    const prefix = line.text.trim().length > 0 ? '\n\n' : '';
    const insert = `${prefix}${snippet}\n`;
    const pos = line.to;
    view.dispatch({
      changes: { from: pos, to: pos, insert },
      selection: { anchor: pos + insert.length },
    });
    view.focus();
  }, []);

  const attachMediaFile = useCallback(
    async (file: File) => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const isAudio =
          file.type.startsWith('audio/') || /\.(webm|ogg|mp3|m4a|wav)$/i.test(file.name);
        const extMatch = /\.([a-zA-Z0-9]+)$/.exec(file.name);
        const ext =
          extMatch?.[1]?.toLowerCase() ??
          (isAudio ? 'webm' : file.type === 'image/jpeg' ? 'jpg' : 'png');
        const prefix = isAudio ? 'voice' : 'img';
        const fileName = `${prefix}_${formatTimestampTag()}.${ext}`;
        const savedRel = await saveAttachmentBytes(fileName, bytes);
        invalidateAttachmentCache(savedRel);
        if (isAudio) {
          insertBlockAtCursor(`![[${savedRel}]]`);
          toast.success('Аудио добавлено в заметку');
        } else {
          insertBlockAtCursor(`![[${savedRel}|480]]`);
          toast.success('Изображение добавлено в заметку');
        }
        playSuccess();
      } catch (err) {
        toast.error(`Не удалось сохранить вложение: ${String(err)}`);
      }
    },
    [insertBlockAtCursor]
  );

  const handleApplyCrop = useCallback(async (req: CropRequest, pngBytes: Uint8Array) => {
    const fileName = `img_crop_${formatTimestampTag()}.png`;
    const savedRel = await saveAttachmentBytes(fileName, pngBytes);
    invalidateAttachmentCache(savedRel);
    const view = viewRef.current;
    if (view) {
      const docText = view.state.doc.toString();
      const docLen = docText.length;
      let safeFrom = Math.max(0, Math.min(docLen, req.from));
      let safeTo = Math.max(safeFrom, Math.min(docLen, req.to));
      const slice = docText.slice(safeFrom, safeTo);
      if (!slice.includes(req.relPath)) {
        const idx = docText.indexOf(req.relPath);
        if (idx >= 0) {
          const line = view.state.doc.lineAt(idx);
          const bang = line.text.indexOf('!');
          if (bang >= 0) {
            safeFrom = line.from + bang;
            safeTo = line.to;
          }
        }
      }
      const widthSuffix = req.width ? `|${req.width}` : '|480';
      const replacement = `![[${savedRel}${widthSuffix}]]`;
      view.dispatch({
        changes: { from: safeFrom, to: safeTo, insert: replacement },
      });
    }
    playSuccess();
    toast.success('Изображение обрезано и обновлено');
  }, []);

  const handleSaveVoice = useCallback(
    async (bytes: Uint8Array, ext: string) => {
      try {
        const fileName = `voice_${formatTimestampTag()}.${ext}`;
        const savedRel = await saveAttachmentBytes(fileName, bytes);
        invalidateAttachmentCache(savedRel);
        insertBlockAtCursor(`![[${savedRel}]]`);
        setRecordingVoice(false);
        toast.success('Голосовое сообщение сохранено');
      } catch (err) {
        toast.error(`Ошибка сохранения голосового: ${String(err)}`);
      }
    },
    [insertBlockAtCursor]
  );

  const handleExportPdf = useCallback(async () => {
    if (!activeTab || exportingPdf) return;
    setExportingPdf(true);
    playPop();
    try {
      const savedPath = await exportNoteToPdf(activeTab.title, activeTab.content);
      if (!savedPath) {
        return;
      }
      playSuccess();
      toast.success('Заметка экспортирована в PDF', {
        description: savedPath,
      });
    } catch (err) {
      toast.error(`Ошибка экспорта PDF: ${String(err)}`);
    } finally {
      setExportingPdf(false);
    }
  }, [activeTab, exportingPdf]);

  const handleShareNote = useCallback(async () => {
    if (!activeTab) return;
    playTick();
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: activeTab.title || 'LocalNotes',
          text: activeTab.content,
        });
        return;
      }
      await navigator.clipboard.writeText(activeTab.content);
      toast.success('Текст заметки скопирован в буфер обмена');
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      try {
        await navigator.clipboard.writeText(activeTab.content);
        toast.success('Текст заметки скопирован в буфер обмена');
      } catch {
        toast.error('Не удалось поделиться заметкой');
      }
    }
  }, [activeTab]);

  const handleImportMarkdown = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const baseName = file.name.replace(/\.(md|markdown|txt)$/i, '').trim() || `Импорт_${formatTimestampTag()}`;
        const safeRel = `${baseName.replace(/[\\/:*?"<>|]+/g, '_')}.md`;
        await createItem(safeRel, false, text);
        playSuccess();
        toast.success(`Импортировано: ${baseName}`);
      } catch (err) {
        toast.error(`Не удалось импортировать файл: ${String(err)}`);
      }
    },
    [createItem]
  );

  const handleSwitchVaultFromHome = useCallback(async () => {
    playPop();
    try {
      setErrorMessage(null);
      const selected = await pickDirectory({ title: 'Выбрать локальное хранилище' });
      if (selected) {
        await selectVault(selected, false);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      toast.error(msg);
    }
  }, [selectVault, setErrorMessage]);

  const handleQuickVoiceNote = useCallback(async () => {
    playPop();
    pendingLaunchRef.current = 'voice';
    await createNewNote();
  }, [createNewNote]);

  const handleQuickPhotoNote = useCallback(async () => {
    playPop();
    pendingLaunchRef.current = 'photo';
    await createNewNote();
  }, [createNewNote]);

  // Автозапуск записи голоса или выбора фото после создания заметки с Bento-сетки
  useEffect(() => {
    if (!activeTab || !pendingLaunchRef.current) return;
    const action = pendingLaunchRef.current;
    pendingLaunchRef.current = null;
    const timer = window.setTimeout(() => {
      if (action === 'voice') {
        setRecordingVoice(true);
      } else if (action === 'photo') {
        imageInputRef.current?.click();
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [activeTab]);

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
    const clampedLeft = Math.max(164, Math.min(window.innerWidth - 164, midX));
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
        const latestText = viewRef.current?.state.doc.toString();
        void saveNoteRef.current(activePathRef.current, latestText);
      }
    }
  };

  useEffect(() => {
    const onFlush = () => flushPendingSave();
    window.addEventListener('localnotes:flush-active-save', onFlush);
    return () => window.removeEventListener('localnotes:flush-active-save', onFlush);
  }, []);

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

  // Создаём CodeMirror один раз, пока есть активная markdown-заметка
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
        EditorView.domEventHandlers({
          paste(event) {
            const items = event.clipboardData?.items;
            if (!items) return false;
            for (const item of Array.from(items)) {
              if (item.type.startsWith('image/')) {
                const file = item.getAsFile();
                if (file) {
                  event.preventDefault();
                  void attachMediaFile(file);
                  return true;
                }
              }
            }
            return false;
          },
        }),
        EditorView.updateListener.of((update) => {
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

  useEffect(() => {
    const el = fadeWrapRef.current;
    if (!el || !activeTab) return;
    const controls = animate(
      el,
      { opacity: [0, 1], transform: ['translateY(6px)', 'translateY(0px)'] },
      {
        duration: 0.24,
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

  const applyAccessoryAction = useCallback(
    (action: 'wiki' | 'tag' | 'task' | 'list' | 'bold' | 'italic' | 'code' | 'highlight' | 'math' | 'heading') => {
      const view = viewRef.current;
      if (!view) return;
      const sel = view.state.selection.main;
      playTick();

      if (
        action === 'bold' ||
        action === 'italic' ||
        action === 'code' ||
        action === 'wiki' ||
        action === 'highlight' ||
        action === 'math'
      ) {
        const [prefix, suffix] =
          action === 'bold'
            ? ['**', '**']
            : action === 'italic'
            ? ['*', '*']
            : action === 'code'
            ? ['`', '`']
            : action === 'highlight'
            ? ['==', '==']
            : action === 'math'
            ? ['$', '$']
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
      if (action === 'list') {
        const insert = line.text.trim().length === 0 ? '- ' : '\n- ';
        const pos = line.text.trim().length === 0 ? line.from : sel.from;
        view.dispatch({
          changes: { from: pos, to: pos, insert },
          selection: { anchor: pos + insert.length },
        });
        view.focus();
        return;
      }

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
  }, []);

  const searchTag = (tag: string) => {
    playPop();
    window.dispatchEvent(new CustomEvent<string>('localnotes:search', { detail: `#${tag}` }));
    setQuickSwitcherOpen(true);
  };

  /* ------------------------------------------------------------------------
     ЭКРАН 01 — Главный экран (Empty State Hero + Симметричная Bento-сетка 2×2)
     ------------------------------------------------------------------------ */
  if (!activeTab) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col items-center justify-center overflow-y-auto bg-transparent px-4 py-4">
        <input
          ref={importInputRef}
          type="file"
          accept=".md,.markdown,.txt,text/markdown,text/plain"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleImportMarkdown(f);
            e.target.value = '';
          }}
        />

        <div className="flex w-full max-w-[420px] flex-col">
          {/* Верхняя часть (Hero Glass Card) */}
          <div className="glass-card flex flex-col items-center rounded-[24px] px-6 py-8 text-center sm:px-8 sm:py-10">
            <FrostedDocumentIcon />

            <h1 className="mt-5 text-[23px] font-bold leading-[1.2] tracking-[-0.02em] text-fg sm:text-[25px]">
              Нет открытой
              <br />
              заметки
            </h1>

            <p className="mt-3 max-w-[270px] text-[12.5px] leading-[1.6] text-fg-2 sm:text-[13px]">
              Выберите файл в боковом меню,
              <br />
              нажмите <span className="font-medium text-fg">Ctrl+O</span> для быстрого поиска
              <br />
              или <span className="font-medium text-fg">Ctrl+N</span> для новой заметки.
            </p>

            <button
              type="button"
              onClick={() => {
                playPop();
                void createNewNote();
              }}
              className="glass-cta mt-6 inline-flex h-11 items-center gap-2 rounded-full px-6 text-[13.5px] font-medium outline-none transition-[filter,transform] duration-150 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97]"
            >
              <Plus className="h-4 w-4" strokeWidth={1.8} />
              <span>Создать заметку</span>
            </button>
          </div>

          {/* Нижняя часть (Симметричная Bento-сетка 2×2, gap 10px) */}
          <div className="mt-3 grid grid-cols-2 gap-[10px]">
            <button
              type="button"
              onClick={() => void handleQuickVoiceNote()}
              className="glass-card-interactive flex h-[62px] items-center gap-3 rounded-[18px] px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97]"
            >
              <Mic className="h-[18px] w-[18px] shrink-0 text-fg-2" strokeWidth={1.6} />
              <span className="truncate text-[13.5px] font-medium text-fg">Голос</span>
            </button>

            <button
              type="button"
              onClick={() => void handleQuickPhotoNote()}
              className="glass-card-interactive flex h-[62px] items-center gap-3 rounded-[18px] px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97]"
            >
              <Camera className="h-[18px] w-[18px] shrink-0 text-fg-2" strokeWidth={1.6} />
              <span className="truncate text-[13.5px] font-medium text-fg">Фото</span>
            </button>

            <button
              type="button"
              onClick={() => {
                playTick();
                importInputRef.current?.click();
              }}
              className="glass-card-interactive flex h-[62px] items-center gap-3 rounded-[18px] px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97]"
            >
              <ArrowDownToLine className="h-[18px] w-[18px] shrink-0 text-fg-2" strokeWidth={1.6} />
              <span className="truncate text-[13.5px] font-medium text-fg">Импорт</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSwitchVaultFromHome()}
              className="glass-card-interactive flex h-[62px] items-center gap-3 rounded-[18px] px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97]"
            >
              <Folder className="h-[18px] w-[18px] shrink-0 text-fg-2" strokeWidth={1.6} />
              <span className="line-clamp-2 text-[12.5px] font-medium leading-[1.25] text-fg">
                Локальное хранилище
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                playPop();
                setAiChatOpen(true);
              }}
              className="glass-card-interactive col-span-2 flex h-[56px] items-center justify-center gap-2.5 rounded-[18px] px-4 text-center outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97]"
              style={{ borderColor: 'var(--glass-cta-border)' }}
            >
              <Sparkles className="h-[18px] w-[18px] shrink-0 text-accent" strokeWidth={1.6} />
              <span className="text-[13.5px] font-medium text-fg">Спросить ИИ</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  /* ------------------------------------------------------------------------
     ЭКРАН 02 — Редактор заметки (Метаданные + Glass Canvas + Нижняя панель)
     ------------------------------------------------------------------------ */
  const words = activeTab.content.trim().split(/\s+/).filter(Boolean).length;
  const readingMin = Math.max(1, Math.ceil(words / 190));
  const updatedLabel = activeMeta?.modified_ms
    ? RU_DATE.format(new Date(activeMeta.modified_ms))
    : RU_DATE.format(new Date());
  const noteTags = activeMeta?.tags ?? [];
  const folderLabel = activeTab.rel_path.includes('/')
    ? activeTab.rel_path.split('/')[0]
    : 'Личное';
  const isEmptyDoc = activeTab.content.length === 0;

  return (
    <div
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault();
          setDragOverMedia(true);
        }
      }}
      onDragLeave={() => setDragOverMedia(false)}
      onDrop={(e) => {
        setDragOverMedia(false);
        const files = Array.from(e.dataTransfer.files);
        const mediaFiles = files.filter(
          (f) => f.type.startsWith('image/') || f.type.startsWith('audio/')
        );
        if (mediaFiles.length > 0) {
          e.preventDefault();
          for (const f of mediaFiles) void attachMediaFile(f);
        }
      }}
      className={`relative flex h-full min-h-0 flex-col bg-transparent transition-shadow ${
        dragOverMedia ? 'ring-2 ring-inset ring-accent' : ''
      }`}
    >
      {/* Скрытый инпут для добавления фото */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void attachMediaFile(f);
          e.target.value = '';
        }}
      />

      {/* Шапка метаданных (над холстом редактора) */}
      <div
        className={`mx-auto w-full max-w-[760px] shrink-0 px-3.5 pb-2.5 pt-1 transition-opacity duration-300 sm:px-6 sm:pt-2 ${
          zenMode ? 'opacity-40 hover:opacity-100' : 'opacity-100'
        }`}
      >
        <h2 className="truncate text-[17px] font-semibold tracking-tight text-fg sm:text-[18px]">
          {activeTab.title || 'Новая заметка'}
        </h2>

        {/* Ряд компактных мета-пиллов (11px, матовое стекло) */}
        <div className="no-scrollbar mt-2 flex items-center gap-1.5 overflow-x-auto">
          <span className="glass-pill inline-flex h-[24px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] text-fg-2">
            <Calendar className="h-3 w-3 text-fg-3" strokeWidth={1.6} />
            <span>{updatedLabel}</span>
          </span>

          <span className="glass-pill inline-flex h-[24px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] text-fg-2">
            <Clock className="h-3 w-3 text-fg-3" strokeWidth={1.6} />
            <span>~{readingMin} мин чтения</span>
          </span>

          {noteTags.length > 0 ? (
            noteTags.slice(0, 4).map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => searchTag(tag)}
                className="glass-pill inline-flex h-[24px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] text-fg-2 outline-none transition-colors hover:bg-white/[0.11] hover:text-fg active:scale-95"
              >
                <Tag className="h-3 w-3 text-fg-3" strokeWidth={1.6} />
                <span>{tag}</span>
              </button>
            ))
          ) : (
            <button
              type="button"
              onClick={() => applyAccessoryAction('tag')}
              title="Добавить тег в заметку"
              className="glass-pill inline-flex h-[24px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] text-fg-2 outline-none transition-colors hover:bg-white/[0.11] hover:text-fg active:scale-95"
            >
              <Tag className="h-3 w-3 text-fg-3" strokeWidth={1.6} />
              <span>{folderLabel}</span>
            </button>
          )}
        </div>

        {/* Горизонтально прокручиваемый ряд пилл-кнопок действий */}
        <div className="no-scrollbar mt-2 flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            aria-label="Добавить фото"
            title="Вставить изображение (или Ctrl+V / Drag & Drop)"
            onClick={() => {
              playTick();
              imageInputRef.current?.click();
            }}
            className="glass-pill inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium text-fg-2 outline-none transition-[background-color,color,transform] duration-150 hover:bg-white/[0.11] hover:text-fg active:scale-[0.97]"
          >
            <Plus className="h-3.5 w-3.5 text-fg-3" strokeWidth={1.6} />
            <span>Фото</span>
          </button>

          <button
            type="button"
            aria-label="Записать аудио"
            title="Записать голосовое сообщение"
            onClick={() => {
              playPop();
              setRecordingVoice(true);
            }}
            className={`glass-pill inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium outline-none transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
              recordingVoice
                ? 'border-rose-400/35 bg-rose-500/20 text-rose-300'
                : 'text-fg-2 hover:bg-white/[0.11] hover:text-fg'
            }`}
          >
            <Mic className="h-3.5 w-3.5 text-fg-3" strokeWidth={1.6} />
            <span>Аудио</span>
          </button>

          <button
            type="button"
            aria-label="Спросить ИИ о текущей заметке"
            title="Открыть ИИ-чат с текущей заметкой в контексте"
            onClick={() => {
              playPop();
              openChatWithActiveNote();
            }}
            className="glass-cta inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium outline-none transition-[filter,transform] duration-150 active:scale-[0.97]"
          >
            <Sparkles className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>ИИ</span>
          </button>

          <button
            type="button"
            disabled={exportingPdf}
            aria-label="Экспорт в PDF"
            title="Экспортировать заметку в PDF"
            onClick={() => void handleExportPdf()}
            className="glass-pill inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium text-fg-2 outline-none transition-[background-color,color,transform] duration-150 hover:bg-white/[0.11] hover:text-fg active:scale-[0.97] disabled:opacity-50"
          >
            {exportingPdf ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-fg-2" strokeWidth={1.6} />
            ) : (
              <FileDown className="h-3.5 w-3.5 text-fg-3" strokeWidth={1.6} />
            )}
            <span>Экспорт в PDF</span>
          </button>

          <button
            type="button"
            aria-label="Поделиться заметкой"
            title="Поделиться или скопировать текст заметки"
            onClick={() => void handleShareNote()}
            className="glass-pill inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium text-fg-2 outline-none transition-[background-color,color,transform] duration-150 hover:bg-white/[0.11] hover:text-fg active:scale-[0.97]"
          >
            <Share2 className="h-3.5 w-3.5 text-fg-3" strokeWidth={1.6} />
            <span>Поделиться</span>
          </button>
        </div>
      </div>

      {/* Холст редактора (единая чистая стеклянная карточка rounded-[24px]) */}
      <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 px-3 pb-2 sm:px-6">
        <div
          ref={fadeWrapRef}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              viewRef.current?.focus();
            }
          }}
          className="glass-editor-canvas relative flex min-h-0 flex-1 flex-col overflow-y-auto rounded-[24px]"
        >
          {isEmptyDoc && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 select-none px-5 pt-5"
            >
              <div className="text-[22px] font-semibold tracking-tight text-fg-3/85">
                Без названия
              </div>
              <p className="mt-2 max-w-[360px] text-[13.5px] leading-relaxed text-fg-3/70">
                Начните писать здесь или нажмите Ctrl+N... Возможность форматирования Markdown.
              </p>
            </div>
          )}

          <div ref={editorHostRef} className="min-h-full flex-1" />
        </div>
      </div>

      {/* Нижняя панель форматирования (прямо над статус-баром / клавиатурой) */}
      <div
        role="toolbar"
        aria-label="Панель форматирования"
        className="mx-auto flex h-[42px] w-full max-w-[760px] shrink-0 items-center justify-between px-4 sm:px-6"
      >
        <div className="flex items-center gap-1 sm:gap-2">
          <button
            type="button"
            title="Жирный (**)"
            aria-label="Жирный"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => applyAccessoryAction('bold')}
            className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
          >
            <Bold className="h-[16px] w-[16px]" strokeWidth={1.8} />
          </button>

          <button
            type="button"
            title="Курсив (*)"
            aria-label="Курсив"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => applyAccessoryAction('italic')}
            className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
          >
            <Italic className="h-[16px] w-[16px]" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            title="Маркированный список (- )"
            aria-label="Маркированный список"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => applyAccessoryAction('list')}
            className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
          >
            <List className="h-[16px] w-[16px]" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            title="Вики-ссылка ([[]])"
            aria-label="Ссылка"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => applyAccessoryAction('wiki')}
            className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
          >
            <Link2 className="h-[16px] w-[16px]" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            title="Чекбокс (- [ ])"
            aria-label="Чекбокс"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => applyAccessoryAction('task')}
            className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
          >
            <CheckSquare className="h-[16px] w-[16px]" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            title="Код (`)"
            aria-label="Код"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => applyAccessoryAction('code')}
            className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
          >
            <Code2 className="h-[16px] w-[16px]" strokeWidth={1.6} />
          </button>
        </div>

        {isMobile && keyboardOpen && (
          <button
            type="button"
            title="Скрыть клавиатуру"
            aria-label="Скрыть клавиатуру"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={dismissKeyboard}
            className="glass-pill flex h-8 w-8 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:text-fg active:scale-90"
          >
            <KeyboardOff className="h-4 w-4" strokeWidth={1.6} />
          </button>
        )}
      </div>

      {/* Плавающая капсула форматирования над выделенным текстом (на десктопе) */}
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
            className="glass-popover z-50 flex items-center gap-0.5 rounded-full p-1"
          >
            <button
              type="button"
              title="Жирный (**)"
              aria-label="Жирный"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('**', '**')}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.1] hover:text-fg active:scale-90"
            >
              <Bold className="h-4 w-4" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              title="Курсив (*)"
              aria-label="Курсив"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('*', '*')}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.1] hover:text-fg active:scale-90"
            >
              <Italic className="h-4 w-4" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              title="Маркер (==)"
              aria-label="Маркер"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('==', '==')}
              className="flex h-8 w-8 items-center justify-center rounded-full text-amber-300/90 transition-colors hover:bg-white/[0.1] active:scale-90"
            >
              <Highlighter className="h-4 w-4" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              title="Формула ($...$)"
              aria-label="Формула"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('$', '$')}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.1] hover:text-fg active:scale-90"
            >
              <Sigma className="h-4 w-4" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              title="Код (`)"
              aria-label="Код"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('`', '`')}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.1] hover:text-fg active:scale-90"
            >
              <Code className="h-4 w-4" strokeWidth={1.6} />
            </button>
            <div className="mx-0.5 h-4 w-px bg-line" />
            <button
              type="button"
              title="Вики-ссылка ([[]])"
              aria-label="Вики-ссылка"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat('[[', ']]')}
              className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1] active:scale-95"
            >
              <Link2 className="h-3.5 w-3.5" strokeWidth={1.6} />
              Ссылка
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Парящая капсула записи голосового */}
      <VoiceRecorderPill
        open={recordingVoice}
        onCancel={() => setRecordingVoice(false)}
        onSave={handleSaveVoice}
      />

      {/* Модальное окно обрезки изображения */}
      <ImageCropModal
        request={cropRequest}
        onClose={() => setCropRequest(null)}
        onApply={handleApplyCrop}
      />

      {/* Полноэкранный Lightbox просмотрщик */}
      <ImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  );
}
