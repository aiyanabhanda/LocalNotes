import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  fx?: number;
  fy?: number;
}

interface GraphLink {
  source: string | GraphNode;
  target: string | GraphNode;
}

interface GraphDataBundle {
  nodes: GraphNode[];
  links: GraphLink[];
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface ThemePalette {
  isDark: boolean;
  accentBlue: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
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
const TRANSPARENT_BG = 'rgba(0,0,0,0)';
const EMPTY_NODE_LABEL = () => '';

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

interface MemoForceGraphProps {
  fgRef: React.MutableRefObject<ForceGraphMethods<GraphNode, GraphLink> | undefined>;
  width: number;
  height: number;
  graphData: GraphDataBundle;
  onEngineStop: () => void;
  onBackgroundClick: () => void;
  linkWidth: (link: GraphLink) => number;
  linkColor: (link: GraphLink) => string;
  onNodeHover: (node: GraphNode | null) => void;
  onNodeClick: (node: GraphNode) => void;
  onNodeDrag: (node: GraphNode) => void;
  onNodeDragEnd: (node: GraphNode) => void;
  nodeCanvasObject: (node: GraphNode, ctx: CanvasRenderingContext2D, globalScale: number) => void;
  onRenderFramePost: (ctx: CanvasRenderingContext2D, globalScale: number) => void;
}

/**
 * Изолированная обёртка React.memo вокруг ForceGraph2D:
 * открытие предпросмотра, выбор узла, поиск или смена темы НЕ вызывают ре-рендер движка.
 */
const MemoizedForceGraph = React.memo(function MemoizedForceGraph({
  fgRef,
  width,
  height,
  graphData,
  onEngineStop,
  onBackgroundClick,
  linkWidth,
  linkColor,
  onNodeHover,
  onNodeClick,
  onNodeDrag,
  onNodeDragEnd,
  nodeCanvasObject,
  onRenderFramePost,
}: MemoForceGraphProps) {
  return (
    <ForceGraph2D
      ref={fgRef}
      width={width}
      height={height}
      graphData={graphData}
      backgroundColor={TRANSPARENT_BG}
      nodeId="id"
      nodeLabel={EMPTY_NODE_LABEL}
      d3AlphaDecay={0.06}
      d3VelocityDecay={0.4}
      warmupTicks={60}
      cooldownTicks={120}
      cooldownTime={1800}
      autoPauseRedraw={true}
      enableNodeDrag={true}
      onEngineStop={onEngineStop}
      onBackgroundClick={onBackgroundClick}
      linkWidth={linkWidth}
      linkColor={linkColor}
      linkDirectionalArrowLength={0}
      onNodeHover={onNodeHover}
      onNodeClick={onNodeClick}
      onNodeDrag={onNodeDrag}
      onNodeDragEnd={onNodeDragEnd}
      nodeCanvasObject={nodeCanvasObject}
      onRenderFramePost={onRenderFramePost}
    />
  );
});

export function GraphView() {
  const notes = useAppStore((s) => s.notes);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
  const theme = useAppStore((s) => s.theme);
  const openNote = useAppStore((s) => s.openNote);
  const openNoteByWikiLink = useAppStore((s) => s.openNoteByWikiLink);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<ForceGraphMethods<GraphNode, GraphLink> | undefined>(undefined);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [filterText, setFilterText] = useState('');
  const [showOrphans, setShowOrphans] = useState(true);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [previewLines, setPreviewLines] = useState<string[]>([]);

  const lastClickRef = useRef<{ id: string; at: number } | null>(null);
  const hasInitialFitRef = useRef(false);
  const hoveredRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const searchRef = useRef<string>('');
  const activeTabPathRef = useRef<string | null>(activeTabPath);
  const openNoteRef = useRef(openNote);
  const openNoteByWikiLinkRef = useRef(openNoteByWikiLink);
  const isMobile = useIsMobile();

  openNoteRef.current = openNote;
  openNoteByWikiLinkRef.current = openNoteByWikiLink;
  selectedRef.current = selectedNodeId;
  activeTabPathRef.current = activeTabPath;
  searchRef.current = filterText.trim().toLowerCase();

  // Точный замер размеров до первого рендера ForceGraph2D + игнор мелких колебаний < 2px
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setSize({
        width: Math.max(240, Math.floor(rect.width)),
        height: Math.max(240, Math.floor(rect.height)),
      });
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(240, Math.floor(entry.contentRect.width));
        const h = Math.max(240, Math.floor(entry.contentRect.height));
        setSize((prev) => {
          if (prev && Math.abs(prev.width - w) < 2 && Math.abs(prev.height - h) < 2) {
            return prev;
          }
          return { width: w, height: h };
        });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const themeColors = useMemo<ThemePalette>(() => {
    const isDark = theme === 'dark';
    return {
      isDark,
      accentBlue: readCssVar('--accent-blue', isDark ? '#A8C7FA' : '#0B57D0'),
      textPrimary: readCssVar('--text-primary', isDark ? '#E3E3E3' : '#1F1F1F'),
      textSecondary: readCssVar('--text-secondary', isDark ? '#C4C7C5' : '#444746'),
      textMuted: readCssVar('--text-muted', isDark ? '#8E918F' : '#747775'),
    };
  }, [theme]);

  const themeColorsRef = useRef<ThemePalette>(themeColors);
  themeColorsRef.current = themeColors;

  // Однократная статичная перерисовка canvas без перезапуска d3-симуляции и без сдвига камеры
  const requestStaticRepaint = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    const k = fg.zoom();
    if (typeof k === 'number' && Number.isFinite(k)) {
      fg.zoom(k, 0);
    }
  }, []);

  // 1) Вычисляем сырую топологию и детерминированную строковую подпись topologyKey
  const rawTopology = useMemo(() => {
    const visibleNotes = notes.filter((n) => !isHiddenPath(n.rel_path));
    const lookup = new Map<string, string>();
    const metaByPath = new Map<string, (typeof visibleNotes)[number]>();
    for (const n of visibleNotes) {
      metaByPath.set(n.rel_path, n);
      lookup.set(n.rel_path.toLowerCase(), n.rel_path);
      lookup.set(n.rel_path.replace(/\.md$/i, '').toLowerCase(), n.rel_path);
      if (!lookup.has(n.title.toLowerCase())) {
        lookup.set(n.title.toLowerCase(), n.rel_path);
      }
    }

    const nodeMap = new Map<string, GraphNode>();
    for (const n of visibleNotes) {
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
          const linkedMeta = metaByPath.get(resolved);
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

    let nodesList = Array.from(nodeMap.values());
    if (!showOrphans) {
      nodesList = nodesList.filter((n) => n.degree > 0);
    }

    const keptIds = new Set(nodesList.map((n) => n.id));
    const linksList = rawLinks.filter((l) => keptIds.has(l.source) && keptIds.has(l.target));

    const sortedNodeIds = nodesList.map((n) => n.id).sort();
    const sortedEdgeKeys = linksList.map((l) => `${l.source}->${l.target}`).sort();
    const topologyKey = `${showOrphans ? '1' : '0'}|N:${sortedNodeIds.join('\u0001')}|E:${sortedEdgeKeys.join('\u0001')}`;

    return {
      topologyKey,
      nodesList,
      linksList,
    };
  }, [notes, showOrphans]);

  const rawTopologyRef = useRef(rawTopology);
  rawTopologyRef.current = rawTopology;

  // 2) Замороженный объект graphData, зависящий ИСКЛЮЧИТЕЛЬНО от topologyKey.
  //    При реальной смене структуры переносит (x, y) сохранившихся узлов, чтобы не «взрывать» граф из (0,0).
  const prevGraphDataRef = useRef<GraphDataBundle>({ nodes: [], links: [] });

  const { graphData, neighborMap, nodeById, folderLegend, prioritizedNodes } = useMemo(() => {
    const prevCoords = new Map<string, { x: number; y: number }>();
    for (const prev of prevGraphDataRef.current.nodes) {
      if (
        typeof prev.x === 'number' &&
        Number.isFinite(prev.x) &&
        typeof prev.y === 'number' &&
        Number.isFinite(prev.y)
      ) {
        prevCoords.set(prev.id, { x: prev.x, y: prev.y });
      }
    }

    const snap = rawTopologyRef.current;
    const nodesList: GraphNode[] = snap.nodesList.map((n) => {
      const saved = prevCoords.get(n.id);
      if (saved) {
        return { ...n, x: saved.x, y: saved.y };
      }
      return { ...n };
    });

    const linksList: GraphLink[] = snap.linksList.map((l) => ({
      source: l.source,
      target: l.target,
    }));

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

    const sortedForLabels = nodesList.slice().sort((a, b) => b.degree - a.degree);
    const nextBundle: GraphDataBundle = { nodes: nodesList, links: linksList };
    prevGraphDataRef.current = nextBundle;

    return {
      graphData: nextBundle,
      neighborMap: neighbors,
      nodeById: mapById,
      folderLegend: legend,
      prioritizedNodes: sortedForLabels,
    };
    // Намеренно зависим ТОЛЬКО от topologyKey!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawTopology.topologyKey]);

  const graphDataRef = useRef(graphData);
  const neighborMapRef = useRef(neighborMap);
  const nodeByIdRef = useRef(nodeById);
  const prioritizedNodesRef = useRef(prioritizedNodes);
  graphDataRef.current = graphData;
  neighborMapRef.current = neighborMap;
  nodeByIdRef.current = nodeById;
  prioritizedNodesRef.current = prioritizedNodes;

  // Обновляем только метаданные (название/сниппет/флаг конфликта) in-place, не меняя ссылки graphData
  useEffect(() => {
    let dirty = false;
    for (const fresh of rawTopology.nodesList) {
      const existing = nodeByIdRef.current.get(fresh.id);
      if (!existing) continue;
      if (
        existing.label !== fresh.label ||
        existing.snippet !== fresh.snippet ||
        existing.isConflict !== fresh.isConflict
      ) {
        existing.label = fresh.label;
        existing.shortLabel = fresh.shortLabel;
        existing.snippet = fresh.snippet;
        existing.isConflict = fresh.isConflict;
        dirty = true;
      }
    }
    if (dirty) {
      requestStaticRepaint();
    }
  }, [rawTopology.nodesList, requestStaticRepaint]);

  // Настройка силы отталкивания при смене топологии (без вызова d3ReheatSimulation и без сброса камеры)
  useEffect(() => {
    containerRef.current?.setAttribute('data-graph-settled', 'false');
    const fg = fgRef.current;
    if (fg) {
      const count = graphData.nodes.length;
      const chargeStrength = count > 800 ? -45 : count > 200 ? -90 : -165;
      const charge = fg.d3Force('charge') as { strength?: (s: number) => void } | undefined;
      charge?.strength?.(chargeStrength);
    }
  }, [graphData]);

  // Перерисовываем 1 статичный кадр при смене темы, выделенного узла, поиска или активной вкладки
  useEffect(() => {
    requestStaticRepaint();
  }, [theme, selectedNodeId, filterText, activeTabPath, requestStaticRepaint]);

  // Замораживаем координаты всех узлов после стабилизации; первичный zoomToFit(0, 60) — СТРОГО ОДИН РАЗ
  const handleEngineStop = useCallback(() => {
    const nodesList = graphDataRef.current.nodes;
    for (let i = 0; i < nodesList.length; i += 1) {
      const n = nodesList[i];
      if (typeof n.x === 'number' && Number.isFinite(n.x)) n.fx = n.x;
      if (typeof n.y === 'number' && Number.isFinite(n.y)) n.fy = n.y;
    }
    containerRef.current?.setAttribute('data-graph-settled', 'true');
    if (!hasInitialFitRef.current) {
      hasInitialFitRef.current = true;
      fgRef.current?.zoomToFit(0, 60);
    }
  }, []);

  const handleNodeDrag = useCallback((node: GraphNode) => {
    if (typeof node.x === 'number' && Number.isFinite(node.x)) node.fx = node.x;
    if (typeof node.y === 'number' && Number.isFinite(node.y)) node.fy = node.y;
  }, []);

  const handleNodeDragEnd = useCallback((node: GraphNode) => {
    if (typeof node.x === 'number' && Number.isFinite(node.x)) node.fx = node.x;
    if (typeof node.y === 'number' && Number.isFinite(node.y)) node.fy = node.y;
  }, []);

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
    fg.zoom(fg.zoom() * 1.45, 220);
  }, []);

  const handleZoomOut = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    playTick();
    fg.zoom(Math.max(0.15, fg.zoom() / 1.45), 220);
  }, []);

  const handleFit = useCallback(() => {
    playTick();
    fgRef.current?.zoomToFit(280, 60);
  }, []);

  const handleHover = useCallback(
    (node: GraphNode | null) => {
      const nextId = node ? node.id : null;
      if (hoveredRef.current !== nextId) {
        hoveredRef.current = nextId;
        requestStaticRepaint();
      }
    },
    [requestStaticRepaint]
  );

  const openNodeInEditor = useCallback((node: GraphNode) => {
    playPop();
    if (node.relPath) {
      void openNoteRef.current(node.relPath);
    } else {
      void openNoteByWikiLinkRef.current(node.label);
    }
  }, []);

  const handleNodeClick = useCallback(
    (node: GraphNode) => {
      const now = performance.now();
      const prev = lastClickRef.current;
      if (prev && prev.id === node.id && now - prev.at < 320) {
        lastClickRef.current = null;
        openNodeInEditor(node);
        return;
      }
      lastClickRef.current = { id: node.id, at: now };
      playPop();
      selectedRef.current = node.id;
      setSelectedNodeId(node.id);
    },
    [openNodeInEditor]
  );

  const handleBackgroundClick = useCallback(() => {
    if (selectedRef.current !== null) {
      selectedRef.current = null;
      setSelectedNodeId(null);
    }
  }, []);

  const linkWidthAccessor = useCallback((link: GraphLink) => {
    const focusId = hoveredRef.current ?? selectedRef.current;
    if (!focusId) return 0.9;
    const s = getEndpointId(link.source);
    const t = getEndpointId(link.target);
    return s === focusId || t === focusId ? 1.8 : 0.5;
  }, []);

  const linkColorAccessor = useCallback((link: GraphLink) => {
    const pal = themeColorsRef.current;
    const focusId = hoveredRef.current ?? selectedRef.current;
    const q = searchRef.current;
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

    if (q) {
      const srcNode = nodeByIdRef.current.get(s);
      const dstNode = nodeByIdRef.current.get(t);
      const match =
        (srcNode?.label.toLowerCase().includes(q) ?? false) ||
        (dstNode?.label.toLowerCase().includes(q) ?? false);
      return match
        ? pal.isDark
          ? 'rgba(168, 199, 250, 0.35)'
          : 'rgba(11, 87, 208, 0.32)'
        : pal.isDark
        ? 'rgba(196, 199, 197, 0.04)'
        : 'rgba(68, 71, 70, 0.04)';
    }

    return pal.isDark ? 'rgba(196, 199, 197, 0.14)' : 'rgba(68, 71, 70, 0.14)';
  }, []);

  // Отрисовка только точек узлов (0 анимаций по времени, только чтение refs)
  const renderNodeObject = useCallback(
    (node: GraphNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const pal = themeColorsRef.current;
      const focusId = hoveredRef.current ?? selectedRef.current;
      const q = searchRef.current;
      const isFocused = node.id === focusId;
      const isNeighbor = focusId
        ? neighborMapRef.current.get(focusId)?.has(node.id) ?? false
        : false;
      const isSearchMatch = q ? node.label.toLowerCase().includes(q) : false;
      const isActiveTab = node.relPath !== null && node.relPath === activeTabPathRef.current;
      const isDimmed =
        (Boolean(focusId) && !isFocused && !isNeighbor) ||
        (Boolean(q) && !isSearchMatch && !isFocused);

      const nodeColor = node.isConflict
        ? '#F59E0B'
        : node.exists
        ? getFolderColor(node.folder, pal.isDark)
        : pal.textMuted;

      const baseRadius = Math.min(8.5, 3.2 + Math.sqrt(node.degree) * 1.35);
      const radius = isFocused || isSearchMatch ? baseRadius * 1.25 : baseRadius;

      ctx.save();
      if (isDimmed) {
        ctx.globalAlpha = 0.14;
      }

      if (isFocused || isActiveTab || isSearchMatch) {
        const glowRadius = radius * 2.5;
        const grad = ctx.createRadialGradient(x, y, radius * 0.4, x, y, glowRadius);
        grad.addColorStop(0, hexToRgba(nodeColor, pal.isDark ? 0.34 : 0.24));
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.beginPath();
        ctx.arc(x, y, glowRadius, 0, Math.PI * 2, false);
        ctx.fillStyle = grad;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2, false);
      ctx.fillStyle = nodeColor;
      if (!isFocused && !isNeighbor && !isActiveTab && !isSearchMatch && !isDimmed) {
        ctx.globalAlpha = node.exists ? 0.85 : 0.4;
      }
      ctx.fill();

      if (isFocused || isSearchMatch) {
        ctx.lineWidth = 1.4 / Math.max(globalScale, 0.7);
        ctx.strokeStyle = pal.isDark ? '#FFFFFF' : '#1F1F1F';
        ctx.stroke();
      }

      ctx.restore();
    },
    []
  );

  // Умный LOD подписей + collision culling без перекрытия текста
  const renderLabelsPost = useCallback((ctx: CanvasRenderingContext2D, globalScale: number) => {
    const pal = themeColorsRef.current;
    const focusId = hoveredRef.current ?? selectedRef.current;
    const q = searchRef.current;
    const neighbors = focusId ? neighborMapRef.current.get(focusId) : undefined;
    const showGeneral = globalScale >= LOD_LABEL_MIN_SCALE;

    if (!showGeneral && !focusId && !q) return;

    const lodAlpha = showGeneral
      ? Math.min(
          1,
          Math.max(
            0,
            (globalScale - LOD_LABEL_MIN_SCALE) / (LOD_LABEL_FULL_SCALE - LOD_LABEL_MIN_SCALE)
          )
        )
      : 0;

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

    // Приоритет 1: узел под курсором / выбранный узел и его ближайшие соседи
    if (focusId) {
      const focusNode = nodeByIdRef.current.get(focusId);
      if (focusNode) {
        drawCandidate(focusNode, 1, true);
      }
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

    // Приоритет 2: совпадения поиска (без перезапуска графа)
    if (q) {
      const list = prioritizedNodesRef.current;
      for (let i = 0; i < list.length; i += 1) {
        const n = list[i];
        if (n.id === focusId) continue;
        if (n.label.toLowerCase().includes(q)) {
          drawCandidate(n, 0.98, true);
        }
      }
    }

    // Приоритет 3: остальные узлы при приближении globalScale >= 1.35
    if (showGeneral && lodAlpha > 0.02) {
      const list = prioritizedNodesRef.current;
      for (let i = 0; i < list.length; i += 1) {
        const n = list[i];
        if (n.id === focusId) continue;
        if (neighbors?.has(n.id)) continue;
        const dimFactor = focusId || q ? 0.25 : 0.88;
        drawCandidate(n, lodAlpha * dimFactor, false);
      }
    }
  }, []);

  const matchedCount = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return null;
    let c = 0;
    for (const n of graphData.nodes) {
      if (n.label.toLowerCase().includes(q)) c += 1;
    }
    return c;
  }, [filterText, graphData.nodes]);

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
      data-graph-settled="false"
      className="relative h-full w-full touch-none overflow-hidden bg-canvas"
    >
      {/* Парящая pill-панель управления графом */}
      <div className="absolute left-3 right-3 top-3 z-10 flex flex-wrap items-center gap-1.5 rounded-[22px] bg-surface/95 px-3 py-2 text-[12.5px] shadow-float sm:left-4 sm:right-auto sm:top-4 sm:max-w-[calc(100%-32px)] sm:gap-2 sm:px-3.5 lg:rounded-full">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-elevated px-3 py-1 sm:flex-none">
          <Search className="h-3.5 w-3.5 shrink-0 text-fg-3" />
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Поиск узлов…"
            className="w-full bg-transparent text-[14px] text-fg outline-none placeholder:text-fg-3 sm:w-32 sm:text-[12.5px]"
          />
          {filterText && (
            <button
              type="button"
              aria-label="Очистить поиск"
              onClick={() => setFilterText('')}
              className="text-fg-3 hover:text-fg"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <label className="hidden cursor-pointer select-none items-center gap-2 rounded-full px-2.5 py-1 text-fg-2 hover:bg-elevated hover:text-fg sm:flex">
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
            className="flex h-8 w-8 items-center justify-center rounded-full bg-elevated text-fg-2 hover:bg-active hover:text-fg active:scale-90 sm:h-7 sm:w-7"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleZoomIn}
            aria-label="Увеличить масштаб"
            title="Увеличить"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-elevated text-fg-2 hover:bg-active hover:text-fg active:scale-90 sm:h-7 sm:w-7"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFit}
            title="Вписать граф в экран"
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-pill px-3 text-[12px] font-medium text-pill-fg hover:brightness-110 active:scale-95 sm:h-7"
          >
            <Maximize2 className="h-3 w-3" />
            Вписать
          </button>
        </div>

        <span className="hidden pl-1 font-mono text-[11.5px] text-fg-3 sm:inline">
          {matchedCount !== null
            ? `Найдено: ${matchedCount} из ${graphData.nodes.length}`
            : `Точек: ${graphData.nodes.length} · Связей: ${graphData.links.length}`}
        </span>
      </div>

      {/* Легенда папок внизу слева */}
      {folderLegend.length > 0 && (
        <div className="pointer-events-none absolute bottom-4 left-4 z-10 hidden flex-wrap items-center gap-3 rounded-full bg-surface/90 px-3.5 py-1.5 text-[11.5px] text-fg-2 shadow-float sm:flex">
          {folderLegend.map((folder) => (
            <span key={folder || '__root__'} className="inline-flex items-center gap-1.5">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: getFolderColor(folder, themeColors.isDark) }}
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
            transition={isMobile ? { duration: 0.24, ease: M3_EMPHASIZED_EASE } : undefined}
            role="dialog"
            aria-label="Предпросмотр заметки"
            style={
              isMobile
                ? { paddingBottom: 'max(env(safe-area-inset-bottom), 16px)' }
                : undefined
            }
            className={
              isMobile
                ? 'absolute inset-x-0 bottom-0 z-20 max-h-[65%] overflow-y-auto rounded-t-[24px] border-t border-line bg-elevated px-5 pt-2.5 shadow-modal'
                : 'absolute right-4 top-[74px] z-20 w-[316px] rounded-[22px] border border-line bg-elevated/95 p-5 shadow-modal'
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
                      ? getFolderColor(selectedNode.folder, themeColors.isDark)
                      : themeColors.textMuted,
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
                className="flex h-8 w-8 items-center justify-center rounded-full text-fg-3 hover:bg-active hover:text-fg sm:h-7 sm:w-7"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <h3 className="mt-2.5 text-[17px] font-semibold leading-snug tracking-tight text-fg sm:mt-3">
              {selectedNode.label}
            </h3>

            <div className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-fg-2 sm:mt-2.5">
              {previewLines.slice(0, 3).map((line, i) => (
                <p key={i} className="line-clamp-2">
                  {line}
                </p>
              ))}
            </div>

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
                      className="inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-1 text-[11.5px] text-fg-2 hover:bg-active hover:text-fg"
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          backgroundColor: neighbor.exists
                            ? getFolderColor(neighbor.folder, themeColors.isDark)
                            : themeColors.textMuted,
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
              className="mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-pill px-4 text-[14px] font-medium text-pill-fg outline-none hover:brightness-110 active:scale-[0.98] sm:h-10 sm:text-[13.5px]"
            >
              <span>{selectedNode.exists ? 'Открыть' : 'Создать и открыть'}</span>
              <ArrowUpRight className="h-4 w-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {size && (
        <MemoizedForceGraph
          fgRef={fgRef}
          width={size.width}
          height={size.height}
          graphData={graphData}
          onEngineStop={handleEngineStop}
          onBackgroundClick={handleBackgroundClick}
          linkWidth={linkWidthAccessor}
          linkColor={linkColorAccessor}
          onNodeHover={handleHover}
          onNodeClick={handleNodeClick}
          onNodeDrag={handleNodeDrag}
          onNodeDragEnd={handleNodeDragEnd}
          nodeCanvasObject={renderNodeObject}
          onRenderFramePost={renderLabelsPost}
        />
      )}
    </div>
  );
}
