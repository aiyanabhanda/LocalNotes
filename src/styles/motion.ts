import type { Transition, Variants } from 'framer-motion';

/**
 * Material 3 «Emphasized» + Framer Motion.
 * Анимируем только GPU-свойства (transform / opacity); исключение —
 * ширина панелей, где она необходима для перекомпоновки.
 */

/** Фирменное шелковистое замедление Google / Gemini. */
export const M3_EMPHASIZED_EASE: [number, number, number, number] = [0.05, 0.7, 0.1, 1.0];

/** Перелетающая плашка layoutId: табы, сайдбар, переключатели. */
export const SPRING_SNAPPY: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 34,
  mass: 0.8,
};

/** Сайдбар ↔ mini-rail и выезд правой панели. */
export const SPRING_PANEL: Transition = {
  type: 'spring',
  stiffness: 320,
  damping: 32,
  mass: 0.9,
};

/** Модальные окна: scale 0.96 / y 10 → 1 / 0 за 240 мс. */
export const MODAL_VARIANTS: Variants = {
  hidden: { opacity: 0, scale: 0.96, y: 10 },
  visible: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: { duration: 0.24, ease: M3_EMPHASIZED_EASE },
  },
  exit: {
    opacity: 0,
    scale: 0.97,
    y: 6,
    transition: { duration: 0.16, ease: M3_EMPHASIZED_EASE },
  },
};

/** Затемнение + blur подложки модалки. */
export const BACKDROP_VARIANTS: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.24, ease: M3_EMPHASIZED_EASE } },
  exit: { opacity: 0, transition: { duration: 0.16, ease: M3_EMPHASIZED_EASE } },
};

/** Каскадное появление списков (QuickSwitcher, Backlinks). */
export const LIST_STAGGER: Variants = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.03, delayChildren: 0.04 } },
  exit: {},
};

export const LIST_ITEM: Variants = {
  hidden: { opacity: 0, y: 8 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.28, ease: M3_EMPHASIZED_EASE },
  },
  exit: { opacity: 0, transition: { duration: 0.1 } },
};

/** Мягкое появление блока (онбординг, секции). */
export const FADE_UP: Variants = {
  hidden: { opacity: 0, y: 16 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.5, ease: M3_EMPHASIZED_EASE },
  },
};

export const FADE_UP_STAGGER: Variants = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.09, delayChildren: 0.1 } },
};
