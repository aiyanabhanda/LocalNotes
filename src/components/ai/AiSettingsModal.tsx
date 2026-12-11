import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useIsMobile } from '../../hooks/useIsMobile';
import { AI_PROVIDER_PRESETS, getProviderPreset } from '../../lib/aiPresets';
import { useAiStore } from '../../store/useAiStore';
import { BACKDROP_VARIANTS, M3_EMPHASIZED_EASE, MODAL_VARIANTS } from '../../styles/motion';
import type { AiProfilePublic, AiProvider } from '../../types';
import { playPop, playSuccess, playTick } from '../../utils/sound';

interface FormState {
  id: string | null;
  name: string;
  provider: AiProvider;
  apiKey: string;
  hasSavedKey: boolean;
  savedKeyMasked: string;
  baseUrl: string;
  model: string;
  folderId: string;
  confirmDestructive: boolean;
}

function emptyFormForProvider(provider: AiProvider): FormState {
  const preset = getProviderPreset(provider);
  return {
    id: null,
    name: preset.defaultName,
    provider,
    apiKey: '',
    hasSavedKey: false,
    savedKeyMasked: '',
    baseUrl: preset.baseUrl,
    model: preset.defaultModel,
    folderId: '',
    confirmDestructive: true,
  };
}

function formFromProfile(p: AiProfilePublic): FormState {
  return {
    id: p.id,
    name: p.name,
    provider: p.provider,
    apiKey: '',
    hasSavedKey: p.has_key,
    savedKeyMasked: p.api_key_masked,
    baseUrl: p.base_url,
    model: p.model,
    folderId: p.folder_id ?? '',
    confirmDestructive: p.confirm_destructive,
  };
}

export function AiSettingsModal() {
  const open = useAiStore((s) => s.settingsOpen);
  const setOpen = useAiStore((s) => s.setSettingsOpen);
  const config = useAiStore((s) => s.config);
  const saveProfile = useAiStore((s) => s.saveProfile);
  const deleteProfile = useAiStore((s) => s.deleteProfile);
  const setActiveProfile = useAiStore((s) => s.setActiveProfile);
  const testConnection = useAiStore((s) => s.testConnection);

  const isMobile = useIsMobile();
  const [form, setForm] = useState<FormState>(() => emptyFormForProvider('deepseek'));
  const [showKey, setShowKey] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testBanner, setTestBanner] = useState<{ ok: boolean; text: string } | null>(null);

  // При открытии подставляем активный профиль или форму создания нового
  useEffect(() => {
    if (!open) return;
    setTestBanner(null);
    setShowKey(false);
    const active =
      config.profiles.find((p) => p.id === config.active_profile_id) ?? config.profiles[0] ?? null;
    if (active) {
      setForm(formFromProfile(active));
      setShowAdvanced(active.provider === 'custom');
    } else {
      setForm(emptyFormForProvider('deepseek'));
      setShowAdvanced(false);
    }
  }, [open, config.active_profile_id, config.profiles.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  const preset = getProviderPreset(form.provider);

  const handleSelectPreset = (nextProvider: AiProvider) => {
    playTick();
    const nextPreset = getProviderPreset(nextProvider);
    setTestBanner(null);
    setShowAdvanced(Boolean(nextPreset.showBaseUrlByDefault));
    setForm((prev) => {
      const prevPreset = getProviderPreset(prev.provider);
      const isDefaultName = !prev.name.trim() || prev.name === prevPreset.defaultName;
      return {
        ...prev,
        provider: nextProvider,
        name: isDefaultName ? nextPreset.defaultName : prev.name,
        baseUrl: nextPreset.baseUrl,
        model: nextPreset.defaultModel,
        folderId: nextProvider === 'yandex' ? prev.folderId : '',
      };
    });
  };

  const handleStartNewProfile = () => {
    playTick();
    setTestBanner(null);
    setShowKey(false);
    setShowAdvanced(false);
    setForm(emptyFormForProvider('deepseek'));
  };

  const handleSelectExisting = (p: AiProfilePublic) => {
    playTick();
    setTestBanner(null);
    setShowKey(false);
    setForm(formFromProfile(p));
    setShowAdvanced(p.provider === 'custom');
  };

  const buildPayload = () => ({
    id: form.id,
    name: form.name.trim() || preset.defaultName,
    provider: form.provider,
    api_key: form.apiKey.trim() || null,
    base_url: form.baseUrl.trim() || preset.baseUrl,
    model: form.model.trim() || preset.defaultModel,
    folder_id: form.provider === 'yandex' ? form.folderId.trim() || null : null,
    confirm_destructive: form.confirmDestructive,
    set_active: true,
  });

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setTestBanner(null);
    playTick();
    try {
      const res = await testConnection(buildPayload());
      setTestBanner({ ok: res.ok, text: res.message });
      if (res.ok) {
        playSuccess();
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestBanner({ ok: false, text: msg });
      toast.error(msg);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (saving) return;

    if (preset.requiresApiKey && !form.apiKey.trim() && !form.hasSavedKey) {
      toast.error(`Введите API-ключ для ${preset.label}`);
      return;
    }
    if (preset.requiresFolderId && !form.folderId.trim()) {
      toast.error('Для Yandex Cloud укажите ID каталога (Folder ID)');
      return;
    }

    setSaving(true);
    playPop();
    try {
      const updated = await saveProfile(buildPayload());
      const active =
        updated.profiles.find((p) => p.id === updated.active_profile_id) ??
        updated.profiles[updated.profiles.length - 1];
      if (active) {
        setForm(formFromProfile(active));
      }
      playSuccess();
      toast.success(`Профиль «${form.name.trim() || preset.defaultName}» сохранён локально`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProfile = async (profileId: string, name: string) => {
    playTick();
    try {
      const updated = await deleteProfile(profileId);
      toast.success(`Профиль «${name}» удалён`);
      if (form.id === profileId) {
        const next = updated.profiles[0] ?? null;
        setForm(next ? formFromProfile(next) : emptyFormForProvider('deepseek'));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="ai-settings-backdrop"
          variants={BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--scrim)] backdrop-blur-md md:items-center md:p-4"
        >
          <motion.div
            key="ai-settings-card"
            variants={
              isMobile
                ? {
                    hidden: { opacity: 0, y: 40 },
                    visible: {
                      opacity: 1,
                      y: 0,
                      transition: { duration: 0.26, ease: M3_EMPHASIZED_EASE },
                    },
                    exit: { opacity: 0, y: 36, transition: { duration: 0.18 } },
                  }
                : MODAL_VARIANTS
            }
            initial="hidden"
            animate="visible"
            exit="exit"
            role="dialog"
            aria-modal="true"
            aria-label="Настройки ИИ-провайдеров"
            onClick={(e) => e.stopPropagation()}
            style={isMobile ? { paddingBottom: 'max(env(safe-area-inset-bottom), 14px)' } : undefined}
            className="glass-popover flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-[24px] md:max-w-[580px] md:rounded-[24px]"
          >
            {isMobile && (
              <div className="flex shrink-0 justify-center pt-2.5 pb-0.5">
                <span className="h-1 w-10 rounded-full bg-fg-3/40" />
              </div>
            )}

            {/* Шапка */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="glass-cta flex h-9 w-9 shrink-0 items-center justify-center rounded-full">
                  <Sparkles className="h-4 w-4" strokeWidth={1.6} />
                </span>
                <div className="min-w-0">
                  <h2 className="truncate text-[16px] font-semibold tracking-tight text-fg">
                    Настройки ИИ (BYOK)
                  </h2>
                  <p className="truncate text-[11.5px] text-fg-3">
                    Любые API-ключи · хранение строго локально на устройстве
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Закрыть настройки ИИ"
                onClick={() => setOpen(false)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
              >
                <X className="h-[18px] w-[18px]" strokeWidth={1.6} />
              </button>
            </div>

            {/* Основная прокручиваемая форма */}
            <form
              onSubmit={(e) => void handleSave(e)}
              className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-5 py-4"
            >
              {/* Сохранённые профили */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11.5px] font-semibold uppercase tracking-wider text-fg-3">
                    Сохранённые профили ({config.profiles.length})
                  </span>
                  <button
                    type="button"
                    onClick={handleStartNewProfile}
                    className="glass-pill inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium text-fg-2 transition-colors hover:bg-white/[0.11] hover:text-fg active:scale-95"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>Новый профиль</span>
                  </button>
                </div>

                {config.profiles.length > 0 && (
                  <div className="space-y-1.5">
                    {config.profiles.map((p) => {
                      const isEditing = form.id === p.id;
                      const isActive = config.active_profile_id === p.id;
                      return (
                        <div
                          key={p.id}
                          onClick={() => handleSelectExisting(p)}
                          className={`flex cursor-pointer items-center justify-between gap-2 rounded-[14px] border px-3 py-2 transition-colors ${
                            isEditing
                              ? 'border-[var(--glass-cta-border)] bg-white/[0.09]'
                              : 'border-line bg-white/[0.03] hover:bg-white/[0.06]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-[13px] font-medium text-fg">
                                {p.name}
                              </span>
                              {isActive && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                                  <Check className="h-2.5 w-2.5" strokeWidth={2} />
                                  активен
                                </span>
                              )}
                            </div>
                            <div className="truncate font-mono text-[11px] text-fg-3">
                              {p.model}
                              {p.has_key ? ` · ${p.api_key_masked}` : ' · без ключа'}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {!isActive && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  playTick();
                                  void setActiveProfile(p.id).then(() =>
                                    toast.success(`Активный профиль: ${p.name}`)
                                  );
                                }}
                                className="glass-pill rounded-full px-2.5 py-1 text-[11px] text-fg-2 hover:text-fg"
                              >
                                Выбрать
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label={`Удалить профиль ${p.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeleteProfile(p.id, p.name);
                              }}
                              className="flex h-7 w-7 items-center justify-center rounded-full text-fg-3 transition-colors hover:bg-rose-500/15 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Быстрые пресеты провайдеров */}
              <div>
                <div className="mb-2 text-[11.5px] font-semibold uppercase tracking-wider text-fg-3">
                  Провайдер ИИ
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {AI_PROVIDER_PRESETS.map((item) => {
                    const selected = form.provider === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectPreset(item.id)}
                        className={`h-8 rounded-full px-3 text-[12px] font-medium outline-none transition-[background-color,border-color,color,transform] duration-150 active:scale-95 ${
                          selected
                            ? 'glass-cta text-fg'
                            : 'glass-pill text-fg-2 hover:bg-white/[0.1] hover:text-fg'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Поля профиля */}
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-fg-2">
                    Название профиля
                  </label>
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder={preset.defaultName}
                    className="h-10 w-full rounded-[14px] border border-line bg-white/[0.04] px-3.5 text-[13.5px] text-fg outline-none transition-colors placeholder:text-fg-3 focus:border-[var(--glass-cta-border)]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[12px] font-medium text-fg-2">
                    API-ключ {!preset.requiresApiKey && <span className="text-fg-3">(необязательно)</span>}
                  </label>
                  <div className="relative flex items-center">
                    <KeyRound
                      className="pointer-events-none absolute left-3.5 h-4 w-4 text-fg-3"
                      strokeWidth={1.6}
                    />
                    <input
                      type={showKey ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      value={form.apiKey}
                      onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
                      placeholder={
                        form.hasSavedKey
                          ? `Сохранён (${form.savedKeyMasked}) — оставьте пустым, чтобы не менять`
                          : 'Вставьте ваш API-ключ…'
                      }
                      className="h-10 w-full rounded-[14px] border border-line bg-white/[0.04] pl-10 pr-10 font-mono text-[13px] text-fg outline-none transition-colors placeholder:font-sans placeholder:text-[12.5px] placeholder:text-fg-3 focus:border-[var(--glass-cta-border)]"
                    />
                    <button
                      type="button"
                      aria-label={showKey ? 'Скрыть ключ' : 'Показать ключ'}
                      onClick={() => setShowKey((v) => !v)}
                      className="absolute right-2 flex h-7 w-7 items-center justify-center rounded-full text-fg-3 hover:text-fg"
                    >
                      {showKey ? (
                        <EyeOff className="h-4 w-4" strokeWidth={1.6} />
                      ) : (
                        <Eye className="h-4 w-4" strokeWidth={1.6} />
                      )}
                    </button>
                  </div>
                </div>

                {/* ID каталога (автоматически для Yandex Cloud) */}
                {form.provider === 'yandex' && (
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-fg-2">
                      ID каталога (Folder ID)
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      value={form.folderId}
                      onChange={(e) => setForm((f) => ({ ...f, folderId: e.target.value }))}
                      placeholder="b1g..."
                      className="h-10 w-full rounded-[14px] border border-line bg-white/[0.04] px-3.5 font-mono text-[13px] text-fg outline-none transition-colors placeholder:text-fg-3 focus:border-[var(--glass-cta-border)]"
                    />
                    <p className="mt-1 text-[11px] text-fg-3">
                      Скопируйте из консоли Yandex Cloud, например <span className="font-mono">b1g...</span>
                    </p>
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-[12px] font-medium text-fg-2">Модель</label>
                  <input
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={form.model}
                    onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
                    placeholder={preset.defaultModel}
                    className="h-10 w-full rounded-[14px] border border-line bg-white/[0.04] px-3.5 font-mono text-[13px] text-fg outline-none transition-colors placeholder:text-fg-3 focus:border-[var(--glass-cta-border)]"
                  />
                  <p className="mt-1 text-[11px] text-fg-3">{preset.modelHint}</p>
                </div>

                {/* Дополнительные параметры (Base URL) */}
                <div>
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="inline-flex items-center gap-1 text-[12px] font-medium text-fg-2 hover:text-fg"
                  >
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
                      strokeWidth={1.6}
                    />
                    <span>Дополнительные параметры (Base URL)</span>
                  </button>

                  {showAdvanced && (
                    <div className="mt-2">
                      <input
                        type="url"
                        autoComplete="off"
                        spellCheck={false}
                        value={form.baseUrl}
                        onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
                        placeholder={preset.baseUrl}
                        className="h-10 w-full rounded-[14px] border border-line bg-white/[0.04] px-3.5 font-mono text-[12.5px] text-fg outline-none transition-colors placeholder:text-fg-3 focus:border-[var(--glass-cta-border)]"
                      />
                    </div>
                  )}
                </div>

                {/* Тумблер подтверждения удаления */}
                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[14px] border border-line bg-white/[0.03] px-3.5 py-2.5">
                  <span className="text-[12.5px] text-fg-2">
                    Спрашивать подтверждение перед удалением заметок
                  </span>
                  <input
                    type="checkbox"
                    checked={form.confirmDestructive}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, confirmDestructive: e.target.checked }))
                    }
                    className="h-4 w-4 shrink-0 accent-[var(--accent-blue)]"
                  />
                </label>

                {testBanner && (
                  <div
                    className={`rounded-[14px] border px-3.5 py-2.5 text-[12.5px] ${
                      testBanner.ok
                        ? 'border-emerald-400/25 bg-emerald-500/12 text-emerald-200'
                        : 'border-rose-400/25 bg-rose-500/12 text-rose-200'
                    }`}
                  >
                    {testBanner.text}
                  </div>
                )}

                <div className="flex items-center gap-2 text-[11px] text-fg-3">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-300/80" strokeWidth={1.6} />
                  <span>
                    Файл <span className="font-mono">ai_config.json</span> хранится в системной папке приложения, никогда не попадает в Vault и не синхронизируется по Wi-Fi.
                  </span>
                </div>
              </div>
            </form>

            {/* Нижние кнопки */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3.5">
              <button
                type="button"
                disabled={testing || saving}
                onClick={() => void handleTest()}
                className="glass-pill inline-flex h-10 items-center gap-2 rounded-full px-4 text-[13px] font-medium text-fg-2 outline-none transition-colors hover:bg-white/[0.11] hover:text-fg active:scale-95 disabled:opacity-50"
              >
                {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.6} />}
                <span>Проверить ключ</span>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="glass-cta inline-flex h-10 items-center gap-2 rounded-full px-5 text-[13px] font-medium outline-none transition-[filter,transform] duration-150 active:scale-[0.97] disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.6} />}
                <span>Сохранить профиль</span>
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
