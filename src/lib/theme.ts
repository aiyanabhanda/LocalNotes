import type { MouseEvent as ReactMouseEvent } from 'react';
import { useAppStore } from '../store/useAppStore';
import { playTick } from '../utils/sound';

/**
 * Мгновенное атомарное переключение темы за 1 кадр (60/120 FPS без рывков на Android WebView и больших деревьях).
 */
export function toggleThemeSmooth(
  _event?: ReactMouseEvent<HTMLElement> | MouseEvent
): void {
  playTick();
  const root = document.documentElement;
  root.classList.add('theme-switching');
  useAppStore.getState().toggleTheme();
  void root.offsetHeight;
  window.requestAnimationFrame(() => {
    root.classList.remove('theme-switching');
  });
}

/** Прочитать CSS-переменную темы (для canvas-графики). */
export function readCssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}
