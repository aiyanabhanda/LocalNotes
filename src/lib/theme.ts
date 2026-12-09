import type { MouseEvent as ReactMouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { useAppStore } from '../store/useAppStore';
import { playTick } from '../utils/sound';

type ViewTransitionDoc = Document & {
  startViewTransition?: (updateCallback: () => void) => {
    ready: Promise<void>;
    finished: Promise<void>;
  };
};

/**
 * Переключение темы круговой волной из точки клика (View Transitions API).
 * Если API не поддерживается или включён prefers-reduced-motion — мягкий CSS-переход.
 */
export function toggleThemeSmooth(
  event?: ReactMouseEvent<HTMLElement> | MouseEvent
): void {
  playTick();
  const root = document.documentElement;
  const doc = document as ViewTransitionDoc;
  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const x = event ? event.clientX : window.innerWidth / 2;
  const y = event ? event.clientY : window.innerHeight / 2;
  const endRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y)
  );

  if (typeof doc.startViewTransition === 'function' && !prefersReduced) {
    const transition = doc.startViewTransition(() => {
      flushSync(() => {
        useAppStore.getState().toggleTheme();
      });
    });

    void transition.ready.then(() => {
      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${endRadius}px at ${x}px ${y}px)`,
          ],
        },
        {
          duration: 480,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          pseudoElement: '::view-transition-new(root)',
        }
      );
    });
    return;
  }

  root.classList.add('theme-transition');
  void root.offsetWidth;
  useAppStore.getState().toggleTheme();
  window.setTimeout(() => root.classList.remove('theme-transition'), 480);
}

/** Прочитать CSS-переменную темы (для canvas-графики). */
export function readCssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}
