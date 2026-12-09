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
  /** Достаточно ли широк экран для 2-страничного книжного разворота (>= 680px). */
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
  const isTouch =
    (navigator.maxTouchPoints ?? 0) > 0 ||
    'ontouchstart' in window ||
    window.matchMedia('(pointer: coarse)').matches;

  // Поддержка явного QA-параметра ?device=tablet|phone|desktop для детерминированного тестирования
  const params = new URLSearchParams(window.location.search);
  const forced = params.get('device');

  let kind: DeviceKind;
  if (forced === 'tablet' || forced === 'phone' || forced === 'desktop') {
    kind = forced;
  } else if (isTouch && (Math.min(width, height) >= 600 || (isAndroid && width >= 720))) {
    // Планшет (например OnePlus Pad Go 2: 12.1", 7:5, Android / touch >= 600px)
    kind = 'tablet';
  } else if (width < 720 || (isAndroid && width < 720)) {
    // Смартфон (например Nothing Phone 3a Pro: 6.77", 20:9, width < 720px)
    kind = 'phone';
  } else {
    // Ноутбук / ПК (Windows / macOS / Linux)
    kind = 'desktop';
  }

  const canTwoPageSpread = width >= 680;
  const defaultReadingMode: ReadingLayoutMode =
    kind === 'tablet' ? 'spread' : 'scroll';

  return {
    kind,
    width,
    height,
    isTouch: isTouch || kind === 'tablet' || kind === 'phone',
    isAndroid,
    defaultReadingMode,
    canTwoPageSpread,
  };
}

export function useDeviceProfile(): DeviceProfile {
  const [profile, setProfile] = useState<DeviceProfile>(() => detectDeviceProfile());

  useEffect(() => {
    const update = () => setProfile(detectDeviceProfile());
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return profile;
}
