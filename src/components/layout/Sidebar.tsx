import React, { useCallback, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  BookOpen,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Menu,
  Moon,
  Network,
  Pencil,
  RefreshCw,
  Search,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useAppStore } from '../../store/useAppStore';
import type { FileNode } from '../../types';
import { pickDirectory } from '../../lib/ipc';
import {
  getFileBadge,
  isBookPath,
  isHiddenName,
  isPdfPath,
  stripDocumentExtension,
} from '../../lib/paths';
import { toggleThemeSmooth } from '../../lib/theme';
import { playPop, playTick } from '../../utils/sound';
import { BACKDROP_VARIANTS, M3_EMPHASIZED_EASE, SPRING_PANEL } from '../../styles/motion';
import { IconButton } from '../ui/Controls';

const EXPANDED_WIDTH = 260;
const RAIL_WIDTH = 68;

const MOBILE_SCROLL_STYLE: React.CSSProperties = {
  touchAction: 'pan-y',
  overscrollBehavior: 'contain',
  WebkitOverflowScrolling: 'touch',
};

/** Убираем служебные папки и (при наличии запроса) фильтруем по имени. */
function prepareTree(nodes: FileNode[], query: string): FileNode[] {
  const q = query.trim().toLowerCase();
  const result: FileNode[] = [];
  for (const node of nodes) {
    if (isHiddenName(node.name)) continue;
    if (node.is_dir) {
      const children = prepareTree(node.children ?? [], q);
      if (!q || children.length > 0 || node.name.toLowerCase().includes(q)) {
        result.push({ ...node, children });
      }
    } else if (
      !q ||
      node.name.toLowerCase().includes(q) ||
      node.rel_path.toLowerCase().includes(q)
    ) {
      result.push(node);
    }
  }
  return result;
}

function fileIcon(node: FileNode) {
  if (node.is_dir) return null;
  if (node.is_markdown) return <FileText className="h-[15px] w-[15px] shrink-0" />;
  if (isPdfPath(node.rel_path)) {
    return <FileText className="h-[15px] w-[15px] shrink-0 text-rose-400" />;
  }
  if (isBookPath(node.rel_path)) {
    return <BookOpen className="h-[15px] w-[15px] shrink-0 text-amber-400" />;
  }
  return <ImageIcon className="h-[15px] w-[15px] shrink-0" />;
}

interface FileTreeRowProps {
  node: FileNode;
  depth: number;
  isMobile: boolean;
  isActive: boolean;
  isExpanded: boolean;
  isRenaming: boolean;
  isDropHover: boolean;
  renameValue: string;
  onRenameChange: (val: string) => void;
  onCommitRename: (node: FileNode) => void;
  onCancelRename: () => void;
  onRowClick: (node: FileNode) => void;
  onStartRename: (node: FileNode, e: React.MouseEvent) => void;
  onCreateInFolder: (relPath: string, e: React.MouseEvent) => void;
  onDelete: (relPath: string, e: React.MouseEvent) => void;
  onDragStartRow: (relPath: string, e: React.DragEvent) => void;
  onDragEndRow: () => void;
  onDragOverDir: (relPath: string, e: React.DragEvent) => void;
  onDragLeaveDir: (relPath: string, e: React.DragEvent) => void;
  onDropDir: (relPath: string, e: React.DragEvent) => void;
}

/**
 * Лёгкая мемоизированная строка дерева файлов без Framer Motion и массовых CSS-transition.
 * Оптимизирована для хранилищ на 1000–4000 файлов и мгновенной смены темы за 1 кадр.
 */
const FileTreeRow = React.memo(function FileTreeRow({
  node,
  depth,
  isMobile,
  isActive,
  isExpanded,
  isRenaming,
  isDropHover,
  renameValue,
  onRenameChange,
  onCommitRename,
  onCancelRename,
  onRowClick,
  onStartRename,
  onCreateInFolder,
  onDelete,
  onDragStartRow,
  onDragEndRow,
  onDragOverDir,
  onDragLeaveDir,
  onDropDir,
}: FileTreeRowProps) {
  const badge = node.is_dir ? null : getFileBadge(node.rel_path);
  const isPdf = !node.is_dir && isPdfPath(node.rel_path);
  const label = node.is_dir ? node.name : stripDocumentExtension(node.name);

  return (
    <div
      draggable={!isMobile && !isRenaming}
      onDragStart={!isMobile ? (e) => onDragStartRow(node.rel_path, e) : undefined}
      onDragEnd={!isMobile ? onDragEndRow : undefined}
      onDragOver={!isMobile && node.is_dir ? (e) => onDragOverDir(node.rel_path, e) : undefined}
      onDragLeave={!isMobile && node.is_dir ? (e) => onDragLeaveDir(node.rel_path, e) : undefined}
      onDrop={!isMobile && node.is_dir ? (e) => onDropDir(node.rel_path, e) : undefined}
      onClick={() => {
        if (!isRenaming) onRowClick(node);
      }}
      style={{ paddingLeft: 10 + depth * 14 }}
      className={`group relative flex cursor-pointer select-none items-center rounded-full pr-1.5 text-[13.5px] ${
        isMobile ? 'h-11 text-[14.5px]' : 'h-[34px]'
      } ${
        isDropHover
          ? 'bg-white/[0.10] ring-1 ring-accent/60'
          : isActive
          ? 'bg-white/[0.12] font-medium text-fg'
          : 'text-fg-2 hover:bg-white/[0.06] hover:text-fg'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {node.is_dir ? (
          <>
            <span className="flex h-4 w-4 shrink-0 items-center justify-center text-fg-3">
              <ChevronRight
                className={`h-3.5 w-3.5 ${isExpanded ? 'rotate-90' : ''}`}
              />
            </span>
            {isExpanded ? (
              <FolderOpen className="h-[15px] w-[15px] shrink-0 text-accent" />
            ) : (
              <Folder className="h-[15px] w-[15px] shrink-0 text-fg-3" />
            )}
          </>
        ) : (
          <>
            <span className="w-4 shrink-0" />
            {fileIcon(node)}
          </>
        )}

        {isRenaming ? (
          <input
            autoFocus
            value={renameValue}
            onChange={(e) => onRenameChange(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onBlur={() => onCommitRename(node)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onCommitRename(node);
              if (e.key === 'Escape') onCancelRename();
            }}
            className="h-6 w-full rounded-full bg-canvas px-2.5 text-[13px] text-fg outline-none ring-2 ring-accent/60"
          />
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {badge && (
              <span
                className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-wide ${
                  isActive
                    ? 'bg-black/15 text-pill-fg'
                    : isPdf
                    ? 'bg-rose-500/15 text-rose-400'
                    : 'bg-amber-500/15 text-amber-400'
                }`}
              >
                {badge}
              </span>
            )}
          </>
        )}

        {node.is_conflict && !isRenaming && (
          <span title="Конфликт синхронизации" className="shrink-0">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
          </span>
        )}
      </div>

      {!isRenaming && (
        <div
          className={`shrink-0 items-center gap-0.5 ${
            isMobile
              ? 'flex'
              : isActive
              ? 'hidden group-hover:flex [@media(hover:none)]:flex'
              : 'hidden group-hover:flex'
          }`}
        >
          {node.is_dir && (
            <button
              type="button"
              title="Новая заметка в папке"
              onClick={(e) => onCreateInFolder(node.rel_path, e)}
              className="rounded-full p-1 text-fg-3 hover:bg-active hover:text-fg"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            title="Переименовать"
            onClick={(e) => onStartRename(node, e)}
            className="rounded-full p-1 text-fg-3 hover:bg-active hover:text-fg"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Удалить в корзину"
            onClick={(e) => onDelete(node.rel_path, e)}
            className="rounded-full p-1 text-fg-3 hover:bg-active hover:text-rose-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
});

export function Sidebar() {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const vaultName = useAppStore((s) => s.vaultName);
  const tree = useAppStore((s) => s.tree);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
  const viewMode = useAppStore((s) => s.viewMode);
  const theme = useAppStore((s) => s.theme);
  const sidebarFilter = useAppStore((s) => s.sidebarFilter);

  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const setSidebarFilter = useAppStore((s) => s.setSidebarFilter);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const setQuickSwitcherOpen = useAppStore((s) => s.setQuickSwitcherOpen);
  const selectVault = useAppStore((s) => s.selectVault);
  const setErrorMessage = useAppStore((s) => s.setErrorMessage);
  const refreshVault = useAppStore((s) => s.refreshVault);
  const openNote = useAppStore((s) => s.openNote);
  const createNewNote = useAppStore((s) => s.createNewNote);
  const createItem = useAppStore((s) => s.createItem);
  const renameItem = useAppStore((s) => s.renameItem);
  const deleteItem = useAppStore((s) => s.deleteItem);
  const isMobile = useIsMobile();

  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [newFolderMode, setNewFolderMode] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [draggedPath, setDraggedPath] = useState<string | null>(null);
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);

  const visibleTree = useMemo(() => prepareTree(tree, sidebarFilter), [tree, sidebarFilter]);
  const filtering = sidebarFilter.trim().length > 0;

  const isExpanded = (relPath: string) => (filtering ? true : expandedDirs[relPath] ?? true);

  const toggleDir = useCallback((relPath: string) => {
    setExpandedDirs((prev) => ({ ...prev, [relPath]: !(prev[relPath] ?? true) }));
  }, []);

  const handleSwitchVault = async () => {
    try {
      setErrorMessage(null);
      const selected = await pickDirectory({ title: 'Открыть хранилище' });
      if (selected) {
        await selectVault(selected, false);
        if (isMobile) setSidebarOpen(false);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      toast.error(msg);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim().replace(/^\/+|\/+$/g, '');
    if (trimmed) await createItem(trimmed, true);
    setNewFolderName('');
    setNewFolderMode(false);
  };

  const handleRowClick = useCallback(
    (node: FileNode) => {
      if (node.is_dir) {
        toggleDir(node.rel_path);
      } else {
        playTick();
        void openNote(node.rel_path);
        if (isMobile) setSidebarOpen(false);
      }
    },
    [isMobile, openNote, setSidebarOpen, toggleDir]
  );

  const startRename = useCallback((node: FileNode, e: React.MouseEvent) => {
    e.stopPropagation();
    setRenamingPath(node.rel_path);
    setRenameValue(node.name);
  }, []);

  const commitRename = useCallback(
    (node: FileNode) => {
      const next = renameValue.trim();
      setRenamingPath(null);
      if (!next || next === node.name) return;
      const parent = node.rel_path.includes('/')
        ? node.rel_path.slice(0, node.rel_path.lastIndexOf('/'))
        : '';
      void renameItem(node.rel_path, parent ? `${parent}/${next}` : next);
    },
    [renameItem, renameValue]
  );

  const cancelRename = useCallback(() => setRenamingPath(null), []);

  const handleCreateInFolder = useCallback(
    (relPath: string, e: React.MouseEvent) => {
      e.stopPropagation();
      void createNewNote(relPath);
    },
    [createNewNote]
  );

  const handleDeleteRow = useCallback(
    (relPath: string, e: React.MouseEvent) => {
      e.stopPropagation();
      void deleteItem(relPath);
    },
    [deleteItem]
  );

  const handleDragStartRow = useCallback((relPath: string, e: React.DragEvent) => {
    setDraggedPath(relPath);
    e.dataTransfer.setData('text/plain', relPath);
    e.dataTransfer.effectAllowed = 'move';
  }, []);

  const handleDragEndRow = useCallback(() => {
    setDraggedPath(null);
    setDropTargetDir(null);
  }, []);

  const handleDragOverDir = useCallback((relPath: string, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTargetDir(relPath);
  }, []);

  const handleDragLeaveDir = useCallback((relPath: string, e: React.DragEvent) => {
    e.stopPropagation();
    setDropTargetDir((prev) => (prev === relPath ? null : prev));
  }, []);

  const handleDropInto = useCallback(
    async (targetDir: string, e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropTargetDir(null);
      const source = draggedPath || e.dataTransfer.getData('text/plain');
      setDraggedPath(null);
      if (!source) return;
      if (source === targetDir || (targetDir && targetDir.startsWith(`${source}/`))) return;
      const baseName = source.includes('/') ? source.slice(source.lastIndexOf('/') + 1) : source;
      const nextRel = targetDir ? `${targetDir}/${baseName}` : baseName;
      if (nextRel !== source) await renameItem(source, nextRel);
    },
    [draggedPath, renameItem]
  );

  const handleDropDir = useCallback(
    (relPath: string, e: React.DragEvent) => {
      void handleDropInto(relPath, e);
    },
    [handleDropInto]
  );

  const renderNodes = (nodes: FileNode[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      const isActive = activeTabPath === node.rel_path && viewMode !== 'graph';
      const isRenaming = renamingPath === node.rel_path;
      const isDropHover = node.is_dir && dropTargetDir === node.rel_path;
      const expanded = node.is_dir && isExpanded(node.rel_path);

      return (
        <div key={node.rel_path}>
          <FileTreeRow
            node={node}
            depth={depth}
            isMobile={isMobile}
            isActive={isActive}
            isExpanded={expanded}
            isRenaming={isRenaming}
            isDropHover={isDropHover}
            renameValue={isRenaming ? renameValue : ''}
            onRenameChange={setRenameValue}
            onCommitRename={commitRename}
            onCancelRename={cancelRename}
            onRowClick={handleRowClick}
            onStartRename={startRename}
            onCreateInFolder={handleCreateInFolder}
            onDelete={handleDeleteRow}
            onDragStartRow={handleDragStartRow}
            onDragEndRow={handleDragEndRow}
            onDragOverDir={handleDragOverDir}
            onDragLeaveDir={handleDragLeaveDir}
            onDropDir={handleDropDir}
          />
          {node.is_dir && expanded && node.children && node.children.length > 0 && (
            <div>{renderNodes(node.children, depth + 1)}</div>
          )}
        </div>
      );
    });

  const layerTransition = { duration: 0.2, ease: M3_EMPHASIZED_EASE };
  const layerVisibility = (visible: boolean) =>
    `transition-[visibility] ${visible ? 'visible delay-0 duration-0' : 'invisible delay-300 duration-0'}`;

  if (isMobile) {
    return (
      <AnimatePresence>
        {sidebarOpen && (
          <>
            {/* Лёгкое затемнение без backdrop-blur и БЕЗ закрытия по случайному клику */}
            <motion.div
              key="mobile-sidebar-backdrop"
              variants={BACKDROP_VARIANTS}
              initial="hidden"
              animate="visible"
              exit="exit"
              aria-hidden="true"
              className="fixed inset-0 z-40 bg-black/45"
            />
            <motion.aside
              key="mobile-sidebar-drawer"
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={SPRING_PANEL}
              aria-label="Дерево файлов"
              style={{
                paddingTop: 'env(safe-area-inset-top)',
                paddingBottom: 'env(safe-area-inset-bottom)',
              }}
              className="glass-popover fixed inset-y-0 left-0 z-50 flex w-[84vw] max-w-[320px] flex-col overflow-hidden rounded-r-[24px] border-l-0"
            >
              {/* Шапка шторки */}
              <div className="flex h-[56px] shrink-0 items-center justify-between gap-2 px-4">
                <span className="min-w-0 flex-1 truncate pl-1 text-[16px] font-semibold tracking-tight text-fg">
                  {vaultName}
                </span>
                <button
                  type="button"
                  aria-label="Сменить Vault"
                  title="Сменить Vault"
                  onClick={() => {
                    playTick();
                    void handleSwitchVault();
                  }}
                  className="glass-pill inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium text-fg-2 transition-colors hover:text-fg active:scale-95"
                >
                  <FolderOpen className="h-4 w-4 text-fg-2" strokeWidth={1.6} />
                  <span>Сменить</span>
                </button>
                <button
                  type="button"
                  aria-label="Закрыть меню"
                  onClick={() => setSidebarOpen(false)}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-2 hover:bg-elevated hover:text-fg active:scale-90"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Действия */}
              <div className="flex shrink-0 items-center gap-2 px-4 pb-2.5">
                <button
                  type="button"
                  onClick={() => {
                    playPop();
                    void createNewNote();
                    setSidebarOpen(false);
                  }}
                  className="glass-cta inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full px-4 text-[14px] font-medium outline-none active:scale-[0.97]"
                >
                  <FilePlus2 className="h-[18px] w-[18px]" strokeWidth={1.6} />
                  Новая заметка
                </button>
                <button
                  type="button"
                  aria-label="Новая папка"
                  onClick={() => setNewFolderMode((v) => !v)}
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:scale-90 ${
                    newFolderMode ? 'bg-pill text-pill-fg' : 'bg-elevated text-fg-2'
                  }`}
                >
                  <FolderPlus className="h-5 w-5" />
                </button>
              </div>

              {newFolderMode && (
                <form
                  onSubmit={(e) => void handleCreateFolder(e)}
                  className="shrink-0 overflow-hidden px-4"
                >
                  <input
                    autoFocus
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder="Имя папки и Enter…"
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setNewFolderMode(false);
                    }}
                    className="mb-2.5 h-11 w-full rounded-full bg-canvas px-4 text-[16px] text-fg outline-none ring-2 ring-accent/50 placeholder:text-fg-3"
                  />
                </form>
              )}

              {/* Капсула поиска */}
              <div className="shrink-0 px-4 pb-2.5">
                <div className="glass-pill flex h-11 items-center gap-2.5 rounded-full px-4 focus-within:ring-2 focus-within:ring-accent/50">
                  <Search className="h-4 w-4 shrink-0 text-fg-3" />
                  <input
                    value={sidebarFilter}
                    onChange={(e) => setSidebarFilter(e.target.value)}
                    placeholder="Фильтр файлов…"
                    className="w-full bg-transparent text-[16px] text-fg outline-none placeholder:text-fg-3"
                  />
                </div>
              </div>

              {/* Дерево файлов: строгий вертикальный скролл без горизонтального сдвига */}
              <div
                style={MOBILE_SCROLL_STYLE}
                className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3"
              >
                {visibleTree.length === 0 ? (
                  <p className="px-4 py-6 text-center text-[13.5px] text-fg-3">Файлы не найдены</p>
                ) : (
                  renderNodes(visibleTree, 0)
                )}
              </div>

              {/* Низ шторки: граф, обновление, тема */}
              <div className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3">
                <button
                  type="button"
                  onClick={() => {
                    playTick();
                    setViewMode(viewMode === 'graph' ? 'live' : 'graph');
                    setSidebarOpen(false);
                  }}
                  className={`inline-flex h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full px-3 text-[13.5px] font-medium outline-none active:scale-[0.97] ${
                    viewMode === 'graph' ? 'bg-pill text-pill-fg' : 'bg-elevated text-fg'
                  }`}
                >
                  <Network className="h-[18px] w-[18px]" />
                  Граф связей
                </button>
                <button
                  type="button"
                  aria-label="Обновить дерево"
                  onClick={() => void refreshVault()}
                  className="flex h-11 w-11 items-center justify-center rounded-full bg-elevated text-fg-2 active:scale-90"
                >
                  <RefreshCw className="h-[18px] w-[18px]" />
                </button>
                <button
                  type="button"
                  aria-label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
                  onClick={(e) => toggleThemeSmooth(e)}
                  className="flex h-11 w-11 items-center justify-center rounded-full bg-elevated text-fg-2 active:scale-90"
                >
                  {theme === 'dark' ? (
                    <Sun className="h-[18px] w-[18px]" />
                  ) : (
                    <Moon className="h-[18px] w-[18px]" />
                  )}
                </button>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    );
  }

  return (
    <motion.aside
      initial={false}
      animate={{ width: sidebarOpen ? EXPANDED_WIDTH : RAIL_WIDTH }}
      transition={SPRING_PANEL}
      className="relative z-20 h-full shrink-0 border-r border-line bg-white/[0.03] backdrop-blur-md"
    >
      {/* ---------- Mini-Rail ---------- */}
      <motion.div
        initial={false}
        animate={{ opacity: sidebarOpen ? 0 : 1 }}
        transition={layerTransition}
        aria-hidden={sidebarOpen}
        className={`absolute inset-0 flex flex-col items-center gap-1 py-[6px] ${layerVisibility(!sidebarOpen)}`}
      >
        <div className="flex h-[52px] items-center">
          <IconButton label="Развернуть панель" tooltipSide="right" onClick={toggleSidebar}>
            <Menu className="h-5 w-5" />
          </IconButton>
        </div>
        <IconButton
          label="Новая заметка"
          tooltipSide="right"
          onClick={() => {
            playPop();
            void createNewNote();
          }}
        >
          <FilePlus2 className="h-5 w-5" />
        </IconButton>
        <IconButton
          label="Поиск (Ctrl+O)"
          tooltipSide="right"
          onClick={() => {
            playPop();
            setQuickSwitcherOpen(true);
          }}
        >
          <Search className="h-5 w-5" />
        </IconButton>
        <IconButton
          label="Граф связей"
          tooltipSide="right"
          active={viewMode === 'graph'}
          onClick={() => {
            playTick();
            setViewMode(viewMode === 'graph' ? 'live' : 'graph');
          }}
        >
          <Network className="h-5 w-5" />
        </IconButton>
        <div className="flex-1" />
        <IconButton
          label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
          tooltipSide="right"
          onClick={(e) => toggleThemeSmooth(e)}
        >
          {theme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
        </IconButton>
        <IconButton
          label="Открыть хранилище"
          tooltipSide="right"
          onClick={() => void handleSwitchVault()}
        >
          <FolderOpen className="h-5 w-5" />
        </IconButton>
      </motion.div>

      {/* ---------- Развёрнутый вид ---------- */}
      <motion.div
        initial={false}
        animate={{ opacity: sidebarOpen ? 1 : 0 }}
        transition={layerTransition}
        aria-hidden={!sidebarOpen}
        className={`absolute inset-0 overflow-hidden ${layerVisibility(sidebarOpen)}`}
      >
        <div className="flex h-full flex-col" style={{ width: EXPANDED_WIDTH }}>
          {/* Шапка */}
          <div className="flex h-[58px] shrink-0 items-center gap-1 px-[14px]">
            <IconButton label="Свернуть панель" onClick={toggleSidebar}>
              <Menu className="h-5 w-5" />
            </IconButton>
            <span className="min-w-0 flex-1 truncate px-1.5 text-[15px] font-semibold tracking-tight text-fg">
              {vaultName}
            </span>
            <IconButton
              label="Открыть другое хранилище"
              size="sm"
              onClick={() => void handleSwitchVault()}
            >
              <FolderOpen className="h-4 w-4" />
            </IconButton>
          </div>

          {/* Действия */}
          <div className="flex shrink-0 items-center gap-2 px-4 pb-2">
            <button
              type="button"
              onClick={() => {
                playPop();
                void createNewNote();
              }}
              className="glass-cta inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-full px-4 text-[13.5px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97]"
            >
              <FilePlus2 className="h-[17px] w-[17px]" strokeWidth={1.6} />
              Новая заметка
            </button>
            <IconButton
              label="Новая папка"
              onClick={() => setNewFolderMode((v) => !v)}
              active={newFolderMode}
            >
              <FolderPlus className="h-[18px] w-[18px]" />
            </IconButton>
          </div>

          {newFolderMode && (
            <form
              onSubmit={(e) => void handleCreateFolder(e)}
              className="shrink-0 overflow-hidden px-4"
            >
              <input
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="Имя папки и Enter…"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setNewFolderMode(false);
                }}
                className="mb-2 h-9 w-full rounded-full bg-canvas px-4 text-[13px] text-fg outline-none ring-2 ring-accent/50 placeholder:text-fg-3"
              />
            </form>
          )}

          {/* Капсула поиска */}
          <div className="shrink-0 px-4 pb-2">
            <div className="glass-pill flex h-9 items-center gap-2.5 rounded-full px-3.5 focus-within:ring-2 focus-within:ring-accent/50">
              <Search className="h-4 w-4 shrink-0 text-fg-3" />
              <input
                value={sidebarFilter}
                onChange={(e) => setSidebarFilter(e.target.value)}
                placeholder="Фильтр файлов…"
                className="w-full bg-transparent text-[13.5px] text-fg outline-none placeholder:text-fg-3"
              />
            </div>
          </div>

          {/* Дерево файлов + корневая зона сброса */}
          <div
            style={MOBILE_SCROLL_STYLE}
            className={`min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3 ${
              dropTargetDir === '' ? 'bg-elevated/50' : ''
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              setDropTargetDir('');
            }}
            onDragLeave={() => {
              if (dropTargetDir === '') setDropTargetDir(null);
            }}
            onDrop={(e) => void handleDropInto('', e)}
          >
            {visibleTree.length === 0 ? (
              <p className="px-4 py-6 text-center text-[12.5px] text-fg-3">Файлы не найдены</p>
            ) : (
              renderNodes(visibleTree, 0)
            )}
          </div>

          {/* Низ: граф, обновление, тема */}
          <div className="flex shrink-0 items-center gap-2 px-4 py-3">
            <button
              type="button"
              onClick={() => setViewMode(viewMode === 'graph' ? 'live' : 'graph')}
              className={`inline-flex h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full px-3 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97] ${
                viewMode === 'graph'
                  ? 'bg-pill text-pill-fg'
                  : 'bg-elevated text-fg hover:bg-active'
              }`}
            >
              <Network className="h-[18px] w-[18px]" />
              Граф связей
            </button>
            <IconButton
              label="Обновить дерево"
              tooltipSide="top"
              onClick={() => void refreshVault()}
            >
              <RefreshCw className="h-[18px] w-[18px]" />
            </IconButton>
            <IconButton
              label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
              tooltipSide="top"
              onClick={(e) => toggleThemeSmooth(e)}
            >
              {theme === 'dark' ? (
                <Sun className="h-[18px] w-[18px]" />
              ) : (
                <Moon className="h-[18px] w-[18px]" />
              )}
            </IconButton>
          </div>
        </div>
      </motion.div>
    </motion.aside>
  );
}
