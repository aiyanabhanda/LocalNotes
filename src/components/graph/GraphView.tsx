import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import ForceGraph2D, { type ForceGraphMethods } from 'react-force-graph-2d';
import { ArrowUpRight, Folder, Link2, Maximize2, Minus, Plus, Search, X } from 'lucide-react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { invoke } from '../../lib/ipc';
import { isHiddenPath, isMarkdownPath } from '../../lib/paths';
import { readCssVar } from '../../lib/theme';
import { useAppStore } from '../../store/useAppStore';
import { M3_EMPHASIZED_EASE, MODAL_VARIANTS } from '../../styles/motion';
import { playPop, playTick } from '../../utils/sound';

interface GraphNode {
  id: string;
  label: string;
  shortLabel: string;
  relPath: string | null;
  folder: string;
  exists: boolean;
  isConflict: boolean;
  degree: number;
  snippet: string;
  x?: number;
  y?: number;
}

interface GraphLink {
  source: string | GraphNode;
  target: string | GraphNode;
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const DARK_PALETTE = ['#8AB4F8', '#C58AF9', '#81C995', '#FDE293', '#F28B82'] as const;
const LIGHT_PALETTE = ['#1A73E8', '#8E54E9', '#1E8E3E', '#E37400', '#D93025'] as const;

const KNOWN_FOLDER_INDEX: Record<string, number> = {
  Проекты: 0,
  Идеи: 1,
  Дневник: 2,
  Ресурсы: 3,
  Библиотека: 3,
  '': 4,
};

const LOD_LABEL_MIN_SCALE = 1.35;
const LOD_LABEL_FULL_SCALE = 2.2;
const LABEL_PAD_PX = 6;
const MAX_LABEL_CHARS = 24;

function truncateLabel(text: string): string {
  if (text.length <= MAX_LABEL_CHARS) return text;
  return `${text.slice(0, MAX_LABEL_CHARS)}…`;
}

function folderColorIndex(folder: string): number {
  if (folder in KNOWN_FOLDER_INDEX) return KNOWN_FOLDER_INDEX[folder];
  let hash = 0;
  for (let i = 0; i < folder.length; i += 1) {
    hash = (hash * 31 + folder.charCodeAt(i)) >>> 0;
  }
  return hash % DARK_PALETTE.length;
}

function getFolderColor(folder: string, isDark: boolean): string {
  const idx = folderColorIndex(folder);
  return isDark ? DARK_PALETTE[idx] : LIGHT_PALETTE[idx];
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getEndpointId(endpoint: string | GraphNode): string {
  return typeof endpoint === 'string' ? endpoint : endpoint.id;
}

function rootFolderOf(relPath: string | null): string {
  if (!relPath || !relPath.includes('/')) return '';
  return relPath.split('/')[0];
}

function boxesOverlap(a: BBox, b: BBox): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

function extractPreviewLines(markdown: string): string[] {
  const lines: string[] = [];
  let inFence = false;
  for (const raw of markdown.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed || /^#\s+/.test(trimmed)) continue;
    const clean = trimmed
      .replace(/!\[\[([^\[\]\n]+?)\]\]/g, '')
      .replace(/\[\[([^\[\]\n]+?)\|([^\[\]\n]+?)\]\]/g, '$2')
      .replace(/\[\[([^\[\]\n]+?)\]\]/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/(\*\*|__|~~|==)([\s\S]*?)\1/g, '$2')
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, '')
      .replace(/^>\s*/, '')
      .replace(/(?:^|\s)#[\p{L}_][\p{L}\p{N}_\-/]*/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean) lines.push(clean);
    if (lines.length >= 3) break;
  }
  return lines;
}

export function GraphView() {
  const notes = useAppStore((s) => s.notes);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
  const theme = useAppStore((s) => s.theme);
  const openNote = useAppStore((s) => s.openNote);
  const openNoteByWikiLink = useAppStore((s) => s.openNoteByWikiLink);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<ForceGraphMethods<GraphNode, GraphLink> | undefined>(undefined);
  const [size, setSize] = useState({ width: 720, height: 520 });
  const [filterText, setFilterText] = useState('');
  const [showOrphans, setShowOrphans] = useState(true);
  const [engineSettled, setEngineSettled] = useState(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [previewLines, setPreviewLines] = useState<string[]>([]);
  const lastClickRef = useRef<{ id: string; at: number } | null>(null);
  const hasAutoFittedRef = useRef(false);
  const hoveredIdRef = useRef<string | null>(null);
  const selectedNodeIdRef = useRef<string | null>(null);
  const activeTabPathRef = useRef<string | null>(activeTabPath);
  const isMobile = useIsMobile();

  selectedNodeIdRef.current = selectedNodeId;
  activeTabPathRef.current = activeTabPath;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(240, Math.floor(entry.contentRect.width));
        const h = Math.max(240, Math.floor(entry.contentRect.height));
        setSize({ width: w, height: h });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const palette = useMemo(() => {
    const isDark = theme === 'dark';
    return {
      isDark,
      canvasBg: readCssVar('--bg-canvas', isDark ? '#131314' : '#ffffff'),
      accentBlue: readCssVar('--accent-blue', isDark ? '#A8C7FA' : '#0B57D0'),
      textPrimary: readCssVar('--text-primary', isDark ? '#E3E3E3' : '#1F1F1F'),
      textSecondary: readCssVar('--text-secondary', isDark ? '#C4C7C5' : '#444746'),
      textMuted: readCssVar('--text-muted', isDark ? '#8E918F' : '#747775'),
    };
  }, [theme]);

  const paletteRef = useRef(palette);
  paletteRef.current = palette;

  const { graphData, neighborMap, nodeById, folderLegend, prioritizedNodes } = useMemo(() => {
    const visibleNotes = notes.filter((n) => !isHiddenPath(n.rel_path));
    const lookup = new Map<string, string>();
    for (const n of visibleNotes) {
      lookup.set(n.rel_path.toLowerCase(), n.rel_path);
      lookup.set(n.rel_path.replace(/\.md$/i, '').toLowerCase(), n.rel_path);
      if (!lookup.has(n.title.toLowerCase())) {
        lookup.set(n.title.toLowerCase(), n.rel_path);
      }
    }

    const nodeMap = new Map<string, GraphNode>();
    for (const n of visibleNotes) {
      // Включаем все markdown-заметки и связанные PDF/книги
      if (!isMarkdownPath(n.rel_path)) continue;
      nodeMap.set(n.rel_path, {
        id: n.rel_path,
        label: n.title,
        shortLabel: truncateLabel(n.title),
        relPath: n.rel_path,
        folder: rootFolderOf(n.rel_path),
        exists: true,
        isConflict: n.is_conflict,
        degree: 0,
        snippet: n.snippet,
      });
    }

    const rawLinks: Array<{ source: string; target: string }> = [];
    const seenEdge = new Set<string>();

    for (const n of visibleNotes) {
      if (!isMarkdownPath(n.rel_path)) continue;
      for (const target of n.links) {
        const keyFull = target.toLowerCase();
        const keyNoExt = target.replace(/\.md$/i, '').toLowerCase();
        const resolved = lookup.get(keyFull) ?? lookup.get(keyNoExt);
        const targetId = resolved ?? `ghost:${target.trim()}`;

        if (resolved && !nodeMap.has(resolved)) {
          const linkedMeta = visibleNotes.find((m) => m.rel_path === resolved);
          if (linkedMeta) {
            nodeMap.set(resolved, {
              id: resolved,
              label: linkedMeta.title,
              shortLabel: truncateLabel(linkedMeta.title),
              relPath: resolved,
              folder: rootFolderOf(resolved),
              exists: true,
              isConflict: linkedMeta.is_conflict,
              degree: 0,
              snippet: linkedMeta.snippet,
            });
          }
        } else if (!resolved && !nodeMap.has(targetId)) {
          const cleanLabel = target.trim();
          nodeMap.set(targetId, {
            id: targetId,
            label: cleanLabel,
            shortLabel: truncateLabel(cleanLabel),
            relPath: null,
            folder: '',
            exists: false,
            isConflict: false,
            degree: 0,
            snippet: '',
          });
        }

        if (targetId === n.rel_path) continue;
        const edgeKey = `${n.rel_path}->${targetId}`;
        if (!seenEdge.has(edgeKey)) {
          seenEdge.add(edgeKey);
          rawLinks.push({ source: n.rel_path, target: targetId });
          const srcNode = nodeMap.get(n.rel_path);
          const dstNode = nodeMap.get(targetId);
          if (srcNode) srcNode.degree += 1;
          if (dstNode) dstNode.degree += 1;
        }
      }
    }

    const q = filterText.trim().toLowerCase();
    let nodesList = Array.from(nodeMap.values());
    if (!showOrphans) {
      nodesList = nodesList.filter((n) => n.degree > 0);
    }
    if (q) {
      nodesList = nodesList.filter((n) => n.label.toLowerCase().includes(q));
    }

    const keptIds = new Set(nodesList.map((n) => n.id));
    const linksList: GraphLink[] = rawLinks.filter(
      (l) => keptIds.has(l.source) && keptIds.has(l.target)
    );

    const neighbors = new Map<string, Set<string>>();
    for (const l of linksList) {
      const s = getEndpointId(l.source);
      const t = getEndpointId(l.target);
      if (!neighbors.has(s)) neighbors.set(s, new Set());
      if (!neighbors.has(t)) neighbors.set(t, new Set());
      neighbors.get(s)!.add(t);
      neighbors.get(t)!.add(s);
    }

    const foldersSet = new Set<string>();
    for (const n of nodesList) {
      if (n.exists) foldersSet.add(n.folder);
    }
    const legend = Array.from(foldersSet).sort((a, b) => {
      if (a === '') return 1;
      if (b === '') return -1;
      return a.localeCompare(b, 'ru');
    });

    const mapById = new Map<string, GraphNode>();
    for (const n of nodesList) mapById.set(n.id, n);

    // Сортировка по степени (degree desc) для приоритетной отрисовки подписей в LOD anti-overlap
    const sortedForLabels = nodesList.slice().sort((a, b) => b.degree - a.degree);

    return {
      graphData: { nodes: nodesList, links: linksList },
      neighborMap: neighbors,
      nodeById: mapById,
      folderLegend: legend,
      prioritizedNodes: sortedForLabels,
    };
  }, [notes, filterText, showOrphans]);

  const neighborMapRef = useRef(neighborMap);
  const nodeByIdRef = useRef(nodeById);
  const prioritizedNodesRef = useRef(prioritizedNodes);
  neighborMapRef.current = neighborMap;
  nodeByIdRef.current = nodeById;
  prioritizedNodesRef.current = prioritizedNodes;

  // Настройка силы отталкивания только при смене набора данных графа (без перезапуска на hover/click)
  useEffect(() => {
    hasAutoFittedRef.current = false;
    setEngineSettled(false);
    const fg = fgRef.current;
    if (fg) {
      const count = graphData.nodes.length;
      const chargeStrength = count > 800 ? -45 : count > 200 ? -90 : -165;
      const charge = fg.d3Force('charge') as { strength?: (s: number) => void } | undefined;
      charge?.strength?.(chargeStrength);
    }
  }, [graphData]);

  const handleEngineStop = useCallback(() => {
    setEngineSettled(true);
    if (!hasAutoFittedRef.current) {
      hasAutoFittedRef.current = true;
      fgRef.current?.zoomToFit(320, isMobile ? 36 : 64);
    }
  }, [isMobile]);

  const selectedNode = selectedNodeId ? nodeById.get(selectedNodeId) ?? null : null;

  // Загружаем первые 3 строки текста для карточки предпросмотра
  useEffect(() => {
    if (!selectedNode) {
      setPreviewLines([]);
      return;
    }
    if (!selectedNode.relPath) {
      setPreviewLines(['Заметка ещё не создана. Нажмите кнопку ниже, чтобы создать и открыть её.']);
      return;
    }
    if (!isMarkdownPath(selectedNode.relPath)) {
      setPreviewLines([selectedNode.snippet || 'Документ хранилища']);
      return;
    }
    let cancelled = false;
    void invoke<string>('read_note', { relPath: selectedNode.relPath })
      .then((content) => {
        if (cancelled) return;
        const lines = extractPreviewLines(content);
        setPreviewLines(lines.length > 0 ? lines : [selectedNode.snippet || 'Пустая заметка']);
      })
      .catch(() => {
        if (!cancelled) {
          setPreviewLines(selectedNode.snippet ? [selectedNode.snippet] : []);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedNode]);

  const handleZoomIn = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    playTick();
    fg.zoom(fg.zoom() * 1.45, 240);
  }, []);

  const handleZoomOut = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    playTick();
    fg.zoom(Math.max(0.15, fg.zoom() / 1.45), 240);
  }, []);

  const handleFit = useCallback(() => {
    playTick();
    fgRef.current?.zoomToFit(320, isMobile ? 36 : 64);
  }, [isMobile]);

  const handleHover = useCallback((node: GraphNode | null) => {
    const nextId = node ? node.id : null;
    if (hoveredIdRef.current !== nextId) {
      hoveredIdRef.current = nextId;
    }
  }, []);

  const openNodeInEditor = useCallback(
    (node: GraphNode) => {
      playPop();
      if (node.relPath) {
        void openNote(node.relPath);
      } else {
        void openNoteByWikiLink(node.label);
      }
    },
    [openNote, openNoteByWikiLink]
  );

  const handleNodeClick = useCallback(
    (node: GraphNode) => {
      const now = Date.now();
      const prev = lastClickRef.current;
      if (prev && prev.id === node.id && now - prev.at < 320) {
        lastClickRef.current = null;
        openNodeInEditor(node);
        return;
      }
      lastClickRef.current = { id: node.id, at: now };
      playPop();
      setSelectedNodeId(node.id);
    },
    [openNodeInEditor]
  );

  const handleBackgroundClick = useCallback(() => {
    setSelectedNodeId(null);
  }, []);

  const linkWidthAccessor = useCallback((link: GraphLink) => {
    const focusId = hoveredIdRef.current ?? selectedNodeIdRef.current;
    if (!focusId) return 0.9;
    const s = getEndpointId(link.source);
    const t = getEndpointId(link.target);
    return s === focusId || t === focusId ? 1.8 : 0.5;
  }, []);

  const linkColorAccessor = useCallback((link: GraphLink) => {
    const pal = paletteRef.current;
    const focusId = hoveredIdRef.current ?? selectedNodeIdRef.current;
    const s = getEndpointId(link.source);
    const t = getEndpointId(link.target);
    if (focusId) {
      if (s === focusId || t === focusId) {
        const focusNode = nodeByIdRef.current.get(focusId);
        const color = focusNode?.exists
          ? getFolderColor(focusNode.folder, pal.isDark)
          : pal.accentBlue;
        return hexToRgba(color, pal.isDark ? 0.72 : 0.62);
      }
      return pal.isDark ? 'rgba(196, 199, 197, 0.05)' : 'rgba(68, 71, 70, 0.05)';
    }
    return pal.isDark ? 'rgba(196, 199, 197, 0.14)' : 'rgba(68, 71, 70, 0.14)';
  }, []);

  // Отрисовка только точек узлов (без текста — текст рисуется с LOD и collision culling в onRenderFramePost)
  const renderNodeObject = useCallback(
    (node: GraphNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const pal = paletteRef.current;
      const focusId = hoveredIdRef.current ?? selectedNodeIdRef.current;
      const isFocused = node.id === focusId;
      const isNeighbor = focusId
        ? neighborMapRef.current.get(focusId)?.has(node.id) ?? false
        : false;
      const isActiveTab = node.relPath !== null && node.relPath === activeTabPathRef.current;
      const isDimmed = Boolean(focusId) && !isFocused && !isNeighbor;

      const nodeColor = node.isConflict
        ? '#F59E0B'
        : node.exists
        ? getFolderColor(node.folder, pal.isDark)
        : pal.textMuted;

      const baseRadius = Math.min(8.5, 3.2 + Math.sqrt(node.degree) * 1.35);
      const radius = isFocused ? baseRadius * 1.25 : baseRadius;

      ctx.save();
      if (isDimmed) {
        ctx.globalAlpha = 0.16;
      }

      // Спокойный статичный ореол только для выделенного/активного узла
      if (isFocused || isActiveTab) {
        const glowRadius = radius * 2.6;
        const grad = ctx.createRadialGradient(x, y, radius * 0.4, x, y, glowRadius);
        grad.addColorStop(0, hexToRgba(nodeColor, pal.isDark ? 0.36 : 0.24));
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.beginPath();
        ctx.arc(x, y, glowRadius, 0, Math.PI * 2, false);
        ctx.fillStyle = grad;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2, false);
      ctx.fillStyle = nodeColor;
      if (!isFocused && !isNeighbor && !isActiveTab && !isDimmed) {
        ctx.globalAlpha = node.exists ? 0.85 : 0.4;
      }
      ctx.fill();

      if (isFocused) {
        ctx.lineWidth = 1.4 / Math.max(globalScale, 0.7);
        ctx.strokeStyle = pal.isDark ? '#FFFFFF' : '#1F1F1F';
        ctx.stroke();
      }

      ctx.restore();
    },
    []
  );

  // Умный LOD подписей + строгое anti-overlap (Collision Culling) в порядке приоритета
  const renderLabelsPost = useCallback(
    (ctx: CanvasRenderingContext2D, globalScale: number) => {
      const pal = paletteRef.current;
      const focusId = hoveredIdRef.current ?? selectedNodeIdRef.current;
      const neighbors = focusId ? neighborMapRef.current.get(focusId) : undefined;
      const showGeneral = globalScale >= LOD_LABEL_MIN_SCALE;

      if (!showGeneral && !focusId) return;

      const lodAlpha = showGeneral
        ? Math.min(1, Math.max(0, (globalScale - LOD_LABEL_MIN_SCALE) / (LOD_LABEL_FULL_SCALE - LOD_LABEL_MIN_SCALE)))
        : 0;

      // Ограничиваем размер шрифта в мировых координатах: Math.min(13 / globalScale, 6)
      const worldFontSize = Math.min(13 / globalScale, 6);
      const padWorld = LABEL_PAD_PX / globalScale;
      const placedBoxes: BBox[] = [];

      const drawCandidate = (node: GraphNode, alpha: number, emphasize: boolean) => {
        if (alpha <= 0.02 || node.x === undefined || node.y === undefined) return;
        const x = node.x;
        const y = node.y;
        const baseRadius = Math.min(8.5, 3.2 + Math.sqrt(node.degree) * 1.35);
        const radius = emphasize ? baseRadius * 1.25 : baseRadius;

        ctx.font = `${emphasize ? '600 ' : '500 '}${worldFontSize}px "Plus Jakarta Sans", "Segoe UI Variable", sans-serif`;
        const text = node.shortLabel;
        const textWidth = ctx.measureText(text).width;
        const textHeight = worldFontSize * 1.25;
        const labelTop = y + radius + 3 / globalScale;

        const box: BBox = {
          minX: x - textWidth / 2 - padWorld,
          minY: labelTop - padWorld,
          maxX: x + textWidth / 2 + padWorld,
          maxY: labelTop + textHeight + padWorld,
        };

        for (let i = 0; i < placedBoxes.length; i += 1) {
          if (boxesOverlap(box, placedBoxes[i])) return;
        }
        placedBoxes.push(box);

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = emphasize
          ? node.exists
            ? getFolderColor(node.folder, pal.isDark)
            : pal.accentBlue
          : !node.exists
          ? pal.textMuted
          : pal.textPrimary;
        ctx.fillText(text, x, labelTop);
        ctx.restore();
      };

      // Приоритет 1: узел под курсором / выбранный узел
      if (focusId) {
        const focusNode = nodeByIdRef.current.get(focusId);
        if (focusNode) {
          drawCandidate(focusNode, 1, true);
        }
        // Приоритет 2: ближайшие соседи узла под курсором
        if (neighbors && neighbors.size > 0) {
          const neighborNodes: GraphNode[] = [];
          neighbors.forEach((id) => {
            const n = nodeByIdRef.current.get(id);
            if (n) neighborNodes.push(n);
          });
          neighborNodes.sort((a, b) => b.degree - a.degree);
          for (const n of neighborNodes) {
            drawCandidate(n, 0.92, false);
          }
        }
      }

      // Приоритет 3: остальные узлы (только при приближении globalScale >= 1.35, от хабов к периферии)
      if (showGeneral && lodAlpha > 0.02) {
        const list = prioritizedNodesRef.current;
        for (let i = 0; i < list.length; i += 1) {
          const n = list[i];
          if (n.id === focusId) continue;
          if (neighbors?.has(n.id)) continue;
          const dimFactor = focusId ? 0.28 : 0.88;
          drawCandidate(n, lodAlpha * dimFactor, false);
        }
      }
    },
    []
  );

  const selectedNeighbors = useMemo(() => {
    if (!selectedNode) return [];
    const ids = neighborMap.get(selectedNode.id);
    if (!ids) return [];
    return Array.from(ids)
      .map((id) => nodeById.get(id))
      .filter((n): n is GraphNode => Boolean(n))
      .slice(0, 8);
  }, [selectedNode, neighborMap, nodeById]);

  return (
    <div
      ref={containerRef}
      data-graph-nodes={graphData.nodes.length}
      data-graph-links={graphData.links.length}
      data-graph-settled={engineSettled ? 'true' : 'false'}
      className="relative h-full w-full touch-none overflow-hidden bg-canvas"
    >
      {/* Парящая pill-панель управления графом */}
      <div className="absolute left-3 right-3 top-3 z-10 flex flex-wrap items-center gap-1.5 rounded-[22px] bg-surface/90 px-3 py-2 text-[12.5px] shadow-float backdrop-blur-md sm:left-4 sm:right-auto sm:top-4 sm:max-w-[calc(100%-32px)] sm:gap-2 sm:px-3.5 lg:rounded-full">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-elevated px-3 py-1 sm:flex-none">
          <Search className="h-3.5 w-3.5 shrink-0 text-fg-3" />
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Поиск узлов…"
            className="w-full bg-transparent text-[14px] text-fg outline-none placeholder:text-fg-3 sm:w-32 sm:text-[12.5px]"
          />
        </div>

        <label className="hidden cursor-pointer select-none items-center gap-2 rounded-full px-2.5 py-1 text-fg-2 transition-colors hover:bg-elevated hover:text-fg sm:flex">
          <input
            type="checkbox"
            checked={showOrphans}
            onChange={(e) => {
              playTick();
              setShowOrphans(e.target.checked);
            }}
            className="h-3.5 w-3.5 accent-[var(--accent-blue)]"
          />
          <span>Изолированные</span>
        </label>

        <div className="hidden h-4 w-px bg-line sm:block" />

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={handleZoomOut}
            aria-label="Уменьшить масштаб"
            title="Уменьшить"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-elevated text-fg-2 transition hover:bg-active hover:text-fg active:scale-90 sm:h-7 sm:w-7"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleZoomIn}
            aria-label="Увеличить масштаб"
            title="Увеличить"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-elevated text-fg-2 transition hover:bg-active hover:text-fg active:scale-90 sm:h-7 sm:w-7"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFit}
            title="Вписать граф в экран"
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-pill px-3 text-[12px] font-medium text-pill-fg transition hover:brightness-110 active:scale-95 sm:h-7"
          >
            <Maximize2 className="h-3 w-3" />
            Вписать
          </button>
        </div>

        <span className="hidden pl-1 font-mono text-[11.5px] text-fg-3 sm:inline">
          Точек: {graphData.nodes.length} · Связей: {graphData.links.length}
        </span>
      </div>

      {/* Легенда папок внизу слева */}
      {folderLegend.length > 0 && (
        <div className="pointer-events-none absolute bottom-4 left-4 z-10 hidden flex-wrap items-center gap-3 rounded-full bg-surface/85 px-3.5 py-1.5 text-[11.5px] text-fg-2 shadow-float backdrop-blur-md sm:flex">
          {folderLegend.map((folder) => (
            <span key={folder || '__root__'} className="inline-flex items-center gap-1.5">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: getFolderColor(folder, palette.isDark) }}
              />
              <span>{folder || 'Корень'}</span>
            </span>
          ))}
        </div>
      )}

      {/* Карточка предпросмотра при тапе/клике на узел (на мобильном — Bottom Sheet) */}
      <AnimatePresence>
        {selectedNode && (
          <motion.div
            key={selectedNode.id}
            variants={isMobile ? undefined : MODAL_VARIANTS}
            initial={isMobile ? { y: '100%', opacity: 0.9 } : 'hidden'}
            animate={isMobile ? { y: 0, opacity: 1 } : 'visible'}
            exit={isMobile ? { y: '100%', opacity: 0.9 } : 'exit'}
            transition={isMobile ? { duration: 0.26, ease: M3_EMPHASIZED_EASE } : undefined}
            role="dialog"
            aria-label="Предпросмотр заметки"
            style={
              isMobile
                ? { paddingBottom: 'max(env(safe-area-inset-bottom), 16px)' }
                : undefined
            }
            className={
              isMobile
                ? 'absolute inset-x-0 bottom-0 z-20 max-h-[65%] overflow-y-auto rounded-t-[24px] border-t border-line bg-elevated/95 px-5 pt-2.5 shadow-modal backdrop-blur-md'
                : 'absolute right-4 top-[74px] z-20 w-[316px] rounded-[22px] border border-line bg-elevated/90 p-5 shadow-modal backdrop-blur-md'
            }
          >
            {isMobile && (
              <div className="mb-2.5 flex justify-center">
                <div className="h-1 w-10 rounded-full bg-fg-3/40" />
              </div>
            )}
            <div className="flex items-start justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-1 text-[11.5px] font-medium text-fg-2">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{
                    backgroundColor: selectedNode.exists
                      ? getFolderColor(selectedNode.folder, palette.isDark)
                      : palette.textMuted,
                  }}
                />
                <Folder className="h-3 w-3 text-fg-3" />
                <span>
                  {selectedNode.folder || (selectedNode.exists ? 'Корень' : 'Новая заметка')}
                </span>
              </div>
              <button
                type="button"
                aria-label="Закрыть предпросмотр"
                onClick={() => setSelectedNodeId(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-fg-3 transition hover:bg-active hover:text-fg sm:h-7 sm:w-7"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <h3 className="mt-2.5 text-[17px] font-semibold leading-snug tracking-tight text-fg sm:mt-3">
              {selectedNode.label}
            </h3>

            {/* Первые 3 строки текста */}
            <div className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-fg-2 sm:mt-2.5">
              {previewLines.slice(0, 3).map((line, i) => (
                <p key={i} className="line-clamp-2">
                  {line}
                </p>
              ))}
            </div>

            {/* Список связей */}
            {selectedNeighbors.length > 0 && (
              <div className="mt-3.5 sm:mt-4">
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-fg-3">
                  <Link2 className="h-3 w-3" />
                  Связи · {selectedNeighbors.length}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedNeighbors.map((neighbor) => (
                    <button
                      key={neighbor.id}
                      type="button"
                      onClick={() => {
                        playTick();
                        setSelectedNodeId(neighbor.id);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-1 text-[11.5px] text-fg-2 transition hover:bg-active hover:text-fg"
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          backgroundColor: neighbor.exists
                            ? getFolderColor(neighbor.folder, palette.isDark)
                            : palette.textMuted,
                        }}
                      />
                      <span className="max-w-[120px] truncate">{neighbor.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => openNodeInEditor(selectedNode)}
              className="mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-pill px-4 text-[14px] font-medium text-pill-fg outline-none transition-[filter,transform] duration-200 hover:brightness-110 active:scale-[0.98] sm:h-10 sm:text-[13.5px]"
            >
              <span>{selectedNode.exists ? 'Открыть' : 'Создать и открыть'}</span>
              <ArrowUpRight className="h-4 w-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <ForceGraph2D
        ref={fgRef}
        width={size.width}
        height={size.height}
        graphData={graphData}
        backgroundColor={palette.canvasBg}
        nodeId="id"
        nodeLabel={() => ''}
        d3AlphaDecay={0.045}
        d3VelocityDecay={0.35}
        cooldownTicks={160}
        cooldownTime={2500}
        autoPauseRedraw={true}
        enableNodeDrag={false}
        onEngineStop={handleEngineStop}
        onBackgroundClick={handleBackgroundClick}
        linkWidth={linkWidthAccessor}
        linkColor={linkColorAccessor}
        linkDirectionalArrowLength={0}
        onNodeHover={handleHover}
        onNodeClick={handleNodeClick}
        nodeCanvasObject={renderNodeObject}
        onRenderFramePost={renderLabelsPost}
      />
    </div>
  );
}
