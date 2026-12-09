import { useEffect, useState } from 'react';

const MOBILE_QUERY = '(max-width: 767px)';

export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia(MOBILE_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia(MOBILE_QUERY);
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isMobile;
}

export interface VisualViewportMetrics {
  keyboardOffset: number;
  keyboardOpen: boolean;
}

/**
 * Tracks both window.visualViewport AND native Android WindowInsetsCompat IME events
 * to reliably detect soft keyboard state across Android WebView & browsers.
 */
export function useVisualViewport(): VisualViewportMetrics {
  const [metrics, setMetrics] = useState<VisualViewportMetrics>({
    keyboardOffset: 0,
    keyboardOpen: false,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;
    let nativeImeOpen = false;

    const update = () => {
      const layoutHeight = window.innerHeight;
      const offset = vv
        ? Math.max(0, Math.round(layoutHeight - vv.height - vv.offsetTop))
        : 0;
      setMetrics({
        keyboardOffset: offset,
        keyboardOpen: nativeImeOpen || offset > 100,
      });
    };

    const onAndroidIme = (e: Event) => {
      nativeImeOpen = Boolean((e as CustomEvent<{ visible?: boolean }>).detail?.visible);
      update();
    };

    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('localnotes:android-ime', onAndroidIme);

    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('localnotes:android-ime', onAndroidIme);
    };
  }, []);

  return metrics;
}
