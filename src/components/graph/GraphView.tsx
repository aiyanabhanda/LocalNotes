import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import ForceGraph2D, { type ForceGraphMethods } from 'react-force-graph-2d';
import {
  ArrowUpRight,
  Check,
  Eye,
  Filter,
  FolderInput,
  Grid2x2,
  List,
  Lock,
  Minus,
  Pin,
  Plus,
  Search,
  Shuffle,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { isHiddenPath, isMarkdownPath } from '../../lib/paths';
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
  textPrimary: string;
  textMuted: string;
}

const LABEL_PAD_PX = 5;
const MAX_LABEL_CHARS = 22;
const TRANSPARENT_BG = 'rgba(0,0,0,0)';
const EMPTY_NODE_LABEL = () => '';

function truncateLabel(text: string): string {
  if (text.length <= MAX_LABEL_CHARS) return text;
  return `${text.slice(0, MAX_LABEL_CHARS)}…`;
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
  const renameItem = useAppStore((s) => s.renameItem);
  const deleteItem = useAppStore((s) => s.deleteItem);
  const setQuickSwitcherOpen = useAppStore((s) => s.setQuickSwitcherOpen);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<ForceGraphMethods<GraphNode, GraphLink> | undefined>(undefined);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [filterText, setFilterText] = useState('');
  const [showOrphans, setShowOrphans] = useState(true);
  const [showGrid, setShowGrid] = useState(false);
  const [showLabels, setShowLabels] = useState(true);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pinnedIds, setPinnedIds] = useState<Record<string, boolean>>({});
  const [lockedIds, setLockedIds] = useState<Record<string, boolean>>({});
  const [movingNode, setMovingNode] = useState(false);
  const [movePathInput, setMovePathInput] = useState('');

  const lastClickRef = useRef<{ id: string; at: number } | null>(null);
  const hasInitialFitRef = useRef(false);
  const hoveredRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const searchRef = useRef<string>('');
  const showLabelsRef = useRef<boolean>(showLabels);
  const pinnedRef = useRef<Record<string, boolean>>(pinnedIds);
  const lockedRef = useRef<Record<string, boolean>>(lockedIds);
  const activeTabPathRef = useRef<string | null>(activeTabPath);
  const openNoteRef = useRef(openNote);
  const openNoteByWikiLinkRef = useRef(openNoteByWikiLink);

  openNoteRef.current = openNote;
  openNoteByWikiLinkRef.current = openNoteByWikiLink;
  selectedRef.current = selectedNodeId;
  activeTabPathRef.current = activeTabPath;
  searchRef.current = filterText.trim().toLowerCase();
  showLabelsRef.current = showLabels;
  pinnedRef.current = pinnedIds;
  lockedRef.current = lockedIds;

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
      textPrimary: isDark ? '#F2F4F8' : '#16181D',
      textMuted: isDark ? '#9CA3AF' : '#6E7480',
    };
  }, [theme]);

  const themeColorsRef = useRef<ThemePalette>(themeColors);
  themeColorsRef.current = themeColors;

  const requestStaticRepaint = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    const k = fg.zoom();
    if (typeof k === 'number' && Number.isFinite(k)) {
      fg.zoom(k, 0);
    }
  }, []);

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

  useEffect(() => {
    containerRef.current?.setAttribute('data-graph-settled', 'false');
    const fg = fgRef.current;
    if (fg) {
      const count = graphData.nodes.length;
      const chargeStrength = count > 800 ? -45 : count > 200 ? -90 : -180;
      const charge = fg.d3Force('charge') as { strength?: (s: number) => void } | undefined;
      charge?.strength?.(chargeStrength);
    }
  }, [graphData]);

  useEffect(() => {
    requestStaticRepaint();
  }, [theme, selectedNodeId, filterText, activeTabPath, showLabels, pinnedIds, lockedIds, requestStaticRepaint]);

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
      fgRef.current?.zoomToFit(0, 72);
    }
  }, []);

  const handleNodeDrag = useCallback((node: GraphNode) => {
    if (lockedRef.current[node.id]) return;
    if (typeof node.x === 'number' && Number.isFinite(node.x)) node.fx = node.x;
    if (typeof node.y === 'number' && Number.isFinite(node.y)) node.fy = node.y;
  }, []);

  const handleNodeDragEnd = useCallback((node: GraphNode) => {
    if (typeof node.x === 'number' && Number.isFinite(node.x)) node.fx = node.x;
    if (typeof node.y === 'number' && Number.isFinite(node.y)) node.fy = node.y;
  }, []);

  const selectedNode = selectedNodeId ? nodeById.get(selectedNodeId) ?? null : null;

  useEffect(() => {
    setMovingNode(false);
    setMovePathInput(selectedNode?.relPath ?? '');
  }, [selectedNode?.id, selectedNode?.relPath]);

  const handleZoomIn = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    playTick();
    fg.zoom(fg.zoom() * 1.4, 220);
  }, []);

  const handleZoomOut = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    playTick();
    fg.zoom(Math.max(0.15, fg.zoom() / 1.4), 220);
  }, []);

  const handleFit = useCallback(() => {
    playTick();
    fgRef.current?.zoomToFit(280, 72);
  }, []);

  const handleShuffleLayout = useCallback(() => {
    playPop();
    const nodesList = graphDataRef.current.nodes;
    for (let i = 0; i < nodesList.length; i += 1) {
      const n = nodesList[i];
      if (!lockedRef.current[n.id] && !pinnedRef.current[n.id]) {
        n.fx = undefined;
        n.fy = undefined;
      }
    }
    fgRef.current?.d3ReheatSimulation();
    window.setTimeout(() => {
      fgRef.current?.zoomToFit(320, 72);
    }, 350);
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
      setLegendOpen(false);
      setSettingsOpen(false);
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
    setLegendOpen(false);
    setSettingsOpen(false);
  }, []);

  const handleCommitMove = async () => {
    if (!selectedNode?.relPath) return;
    const next = movePathInput.trim().replace(/^\/+|\/+$/g, '');
    setMovingNode(false);
    if (!next || next === selectedNode.relPath) return;
    const normalized = next.endsWith('.md') ? next : `${next}.md`;
    try {
      await renameItem(selectedNode.relPath, normalized);
      setSelectedNodeId(null);
      toast.success('Заметка перемещена');
    } catch (err) {
      toast.error(`Не удалось переместить: ${String(err)}`);
    }
  };

  const handleDeleteSelected = async () => {
    if (!selectedNode?.relPath) return;
    playTick();
    try {
      const title = selectedNode.label;
      await deleteItem(selectedNode.relPath);
      setSelectedNodeId(null);
      toast.success(`Удалено в корзину: ${title}`);
    } catch (err) {
      toast.error(`Не удалось удалить: ${String(err)}`);
    }
  };

  const linkWidthAccessor = useCallback((link: GraphLink) => {
    const focusId = hoveredRef.current ?? selectedRef.current;
    if (!focusId) return 0.85;
    const s = getEndpointId(link.source);
    const t = getEndpointId(link.target);
    return s === focusId || t === focusId ? 1.35 : 0.5;
  }, []);

  const linkColorAccessor = useCallback((link: GraphLink) => {
    const pal = themeColorsRef.current;
    const focusId = hoveredRef.current ?? selectedRef.current;
    const q = searchRef.current;
    const s = getEndpointId(link.source);
    const t = getEndpointId(link.target);

    if (focusId) {
      if (s === focusId || t === focusId) {
        return pal.isDark ? 'rgba(255, 255, 255, 0.38)' : 'rgba(22, 24, 29, 0.36)';
      }
      return pal.isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(22, 24, 29, 0.05)';
    }

    if (q) {
      const srcNode = nodeByIdRef.current.get(s);
      const dstNode = nodeByIdRef.current.get(t);
      const match =
        (srcNode?.label.toLowerCase().includes(q) ?? false) ||
        (dstNode?.label.toLowerCase().includes(q) ?? false);
      return match
        ? pal.isDark
          ? 'rgba(255, 255, 255, 0.34)'
          : 'rgba(22, 24, 29, 0.30)'
        : pal.isDark
        ? 'rgba(255, 255, 255, 0.04)'
        : 'rgba(22, 24, 29, 0.04)';
    }

    return pal.isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(22, 24, 29, 0.14)';
  }, []);

  // Мягкие матовые серебристо-белые сферы с нежным радиальным свечением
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
      const isPinned = Boolean(pinnedRef.current[node.id] || lockedRef.current[node.id]);
      const isDimmed =
        (Boolean(focusId) && !isFocused && !isNeighbor) ||
        (Boolean(q) && !isSearchMatch && !isFocused);

      const baseRadius = Math.min(7.8, 3.6 + Math.sqrt(node.degree) * 1.15);
      const isHighlighted = isFocused || isActiveTab || isSearchMatch;
      const radius = isHighlighted ? baseRadius * 1.28 : baseRadius;

      ctx.save();
      if (isDimmed) {
        ctx.globalAlpha = 0.20;
      }

      // Нежное радиальное свечение вокруг каждой сферы (ярче для активного узла)
      const glowRadius = radius * (isHighlighted ? 3.2 : 2.3);
      const halo = ctx.createRadialGradient(x, y, radius * 0.35, x, y, glowRadius);
      if (pal.isDark) {
        halo.addColorStop(
          0,
          node.isConflict
            ? 'rgba(245, 194, 107, 0.34)'
            : isHighlighted
            ? 'rgba(242, 244, 248, 0.42)'
            : 'rgba(220, 226, 238, 0.18)'
        );
        halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else {
        halo.addColorStop(
          0,
          isHighlighted ? 'rgba(76, 93, 138, 0.28)' : 'rgba(76, 93, 138, 0.12)'
        );
        halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      }
      ctx.beginPath();
      ctx.arc(x, y, glowRadius, 0, Math.PI * 2, false);
      ctx.fillStyle = halo;
      ctx.fill();

      // Объёмная матовая серебристо-белая сфера
      const sphereGrad = ctx.createRadialGradient(
        x - radius * 0.32,
        y - radius * 0.32,
        radius * 0.12,
        x,
        y,
        radius
      );
      if (pal.isDark) {
        if (node.isConflict) {
          sphereGrad.addColorStop(0, '#FDE6B6');
          sphereGrad.addColorStop(1, '#C49A52');
        } else if (!node.exists) {
          sphereGrad.addColorStop(0, 'rgba(180, 186, 198, 0.55)');
          sphereGrad.addColorStop(1, 'rgba(110, 116, 128, 0.35)');
        } else if (isHighlighted) {
          sphereGrad.addColorStop(0, '#FFFFFF');
          sphereGrad.addColorStop(0.65, '#DCE2EE');
          sphereGrad.addColorStop(1, '#9EA7BA');
        } else {
          sphereGrad.addColorStop(0, '#E8ECF4');
          sphereGrad.addColorStop(0.6, '#B8C0CE');
          sphereGrad.addColorStop(1, '#788092');
        }
      } else {
        if (!node.exists) {
          sphereGrad.addColorStop(0, 'rgba(148, 163, 184, 0.55)');
          sphereGrad.addColorStop(1, 'rgba(100, 116, 139, 0.35)');
        } else if (isHighlighted) {
          sphereGrad.addColorStop(0, '#6B7EA8');
          sphereGrad.addColorStop(1, '#2D3A58');
        } else {
          sphereGrad.addColorStop(0, '#8A95A8');
          sphereGrad.addColorStop(1, '#4B5565');
        }
      }

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2, false);
      ctx.fillStyle = sphereGrad;
      ctx.fill();

      // Тончайший specular-контур на активном или закреплённом узле
      if (isHighlighted || isPinned) {
        ctx.lineWidth = (isHighlighted ? 1.25 : 0.9) / Math.max(globalScale, 0.7);
        ctx.strokeStyle = pal.isDark
          ? isHighlighted
            ? 'rgba(255, 255, 255, 0.85)'
            : 'rgba(255, 255, 255, 0.45)'
          : 'rgba(22, 24, 29, 0.55)';
        ctx.stroke();
      }

      ctx.restore();
    },
    []
  );

  // Чистые подписи под узлами без рамок + collision culling
  const renderLabelsPost = useCallback((ctx: CanvasRenderingContext2D, globalScale: number) => {
    if (!showLabelsRef.current) return;
    const pal = themeColorsRef.current;
    const focusId = hoveredRef.current ?? selectedRef.current;
    const q = searchRef.current;
    const neighbors = focusId ? neighborMapRef.current.get(focusId) : undefined;
    const totalNodes = prioritizedNodesRef.current.length;
    const minScale = totalNodes <= 80 ? 0.35 : 1.15;
    const fullScale = totalNodes <= 80 ? 0.75 : 2.0;
    const showGeneral = globalScale >= minScale;

    if (!showGeneral && !focusId && !q) return;

    const lodAlpha = showGeneral
      ? Math.min(1, Math.max(0, (globalScale - minScale) / Math.max(0.1, fullScale - minScale)))
      : 0;

    const worldFontSize = Math.min(11.5 / globalScale, 5.4);
    const padWorld = LABEL_PAD_PX / globalScale;
    const placedBoxes: BBox[] = [];

    const drawCandidate = (node: GraphNode, alpha: number, emphasize: boolean) => {
      if (alpha <= 0.02 || node.x === undefined || node.y === undefined) return;
      const x = node.x;
      const y = node.y;
      const baseRadius = Math.min(7.8, 3.6 + Math.sqrt(node.degree) * 1.15);
      const radius = emphasize ? baseRadius * 1.28 : baseRadius;

      ctx.font = `${emphasize ? '600 ' : '400 '}${worldFontSize}px "Plus Jakarta Sans", "Segoe UI Variable", sans-serif`;
      const text = node.shortLabel;
      const textWidth = ctx.measureText(text).width;
      const textHeight = worldFontSize * 1.25;
      const labelTop = y + radius + 4 / globalScale;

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
      ctx.fillStyle = !node.exists ? pal.textMuted : pal.textPrimary;
      ctx.fillText(text, x, labelTop);
      ctx.restore();
    };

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

    if (showGeneral && lodAlpha > 0.02) {
      const list = prioritizedNodesRef.current;
      for (let i = 0; i < list.length; i += 1) {
        const n = list[i];
        if (n.id === focusId) continue;
        if (neighbors?.has(n.id)) continue;
        const dimFactor = focusId || q ? 0.25 : 0.85;
        drawCandidate(n, lodAlpha * dimFactor, false);
      }
    }
  }, []);

  const isSelectedPinned = selectedNode ? Boolean(pinnedIds[selectedNode.id]) : false;
  const isSelectedLocked = selectedNode ? Boolean(lockedIds[selectedNode.id]) : false;

  return (
    <div
      ref={containerRef}
      data-graph-nodes={graphData.nodes.length}
      data-graph-links={graphData.links.length}
      data-graph-settled="false"
      className="relative h-full w-full touch-none overflow-hidden bg-transparent"
    >
      {/* Опциональная тонкая сетка (переключается из Lines & Grids / настроек) */}
      {showGrid && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              theme === 'dark'
                ? 'linear-gradient(to right, rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.045) 1px, transparent 1px)'
                : 'linear-gradient(to right, rgba(15,23,42,0.055) 1px, transparent 1px), linear-gradient(to bottom, rgba(15,23,42,0.055) 1px, transparent 1px)',
            backgroundSize: '36px 36px',
          }}
        />
      )}

      {/* Плавающая единая стеклянная капсула управления под шапкой */}
      <div className="glass-card absolute left-3 right-3 top-2.5 z-10 flex items-center gap-1.5 rounded-full px-2.5 py-1.5 sm:left-4 sm:right-4 sm:mx-auto sm:max-w-[560px]">
        <div className="flex min-w-0 flex-1 items-center gap-2 pl-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-fg-3" strokeWidth={1.6} />
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Поиск узлов..."
            className="w-full bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-3"
          />
          {filterText && (
            <button
              type="button"
              aria-label="Очистить поиск"
              onClick={() => setFilterText('')}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-fg-3 hover:text-fg"
            >
              <X className="h-3 w-3" strokeWidth={1.6} />
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={handleZoomOut}
            aria-label="Уменьшить масштаб"
            title="Уменьшить"
            className="glass-pill flex h-7 w-7 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.12] hover:text-fg active:scale-90"
          >
            <Minus className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            onClick={handleZoomIn}
            aria-label="Увеличить масштаб"
            title="Увеличить"
            className="glass-pill flex h-7 w-7 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.12] hover:text-fg active:scale-90"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            onClick={handleFit}
            title="Вписать граф в экран"
            className="glass-pill inline-flex h-7 items-center gap-1 rounded-full bg-white/[0.09] px-3 text-[11.5px] font-medium text-fg transition-[background-color,transform] duration-150 hover:bg-white/[0.14] active:scale-[0.97]"
          >
            <ArrowUpRight className="h-3 w-3 text-fg-2" strokeWidth={1.6} />
            <span>Вписать</span>
          </button>
        </div>
      </div>

      {/* Всплывающее стеклянное контекстное меню узла (Popover) */}
      <AnimatePresence>
        {selectedNode && (
          <motion.div
            key={selectedNode.id}
            variants={MODAL_VARIANTS}
            initial="hidden"
            animate="visible"
            exit="exit"
            role="dialog"
            aria-label={`Действия для узла ${selectedNode.label}`}
            className="glass-popover absolute right-3 top-1/2 z-20 w-[224px] -translate-y-1/2 overflow-hidden rounded-[18px] sm:right-5"
          >
            {/* Верхний ряд быстрых иконок: Предпросмотр/Глаз, Пин, Замок */}
            <div className="grid grid-cols-3 border-b border-line px-1 py-1.5">
              <button
                type="button"
                title={selectedNode.exists ? 'Открыть заметку' : 'Создать и открыть'}
                aria-label="Открыть заметку"
                onClick={() => openNodeInEditor(selectedNode)}
                className="flex h-9 items-center justify-center rounded-[12px] text-fg-2 transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
              >
                <Eye className="h-[17px] w-[17px]" strokeWidth={1.6} />
              </button>

              <button
                type="button"
                title={isSelectedPinned ? 'Открепить узел' : 'Закрепить узел'}
                aria-label="Закрепить узел"
                onClick={() => {
                  playTick();
                  setPinnedIds((prev) => ({ ...prev, [selectedNode.id]: !prev[selectedNode.id] }));
                }}
                className={`flex h-9 items-center justify-center rounded-[12px] transition-colors active:scale-90 ${
                  isSelectedPinned
                    ? 'bg-white/[0.12] text-fg'
                    : 'text-fg-2 hover:bg-white/[0.08] hover:text-fg'
                }`}
              >
                <Pin className="h-[16px] w-[16px]" strokeWidth={1.6} />
              </button>

              <button
                type="button"
                title={isSelectedLocked ? 'Разблокировать позицию' : 'Зафиксировать позицию'}
                aria-label="Зафиксировать позицию"
                onClick={() => {
                  playTick();
                  setLockedIds((prev) => ({ ...prev, [selectedNode.id]: !prev[selectedNode.id] }));
                }}
                className={`flex h-9 items-center justify-center rounded-[12px] transition-colors active:scale-90 ${
                  isSelectedLocked
                    ? 'bg-white/[0.12] text-fg'
                    : 'text-fg-2 hover:bg-white/[0.08] hover:text-fg'
                }`}
              >
                {isSelectedLocked ? (
                  <Lock className="h-[16px] w-[16px]" strokeWidth={1.6} />
                ) : (
                  <Unlock className="h-[16px] w-[16px]" strokeWidth={1.6} />
                )}
              </button>
            </div>

            {/* Название выбранного узла (компактная подпись) */}
            <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2">
              <span className="truncate text-[12px] font-medium text-fg">{selectedNode.label}</span>
              <button
                type="button"
                aria-label="Закрыть меню"
                onClick={() => setSelectedNodeId(null)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-fg-3 hover:text-fg"
              >
                <X className="h-3 w-3" strokeWidth={1.6} />
              </button>
            </div>

            {/* Список пунктов с иконками и чистыми отступами */}
            <div className="py-1">
              <button
                type="button"
                title="Найти упоминания заметки"
                onClick={() => {
                  playPop();
                  window.dispatchEvent(
                    new CustomEvent<string>('localnotes:search', { detail: selectedNode.label })
                  );
                  setQuickSwitcherOpen(true);
                }}
                className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-fg-2 transition-colors hover:bg-white/[0.08] hover:text-fg"
              >
                <span className="flex items-center gap-2.5">
                  <Search className="h-4 w-4 text-fg-3" strokeWidth={1.6} />
                  <span>Find in Note</span>
                </span>
                <Search className="h-3.5 w-3.5 text-fg-3/60" strokeWidth={1.6} />
              </button>

              {movingNode && selectedNode.relPath ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleCommitMove();
                  }}
                  className="flex items-center gap-1.5 px-3 py-2"
                >
                  <input
                    autoFocus
                    value={movePathInput}
                    onChange={(e) => setMovePathInput(e.target.value)}
                    placeholder="Папка/Заметка.md"
                    className="h-7 min-w-0 flex-1 rounded-full border border-line bg-black/25 px-2.5 text-[12px] text-fg outline-none focus:border-white/30"
                  />
                  <button
                    type="submit"
                    aria-label="Сохранить путь"
                    className="glass-pill flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fg"
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={1.6} />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  disabled={!selectedNode.relPath}
                  title="Переместить или переименовать заметку"
                  onClick={() => {
                    playTick();
                    setMovingNode(true);
                  }}
                  className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-fg-2 transition-colors hover:bg-white/[0.08] hover:text-fg disabled:opacity-40"
                >
                  <span className="flex items-center gap-2.5">
                    <FolderInput className="h-4 w-4 text-fg-3" strokeWidth={1.6} />
                    <span>Move Note</span>
                  </span>
                  <FolderInput className="h-3.5 w-3.5 text-fg-3/60" strokeWidth={1.6} />
                </button>
              )}

              <button
                type="button"
                title="Переключить сетку на холсте"
                onClick={() => {
                  playTick();
                  setShowGrid((v) => !v);
                }}
                className={`flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left text-[13px] transition-colors hover:bg-white/[0.08] ${
                  showGrid ? 'text-fg' : 'text-fg-2 hover:text-fg'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Grid2x2 className="h-4 w-4 text-fg-3" strokeWidth={1.6} />
                  <span>Lines &amp; Grids</span>
                </span>
                <Grid2x2
                  className={`h-3.5 w-3.5 ${showGrid ? 'text-fg' : 'text-fg-3/60'}`}
                  strokeWidth={1.6}
                />
              </button>
            </div>

            {/* Разделитель + Delete */}
            <div className="border-t border-line py-1">
              <button
                type="button"
                disabled={!selectedNode.relPath}
                title="Удалить заметку в корзину"
                onClick={() => void handleDeleteSelected()}
                className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-fg-2 transition-colors hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
              >
                <span className="flex items-center gap-2.5">
                  <Trash2 className="h-4 w-4" strokeWidth={1.6} />
                  <span>Delete</span>
                </span>
                <Trash2 className="h-3.5 w-3.5 opacity-60" strokeWidth={1.6} />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Всплывающий список / легенда (кнопка слева внизу) */}
      <AnimatePresence>
        {legendOpen && (
          <motion.div
            key="graph-legend-popover"
            initial={{ opacity: 0, y: 10, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.96 }}
            transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
            className="glass-popover absolute bottom-14 left-3 z-20 max-h-[260px] w-[230px] overflow-y-auto rounded-[18px] p-3"
          >
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-fg-3">
                Узлы · {graphData.nodes.length}
              </span>
              <span className="font-mono text-[10.5px] text-fg-3">
                Связей: {graphData.links.length}
              </span>
            </div>
            {folderLegend.length > 0 && (
              <div className="mb-2.5 flex flex-wrap gap-1 px-1">
                {folderLegend.map((f) => (
                  <span
                    key={f || '__root__'}
                    className="glass-pill rounded-full px-2 py-0.5 text-[10.5px] text-fg-2"
                  >
                    {f || 'Корень'}
                  </span>
                ))}
              </div>
            )}
            <div className="space-y-0.5">
              {prioritizedNodes.slice(0, 24).map((node) => (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => {
                    playTick();
                    setSelectedNodeId(node.id);
                    setLegendOpen(false);
                    if (typeof node.x === 'number' && typeof node.y === 'number') {
                      fgRef.current?.centerAt(node.x, node.y, 350);
                    }
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-[12px] text-fg-2 transition-colors hover:bg-white/[0.08] hover:text-fg"
                >
                  <span className="truncate">{node.label}</span>
                  <span className="shrink-0 font-mono text-[10.5px] text-fg-3">{node.degree}</span>
                </button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Всплывающие настройки графа (кнопка справа внизу) */}
      <AnimatePresence>
        {settingsOpen && (
          <motion.div
            key="graph-settings-popover"
            initial={{ opacity: 0, y: 10, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.96 }}
            transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
            className="glass-popover absolute bottom-14 right-3 z-20 w-[220px] rounded-[18px] p-3"
          >
            <div className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-fg-3">
              Настройки графа
            </div>
            <div className="space-y-1 text-[12.5px]">
              <label className="flex cursor-pointer items-center justify-between rounded-[10px] px-2 py-1.5 text-fg-2 hover:bg-white/[0.06] hover:text-fg">
                <span>Изолированные узлы</span>
                <input
                  type="checkbox"
                  checked={showOrphans}
                  onChange={(e) => {
                    playTick();
                    setShowOrphans(e.target.checked);
                  }}
                  className="h-3.5 w-3.5 accent-[var(--accent-blue)]"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between rounded-[10px] px-2 py-1.5 text-fg-2 hover:bg-white/[0.06] hover:text-fg">
                <span>Подписи узлов</span>
                <input
                  type="checkbox"
                  checked={showLabels}
                  onChange={(e) => {
                    playTick();
                    setShowLabels(e.target.checked);
                  }}
                  className="h-3.5 w-3.5 accent-[var(--accent-blue)]"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between rounded-[10px] px-2 py-1.5 text-fg-2 hover:bg-white/[0.06] hover:text-fg">
                <span>Сетка холста</span>
                <input
                  type="checkbox"
                  checked={showGrid}
                  onChange={(e) => {
                    playTick();
                    setShowGrid(e.target.checked);
                  }}
                  className="h-3.5 w-3.5 accent-[var(--accent-blue)]"
                />
              </label>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Нижняя панель инструментов графа (над статус-баром) */}
      <div className="pointer-events-none absolute inset-x-3 bottom-3 z-10 flex items-center justify-between sm:inset-x-4">
        {/* Слева: круглая стеклянная кнопка списка/легенды */}
        <button
          type="button"
          aria-label="Список узлов и легенда"
          title="Список узлов и легенда"
          onClick={() => {
            playTick();
            setSettingsOpen(false);
            setLegendOpen((v) => !v);
          }}
          className={`glass-card pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full outline-none transition-[background-color,color,transform] duration-150 active:scale-90 ${
            legendOpen ? 'bg-white/[0.14] text-fg' : 'text-fg-2 hover:text-fg'
          }`}
        >
          <List className="h-[17px] w-[17px]" strokeWidth={1.6} />
        </button>

        {/* Справа: компактная стеклянная капсула с 3 иконками (фильтр, перемешать, настройки) */}
        <div className="glass-card pointer-events-auto flex h-9 items-center gap-0.5 rounded-full px-1">
          <button
            type="button"
            aria-label={showOrphans ? 'Скрыть изолированные узлы' : 'Показать все узлы'}
            title={showOrphans ? 'Скрыть изолированные узлы' : 'Показать все узлы'}
            onClick={() => {
              playTick();
              setShowOrphans((v) => !v);
            }}
            className={`flex h-7 w-8 items-center justify-center rounded-full transition-colors active:scale-90 ${
              !showOrphans ? 'bg-white/[0.14] text-fg' : 'text-fg-2 hover:bg-white/[0.08] hover:text-fg'
            }`}
          >
            <Filter className="h-[15px] w-[15px]" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            aria-label="Перестроить граф"
            title="Перестроить граф"
            onClick={handleShuffleLayout}
            className="flex h-7 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
          >
            <Shuffle className="h-[15px] w-[15px]" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            aria-label="Настройки графа"
            title="Настройки графа"
            onClick={() => {
              playTick();
              setLegendOpen(false);
              setSettingsOpen((v) => !v);
            }}
            className={`flex h-7 w-8 items-center justify-center rounded-full transition-colors active:scale-90 ${
              settingsOpen ? 'bg-white/[0.14] text-fg' : 'text-fg-2 hover:bg-white/[0.08] hover:text-fg'
            }`}
          >
            <SlidersHorizontal className="h-[15px] w-[15px]" strokeWidth={1.6} />
          </button>
        </div>
      </div>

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
