import { AnimatePresence, motion } from 'framer-motion';
import { ArrowDownLeft, ArrowUpRight, Hash, Sparkles, X } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useAppStore } from '../../store/useAppStore';
import { BACKDROP_VARIANTS, LIST_ITEM, LIST_STAGGER, SPRING_PANEL } from '../../styles/motion';

const PANEL_WIDTH = 288;

const noExt = (p: string) => p.replace(/\.md$/i, '').toLowerCase();

/** Контекст строки: вики-ссылки показываем как чистые подписи, упоминание текущей заметки подсвечиваем. */
function ContextText({ text, targetPath, targetTitle }: { text: string; targetPath: string; targetTitle: string }) {
  const clean = text.replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, '').replace(/^#+\s*/, '');
  const re = /\[\[([^\[\]\n]+?)\]\]/g;
  const parts: ReactNode[] = [];
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(clean)) !== null) {
    if (m.index > last) parts.push(<Fragment key={key++}>{clean.slice(last, m.index)}</Fragment>);
    const inner = m[1];
    const pipe = inner.indexOf('|');
    const target = (pipe >= 0 ? inner.slice(0, pipe) : inner).split('#')[0].trim();
    const label = (pipe >= 0 ? inner.slice(pipe + 1) : inner).trim();
    const mentions =
      noExt(target) === noExt(targetPath) || target.toLowerCase() === targetTitle.toLowerCase();
    parts.push(
      <span
        key={key++}
        className={
          mentions
            ? 'rounded-full bg-[var(--link-bg)] px-1.5 py-px font-medium text-accent'
            : 'text-fg-2'
        }
      >
        {label}
      </span>
    );
    last = m.index + m[0].length;
  }
  if (last < clean.length) parts.push(<Fragment key={key++}>{clean.slice(last)}</Fragment>);
  return <>{parts}</>;
}

function SectionTitle({
  icon,
  title,
  count,
}: {
  icon: ReactNode;
  title: string;
  count?: number;
}) {
  return (
    <div className="mb-3 flex items-center justify-between px-1">
      <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-fg-3">
        {icon}
        {title}
      </div>
      {count !== undefined && (
        <span className="rounded-full bg-elevated px-2.5 py-0.5 font-mono text-[11px] text-fg-2">
          {count}
        </span>
      )}
    </div>
  );
}

export function RightPanel() {
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  const activeTabPath = useAppStore((s) => s.activeTabPath);
  const notes = useAppStore((s) => s.notes);
  const backlinks = useAppStore((s) => s.backlinks);
  const allTags = useAppStore((s) => s.allTags);

  const openNote = useAppStore((s) => s.openNote);
  const openNoteByWikiLink = useAppStore((s) => s.openNoteByWikiLink);
  const setQuickSwitcherOpen = useAppStore((s) => s.setQuickSwitcherOpen);
  const setRightPanelOpen = useAppStore((s) => s.setRightPanelOpen);
  const isMobile = useIsMobile();

  const activeMeta = notes.find((n) => n.rel_path === activeTabPath) ?? null;
  const incoming = activeTabPath ? backlinks[activeTabPath] ?? [] : [];
  const outgoing = activeMeta?.links ?? [];

  const noteExists = (target: string) => {
    const lower = target.toLowerCase().replace(/\.md$/i, '');
    return notes.some(
      (n) => noExt(n.rel_path) === lower || n.title.toLowerCase() === lower
    );
  };

  const searchTag = (tag: string) => {
    if (isMobile) setRightPanelOpen(false);
    window.dispatchEvent(new CustomEvent<string>('localnotes:search', { detail: `#${tag}` }));
    setQuickSwitcherOpen(true);
  };

  const panelBody = (
    <>
      {/* Входящие ссылки */}
      <section className="mb-7">
        <SectionTitle
          icon={<ArrowDownLeft className="h-4 w-4 text-accent" />}
          title="Входящие ссылки"
          count={incoming.length}
        />
        {!activeTabPath ? (
          <p className="px-1 text-[13px] text-fg-3">Откройте заметку, чтобы увидеть связи</p>
        ) : incoming.length === 0 ? (
          <p className="px-1 text-[13px] text-fg-3">На эту заметку пока никто не ссылается</p>
        ) : (
          <motion.ul
            key={activeTabPath}
            variants={LIST_STAGGER}
            initial="hidden"
            animate="visible"
            className="space-y-2"
          >
            {incoming.map((item, idx) => (
              <motion.li key={`${item.source_path}-${item.line_number}-${idx}`} variants={LIST_ITEM}>
                <button
                  type="button"
                  onClick={() => {
                    void openNote(item.source_path);
                    if (isMobile) setRightPanelOpen(false);
                  }}
                  className="block w-full rounded-[16px] bg-elevated p-3.5 text-left outline-none transition-[background-color,transform] duration-200 hover:bg-active focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.985]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13.5px] font-semibold text-fg">
                      {item.source_title}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-fg-3">
                      стр. {item.line_number}
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-fg-2">
                    <ContextText
                      text={item.context}
                      targetPath={activeTabPath}
                      targetTitle={activeMeta?.title ?? ''}
                    />
                  </p>
                </button>
              </motion.li>
            ))}
          </motion.ul>
        )}
      </section>

      {/* Исходящие ссылки */}
      <section className="mb-7">
        <SectionTitle
          icon={<ArrowUpRight className="h-4 w-4 text-accent-2" />}
          title="Исходящие ссылки"
          count={outgoing.length}
        />
        {outgoing.length === 0 ? (
          <p className="px-1 text-[13px] text-fg-3">В заметке нет исходящих ссылок</p>
        ) : (
          <motion.ul
            key={`out-${activeTabPath}`}
            variants={LIST_STAGGER}
            initial="hidden"
            animate="visible"
            className="space-y-1.5"
          >
            {outgoing.map((target) => {
              const exists = noteExists(target);
              return (
                <motion.li key={target} variants={LIST_ITEM}>
                  <button
                    type="button"
                    onClick={() => {
                      void openNoteByWikiLink(target);
                      if (isMobile) setRightPanelOpen(false);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-[16px] bg-elevated px-3.5 py-2.5 text-left outline-none transition-[background-color,transform] duration-200 hover:bg-active focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.985]"
                  >
                    <span className="truncate text-[13.5px] font-medium text-fg">{target}</span>
                    {!exists && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-400/15 px-2 py-0.5 text-[11px] font-medium text-amber-400">
                        <Sparkles className="h-3 w-3" />
                        создать
                      </span>
                    )}
                  </button>
                </motion.li>
              );
            })}
          </motion.ul>
        )}
      </section>

      {/* Теги Vault */}
      <section>
        <SectionTitle
          icon={<Hash className="h-4 w-4 text-fg-3" />}
          title="Теги Vault"
          count={allTags.length}
        />

        {activeMeta && activeMeta.tags.length > 0 && (
          <div className="mb-4">
            <p className="mb-2 px-1 text-[12px] text-fg-3">В этой заметке</p>
            <div className="flex flex-wrap gap-1.5">
              {activeMeta.tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => searchTag(tag)}
                  className="rounded-full bg-pill px-3 py-1 font-mono text-[12px] text-pill-fg outline-none transition-[filter,transform] duration-200 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95"
                >
                  #{tag}
                </button>
              ))}
            </div>
          </div>
        )}

        {allTags.length === 0 ? (
          <p className="px-1 text-[13px] text-fg-3">Тегов пока нет</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => searchTag(tag)}
                className="rounded-full bg-elevated px-3 py-1 font-mono text-[12px] text-accent outline-none transition-[background-color,transform] duration-200 hover:bg-active focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95"
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </section>
    </>
  );

  if (isMobile) {
    return (
      <AnimatePresence>
        {rightPanelOpen && (
          <>
            <motion.div
              key="mobile-right-backdrop"
              variants={BACKDROP_VARIANTS}
              initial="hidden"
              animate="visible"
              exit="exit"
              onClick={() => setRightPanelOpen(false)}
              className="fixed inset-0 z-40 bg-[var(--scrim)] backdrop-blur-sm"
            />
            <motion.aside
              key="mobile-right-drawer"
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={SPRING_PANEL}
              drag="x"
              dragConstraints={{ left: 0, right: 320 }}
              dragElastic={0.08}
              onDragEnd={(_, info) => {
                if (info.offset.x > 70 || info.velocity.x > 300) {
                  setRightPanelOpen(false);
                }
              }}
              aria-label="Связи и теги"
              style={{
                paddingTop: 'env(safe-area-inset-top)',
                paddingBottom: 'env(safe-area-inset-bottom)',
              }}
              className="fixed inset-y-0 right-0 z-50 flex w-[84vw] max-w-[320px] flex-col overflow-hidden rounded-l-[28px] bg-surface shadow-modal"
            >
              <div className="flex h-[56px] shrink-0 items-center justify-between gap-2 px-4">
                <span className="pl-1 text-[16px] font-semibold tracking-tight text-fg">
                  Связи и теги
                </span>
                <button
                  type="button"
                  aria-label="Закрыть панель связей"
                  onClick={() => setRightPanelOpen(false)}
                  className="flex h-11 w-11 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-elevated hover:text-fg active:scale-90"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-2">
                {panelBody}
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    );
  }

  return (
    <AnimatePresence initial={false}>
      {rightPanelOpen && (
        <motion.aside
          key="right-panel"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: PANEL_WIDTH, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={SPRING_PANEL}
          className="relative h-full shrink-0 overflow-hidden bg-surface"
        >
          <div className="h-full overflow-y-auto px-4 pb-6 pt-5" style={{ width: PANEL_WIDTH }}>
            {panelBody}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
