import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Laptop,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import confetti from 'canvas-confetti';
import { toast } from 'sonner';
import { useIsMobile } from '../../hooks/useIsMobile';
import { invoke } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import { playPop, playSuccess, playTick } from '../../utils/sound';
import type { PairedPeer, PinSession } from '../../types';
import {
  BACKDROP_VARIANTS,
  LIST_ITEM,
  LIST_STAGGER,
  M3_EMPHASIZED_EASE,
  MODAL_VARIANTS,
  SPRING_SNAPPY,
} from '../../styles/motion';
import { IconButton } from '../ui/Controls';
import { SparkleIcon } from '../ui/SparkleIcon';

type Tab = 'show' | 'connect';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'show', label: 'Показать PIN' },
  { id: 'connect', label: 'Подключиться' },
];

const PIN_TTL_SECONDS = 120;

/** Шесть скруглённых ячеек для ввода PIN. */
function PinInput({
  value,
  onChange,
  onSubmit,
  autoFocus = false,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit?: () => void;
  autoFocus?: boolean;
}) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (autoFocus) refs.current[0]?.focus();
  }, [autoFocus]);

  const setDigit = (index: number, digit: string) => {
    const chars = Array.from({ length: 6 }, (_, idx) => {
      const ch = value[idx];
      return ch && /\d/.test(ch) ? ch : ' ';
    });
    chars[index] = digit && /\d/.test(digit) ? digit : ' ';
    onChange(chars.join('').replace(/\s+$/g, ''));
  };

  const handleKey = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    const cur = value[index] && /\d/.test(value[index]) ? value[index] : '';
    if (e.key === 'Backspace' && !cur && index > 0) {
      e.preventDefault();
      setDigit(index - 1, '');
      refs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      refs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      refs.current[index + 1]?.focus();
    } else if (e.key === 'Enter') {
      onSubmit?.();
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const digits = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!digits) return;
    e.preventDefault();
    onChange(digits);
    refs.current[Math.min(digits.length, 5)]?.focus();
  };

  return (
    <div className="flex items-center justify-center gap-1.5 sm:gap-2">
      {Array.from({ length: 6 }, (_, i) => {
        const displayDigit = value[i] && /\d/.test(value[i]) ? value[i] : '';
        return (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          value={displayDigit}
          inputMode="numeric"
          maxLength={1}
          aria-label={`Цифра ${i + 1}`}
          onChange={(e) => {
            const digit = e.target.value.replace(/\D/g, '').slice(-1);
            setDigit(i, digit);
            if (digit && i < 5) refs.current[i + 1]?.focus();
          }}
          onKeyDown={(e) => handleKey(i, e)}
          onPaste={handlePaste}
          onFocus={(e) => e.target.select()}
          className="h-[48px] w-10 rounded-[14px] bg-canvas text-center font-mono text-[22px] font-medium text-fg outline-none transition-shadow duration-200 focus:ring-2 focus:ring-accent sm:h-[52px] sm:w-11 sm:text-[24px]"
        />
        );
      })}
    </div>
  );
}

export function PairingModal() {
  const isOpen = useAppStore((s) => s.pairingModalOpen);
  const setOpen = useAppStore((s) => s.setPairingModalOpen);
  const deviceInfo = useAppStore((s) => s.deviceInfo);
  const discoveredPeers = useAppStore((s) => s.discoveredPeers);
  const pairedPeers = useAppStore((s) => s.pairedPeers);
  const pinSession = useAppStore((s) => s.pinSession);
  const setPinSession = useAppStore((s) => s.setPinSession);
  const refreshNetworkState = useAppStore((s) => s.refreshNetworkState);

  const [tab, setTab] = useState<Tab>('show');
  const [pinInput, setPinInput] = useState('');
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualHostPort, setManualHostPort] = useState('');
  const [manualPin, setManualPin] = useState('');
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const isMobile = useIsMobile();

  useEffect(() => {
    if (isOpen) {
      setStatusMsg(null);
      void refreshNetworkState();
    }
  }, [isOpen, refreshNetworkState]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, setOpen]);

  useEffect(() => {
    if (!pinSession) {
      setSecondsLeft(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((pinSession.expires_at_ms - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem === 0) setPinSession(null);
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [pinSession, setPinSession]);

  const handleGeneratePin = async () => {
    playPop();
    try {
      const session = await invoke<PinSession>('generate_pairing_pin');
      setPinSession(session);
      setStatusMsg(null);
    } catch (err) {
      setStatusMsg({ ok: false, text: String(err) });
    }
  };

  const handleCancelPin = async () => {
    try {
      await invoke('cancel_pairing_pin');
    } finally {
      setPinSession(null);
    }
  };

  const onPairSucceeded = async (paired: PairedPeer) => {
    await Promise.all([refreshNetworkState(), useAppStore.getState().refreshVault()]);
    setSelectedPeerId(null);
    setPinInput('');
    setManualPin('');
    playSuccess();
    confetti({
      particleCount: 55,
      spread: 62,
      origin: { y: 0.62 },
      colors: ['#4285F4', '#9B72CB', '#D96570', '#A8C7FA'],
      scalar: 0.85,
      disableForReducedMotion: true,
    });
    toast.success(`Устройство «${paired.device_name}» сопряжено`, {
      description: 'Синхронизация по локальной Wi-Fi сети запущена',
    });
    setStatusMsg({
      ok: true,
      text: `Устройство «${paired.device_name}» сопряжено, синхронизация запущена`,
    });
  };

  const handlePair = async (host: string, port: number, certFpShort: string, pin: string) => {
    if (pin.trim().length !== 6) {
      setStatusMsg({ ok: false, text: 'Введите 6-значный PIN-код' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const paired = await invoke<PairedPeer>('pair_with_peer', {
        host,
        port,
        certFpShort,
        pin: pin.trim(),
      });
      await onPairSucceeded(paired);
    } catch (err) {
      setStatusMsg({ ok: false, text: String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleManualPair = async () => {
    const trimmedAddr = manualHostPort.trim();
    if (!trimmedAddr) {
      setStatusMsg({ ok: false, text: 'Введите IP:Порт второго устройства' });
      return;
    }
    if (manualPin.trim().length !== 6) {
      setStatusMsg({ ok: false, text: 'Введите 6-значный PIN-код' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const paired = await invoke<PairedPeer>('pair_manual_peer', {
        hostPort: trimmedAddr,
        pin: manualPin.trim(),
      });
      await onPairSucceeded(paired);
      setManualHostPort('');
    } catch (err) {
      setStatusMsg({ ok: false, text: String(err) });
    } finally {
      setBusy(false);
    }
  };

  const localAddressLabel =
    deviceInfo?.local_addr ??
    (deviceInfo?.local_ip && deviceInfo.listen_port > 0
      ? `${deviceInfo.local_ip}:${deviceInfo.listen_port}`
      : deviceInfo && deviceInfo.listen_port > 0
      ? `:${deviceInfo.listen_port}`
      : null);

  const handleCopyLocalAddr = async () => {
    if (!localAddressLabel) return;
    playTick();
    try {
      await navigator.clipboard.writeText(localAddressLabel);
      setCopiedAddr(true);
      toast.success('Адрес скопирован', { description: localAddressLabel });
      window.setTimeout(() => setCopiedAddr(false), 1800);
    } catch {
      toast.error('Не удалось скопировать адрес');
    }
  };

  const handleRemovePaired = async (deviceId: string) => {
    try {
      await invoke<PairedPeer[]>('remove_paired_peer', { deviceId });
      await refreshNetworkState();
    } catch (err) {
      setStatusMsg({ ok: false, text: String(err) });
    }
  };

  const pairedIds = new Set(pairedPeers.map((p) => p.device_id));
  const pinDigits = pinSession && secondsLeft > 0 ? pinSession.pin.split('') : [];
  const ratio = pinSession && secondsLeft > 0 ? secondsLeft / PIN_TTL_SECONDS : 0;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="pairing-backdrop"
          variants={BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={() => setOpen(false)}
          className={`fixed inset-0 z-50 flex justify-center bg-[var(--scrim)] backdrop-blur-md ${
            isMobile ? 'items-end p-0' : 'items-center p-4'
          }`}
        >
          <motion.div
            variants={isMobile ? undefined : MODAL_VARIANTS}
            initial={isMobile ? { y: '100%' } : 'hidden'}
            animate={isMobile ? { y: 0 } : 'visible'}
            exit={isMobile ? { y: '100%' } : 'exit'}
            transition={isMobile ? { duration: 0.28, ease: M3_EMPHASIZED_EASE } : undefined}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Сопряжение устройств"
            style={isMobile ? { paddingBottom: 'env(safe-area-inset-bottom)' } : undefined}
            className={`flex max-h-[88dvh] w-full flex-col overflow-hidden bg-elevated shadow-modal ${
              isMobile ? 'rounded-t-[28px]' : 'max-w-[560px] rounded-[28px]'
            }`}
          >
            {isMobile && (
              <div className="flex shrink-0 justify-center pt-2.5">
                <div className="h-1 w-10 rounded-full bg-fg-3/40" />
              </div>
            )}
            {/* Шапка */}
            <div className="flex items-center justify-between px-5 pb-3 pt-4 sm:px-6 sm:pt-5">
              <div className="flex items-center gap-3">
                <SparkleIcon size={22} />
                <h2 className="text-[17px] font-semibold tracking-tight text-fg sm:text-[18px]">
                  Устройства и сопряжение
                </h2>
              </div>
              <IconButton label="Закрыть" size="sm" onClick={() => setOpen(false)}>
                <X className="h-[18px] w-[18px]" />
              </IconButton>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-5 pb-6 sm:px-6">
              {/* Это устройство */}
              <div className="mb-4 flex items-center justify-between gap-3 rounded-[16px] bg-surface px-4 py-3">
                <div className="min-w-0">
                  <p className="text-[12px] text-fg-3">Это устройство</p>
                  <p className="truncate text-[14.5px] font-semibold text-fg">
                    {deviceInfo ? deviceInfo.device_name : 'Загрузка…'}
                  </p>
                </div>
                <div className="shrink-0 text-right font-mono text-[11px] leading-5 text-fg-3">
                  <div>ID {deviceInfo?.device_id.slice(0, 8) ?? '—'}</div>
                  <div>
                    TLS {deviceInfo?.cert_fp_short.slice(0, 12) ?? '—'}
                    {deviceInfo && deviceInfo.listen_port > 0 ? ` · :${deviceInfo.listen_port}` : ''}
                  </div>
                </div>
              </div>

              {/* Переключатель вкладок */}
              <div className="mb-4 flex rounded-full bg-surface p-1">
                {TABS.map((t) => {
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        playTick();
                        setTab(t.id);
                      }}
                      className={`relative flex h-9 flex-1 items-center justify-center rounded-full text-[13.5px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent/60 ${
                        active ? 'text-pill-fg' : 'text-fg-2 hover:text-fg'
                      }`}
                    >
                      {active && (
                        <motion.div
                          layoutId="pairing-tab-pill"
                          transition={SPRING_SNAPPY}
                          className="absolute inset-0 rounded-full bg-pill"
                        />
                      )}
                      <span className="relative z-10">{t.label}</span>
                    </button>
                  );
                })}
              </div>

              <AnimatePresence mode="wait" initial={false}>
                {tab === 'show' ? (
                  <motion.div
                    key="tab-show"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
                    className="rounded-[20px] bg-surface p-5"
                  >
                    <p className="mb-4 text-center text-[13px] leading-relaxed text-fg-2">
                      Покажите этот код на втором устройстве, чтобы подключить его к вашему хранилищу.
                    </p>

                    <div className="mb-4 flex items-center justify-center gap-1.5 sm:gap-2">
                      {Array.from({ length: 6 }, (_, i) => (
                        <motion.div
                          key={i}
                          animate={{ scale: pinDigits[i] ? [0.9, 1] : 1, opacity: pinDigits[i] ? 1 : 0.55 }}
                          transition={{ duration: 0.3, delay: i * 0.04, ease: M3_EMPHASIZED_EASE }}
                          className="flex h-[52px] w-10 items-center justify-center rounded-[14px] bg-canvas font-mono text-[22px] font-medium text-fg sm:h-[58px] sm:w-12 sm:text-[24px]"
                        >
                          {pinDigits[i] ?? <span className="text-fg-3">•</span>}
                        </motion.div>
                      ))}
                    </div>

                    {/* Копируемая капсула локального IP:Порт */}
                    {localAddressLabel && (
                      <div className="mb-4 flex justify-center">
                        <button
                          type="button"
                          onClick={() => void handleCopyLocalAddr()}
                          title="Скопировать локальный адрес для ручного подключения"
                          className="inline-flex h-9 max-w-full items-center gap-2 rounded-full bg-elevated px-3.5 font-mono text-[12.5px] text-fg-2 outline-none transition-[background-color,color,transform] duration-150 hover:bg-active hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95"
                        >
                          <Wifi className="h-3.5 w-3.5 shrink-0 text-accent" />
                          <span className="truncate">{localAddressLabel}</span>
                          {copiedAddr ? (
                            <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5 shrink-0 text-fg-3" />
                          )}
                        </button>
                      </div>
                    )}

                    {/* Градиентный обратный отсчёт 120 секунд */}
                    <div className="mx-auto mb-1.5 h-1.5 w-full max-w-[360px] overflow-hidden rounded-full bg-active">
                      <div
                        className="h-full w-full origin-left rounded-full transition-transform duration-300 ease-linear"
                        style={{ background: 'var(--accent-gradient)', transform: `scaleX(${ratio})` }}
                      />
                    </div>
                    <p className="mb-4 text-center font-mono text-[11.5px] text-fg-3">
                      {pinDigits.length > 0 ? `PIN действует ещё ${secondsLeft} с` : 'PIN не создан'}
                    </p>

                    <div className="flex justify-center">
                      {pinDigits.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => void handleCancelPin()}
                          className="inline-flex h-10 items-center rounded-full bg-elevated px-6 text-[13.5px] font-medium text-fg outline-none transition-[background-color,transform] duration-200 hover:bg-active focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95"
                        >
                          Отменить PIN
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleGeneratePin()}
                          className="inline-flex h-10 items-center gap-2 rounded-full bg-pill px-6 text-[13.5px] font-medium text-pill-fg outline-none transition-[filter,transform] duration-200 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95"
                        >
                          <SparkleIcon size={16} gradient={false} />
                          Создать PIN
                        </button>
                      )}
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="tab-connect"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
                  >
                    <div className="mb-2 flex items-center justify-between px-1">
                      <h3 className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-fg-3">
                        <Wifi className="h-3.5 w-3.5" />
                        Найдено в сети · {discoveredPeers.length}
                      </h3>
                      <IconButton
                        label="Обновить список"
                        size="sm"
                        onClick={() => void refreshNetworkState()}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </IconButton>
                    </div>

                    {discoveredPeers.length === 0 ? (
                      <p className="rounded-[16px] bg-surface p-5 text-center text-[13px] text-fg-3">
                        Поиск устройств _localnotes._tcp в локальной сети…
                      </p>
                    ) : (
                      <motion.ul
                        variants={LIST_STAGGER}
                        initial="hidden"
                        animate="visible"
                        className="space-y-2"
                      >
                        {discoveredPeers.map((peer) => {
                          const alreadyPaired = pairedIds.has(peer.device_id);
                          const selected = selectedPeerId === peer.device_id;
                          return (
                            <motion.li
                              key={peer.device_id}
                              variants={LIST_ITEM}
                              className="overflow-hidden rounded-[16px] bg-surface"
                            >
                              <div className="flex items-center justify-between gap-3 px-4 py-3">
                                <div className="flex min-w-0 items-center gap-3">
                                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-elevated text-accent">
                                    <Laptop className="h-[18px] w-[18px]" />
                                  </span>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="truncate text-[14px] font-semibold text-fg">
                                        {peer.device_name}
                                      </span>
                                      {alreadyPaired && (
                                        <span className="rounded-full bg-emerald-400/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-400">
                                          сопряжено
                                        </span>
                                      )}
                                    </div>
                                    <div className="truncate font-mono text-[11px] text-fg-3">
                                      {peer.host}:{peer.port} · {peer.cert_fp_short.slice(0, 8)}
                                    </div>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedPeerId(selected ? null : peer.device_id);
                                    setPinInput('');
                                  }}
                                  className={`inline-flex h-9 shrink-0 items-center rounded-full px-4 text-[13px] font-medium outline-none transition-[background-color,color,transform] duration-200 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95 ${
                                    selected
                                      ? 'bg-pill text-pill-fg'
                                      : 'bg-elevated text-fg hover:bg-active'
                                  }`}
                                >
                                  {alreadyPaired ? 'Пересопрячь' : 'Выбрать'}
                                </button>
                              </div>

                              <AnimatePresence initial={false}>
                                {selected && (
                                  <motion.div
                                    key="pin-entry"
                                    initial={{ height: 0, opacity: 0 }}
                                    animate={{ height: 'auto', opacity: 1 }}
                                    exit={{ height: 0, opacity: 0 }}
                                    transition={{ duration: 0.26, ease: M3_EMPHASIZED_EASE }}
                                    className="overflow-hidden"
                                  >
                                    <div className="flex flex-col items-center gap-3 px-4 pb-4 pt-1">
                                      <PinInput
                                        value={pinInput}
                                        onChange={setPinInput}
                                        autoFocus
                                        onSubmit={() =>
                                          void handlePair(peer.host, peer.port, peer.cert_fp_short, pinInput)
                                        }
                                      />
                                      <button
                                        type="button"
                                        disabled={busy || !/^\d{6}$/.test(pinInput)}
                                        onClick={() =>
                                          void handlePair(peer.host, peer.port, peer.cert_fp_short, pinInput)
                                        }
                                        className="inline-flex h-10 items-center gap-2 rounded-full bg-pill px-6 text-[13.5px] font-medium text-pill-fg outline-none transition-[filter,transform,opacity] duration-200 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95 disabled:opacity-40"
                                      >
                                        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                                        Подключиться
                                      </button>
                                    </div>
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </motion.li>
                          );
                        })}
                      </motion.ul>
                    )}

                    {/* Подключиться по IP вручную (резервный канал при блокировке mDNS) */}
                    <button
                      type="button"
                      onClick={() => {
                        playTick();
                        setManualOpen((v) => !v);
                      }}
                      className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-accent outline-none transition-colors hover:bg-surface focus-visible:ring-2 focus-visible:ring-accent/60"
                    >
                      <motion.span animate={{ rotate: manualOpen ? 180 : 0 }} className="flex">
                        <ChevronDown className="h-4 w-4" />
                      </motion.span>
                      Подключиться по IP вручную
                    </button>
                    <AnimatePresence initial={false}>
                      {manualOpen && (
                        <motion.div
                          key="manual"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.24, ease: M3_EMPHASIZED_EASE }}
                          className="overflow-hidden"
                        >
                          <div className="mt-2 flex flex-col gap-3 rounded-[18px] bg-surface p-4 text-[13px]">
                            <p className="text-[12px] leading-relaxed text-fg-3">
                              Укажите адрес IP:Порт со вкладки «Показать PIN» второго устройства и его 6-значный код.
                            </p>
                            <input
                              value={manualHostPort}
                              onChange={(e) => setManualHostPort(e.target.value)}
                              placeholder="192.168.1.42:54321"
                              inputMode="url"
                              autoCapitalize="off"
                              autoCorrect="off"
                              aria-label="IP и порт устройства"
                              className="h-11 w-full rounded-full bg-canvas px-4 font-mono text-[16px] text-fg outline-none placeholder:text-fg-3 focus:ring-2 focus:ring-accent/60 sm:h-10 sm:text-[13.5px]"
                            />
                            <div className="flex flex-col items-center gap-3 pt-0.5">
                              <PinInput
                                value={manualPin}
                                onChange={setManualPin}
                                onSubmit={() => void handleManualPair()}
                              />
                              <button
                                type="button"
                                disabled={busy || !manualHostPort.trim() || !/^\d{6}$/.test(manualPin)}
                                onClick={() => void handleManualPair()}
                                className="inline-flex h-10 items-center gap-2 rounded-full bg-pill px-6 text-[13.5px] font-medium text-pill-fg outline-none transition-[filter,transform,opacity] duration-200 hover:brightness-110 active:scale-95 disabled:opacity-40"
                              >
                                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                                Подключиться
                              </button>
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Статус */}
              <AnimatePresence initial={false}>
                {statusMsg && (
                  <motion.div
                    key="status"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.2, ease: M3_EMPHASIZED_EASE }}
                    className={`mt-4 flex items-center gap-2 rounded-[14px] px-4 py-2.5 text-[13px] ${
                      statusMsg.ok ? 'bg-emerald-400/15 text-emerald-400' : 'bg-rose-400/15 text-rose-400'
                    }`}
                  >
                    {statusMsg.ok && <CheckCircle2 className="h-4 w-4 shrink-0" />}
                    <span>{statusMsg.text}</span>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Доверенные устройства */}
              <div className="mt-6">
                <h3 className="mb-2 flex items-center gap-2 px-1 text-[12px] font-semibold uppercase tracking-[0.08em] text-fg-3">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Доверенные устройства · {pairedPeers.length}
                </h3>
                {pairedPeers.length === 0 ? (
                  <p className="px-1 text-[13px] text-fg-3">Список пока пуст.</p>
                ) : (
                  <ul className="space-y-2">
                    {pairedPeers.map((peer) => (
                      <li
                        key={peer.device_id}
                        className="flex items-center justify-between gap-3 rounded-[16px] bg-surface px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[14px] font-semibold text-fg">{peer.device_name}</div>
                          <div className="truncate font-mono text-[11px] text-fg-3">
                            {peer.last_known_addr ? `${peer.last_known_addr} · ` : ''}
                            ID {peer.device_id.slice(0, 8)} · TLS {peer.cert_fingerprint.slice(0, 12)}
                          </div>
                        </div>
                        <IconButton
                          label="Удалить из доверенных"
                          size="sm"
                          onClick={() => void handleRemovePaired(peer.device_id)}
                          className="hover:!text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
