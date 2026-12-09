import { AnimatePresence, motion } from 'framer-motion';
import {
  Code2,
  Eye,
  Focus,
  Menu,
  Moon,
  Network,
  PanelRightClose,
  PanelRightOpen,
  Search,
  Sun,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useAppStore } from '../../store/useAppStore';
import { useUiPolishStore } from '../../store/useUiPolishStore';
import type { EditorViewMode } from '../../types';
import { toggleThemeSmooth } from '../../lib/theme';
import { playPop, playTick } from '../../utils/sound';
import { M3_EMPHASIZED_EASE, SPRING_SNAPPY } from '../../styles/motion';
import { IconButton } from '../ui/Controls';

const MODES: Array<{ id: EditorViewMode; label: string; icon: ReactNode }> = [
  { id: 'live', label: 'Просмотр', icon: <Eye className="h-4 w-4" /> },
  { id: 'source', label: 'Исходник', icon: <Code2 className="h-4 w-4" /> },
  { id: 'graph', label: 'Граф', icon: <Network className="h-4 w-4" /> },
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
  const isMobile = useIsMobile();

  const activeTab = openTabs.find((t) => t.rel_path === activeTabPath) ?? null;
  const isReaderTab = activeTab?.kind === 'pdf' || activeTab?.kind === 'book';

  if (isMobile) {
    const centerTitle =
      viewMode === 'graph' ? 'Граф связей' : activeTab?.title ?? 'LocalNotes';

    return (
      <header
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
        className="flex shrink-0 items-center bg-canvas px-2"
      >
        <div className="flex h-[56px] w-full min-w-0 items-center justify-between gap-1.5">
          {/* Слева: кнопка меню (44x44) */}
          <button
            type="button"
            aria-label="Открыть дерево файлов"
            onClick={() => {
              playTick();
              toggleSidebar();
            }}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-surface hover:text-fg active:scale-90"
          >
            <Menu className="h-[22px] w-[22px]" />
          </button>

          {/* По центру: кликабельная капсула названия заметки -> QuickSwitcher */}
          <button
            type="button"
            aria-label="Открыть быстрый поиск заметок"
            onClick={() => {
              playPop();
              setQuickSwitcherOpen(true);
            }}
            className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full bg-surface px-3.5 text-[14px] font-medium text-fg outline-none transition-[background-color,transform] duration-150 active:scale-[0.98]"
          >
            <Search className="h-3.5 w-3.5 shrink-0 text-fg-3" />
            <span className="truncate">{centerTitle}</span>
            {activeTab?.dirty && viewMode !== 'graph' && (
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
            )}
          </button>

          {/* Справа: Граф, Backlinks, Смена темы (44x44 touch targets) */}
          <div className="flex shrink-0 items-center">
            <button
              type="button"
              aria-label={viewMode === 'graph' ? 'Вернуться к редактору' : 'Граф связей'}
              onClick={() => {
                playTick();
                setViewMode(viewMode === 'graph' ? 'live' : 'graph');
              }}
              className={`flex h-11 w-11 items-center justify-center rounded-full outline-none transition-colors active:scale-90 ${
                viewMode === 'graph'
                  ? 'bg-pill text-pill-fg'
                  : 'text-fg-2 hover:bg-surface hover:text-fg'
              }`}
            >
              <Network className="h-5 w-5" />
            </button>

            {!isReaderTab && (
              <button
                type="button"
                aria-label={rightPanelOpen ? 'Скрыть связи и теги' : 'Связи и теги'}
                onClick={() => {
                  playTick();
                  toggleRightPanel();
                }}
                className={`flex h-11 w-11 items-center justify-center rounded-full outline-none transition-colors active:scale-90 ${
                  rightPanelOpen
                    ? 'bg-pill text-pill-fg'
                    : 'text-fg-2 hover:bg-surface hover:text-fg'
                }`}
              >
                {rightPanelOpen ? (
                  <PanelRightClose className="h-5 w-5" />
                ) : (
                  <PanelRightOpen className="h-5 w-5" />
                )}
              </button>
            )}

            <button
              type="button"
              aria-label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
              onClick={(e) => toggleThemeSmooth(e)}
              className="flex h-11 w-11 items-center justify-center rounded-full text-fg-2 outline-none transition-colors hover:bg-surface hover:text-fg active:scale-90"
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={theme}
                  initial={{ rotate: -90, opacity: 0, scale: 0.6 }}
                  animate={{ rotate: 0, opacity: 1, scale: 1 }}
                  exit={{ rotate: 90, opacity: 0, scale: 0.6 }}
                  transition={{ duration: 0.22, ease: M3_EMPHASIZED_EASE }}
                  className="flex"
                >
                  {theme === 'dark' ? (
                    <Sun className="h-5 w-5" />
                  ) : (
                    <Moon className="h-5 w-5" />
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
    <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 overflow-hidden bg-canvas px-4">
      {/* Вкладки */}
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1.5">
        <AnimatePresence initial={false}>
          {openTabs.map((tab) => {
            const isActive = tab.rel_path === activeTabPath && viewMode !== 'graph';
            return (
              <motion.div
                key={tab.rel_path}
                layout
                initial={{ opacity: 0, scale: 0.88 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.88 }}
                transition={{ duration: 0.22, ease: M3_EMPHASIZED_EASE }}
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
                className={`group relative flex h-9 max-w-[220px] shrink-0 cursor-pointer items-center gap-2 rounded-full pl-4 pr-2 text-[13px] font-medium transition-colors duration-150 ${
                  isActive ? 'text-pill-fg' : 'text-fg-2 hover:bg-surface hover:text-fg'
                }`}
              >
                {isActive && (
                  <motion.div
                    layoutId="active-tab-pill"
                    transition={SPRING_SNAPPY}
                    className="absolute inset-0 rounded-full bg-pill"
                  />
                )}
                <span className="relative z-10 truncate">{tab.title}</span>
                {tab.dirty && (
                  <span
                    className="relative z-10 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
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
                  <X className="h-3 w-3" />
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      {/* Правая группа */}
      <div className="flex shrink-0 items-center gap-1.5">
        <IconButton
          label="Быстрый поиск (Ctrl+O)"
          onClick={() => {
            playPop();
            setQuickSwitcherOpen(true);
          }}
        >
          <Search className="h-[18px] w-[18px]" />
        </IconButton>

        <div className="flex items-center rounded-full bg-surface p-1">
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
                className={`relative flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent/60 ${
                  active ? 'text-pill-fg' : 'text-fg-2 hover:text-fg'
                }`}
              >
                {active && (
                  <motion.div
                    layoutId="view-mode-pill"
                    transition={SPRING_SNAPPY}
                    className="absolute inset-0 rounded-full bg-pill"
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

        {/* Режим фокусировки «Дзен / Печатная машинка» — только для Markdown */}
        {!isReaderTab && (
          <IconButton
            label={zenMode ? 'Выйти из режима Дзен' : 'Режим фокусировки (Дзен)'}
            active={zenMode}
            onClick={() => {
              playTick();
              toggleZenMode();
            }}
          >
            <Focus className="h-[18px] w-[18px]" />
          </IconButton>
        )}

        <IconButton
          label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
          onClick={(e) => toggleThemeSmooth(e)}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={theme}
              initial={{ rotate: -90, opacity: 0, scale: 0.6 }}
              animate={{ rotate: 0, opacity: 1, scale: 1 }}
              exit={{ rotate: 90, opacity: 0, scale: 0.6 }}
              transition={{ duration: 0.22, ease: M3_EMPHASIZED_EASE }}
              className="flex"
            >
              {theme === 'dark' ? (
                <Sun className="h-[18px] w-[18px]" />
              ) : (
                <Moon className="h-[18px] w-[18px]" />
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
              <PanelRightClose className="h-[18px] w-[18px]" />
            ) : (
              <PanelRightOpen className="h-[18px] w-[18px]" />
            )}
          </IconButton>
        )}
      </div>
    </header>
  );
}
