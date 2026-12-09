import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Minus, Plus, RotateCcw, X } from 'lucide-react';
import { BACKDROP_VARIANTS, M3_EMPHASIZED_EASE } from '../../styles/motion';

export interface LightboxImage {
  url: string;
  alt: string;
}

export function ImageLightbox({
  image,
  onClose,
}: {
  image: LightboxImage | null;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    if (image) setZoom(1);
  }, [image]);

  useEffect(() => {
    if (!image) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)));
      if (e.key === '-') setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [image, onClose]);

  return (
    <AnimatePresence>
      {image && (
        <motion.div
          key="lightbox-backdrop"
          variants={BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={onClose}
          role="dialog"
          aria-label="Просмотр изображения"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 p-4 backdrop-blur-md"
        >
          {/* Верхняя панель управления зумом */}
          <div
            onClick={(e) => e.stopPropagation()}
            className="fixed top-4 z-10 flex items-center gap-1.5 rounded-full bg-elevated/90 px-3 py-1.5 shadow-modal backdrop-blur-md"
          >
            <button
              type="button"
              aria-label="Уменьшить"
              onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition hover:bg-active hover:text-fg"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span className="min-w-[46px] text-center font-mono text-[12px] text-fg">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="Увеличить"
              onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition hover:bg-active hover:text-fg"
            >
              <Plus className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label="Сбросить масштаб"
              onClick={() => setZoom(1)}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition hover:bg-active hover:text-fg"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <div className="mx-1 h-4 w-px bg-line" />
            <button
              type="button"
              aria-label="Закрыть просмотр"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition hover:bg-active hover:text-fg"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <motion.img
            src={image.url}
            alt={image.alt}
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: zoom }}
            exit={{ opacity: 0, scale: 0.94 }}
            transition={{ duration: 0.22, ease: M3_EMPHASIZED_EASE }}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={() => setZoom((z) => (z > 1 ? 1 : 2))}
            onWheel={(e) => {
              e.stopPropagation();
              setZoom((z) =>
                Math.max(0.5, Math.min(3, +(z + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2)))
              );
            }}
            className="max-h-[84dvh] max-w-[92vw] cursor-zoom-out rounded-[16px] object-contain shadow-modal"
          />

          {image.alt && (
            <div className="fixed bottom-4 max-w-[85vw] truncate rounded-full bg-elevated/85 px-4 py-1.5 text-[12.5px] text-fg-2 backdrop-blur-md">
              {image.alt}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
