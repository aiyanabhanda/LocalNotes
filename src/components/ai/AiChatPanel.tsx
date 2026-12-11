import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import katex from 'katex';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  FileEdit,
  FilePlus2,
  FileText,
  Info,
  KeyRound,
  Loader2,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { getProviderPreset } from '../../lib/aiPresets';
import { useAiStore } from '../../store/useAiStore';
import { useAppStore } from '../../store/useAppStore';
import { BACKDROP_VARIANTS, M3_EMPHASIZED_EASE, SPRING_PANEL } from '../../styles/motion';
import { playPop, playTick } from '../../utils/sound';

const PANEL_WIDTH = 390;

function formatShortModel(model: string): string {
  const clean = model.trim();
  if (clean.startsWith('gpt://')) {
    const parts = clean.slice(6).split('/');
    return parts.slice(1).join('/') || clean;
  }
  return clean;
}

/** Безопасный рендер inline Markdown + KaTeX ($...$). */
function renderInline(text: string): ReactNode[] {
  const tokenRe = /(\$[^$\n]+?\$|`[^`]+`|\*\*[^*]+?\*\*|\*[^*\n]+?\*)/g;
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(<Fragment key={key++}>{text.slice(last, match.index)}</Fragment>);
    }
    const tok = match[0];
    if (tok.startsWith('$') && tok.endsWith('$')) {
      const expr = tok.slice(1, -1).trim();
      try {
        const html = katex.renderToString(expr, { throwOnError: false, displayMode: false });
        nodes.push(
          <span
            key={key++}
            className="inline-block align-middle"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      } catch {
        nodes.push(<code key={key++}>{expr}</code>);
      }
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded-md border border-line bg-white/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-fg"
        >
          {tok.slice(1, -1)}
        </code>
      );
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-fg">
          {tok.slice(2, -2)}
        </strong>
      );
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic">
          {tok.slice(1, -1)}
        </em>
      );
    }
    last = match.index + tok.length;
  }

  if (last < text.length) {
    nodes.push(<Fragment key={key++}>{text.slice(last)}</Fragment>);
  }
  return nodes;
}

/** Лёгкий рендерер Markdown + блоков кода + формул KaTeX для ответов ИИ. */
function AiMarkdownContent({ content }: { content: string }) {
  const blocks = useMemo(() => {
    const out: Array<
      | { type: 'code'; lang: string; text: string }
      | { type: 'math'; expr: string }
      | { type: 'text'; lines: string[] }
    > = [];
    const lines = content.split(/\r?\n/);
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const fence = /^```(\w*)/.exec(line.trim());
      if (fence) {
        const lang = fence[1] || '';
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1;
        out.push({ type: 'code', lang, text: codeLines.join('\n') });
        continue;
      }

      if (line.trim().startsWith('$$')) {
        const trimmed = line.trim();
        if (trimmed.endsWith('$$') && trimmed.length > 4) {
          out.push({ type: 'math', expr: trimmed.slice(2, -2).trim() });
          i += 1;
          continue;
        }
        const mathLines: string[] = [trimmed.slice(2)];
        i += 1;
        while (i < lines.length && !lines[i].trim().endsWith('$$')) {
          mathLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) {
          mathLines.push(lines[i].trim().slice(0, -2));
          i += 1;
        }
        out.push({ type: 'math', expr: mathLines.join('\n').trim() });
        continue;
      }

      const lastBlock = out[out.length - 1];
      if (lastBlock && lastBlock.type === 'text') {
        lastBlock.lines.push(line);
      } else {
        out.push({ type: 'text', lines: [line] });
      }
      i += 1;
    }

    return out;
  }, [content]);

  return (
    <div className="space-y-2 text-[13.5px] leading-[1.6] text-fg-2">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return (
            <div
              key={idx}
              className="overflow-x-auto rounded-[14px] border border-line bg-black/25 p-3 font-mono text-[12px] leading-relaxed text-fg"
            >
              {block.lang && (
                <div className="mb-1.5 text-[10px] uppercase tracking-wider text-fg-3">
                  {block.lang}
                </div>
              )}
              <pre className="m-0 whitespace-pre">{block.text}</pre>
            </div>
          );
        }

        if (block.type === 'math') {
          let html = '';
          try {
            html = katex.renderToString(block.expr, { throwOnError: false, displayMode: true });
          } catch {
            html = block.expr;
          }
          return (
            <div
              key={idx}
              className="overflow-x-auto rounded-[14px] border border-line bg-white/[0.04] px-3 py-2 text-center text-fg"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        }

        return (
          <div key={idx} className="space-y-1.5">
            {block.lines.map((raw, lIdx) => {
              const trimmed = raw.trim();
              if (!trimmed) return <div key={lIdx} className="h-1" />;

              const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
              if (heading) {
                const size =
                  heading[1].length === 1
                    ? 'text-[15.5px] font-semibold text-fg'
                    : heading[1].length === 2
                    ? 'text-[14.5px] font-semibold text-fg'
                    : 'text-[13.5px] font-semibold text-fg';
                return (
                  <p key={lIdx} className={size}>
                    {renderInline(heading[2])}
                  </p>
                );
              }

              const bullet = /^[-*•]\s+(.+)$/.exec(trimmed);
              if (bullet) {
                return (
                  <div key={lIdx} className="flex items-start gap-2 pl-1">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-fg-3" />
                    <span className="min-w-0 flex-1">{renderInline(bullet[1])}</span>
                  </div>
                );
              }

              const quote = /^>\s+(.+)$/.exec(trimmed);
              if (quote) {
                return (
                  <blockquote
                    key={lIdx}
                    className="border-l-2 border-accent/60 pl-3 text-[12.5px] italic text-fg-2"
                  >
                    {renderInline(quote[1])}
                  </blockquote>
                );
              }

              return <p key={lIdx}>{renderInline(trimmed)}</p>;
            })}
          </div>
        );
      })}
    </div>
  );
}

export function AiChatPanel() {
  const chatOpen = useAiStore((s) => s.chatOpen);
  const setChatOpen = useAiStore((s) => s.setChatOpen);
  const setSettingsOpen = useAiStore((s) => s.setSettingsOpen);
  const config = useAiStore((s) => s.config);
  const setActiveProfile = useAiStore((s) => s.setActiveProfile);
  const attachActiveNote = useAiStore((s) => s.attachActiveNote);
  const setAttachActiveNote = useAiStore((s) => s.setAttachActiveNote);
  const messages = useAiStore((s) => s.messages);
  const sending = useAiStore((s) => s.sending);
  const confirmingActionId = useAiStore((s) => s.confirmingActionId);
  const clearChat = useAiStore((s) => s.clearChat);
  const sendMessage = useAiStore((s) => s.sendMessage);
  const confirmPendingAction = useAiStore((s) => s.confirmPendingAction);

  const openTabs = useAppStore((s) => s.openTabs);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
  const openNote = useAppStore((s) => s.openNote);

  const isMobile = useIsMobile();
  const [draft, setDraft] = useState('');
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const profileDropdownRef = useRef<HTMLDivElement | null>(null);

  const activeTab = openTabs.find((t) => t.rel_path === activeTabPath) ?? null;
  const activeMarkdownTab = activeTab?.kind === 'markdown' ? activeTab : null;
  const activeProfile =
    config.profiles.find((p) => p.id === config.active_profile_id) ?? config.profiles[0] ?? null;

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length, sending]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        profileDropdownRef.current &&
        !profileDropdownRef.current.contains(e.target as Node)
      ) {
        setProfileMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [profileMenuOpen]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setDraft('');
    playPop();
    void sendMessage(text);
  };

  const handleOpenNoteFromCard = (path: string) => {
    playTick();
    void openNote(path);
    if (isMobile) {
      setChatOpen(false);
    }
  };

  const panelContent = (
    <div className="flex h-full min-h-0 flex-col">
      {/* Верхняя панель чата */}
      <div className="shrink-0 border-b border-line px-3.5 pb-2.5 pt-3">
        <div className="flex items-center justify-between gap-2">
          {/* Выпадающий pill-селектор активного профиля */}
          <div ref={profileDropdownRef} className="relative min-w-0 flex-1">
            {activeProfile ? (
              <button
                type="button"
                aria-label="Переключить профиль ИИ"
                aria-expanded={profileMenuOpen}
                onClick={() => {
                  playTick();
                  setProfileMenuOpen((v) => !v);
                }}
                className="glass-pill inline-flex h-8 max-w-full items-center gap-1.5 rounded-full px-3 text-[12px] font-medium text-fg outline-none transition-colors hover:bg-white/[0.11] active:scale-[0.98]"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.6} />
                <span className="truncate">
                  {activeProfile.name} ·{' '}
                  <span className="text-fg-2">
                    {formatShortModel(activeProfile.model)}
                  </span>
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-fg-3 transition-transform ${
                    profileMenuOpen ? 'rotate-180' : ''
                  }`}
                  strokeWidth={1.6}
                />
              </button>
            ) : (
              <div className="inline-flex h-8 items-center gap-2 px-1 text-[13.5px] font-semibold text-fg">
                <Sparkles className="h-4 w-4 text-accent" strokeWidth={1.6} />
                <span>ИИ-ассистент</span>
              </div>
            )}

            <AnimatePresence>
              {profileMenuOpen && config.profiles.length > 0 && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.97 }}
                  transition={{ duration: 0.16, ease: M3_EMPHASIZED_EASE }}
                  className="glass-popover absolute left-0 top-[calc(100%+6px)] z-50 w-[250px] overflow-hidden rounded-[16px] p-1.5"
                >
                  {config.profiles.map((p) => {
                    const isSelected = p.id === activeProfile?.id;
                    const preset = getProviderPreset(p.provider);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          playTick();
                          setProfileMenuOpen(false);
                          void setActiveProfile(p.id);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-[11px] px-2.5 py-2 text-left transition-colors ${
                          isSelected
                            ? 'bg-white/[0.12] text-fg'
                            : 'text-fg-2 hover:bg-white/[0.06] hover:text-fg'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-medium">{p.name}</div>
                          <div className="truncate font-mono text-[10.5px] text-fg-3">
                            {preset.shortLabel} · {p.model}
                          </div>
                        </div>
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-fg" strokeWidth={2} />}
                      </button>
                    );
                  })}
                  <div className="mt-1 border-t border-line pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        setSettingsOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-[11px] px-2.5 py-2 text-[12px] text-fg-2 hover:bg-white/[0.06] hover:text-fg"
                    >
                      <Settings className="h-3.5 w-3.5" strokeWidth={1.6} />
                      <span>Управлять ключами…</span>
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Кнопки управления чатом: Новый чат, Настройки ключей, Закрыть */}
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              title="Новый чат"
              aria-label="Новый чат"
              onClick={() => {
                playTick();
                clearChat();
              }}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
            >
              <SquarePen className="h-4 w-4" strokeWidth={1.6} />
            </button>

            <button
              type="button"
              title="Настройки API-ключей"
              aria-label="Настройки API-ключей"
              onClick={() => {
                playTick();
                setSettingsOpen(true);
              }}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
            >
              <Settings className="h-4 w-4" strokeWidth={1.6} />
            </button>

            <button
              type="button"
              title="Закрыть чат"
              aria-label="Закрыть чат"
              onClick={() => {
                playTick();
                setChatOpen(false);
              }}
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-white/[0.08] hover:text-fg active:scale-90"
            >
              <X className="h-4 w-4" strokeWidth={1.6} />
            </button>
          </div>
        </div>

        {/* Чип-переключатель контекста текущей заметки */}
        {activeMarkdownTab && (
          <div className="mt-2 flex items-center">
            <button
              type="button"
              onClick={() => {
                playTick();
                setAttachActiveNote(!attachActiveNote);
              }}
              className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                attachActiveNote
                  ? 'border-[var(--glass-cta-border)] bg-white/[0.10] text-fg'
                  : 'border-line bg-white/[0.03] text-fg-3 hover:text-fg-2'
              }`}
            >
              <FileText className="h-3 w-3 shrink-0" strokeWidth={1.6} />
              <span className="truncate">
                Контекст: {activeMarkdownTab.title}
                {!attachActiveNote ? ' (выкл)' : ''}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Лента сообщений */}
      <div
        ref={scrollRef}
        style={{
          touchAction: 'pan-y',
          overscrollBehavior: 'contain',
          WebkitOverflowScrolling: 'touch',
        }}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden px-3.5 py-4"
      >
        {!activeProfile ? (
          /* Пустое состояние: нет добавленных ключей */
          <div className="glass-card mx-auto mt-6 flex max-w-[320px] flex-col items-center rounded-[22px] p-5 text-center">
            <span className="glass-cta flex h-12 w-12 items-center justify-center rounded-full">
              <KeyRound className="h-5 w-5" strokeWidth={1.6} />
            </span>
            <h3 className="mt-3.5 text-[15.5px] font-semibold text-fg">
              Подключите свой API-ключ
            </h3>
            <p className="mt-2 text-[12.5px] leading-relaxed text-fg-2">
              Работает с DeepSeek, Yandex Cloud (YandexGPT), Google Gemini, OpenRouter, OpenAI и локальными моделями.
            </p>
            <div className="mt-3 flex items-center gap-1.5 rounded-[12px] border border-line bg-white/[0.03] px-3 py-2 text-left text-[11px] text-fg-3">
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-300/80" strokeWidth={1.6} />
              <span>Ключи хранятся только локально на этом устройстве и не попадают в Vault.</span>
            </div>
            <button
              type="button"
              onClick={() => {
                playPop();
                setSettingsOpen(true);
              }}
              className="glass-cta mt-4 inline-flex h-10 items-center gap-2 rounded-full px-5 text-[13px] font-medium outline-none transition-transform active:scale-[0.97]"
            >
              <KeyRound className="h-4 w-4" strokeWidth={1.6} />
              <span>Добавить API-ключ</span>
            </button>
          </div>
        ) : messages.length === 0 ? (
          /* Пустой чат при наличии активного профиля */
          <div className="mx-auto mt-4 flex max-w-[330px] flex-col items-center text-center">
            <span className="glass-pill flex h-11 w-11 items-center justify-center rounded-full text-accent">
              <Sparkles className="h-5 w-5" strokeWidth={1.6} />
            </span>
            <h3 className="mt-3 text-[15px] font-semibold text-fg">
              Готов помочь с заметками
            </h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg-3">
              Могу искать и читать заметки в Vault, создавать конспекты, редактировать текст и безопасно удалять черновики.
            </p>
            <div className="mt-4 flex w-full flex-col gap-2">
              {[
                'Создай заметку «Учеба/Конспект.md» с тезисами',
                'Найди ключевые идеи в моих заметках',
                activeMarkdownTab
                  ? 'Дополни текущую заметку краткими выводами'
                  : 'Покажи список заметок в хранилище',
              ].map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => {
                    playPop();
                    void sendMessage(prompt);
                  }}
                  className="glass-card-interactive rounded-[14px] px-3.5 py-2.5 text-left text-[12.5px] text-fg-2 hover:text-fg active:scale-[0.98]"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] rounded-[18px] px-3.5 py-2.5 ${
                    isUser
                      ? 'border border-[var(--glass-cta-border)] bg-white/[0.11] text-[13.5px] leading-relaxed text-fg'
                      : msg.error
                      ? 'border border-rose-400/25 bg-rose-500/12 text-[13px] text-rose-200'
                      : 'glass-card w-full text-fg-2'
                  }`}
                >
                  {!isUser && msg.profileName && (
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[10.5px] text-fg-3">
                      <span className="truncate font-medium text-fg-2">{msg.profileName}</span>
                      {msg.modelUsed && (
                        <span className="truncate font-mono">
                          {formatShortModel(msg.modelUsed)}
                        </span>
                      )}
                    </div>
                  )}

                  {isUser ? (
                    <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                  ) : (
                    <AiMarkdownContent content={msg.content} />
                  )}

                  {/* Подсказка, если модель не поддерживает Tools */}
                  {msg.toolsUnsupportedHint && (
                    <div className="mt-2.5 flex items-start gap-2 rounded-[12px] border border-amber-300/25 bg-amber-400/10 px-2.5 py-2 text-[11.5px] text-amber-200">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
                      <span>{msg.toolsUnsupportedHint}</span>
                    </div>
                  )}

                  {/* Карточки выполненных действий (создана / обновлена / удалена заметка) */}
                  {msg.actionCards && msg.actionCards.length > 0 && (
                    <div className="mt-2.5 space-y-1.5">
                      {msg.actionCards.map((card, cIdx) => {
                        const isDeleted = card.kind === 'deleted';
                        const Icon =
                          card.kind === 'created'
                            ? FilePlus2
                            : card.kind === 'edited'
                            ? FileEdit
                            : Trash2;
                        return (
                          <div
                            key={`${card.path}-${cIdx}`}
                            className="flex items-center justify-between gap-2 rounded-[14px] border border-line bg-white/[0.05] px-3 py-2"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <Icon
                                className={`h-4 w-4 shrink-0 ${
                                  isDeleted ? 'text-rose-300' : 'text-accent'
                                }`}
                                strokeWidth={1.6}
                              />
                              <span className="truncate text-[12px] font-medium text-fg">
                                {card.summary}
                              </span>
                            </div>
                            {!isDeleted && (
                              <button
                                type="button"
                                onClick={() => handleOpenNoteFromCard(card.path)}
                                className="glass-pill inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium text-fg transition-colors hover:bg-white/[0.14] active:scale-95"
                              >
                                <span>Открыть</span>
                                <ArrowUpRight className="h-3 w-3" strokeWidth={1.6} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Карточки подтверждения удаления заметки */}
                  {msg.pendingActions && msg.pendingActions.length > 0 && (
                    <div className="mt-2.5 space-y-2">
                      {msg.pendingActions.map((pending) => {
                        const busy = confirmingActionId === pending.action_id;
                        return (
                          <div
                            key={pending.action_id}
                            className="rounded-[15px] border border-rose-400/30 bg-rose-500/12 p-3"
                          >
                            <div className="flex items-start gap-2">
                              <AlertTriangle
                                className="mt-0.5 h-4 w-4 shrink-0 text-rose-300"
                                strokeWidth={1.6}
                              />
                              <p className="text-[12.5px] leading-snug text-rose-100">
                                {pending.description}
                              </p>
                            </div>

                            {pending.resolved ? (
                              <div className="mt-2 text-[11.5px] font-medium text-fg-2">
                                {pending.resolved === 'approved'
                                  ? '✓ Подтверждено — перемещено в корзину'
                                  : '✕ Удаление отменено'}
                              </div>
                            ) : (
                              <div className="mt-2.5 flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void confirmPendingAction(msg.id, pending.action_id, true)
                                  }
                                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full border border-rose-300/35 bg-rose-500/30 px-3 text-[12px] font-medium text-rose-50 transition-colors hover:bg-rose-500/45 active:scale-95 disabled:opacity-50"
                                >
                                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                  <span>Подтвердить</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void confirmPendingAction(msg.id, pending.action_id, false)
                                  }
                                  className="glass-pill inline-flex h-8 flex-1 items-center justify-center rounded-full px-3 text-[12px] font-medium text-fg-2 transition-colors hover:bg-white/[0.11] hover:text-fg active:scale-95 disabled:opacity-50"
                                >
                                  Отмена
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {sending && (
          <div className="flex items-start">
            <div className="glass-card inline-flex items-center gap-2 rounded-[16px] px-3.5 py-2 text-[12.5px] text-fg-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" strokeWidth={1.6} />
              <span>ИИ думает и проверяет заметки…</span>
            </div>
          </div>
        )}
      </div>

      {/* Поле ввода */}
      <form
        onSubmit={handleSubmit}
        style={isMobile ? { paddingBottom: 'max(env(safe-area-inset-bottom), 10px)' } : undefined}
        className="shrink-0 border-t border-line px-3.5 py-2.5"
      >
        <div className="glass-pill flex items-end gap-2 rounded-[20px] px-3 py-1.5 focus-within:border-[var(--glass-cta-border)]">
          <textarea
            rows={1}
            value={draft}
            disabled={!activeProfile || sending}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={
              activeProfile
                ? 'Спросите ИИ или попросите создать заметку…'
                : 'Сначала добавьте API-ключ…'
            }
            className="max-h-[110px] min-h-[34px] flex-1 resize-none bg-transparent py-1.5 text-[14px] text-fg outline-none placeholder:text-fg-3 disabled:opacity-50 sm:text-[13.5px]"
          />
          <button
            type="submit"
            disabled={!activeProfile || sending || !draft.trim()}
            aria-label="Отправить сообщение"
            className="glass-cta mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full outline-none transition-transform active:scale-90 disabled:opacity-40"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.6} />
            ) : (
              <Send className="h-3.5 w-3.5" strokeWidth={1.7} />
            )}
          </button>
        </div>
      </form>
    </div>
  );

  if (isMobile) {
    return (
      <AnimatePresence>
        {chatOpen && (
          <>
            <motion.div
              key="ai-mobile-backdrop"
              variants={BACKDROP_VARIANTS}
              initial="hidden"
              animate="visible"
              exit="exit"
              onClick={() => setChatOpen(false)}
              className="fixed inset-0 z-40 bg-black/50"
            />
            <motion.aside
              key="ai-mobile-sheet"
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={SPRING_PANEL}
              aria-label="ИИ-ассистент"
              style={{ paddingTop: 'env(safe-area-inset-top)' }}
              className="fixed inset-0 z-50 flex h-[100dvh] w-full flex-col overflow-hidden border-0 bg-[#F4F6FA]/[0.97] shadow-modal backdrop-blur-2xl dark:bg-[#16181D]/[0.97]"
            >
              {panelContent}
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    );
  }

  return (
    <AnimatePresence initial={false}>
      {chatOpen && (
        <motion.aside
          key="ai-desktop-panel"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: PANEL_WIDTH, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={SPRING_PANEL}
          aria-label="ИИ-ассистент"
          className="relative z-20 h-full shrink-0 overflow-hidden border-l border-line bg-[#F4F6FA]/[0.97] shadow-modal backdrop-blur-2xl dark:bg-[#16181D]/[0.97]"
        >
          <div className="h-full" style={{ width: PANEL_WIDTH }}>
            {panelContent}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
