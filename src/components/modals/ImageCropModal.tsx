import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Crop, RotateCcw, X } from 'lucide-react';
import { BACKDROP_VARIANTS, MODAL_VARIANTS } from '../../styles/motion';
import { playPop, playTick } from '../../utils/sound';

export interface CropRequest {
  relPath: string;
  imageUrl: string;
  from: number;
  to: number;
  width?: number;
}

interface CropRect {
  /** Normalized 0..1 coordinates relative to image dimensions */
  x: number;
  y: number;
  w: number;
  h: number;
}

type AspectPreset = { id: string; label: string; ratio: number | null };

const ASPECT_PRESETS: AspectPreset[] = [
  { id: 'free', label: 'Свободно', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
];

type DragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se' | null;

export function ImageCropModal({
  request,
  onClose,
  onApply,
}: {
  request: CropRequest | null;
  onClose: () => void;
  onApply: (req: CropRequest, pngBytes: Uint8Array) => Promise<void> | void;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [aspect, setAspect] = useState<number | null>(null);
  const [rect, setRect] = useState<CropRect>({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 });
  const [applying, setApplying] = useState(false);

  const dragRef = useRef<{
    mode: DragMode;
    startX: number;
    startY: number;
    startRect: CropRect;
    stageW: number;
    stageH: number;
  } | null>(null);

  useEffect(() => {
    if (request) {
      setAspect(null);
      setRect({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 });
      setApplying(false);
    }
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request, onClose]);

  const applyAspectPreset = (ratio: number | null) => {
    playTick();
    setAspect(ratio);
    if (!ratio || naturalSize.w <= 0 || naturalSize.h <= 0) {
      return;
    }
    const imgAspect = naturalSize.w / naturalSize.h;
    // Normalized w/h such that (w * naturalW) / (h * naturalH) = ratio => w / h = ratio / imgAspect
    const normRatio = ratio / imgAspect;
    let nextW = 0.82;
    let nextH = nextW / normRatio;
    if (nextH > 0.86) {
      nextH = 0.86;
      nextW = nextH * normRatio;
    }
    if (nextW > 0.86) {
      nextW = 0.86;
      nextH = nextW / normRatio;
    }
    setRect({
      x: Math.max(0, (1 - nextW) / 2),
      y: Math.max(0, (1 - nextH) / 2),
      w: Math.min(1, nextW),
      h: Math.min(1, nextH),
    });
  };

  const beginDrag = (mode: DragMode, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const stage = stageRef.current?.getBoundingClientRect();
    if (!stage || stage.width <= 0 || stage.height <= 0) return;

    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startRect: { ...rect },
      stageW: stage.width,
      stageH: stage.height,
    };

    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = (ev.clientX - d.startX) / d.stageW;
      const dy = (ev.clientY - d.startY) / d.stageH;
      const sr = d.startRect;
      const minSize = 0.1;

      if (d.mode === 'move') {
        const nx = Math.max(0, Math.min(1 - sr.w, sr.x + dx));
        const ny = Math.max(0, Math.min(1 - sr.h, sr.y + dy));
        setRect({ ...sr, x: nx, y: ny });
        return;
      }

      let x1 = sr.x;
      let y1 = sr.y;
      let x2 = sr.x + sr.w;
      let y2 = sr.y + sr.h;

      if (d.mode === 'nw') {
        x1 = Math.max(0, Math.min(x2 - minSize, sr.x + dx));
        y1 = Math.max(0, Math.min(y2 - minSize, sr.y + dy));
      } else if (d.mode === 'ne') {
        x2 = Math.min(1, Math.max(x1 + minSize, sr.x + sr.w + dx));
        y1 = Math.max(0, Math.min(y2 - minSize, sr.y + dy));
      } else if (d.mode === 'sw') {
        x1 = Math.max(0, Math.min(x2 - minSize, sr.x + dx));
        y2 = Math.min(1, Math.max(y1 + minSize, sr.y + sr.h + dy));
      } else if (d.mode === 'se') {
        x2 = Math.min(1, Math.max(x1 + minSize, sr.x + sr.w + dx));
        y2 = Math.min(1, Math.max(y1 + minSize, sr.y + sr.h + dy));
      }

      let w = x2 - x1;
      let h = y2 - y1;

      if (aspect && naturalSize.w > 0 && naturalSize.h > 0) {
        const normRatio = aspect / (naturalSize.w / naturalSize.h);
        h = w / normRatio;
        if (d.mode === 'nw' || d.mode === 'ne') {
          y1 = y2 - h;
          if (y1 < 0) {
            y1 = 0;
            h = y2;
            w = h * normRatio;
            if (d.mode === 'nw') x1 = x2 - w;
          }
        } else {
          if (y1 + h > 1) {
            h = 1 - y1;
            w = h * normRatio;
            if (d.mode === 'sw') x1 = x2 - w;
          }
        }
        if (x1 < 0) {
          x1 = 0;
          w = Math.min(w, 1);
          h = w / normRatio;
        }
        if (x1 + w > 1) {
          w = 1 - x1;
          h = w / normRatio;
        }
      }

      setRect({
        x: Math.max(0, Math.min(1 - minSize, x1)),
        y: Math.max(0, Math.min(1 - minSize, y1)),
        w: Math.max(minSize, Math.min(1 - x1, w)),
        h: Math.max(minSize, Math.min(1 - y1, h)),
      });
    };

    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleConfirm = async () => {
    if (!request || !imgRef.current || applying) return;
    setApplying(true);
    playPop();
    try {
      const img = imgRef.current;
      const sx = Math.round(rect.x * img.naturalWidth);
      const sy = Math.round(rect.y * img.naturalHeight);
      const sw = Math.max(1, Math.round(rect.w * img.naturalWidth));
      const sh = Math.max(1, Math.round(rect.h * img.naturalHeight));

      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas context unavailable');
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to encode PNG'))),
          'image/png'
        );
      });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await onApply(request, bytes);
      onClose();
    } finally {
      setApplying(false);
    }
  };

  const outW = Math.max(1, Math.round(rect.w * naturalSize.w));
  const outH = Math.max(1, Math.round(rect.h * naturalSize.h));

  return (
    <AnimatePresence>
      {request && (
        <motion.div
          key="crop-backdrop"
          variants={BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4 backdrop-blur-md"
        >
          <motion.div
            variants={MODAL_VARIANTS}
            initial="hidden"
            animate="visible"
            exit="exit"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Обрезка изображения"
            className="flex max-h-[92dvh] w-full max-w-[680px] flex-col overflow-hidden rounded-[28px] bg-elevated shadow-modal"
          >
            {/* Шапка */}
            <div className="flex items-center justify-between gap-3 px-6 py-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-pill text-pill-fg">
                  <Crop className="h-4 w-4" />
                </span>
                <div>
                  <h2 className="text-[15.5px] font-semibold tracking-tight text-fg">
                    Обрезка изображения
                  </h2>
                  <p className="font-mono text-[11px] text-fg-3">
                    {naturalSize.w > 0 ? `${outW} × ${outH} px` : request.relPath}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Закрыть"
                onClick={onClose}
                className="flex h-9 w-9 items-center justify-center rounded-full text-fg-3 transition hover:bg-surface hover:text-fg"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Область кропа */}
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-canvas/80 px-6 py-4">
              <div ref={stageRef} className="relative inline-block max-h-[54dvh] select-none">
                <img
                  ref={imgRef}
                  src={request.imageUrl}
                  alt="Предпросмотр обрезки"
                  draggable={false}
                  onLoad={(e) => {
                    const el = e.currentTarget;
                    setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
                  }}
                  className="block max-h-[54dvh] max-w-full rounded-[12px] object-contain"
                />

                {/* Тёмная маска вокруг области обрезки */}
                <div
                  onPointerDown={(e) => beginDrag('move', e)}
                  style={{
                    left: `${rect.x * 100}%`,
                    top: `${rect.y * 100}%`,
                    width: `${rect.w * 100}%`,
                    height: `${rect.h * 100}%`,
                    boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.56)',
                  }}
                  className="absolute cursor-move rounded-[8px] border-2 border-accent"
                >
                  {/* Сетка третей */}
                  <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                    <div className="border-b border-r border-white/25" />
                    <div className="border-b border-r border-white/25" />
                    <div className="border-b border-white/25" />
                    <div className="border-b border-r border-white/25" />
                    <div className="border-b border-r border-white/25" />
                    <div className="border-b border-white/25" />
                    <div className="border-r border-white/25" />
                    <div className="border-r border-white/25" />
                    <div />
                  </div>

                  {/* Угловые ручки */}
                  {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                    <div
                      key={corner}
                      onPointerDown={(e) => beginDrag(corner, e)}
                      className={`absolute h-4 w-4 rounded-full border-2 border-canvas bg-accent shadow-float ${
                        corner === 'nw'
                          ? '-left-2 -top-2 cursor-nwse-resize'
                          : corner === 'ne'
                          ? '-right-2 -top-2 cursor-nesw-resize'
                          : corner === 'sw'
                          ? '-bottom-2 -left-2 cursor-nesw-resize'
                          : '-bottom-2 -right-2 cursor-nwse-resize'
                      }`}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* Панель пресетов и кнопок */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
              <div className="flex flex-wrap items-center gap-1.5">
                {ASPECT_PRESETS.map((p) => {
                  const active = aspect === p.ratio;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyAspectPreset(p.ratio)}
                      className={`h-8 rounded-full px-3 text-[12.5px] font-medium transition ${
                        active
                          ? 'bg-pill text-pill-fg'
                          : 'bg-surface text-fg-2 hover:bg-active hover:text-fg'
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  title="Сбросить рамку"
                  onClick={() => {
                    playTick();
                    setAspect(null);
                    setRect({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 });
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-surface px-3 text-[12.5px] text-fg-2 transition hover:bg-active hover:text-fg"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Сброс
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-9 rounded-full bg-surface px-4 text-[13px] font-medium text-fg-2 transition hover:bg-active hover:text-fg"
                >
                  Отмена
                </button>
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => void handleConfirm()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-pill px-5 text-[13px] font-medium text-pill-fg transition hover:brightness-110 active:scale-95 disabled:opacity-50"
                >
                  <Check className="h-4 w-4" />
                  {applying ? 'Сохранение…' : 'Применить обрезку'}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
