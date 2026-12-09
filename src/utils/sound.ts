import { useUiPolishStore } from '../store/useUiPolishStore';

/**
 * Тактильный синтезатор микро-звуков на базе встроенного Web Audio API.
 * Без внешних аудиофайлов, тихая громкость (0.04–0.06) и короткое затухание (40–90 мс).
 */

let audioCtx: AudioContext | null = null;

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!useUiPolishStore.getState().soundEnabled) return null;

  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;

  if (!audioCtx) {
    try {
      audioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

/** Мягкий деревянно-стеклянный клик (чекбокс задачи, переключение режима). */
export function playTick(): void {
  const ctx = getContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'triangle';
  osc.frequency.setValueAtTime(920, now);
  osc.frequency.exponentialRampToValueAtTime(480, now + 0.042);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(0.045, now + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.052);
}

/** Лёгкий пузырьковый отклик (открытие модалки, поповера, создание заметки). */
export function playPop(): void {
  const ctx = getContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(340, now);
  osc.frequency.exponentialRampToValueAtTime(660, now + 0.068);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(0.048, now + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.082);
}

/** Мягкий двухнотный мажорный аккорд при успешном сопряжении устройства по PIN. */
export function playSuccess(): void {
  const ctx = getContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const notes = [
    { freq: 523.25, offset: 0, peak: 0.052, duration: 0.09 },
    { freq: 659.25, offset: 0.055, peak: 0.058, duration: 0.095 },
  ];

  for (const n of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const start = now + n.offset;

    osc.type = 'sine';
    osc.frequency.setValueAtTime(n.freq, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(n.peak, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + n.duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + n.duration + 0.01);
  }
}
