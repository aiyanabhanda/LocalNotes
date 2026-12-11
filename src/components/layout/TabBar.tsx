import { AnimatePresence, motion } from 'framer-motion';
import {
  Code2,
  Eye,
  Focus,
  Menu,
  Moon,
  Network,
  PanelRight,
  PanelRightClose,
  Search,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useAiStore } from '../../store/useAiStore';
import { useAppStore } from '../../store/useAppStore';
import { useUiPolishStore } from '../../store/useUiPolishStore';
import type { EditorViewMode } from '../../types';
import { toggleThemeSmooth } from '../../lib/theme';
import { playPop, playTick } from '../../utils/sound';
import { M3_EMPHASIZED_EASE, SPRING_SNAPPY } from '../../styles/motion';
import { IconButton } from '../ui/Controls';

const MODES: Array<{ id: EditorViewMode; label: string; icon: ReactNode }> = [
  { id: 'live', label: 'Просмотр', icon: <Eye className="h-4 w-4" strokeWidth={1.6} /> },
  { id: 'source', label: 'Исходник', icon: <Code2 className="h-4 w-4" strokeWidth={1.6} /> },
  { id: 'graph', label: 'Граф', icon: <Network className="h-4 w-4" strokeWidth={1.6} /> },
];

export function TabBar() {
  const openTabs = useAppStore((s) => s.openTabs);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
  const viewMode = useAppStore((s) => s.viewMode);
  const theme = useAppStore((s) => s.theme);
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);

  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const closeTab = useAppStore((s) => s.closeTab);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  const setQuickSwitcherOpen = useAppStore((s) => s.setQuickSwitcherOpen);

  const zenMode = useUiPolishStore((s) => s.zenMode);
  const toggleZenMode = useUiPolishStore((s) => s.toggleZenMode);
  const aiChatOpen = useAiStore((s) => s.chatOpen);
  const toggleAiChat = useAiStore((s) => s.toggleChat);
  const isMobile = useIsMobile();

  const activeTab = openTabs.find((t) => t.rel_path === activeTabPath) ?? null;
  const isReaderTab = activeTab?.kind === 'pdf' || activeTab?.kind === 'book';

  if (isMobile) {
    const centerLabel =
      viewMode === 'graph'
        ? 'Граф связей'
        : activeTab
        ? 'Поиск заметок...'
        : 'LocalNotes';

    return (
      <header
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
        className="relative z-20 flex shrink-0 items-center bg-transparent px-3"
      >
        <div className="flex h-[54px] w-full min-w-0 items-center justify-between gap-2">
          {/* Слева: минималистичный гамбургер */}
          <button
            type="button"
            aria-label="Открыть дерево файлов"
            onClick={() => {
              playTick();
              toggleSidebar();
            }}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
          >
            <Menu className="h-[20px] w-[20px]" strokeWidth={1.5} />
          </button>

          {/* По центру: вытянутая полупрозрачная капсула поиска */}
          <button
            type="button"
            aria-label="Открыть быстрый поиск заметок"
            onClick={() => {
              playPop();
              setQuickSwitcherOpen(true);
            }}
            className="glass-pill flex h-9 min-w-0 flex-1 items-center justify-center gap-2 rounded-full px-3.5 text-[13px] font-medium text-fg-2 outline-none transition-[background-color,color,transform] duration-150 hover:text-fg active:scale-[0.98]"
          >
            <Search className="h-3.5 w-3.5 shrink-0 text-fg-3" strokeWidth={1.6} />
            <span className={viewMode === 'graph' || !activeTab ? 'truncate text-fg' : 'truncate text-fg-2'}>
              {centerLabel}
            </span>
            {activeTab?.dirty && viewMode !== 'graph' && (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300/90"
                title="Есть несохранённые правки"
              />
            )}
          </button>

          {/* Справа: ✦ ИИ + Граф + Панель + Тема */}
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              aria-label="Открыть ИИ-ассистента"
              onClick={() => {
                playPop();
                toggleAiChat();
              }}
              className={`inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium outline-none transition-[background-color,color,transform] duration-150 active:scale-95 ${
                aiChatOpen
                  ? 'glass-cta text-fg'
                  : 'glass-pill text-fg-2 hover:bg-white/[0.11] hover:text-fg'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
              <span>ИИ</span>
            </button>

            <button
              type="button"
              aria-label={viewMode === 'graph' ? 'Вернуться к редактору' : 'Граф связей'}
              onClick={() => {
                playTick();
                setViewMode(viewMode === 'graph' ? 'live' : 'graph');
              }}
              className={`flex h-9 w-9 items-center justify-center rounded-full outline-none transition-[background-color,color,transform] duration-150 active:scale-90 ${
                viewMode === 'graph'
                  ? 'border border-[var(--glass-border-strong)] bg-white/[0.12] text-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-fg-2 hover:bg-white/[0.08] hover:text-fg'
              }`}
            >
              <Network className="h-[18px] w-[18px]" strokeWidth={1.6} />
            </button>

            {!isReaderTab && (
              <button
                type="button"
                aria-label={rightPanelOpen ? 'Скрыть связи и теги' : 'Связи и теги'}
                onClick={() => {
                  playTick();
                  toggleRightPanel();
                }}
                className={`flex h-9 w-9 items-center justify-center rounded-full outline-none transition-[background-color,color,transform] duration-150 active:scale-90 ${
                  rightPanelOpen
                    ? 'border border-[var(--glass-border-strong)] bg-white/[0.12] text-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                    : 'text-fg-2 hover:bg-white/[0.08] hover:text-fg'
                }`}
              >
                {rightPanelOpen ? (
                  <PanelRightClose className="h-[18px] w-[18px]" strokeWidth={1.6} />
                ) : (
                  <PanelRight className="h-[18px] w-[18px]" strokeWidth={1.6} />
                )}
              </button>
            )}

            <button
              type="button"
              aria-label={theme === 'dark' ? 'Переключить на светлую тему' : 'Переключить на тёмную тему'}
              onClick={(e) => toggleThemeSmooth(e)}
              className="flex h-9 w-9 items-center justify-center rounded-full text-fg-2 outline-none transition-[background-color,color,transform] duration-150 hover:bg-white/[0.08] hover:text-fg active:scale-90"
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={theme}
                  initial={{ rotate: -60, opacity: 0, scale: 0.7 }}
                  animate={{ rotate: 0, opacity: 1, scale: 1 }}
                  exit={{ rotate: 60, opacity: 0, scale: 0.7 }}
                  transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
                  className="flex"
                >
                  {theme === 'dark' ? (
                    <Moon className="h-[18px] w-[18px]" strokeWidth={1.6} />
                  ) : (
                    <Sun className="h-[18px] w-[18px]" strokeWidth={1.6} />
                  )}
                </motion.span>
              </AnimatePresence>
            </button>
          </div>
        </div>
      </header>
    );
  }

  return (
    <header className="relative z-20 flex h-[54px] shrink-0 items-center justify-between gap-2 overflow-hidden bg-transparent px-4">
      {/* Вкладки */}
      <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-1.5">
        <AnimatePresence initial={false}>
          {openTabs.map((tab) => {
            const isActive = tab.rel_path === activeTabPath && viewMode !== 'graph';
            return (
              <motion.div
                key={tab.rel_path}
                layout
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
                onClick={() => {
                  playTick();
                  setActiveTab(tab.rel_path);
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    closeTab(tab.rel_path);
                  }
                }}
                title={tab.rel_path}
                className={`group relative flex h-8 max-w-[220px] shrink-0 cursor-pointer items-center gap-2 rounded-full pl-3.5 pr-2 text-[13px] font-medium transition-colors duration-150 ${
                  isActive ? 'text-fg' : 'text-fg-2 hover:bg-white/[0.06] hover:text-fg'
                }`}
              >
                {isActive && (
                  <motion.div
                    layoutId="active-tab-pill"
                    transition={SPRING_SNAPPY}
                    className="glass-pill absolute inset-0 rounded-full bg-white/[0.11]"
                  />
                )}
                <span className="relative z-10 truncate">{tab.title}</span>
                {tab.dirty && (
                  <span
                    className="relative z-10 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300/90"
                    title="Есть несохранённые изменения"
                  />
                )}
                <button
                  type="button"
                  aria-label="Закрыть вкладку"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.rel_path);
                  }}
                  className={`relative z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition-all duration-150 hover:bg-black/15 dark:hover:bg-white/15 ${
                    isActive
                      ? 'opacity-70 hover:opacity-100'
                      : 'opacity-0 group-hover:opacity-70 hover:!opacity-100'
                  }`}
                >
                  <X className="h-3 w-3" strokeWidth={1.6} />
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      {/* Правая группа */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          aria-label="Открыть ИИ-ассистента"
          onClick={() => {
            playPop();
            toggleAiChat();
          }}
          className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium outline-none transition-[background-color,color,transform] duration-150 active:scale-95 ${
            aiChatOpen
              ? 'glass-cta text-fg'
              : 'glass-pill text-fg-2 hover:bg-white/[0.11] hover:text-fg'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" strokeWidth={1.6} />
          <span>ИИ</span>
        </button>

        <button
          type="button"
          onClick={() => {
            playPop();
            setQuickSwitcherOpen(true);
          }}
          className="glass-pill hidden h-8 items-center gap-2 rounded-full px-3.5 text-[12.5px] text-fg-2 transition-colors hover:text-fg lg:inline-flex"
        >
          <Search className="h-3.5 w-3.5 text-fg-3" strokeWidth={1.6} />
          <span>Поиск заметок...</span>
          <kbd className="rounded-full bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-fg-3">
            Ctrl+O
          </kbd>
        </button>

        <div className="lg:hidden">
          <IconButton
            label="Быстрый поиск (Ctrl+O)"
            onClick={() => {
              playPop();
              setQuickSwitcherOpen(true);
            }}
          >
            <Search className="h-[18px] w-[18px]" strokeWidth={1.6} />
          </IconButton>
        </div>

        <div className="glass-pill flex items-center rounded-full p-0.5">
          {MODES.filter((mode) => !isReaderTab || mode.id === 'graph').map((mode) => {
            const active = viewMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                title={mode.label}
                aria-label={mode.label}
                onClick={() => {
                  playTick();
                  setViewMode(
                    isReaderTab && mode.id === 'graph' && viewMode === 'graph' ? 'live' : mode.id
                  );
                }}
                className={`relative flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent/60 ${
                  active ? 'text-fg' : 'text-fg-2 hover:text-fg'
                }`}
              >
                {active && (
                  <motion.div
                    layoutId="view-mode-pill"
                    transition={SPRING_SNAPPY}
                    className="absolute inset-0 rounded-full border border-[var(--glass-border-strong)] bg-white/[0.12]"
                  />
                )}
                <span className="relative z-10 flex items-center gap-1.5">
                  {mode.icon}
                  <span className="hidden xl:inline">{mode.label}</span>
                </span>
              </button>
            );
          })}
        </div>

        {!isReaderTab && (
          <IconButton
            label={zenMode ? 'Выйти из режима Дзен' : 'Режим фокусировки (Дзен)'}
            active={zenMode}
            onClick={() => {
              playTick();
              toggleZenMode();
            }}
          >
            <Focus className="h-[18px] w-[18px]" strokeWidth={1.6} />
          </IconButton>
        )}

        <IconButton
          label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
          onClick={(e) => toggleThemeSmooth(e)}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={theme}
              initial={{ rotate: -60, opacity: 0, scale: 0.7 }}
              animate={{ rotate: 0, opacity: 1, scale: 1 }}
              exit={{ rotate: 60, opacity: 0, scale: 0.7 }}
              transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
              className="flex"
            >
              {theme === 'dark' ? (
                <Moon className="h-[18px] w-[18px]" strokeWidth={1.6} />
              ) : (
                <Sun className="h-[18px] w-[18px]" strokeWidth={1.6} />
              )}
            </motion.span>
          </AnimatePresence>
        </IconButton>

        {!isReaderTab && (
          <IconButton
            label={rightPanelOpen ? 'Скрыть панель связей' : 'Показать панель связей'}
            active={rightPanelOpen}
            onClick={() => {
              playTick();
              toggleRightPanel();
            }}
          >
            {rightPanelOpen ? (
              <PanelRightClose className="h-[18px] w-[18px]" strokeWidth={1.6} />
            ) : (
              <PanelRight className="h-[18px] w-[18px]" strokeWidth={1.6} />
            )}
          </IconButton>
        )}
      </div>
    </header>
  );
}
