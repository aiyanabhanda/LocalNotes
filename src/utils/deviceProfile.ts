import { useEffect, useState } from 'react';

export type DeviceKind = 'desktop' | 'tablet' | 'phone';
export type ReadingLayoutMode = 'scroll' | 'spread';

export interface DeviceProfile {
  kind: DeviceKind;
  width: number;
  height: number;
  isTouch: boolean;
  isAndroid: boolean;
  /** Режим чтения по умолчанию для текущего профиля и ориентации экрана. */
  defaultReadingMode: ReadingLayoutMode;
  /** Достаточно ли широк экран для 2-страничного книжного разворота (>= 768px). */
  canTwoPageSpread: boolean;
}

function detectDeviceProfile(): DeviceProfile {
  if (typeof window === 'undefined') {
    return {
      kind: 'desktop',
      width: 1280,
      height: 800,
      isTouch: false,
      isAndroid: false,
      defaultReadingMode: 'scroll',
      canTwoPageSpread: true,
    };
  }

  const width = window.innerWidth;
  const height = window.innerHeight;
  const ua = navigator.userAgent || '';
  const isAndroid = /android/i.test(ua);
  const isMobileOrTabletOS = isAndroid || /ipad|iphone|ipod/i.test(ua);

  const hasCoarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const hasFineHoverPointer =
    window.matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? false;
  // Сенсорный ноутбук на Windows имеет fine+hover мышь/трекпад и не должен считаться планшетом
  const isPrimaryTouch = isMobileOrTabletOS || (hasCoarsePointer && !hasFineHoverPointer);
  const isTouch =
    isPrimaryTouch || (navigator.maxTouchPoints ?? 0) > 0 || 'ontouchstart' in window;

  // Поддержка явного QA-параметра ?device=tablet|phone|desktop для детерминированного тестирования
  const params = new URLSearchParams(window.location.search);
  const forced = params.get('device');

  let kind: DeviceKind;
  if (forced === 'tablet' || forced === 'phone' || forced === 'desktop') {
    kind = forced;
  } else if (
    isPrimaryTouch &&
    (Math.min(width, height) >= 600 || (isAndroid && width >= 720))
  ) {
    // Планшет (например OnePlus Pad Go 2: 12.1", 7:5, Android / primary touch >= 600px)
    kind = 'tablet';
  } else if (width < 720 || (isAndroid && width < 720)) {
    // Смартфон (например Nothing Phone 3a Pro: 6.77", 20:9, width < 720px)
    kind = 'phone';
  } else {
    // Ноутбук / ПК (Windows / macOS / Linux, включая сенсорные ноутбуки)
    kind = 'desktop';
  }

  const canTwoPageSpread = width >= 768;
  const defaultReadingMode: ReadingLayoutMode =
    kind === 'tablet' && canTwoPageSpread ? 'spread' : 'scroll';

  return {
    kind,
    width,
    height,
    isTouch: isPrimaryTouch || isTouch || kind === 'tablet' || kind === 'phone',
    isAndroid,
    defaultReadingMode,
    canTwoPageSpread,
  };
}

export function useDeviceProfile(): DeviceProfile {
  const [profile, setProfile] = useState<DeviceProfile>(() => detectDeviceProfile());

  useEffect(() => {
    let orientTimer: number | null = null;
    const update = () => setProfile(detectDeviceProfile());
    const onOrientation = () => {
      update();
      if (orientTimer !== null) window.clearTimeout(orientTimer);
      orientTimer = window.setTimeout(update, 140);
    };
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', onOrientation);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', onOrientation);
      window.visualViewport?.removeEventListener('resize', update);
      if (orientTimer !== null) window.clearTimeout(orientTimer);
    };
  }, []);

  return profile;
}
