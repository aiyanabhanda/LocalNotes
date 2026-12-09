import { AnimatePresence, motion } from 'framer-motion';
import { Check, Mic, Pause, Play, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SPRING_SNAPPY } from '../../styles/motion';
import { playPop, playSuccess, playTick } from '../../utils/sound';

function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Генерирует короткий валидный WAV (мягкий аккорд) как fallback, если микрофон недоступен. */
export function buildFallbackWavBytes(durationSec = 2): Uint8Array {
  const sampleRate = 16000;
  const numSamples = Math.max(8000, Math.round(sampleRate * durationSec));
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const env = Math.sin((Math.PI * i) / numSamples);
    const sig =
      (Math.sin(2 * Math.PI * 261.63 * t) * 0.45 +
        Math.sin(2 * Math.PI * 329.63 * t) * 0.35 +
        Math.sin(2 * Math.PI * 392.0 * t) * 0.2) *
      env *
      0.35;
    view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(sig * 32767))), true);
  }
  return new Uint8Array(buffer);
}

export function VoiceRecorderPill({
  open,
  onCancel,
  onSave,
}: {
  open: boolean;
  onCancel: () => void;
  onSave: (bytes: Uint8Array, ext: string) => Promise<void>;
}) {
  const [paused, setPaused] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [bars, setBars] = useState<number[]>(() => Array(14).fill(0.22));
  const [simulatedMic, setSimulatedMic] = useState(false);
  const [saving, setSaving] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeExtRef = useRef<string>('webm');
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const pausedRef = useRef(false);
  const secondsRef = useRef(0);

  pausedRef.current = paused;
  secondsRef.current = seconds;

  const stopResources = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    streamRef.current = null;
    try {
      void audioCtxRef.current?.close();
    } catch {
      // ignore
    }
    audioCtxRef.current = null;
    analyserRef.current = null;
  };

  useEffect(() => {
    if (!open) {
      stopResources();
      chunksRef.current = [];
      setPaused(false);
      setSeconds(0);
      setSimulatedMic(false);
      setSaving(false);
      return;
    }

    let cancelled = false;
    chunksRef.current = [];
    setPaused(false);
    setSeconds(0);
    setSimulatedMic(false);

    const beginTimer = () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      timerRef.current = window.setInterval(() => {
        if (!pausedRef.current) {
          setSeconds((s) => s + 1);
        }
      }, 1000);
    };

    const startVizLoop = (hasAnalyser: boolean) => {
      const data = new Uint8Array(32);
      let phase = 0;
      const tick = () => {
        if (cancelled) return;
        phase += 0.14;
        if (pausedRef.current) {
          setBars(Array(14).fill(0.16));
        } else if (hasAnalyser && analyserRef.current) {
          analyserRef.current.getByteFrequencyData(data);
          const next = Array.from({ length: 14 }, (_, i) => {
            const v = data[i % data.length] / 255;
            return Math.max(0.18, Math.min(1, v * 1.35));
          });
          setBars(next);
        } else {
          const next = Array.from({ length: 14 }, (_, i) => {
            const wave = Math.abs(Math.sin(phase + i * 0.55) * Math.cos(phase * 0.4 + i * 0.25));
            return Math.max(0.18, Math.min(0.95, 0.22 + wave * 0.72));
          });
          setBars(next);
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
          throw new Error('MediaRecorder unavailable');
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        try {
          const ctx = new AudioContext();
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => {});
          }
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          src.connect(analyser);
          audioCtxRef.current = ctx;
          analyserRef.current = analyser;
        } catch {
          // Viz fallback
        }

        const preferredTypes = [
          { mime: 'audio/webm;codecs=opus', ext: 'webm' },
          { mime: 'audio/webm', ext: 'webm' },
          { mime: 'audio/ogg;codecs=opus', ext: 'ogg' },
          { mime: 'audio/mp4', ext: 'm4a' },
        ];
        const chosen = preferredTypes.find((p) => MediaRecorder.isTypeSupported(p.mime));
        mimeExtRef.current = chosen?.ext ?? 'webm';

        const recorder = chosen
          ? new MediaRecorder(stream, { mimeType: chosen.mime })
          : new MediaRecorder(stream);

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            chunksRef.current.push(ev.data);
          }
        };
        recorder.start(200);
        mediaRecorderRef.current = recorder;
        beginTimer();
        startVizLoop(Boolean(analyserRef.current));
      } catch {
        if (!cancelled) {
          setSimulatedMic(true);
          mimeExtRef.current = 'wav';
          beginTimer();
          startVizLoop(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      stopResources();
    };
  }, [open]);

  const handleTogglePause = () => {
    playTick();
    const rec = mediaRecorderRef.current;
    if (!paused) {
      if (rec && rec.state === 'recording') {
        try {
          rec.pause();
        } catch {
          // ignore
        }
      }
      setPaused(true);
    } else {
      if (rec && rec.state === 'paused') {
        try {
          rec.resume();
        } catch {
          // ignore
        }
      }
      setPaused(false);
    }
  };

  const handleCancel = () => {
    playTick();
    stopResources();
    onCancel();
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    playPop();
    try {
      const rec = mediaRecorderRef.current;
      if (rec && rec.state !== 'inactive') {
        const result = await new Promise<{ bytes: Uint8Array; ext: string }>((resolve) => {
          rec.onstop = async () => {
            const blob = new Blob(chunksRef.current, {
              type: rec.mimeType || 'audio/webm',
            });
            const arr = new Uint8Array(await blob.arrayBuffer());
            if (arr.length > 0) {
              resolve({ bytes: arr, ext: mimeExtRef.current });
            } else {
              resolve({
                bytes: buildFallbackWavBytes(Math.max(2, secondsRef.current)),
                ext: 'wav',
              });
            }
          };
          rec.stop();
        });
        mediaRecorderRef.current = null;
        stopResources();
        await onSave(result.bytes, result.ext);
      } else {
        stopResources();
        const bytes = buildFallbackWavBytes(Math.max(2, secondsRef.current || 2));
        await onSave(bytes, 'wav');
      }
      playSuccess();
    } finally {
      setSaving(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="voice-recorder-pill"
          initial={{ opacity: 0, y: 20, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 16, scale: 0.94 }}
          transition={SPRING_SNAPPY}
          role="region"
          aria-label="Запись голосового сообщения"
          style={{ bottom: 'max(calc(env(safe-area-inset-bottom) + 14px), 54px)' }}
          className="fixed left-1/2 z-50 flex max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-2 rounded-full border border-line bg-elevated/95 px-3 py-2 shadow-modal backdrop-blur-md sm:gap-2.5 sm:px-3.5"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-rose-500/20 text-rose-400">
            <Mic className="h-4 w-4" />
          </span>

          {/* Живой визуализатор уровня звука */}
          <div className="flex h-7 items-center gap-[3px] px-0.5 sm:px-1">
            {bars.map((h, i) => (
              <span
                key={i}
                style={{ height: `${Math.round(h * 24)}px` }}
                className="w-[2.5px] rounded-full bg-[var(--accent-blue)] transition-[height] duration-75 sm:w-[3px]"
              />
            ))}
          </div>

          <span className="min-w-[40px] font-mono text-[12px] font-medium text-fg sm:min-w-[44px] sm:text-[12.5px]">
            {formatDuration(seconds)}
          </span>

          {simulatedMic && (
            <span className="hidden rounded-full bg-surface px-2 py-0.5 text-[10.5px] text-fg-3 sm:inline">
              демо
            </span>
          )}

          <button
            type="button"
            aria-label={paused ? 'Продолжить запись' : 'Пауза'}
            title={paused ? 'Продолжить' : 'Пауза'}
            onClick={handleTogglePause}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface text-fg-2 transition hover:bg-active hover:text-fg active:scale-90"
          >
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            aria-label="Отменить запись"
            title="Отмена"
            onClick={handleCancel}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface text-fg-2 transition hover:bg-rose-500/20 hover:text-rose-400 active:scale-90"
          >
            <X className="h-4 w-4" />
          </button>

          <button
            type="button"
            disabled={saving}
            aria-label="Сохранить голосовое"
            title="Сохранить голосовое"
            onClick={() => void handleSave()}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-pill px-3 text-[12px] font-medium text-pill-fg transition hover:brightness-110 active:scale-95 disabled:opacity-50 sm:gap-1.5 sm:px-3.5 sm:text-[12.5px]"
          >
            <Check className="h-3.5 w-3.5" />
            <span className="hidden xs:inline sm:inline">Сохранить</span>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
