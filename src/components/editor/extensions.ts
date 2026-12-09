import {
  autocompletion,
  type Completion,
  type CompletionContext,
} from '@codemirror/autocomplete';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { type Extension } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import type { NoteMeta } from '../../types';
import { playTick } from '../../utils/sound';

interface DecoSpec {
  from: number;
  to: number;
  deco: Decoration;
  isReplace: boolean;
}

interface SelRange {
  from: number;
  to: number;
}

class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    private readonly bracketFrom: number
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.bracketFrom === this.bracketFrom;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = this.checked;
    input.className = 'cm-md-checkbox';
    input.setAttribute('aria-label', 'Отметить задачу');
    input.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const slice = view.state.doc.sliceString(this.bracketFrom, this.bracketFrom + 3);
      if (slice.length === 3 && slice.startsWith('[') && slice.endsWith(']')) {
        playTick();
        view.dispatch({
          changes: {
            from: this.bracketFrom,
            to: this.bracketFrom + 3,
            insert: this.checked ? '[ ]' : '[x]',
          },
        });
      }
    });
    return input;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

function isFenceLine(text: string): boolean {
  const t = text.trim();
  return t.startsWith('```') || t.startsWith('~~~');
}

function isInsideFence(view: EditorView, uptoLine: number): boolean {
  let inFence = false;
  for (let i = 1; i < uptoLine; i += 1) {
    if (isFenceLine(view.state.doc.line(i).text)) inFence = !inFence;
  }
  return inFence;
}

/**
 * Декорации одной строки.
 * Вики-ссылки и инлайн-разметка раскрываются в «сырой» вид только когда
 * курсор/выделение касается самой конструкции, а не всей строки.
 */
function collectLineDecorations(
  lineFrom: number,
  text: string,
  lineActive: boolean,
  selection: SelRange[],
  specs: DecoSpec[]
): void {
  const touches = (from: number, to: number) =>
    selection.some((r) => r.from <= to && r.to >= from);

  const replaced: Array<{ from: number; to: number }> = [];
  const addReplace = (from: number, to: number, deco: Decoration) => {
    if (from >= to) return;
    for (const r of replaced) {
      if (from < r.to && to > r.from) return;
    }
    replaced.push({ from, to });
    specs.push({ from, to, deco, isReplace: true });
  };
  const addMark = (from: number, to: number, deco: Decoration) => {
    if (from >= to) return;
    specs.push({ from, to, deco, isReplace: false });
  };

  // 1. Заголовки: размер строки применяется всегда, маркер # прячем на неактивной строке
  const heading = /^(#{1,6})(\s+)/.exec(text);
  if (heading) {
    specs.push({
      from: lineFrom,
      to: lineFrom,
      deco: Decoration.line({ class: `cm-md-h${heading[1].length}` }),
      isReplace: false,
    });
    if (!lineActive) {
      addReplace(lineFrom, lineFrom + heading[0].length, Decoration.replace({}));
    }
  }

  // 2. Чекбоксы задач
  const task = /^(\s*[-*+]\s+)\[([ xX])\]/.exec(text);
  if (task) {
    const bracketStart = lineFrom + task[1].length;
    if (!touches(bracketStart, bracketStart + 3)) {
      addReplace(
        bracketStart,
        bracketStart + 3,
        Decoration.replace({
          widget: new CheckboxWidget(task[2].toLowerCase() === 'x', bracketStart),
        })
      );
    }
  }

  // 3. Вики-ссылки: [[Цель]] и [[Цель|Отображаемое имя]]
  const wikiRe = /\[\[([^\[\]\n]+?)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = wikiRe.exec(text)) !== null) {
    const start = lineFrom + m.index;
    const end = start + m[0].length;
    if (touches(start, end)) continue;

    const inner = m[1];
    const pipe = inner.indexOf('|');
    const target = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
    const labelFrom = pipe >= 0 ? start + 2 + pipe + 1 : start + 2;

    addReplace(start, labelFrom, Decoration.replace({}));
    addMark(
      labelFrom,
      end - 2,
      Decoration.mark({
        class: 'cm-wikilink',
        attributes: { 'data-wikilink': target },
      })
    );
    addReplace(end - 2, end, Decoration.replace({}));
  }

  // 4. Инлайн-код
  const codeRe = /`([^`\n]+)`/g;
  while ((m = codeRe.exec(text)) !== null) {
    const s = lineFrom + m.index;
    const e = s + m[0].length;
    if (touches(s, e)) continue;
    addReplace(s, s + 1, Decoration.replace({}));
    addMark(s + 1, e - 1, Decoration.mark({ class: 'cm-md-code' }));
    addReplace(e - 1, e, Decoration.replace({}));
  }

  // 5. Жирный
  const boldRe = /(\*\*|__)([^\s*_](?:.*?[^\s*_])?)\1/g;
  while ((m = boldRe.exec(text)) !== null) {
    const s = lineFrom + m.index;
    const e = s + m[0].length;
    if (touches(s, e)) continue;
    addReplace(s, s + 2, Decoration.replace({}));
    addMark(s + 2, e - 2, Decoration.mark({ class: 'cm-md-bold' }));
    addReplace(e - 2, e, Decoration.replace({}));
  }

  // 6. Курсив
  const italicRe = /(^|[^*_])(\*|_)([^\s*_](?:[^*_]*?[^\s*_])?)\2(?![*_])/g;
  while ((m = italicRe.exec(text)) !== null) {
    const s = lineFrom + m.index + m[1].length;
    const e = s + 1 + m[3].length + 1;
    if (touches(s, e)) continue;
    addReplace(s, s + 1, Decoration.replace({}));
    addMark(s + 1, e - 1, Decoration.mark({ class: 'cm-md-italic' }));
    addReplace(e - 1, e, Decoration.replace({}));
  }

  // 7. Зачёркнутый
  const strikeRe = /~~([^~\n]+)~~/g;
  while ((m = strikeRe.exec(text)) !== null) {
    const s = lineFrom + m.index;
    const e = s + m[0].length;
    if (touches(s, e)) continue;
    addReplace(s, s + 2, Decoration.replace({}));
    addMark(s + 2, e - 2, Decoration.mark({ class: 'cm-md-strike' }));
    addReplace(e - 2, e, Decoration.replace({}));
  }

  // 8. #Теги — компактные чипы (всегда)
  const tagRe = /(^|[\s(\[{,;:])#([\p{L}_][\p{L}\p{N}_\-/]*)/gu;
  while ((m = tagRe.exec(text)) !== null) {
    const s = lineFrom + m.index + m[1].length;
    addMark(s, s + 1 + m[2].length, Decoration.mark({ class: 'cm-md-tag' }));
  }
}

function buildLivePreviewDecorations(view: EditorView): DecorationSet {
  const focused = view.hasFocus;
  const selection: SelRange[] = focused
    ? view.state.selection.ranges.map((r) => ({ from: r.from, to: r.to }))
    : [];
  const activeLines = new Set<number>();
  for (const r of selection) {
    const a = view.state.doc.lineAt(r.from).number;
    const b = view.state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n += 1) activeLines.add(n);
  }

  const specs: DecoSpec[] = [];
  const processed = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    const firstLine = view.state.doc.lineAt(from).number;
    const lastLine = view.state.doc.lineAt(to).number;
    let inFence = isInsideFence(view, firstLine);

    for (let ln = firstLine; ln <= lastLine; ln += 1) {
      const line = view.state.doc.line(ln);
      const fenceMarker = isFenceLine(line.text);

      if (!processed.has(ln)) {
        processed.add(ln);

        // Блоки кода: мягкий фон по строкам, скругление на краях
        if (fenceMarker || inFence) {
          const cls = ['cm-md-cb'];
          if (fenceMarker && !inFence) cls.push('cm-md-cb-start');
          if (fenceMarker && inFence) cls.push('cm-md-cb-end');
          specs.push({
            from: line.from,
            to: line.from,
            deco: Decoration.line({ class: cls.join(' ') }),
            isReplace: false,
          });
        } else {
          collectLineDecorations(line.from, line.text, activeLines.has(ln), selection, specs);
        }
      }

      if (fenceMarker) inFence = !inFence;
    }
  }

  specs.sort((a, b) => {
    if (a.from !== b.from) return a.from - b.from;
    if (a.to !== b.to) return a.to - b.to;
    return Number(a.isReplace) - Number(b.isReplace);
  });

  const ranges = [];
  let lastReplaceEnd = -1;
  for (const spec of specs) {
    if (spec.isReplace) {
      if (spec.from < lastReplaceEnd) continue;
      lastReplaceEnd = spec.to;
    }
    ranges.push(spec.deco.range(spec.from, spec.to));
  }
  return Decoration.set(ranges, true);
}

export function createLivePreviewPlugin(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildLivePreviewDecorations(view);
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.focusChanged
        ) {
          this.decorations = buildLivePreviewDecorations(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations }
  );
}

/**
 * Режим «Дзен / Печатная машинка»: мягко приглушает все строки документа (opacity: 0.35),
 * кроме активного абзаца, в котором находится курсор.
 */
function buildZenDecorations(view: EditorView): DecorationSet {
  const doc = view.state.doc;
  const cursorLine = view.state.selection.main.head
    ? doc.lineAt(view.state.selection.main.head).number
    : 1;

  // Находим границы активного абзаца (смежные непустые строки вокруг курсора)
  let focusStart = cursorLine;
  let focusEnd = cursorLine;
  while (focusStart > 1 && doc.line(focusStart - 1).text.trim() !== '') {
    focusStart -= 1;
  }
  while (focusEnd < doc.lines && doc.line(focusEnd + 1).text.trim() !== '') {
    focusEnd += 1;
  }

  const ranges = [];
  const seen = new Set<number>();
  for (const { from, to } of view.visibleRanges) {
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    for (let ln = first; ln <= last; ln += 1) {
      if (seen.has(ln)) continue;
      seen.add(ln);
      if (ln < focusStart || ln > focusEnd) {
        const line = doc.line(ln);
        ranges.push(Decoration.line({ class: 'cm-zen-dim' }).range(line.from));
      }
    }
  }
  return Decoration.set(ranges, true);
}

export function createZenFocusPlugin(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildZenDecorations(view);
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.focusChanged
        ) {
          this.decorations = buildZenDecorations(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations }
  );
}

function fuzzyScore(haystack: string, needle: string): number | null {
  if (!needle) return 100;
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  if (h === n) return 1000;
  if (h.startsWith(n)) return 600;
  const idx = h.indexOf(n);
  if (idx !== -1) return 400 - idx;

  let hi = 0;
  let score = 0;
  for (let ni = 0; ni < n.length; ni += 1) {
    const found = h.indexOf(n[ni], hi);
    if (found === -1) return null;
    score += found === hi ? 12 : 4;
    hi = found + 1;
  }
  return 100 + score;
}

export function createWikiLinkCompletion(getNotes: () => NoteMeta[]): Extension {
  return autocompletion({
    override: [
      (context: CompletionContext) => {
        const match = context.matchBefore(/\[\[([^\[\]\n]*)/);
        if (!match) return null;

        const query = match.text.slice(2);
        const after = context.state.doc.sliceString(match.to, match.to + 2);
        const replaceTo = after === ']]' ? match.to + 2 : match.to;

        const options: Array<Completion & { _score: number }> = [];
        for (const note of getNotes()) {
          const sTitle = fuzzyScore(note.title, query);
          const sPath = fuzzyScore(note.rel_path, query);
          const best = Math.max(sTitle ?? -1, sPath ?? -1);
          if (best < 0 && query.length > 0) continue;

          options.push({
            label: note.title,
            detail: note.rel_path !== `${note.title}.md` ? note.rel_path : undefined,
            apply: (view) => {
              const insertion = `[[${note.title}]]`;
              view.dispatch({
                changes: { from: match.from, to: replaceTo, insert: insertion },
                selection: { anchor: match.from + insertion.length },
              });
            },
            _score: best,
          });
        }
        options.sort((a, b) => b._score - a._score || a.label.localeCompare(b.label));

        return { from: match.from, to: replaceTo, options, filter: false };
      },
    ],
    activateOnTyping: true,
  });
}

export function createWikiLinkClickHandler(
  getOnOpen: () => (target: string) => void,
  isLivePreview: () => boolean
): Extension {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const el = event.target as HTMLElement | null;
      const wikiSpan = el?.closest('.cm-wikilink') as HTMLElement | null;

      if (wikiSpan && isLivePreview()) {
        const target = wikiSpan.getAttribute('data-wikilink');
        if (target) {
          event.preventDefault();
          event.stopPropagation();
          getOnOpen()(target);
          return true;
        }
      }

      if (event.ctrlKey || event.metaKey) {
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        const line = view.state.doc.lineAt(pos);
        const offset = pos - line.from;
        const re = /\[\[([^\[\]\n]+?)\]\]/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(line.text)) !== null) {
          if (offset >= m.index && offset <= m.index + m[0].length) {
            const target = m[1].split('|')[0]?.split('#')[0]?.trim();
            if (target) {
              event.preventDefault();
              event.stopPropagation();
              getOnOpen()(target);
              return true;
            }
          }
        }
      }
      return false;
    },
  });
}

/** Подсветка синтаксиса в палитре Gemini (без подчёркивания заголовков и с высоким контрастом кода). */
export function createGeminiHighlight(isDark: boolean): Extension {
  const style = HighlightStyle.define(
    isDark
      ? [
          { tag: t.heading, color: '#E3E3E3', fontWeight: '700', textDecoration: 'none' },
          { tag: t.strong, fontWeight: '700', color: '#F1F3F4' },
          { tag: t.emphasis, fontStyle: 'italic', color: '#E3E3E3' },
          { tag: t.strikethrough, textDecoration: 'line-through', color: '#8E918F' },
          { tag: [t.link, t.url], color: '#A8C7FA', textDecoration: 'none' },
          { tag: [t.processingInstruction, t.meta, t.punctuation], color: '#8E918F' },
          { tag: t.quote, color: '#C4C7C5', fontStyle: 'italic' },
          { tag: [t.keyword, t.controlKeyword, t.modifier], color: '#C58AF9' },
          { tag: [t.function(t.variableName), t.definition(t.variableName)], color: '#A8C7FA' },
          { tag: [t.typeName, t.className, t.namespace], color: '#FDD663' },
          { tag: [t.string, t.special(t.string)], color: '#81C995' },
          { tag: [t.number, t.bool, t.atom], color: '#F28B82' },
          { tag: [t.comment, t.lineComment, t.blockComment], color: '#8E918F', fontStyle: 'italic' },
          { tag: [t.variableName, t.propertyName], color: '#E3E3E3' },
          { tag: t.operator, color: '#8AB4F8' },
        ]
      : [
          { tag: t.heading, color: '#1F1F1F', fontWeight: '700', textDecoration: 'none' },
          { tag: t.strong, fontWeight: '700', color: '#1F1F1F' },
          { tag: t.emphasis, fontStyle: 'italic', color: '#1F1F1F' },
          { tag: t.strikethrough, textDecoration: 'line-through', color: '#747775' },
          { tag: [t.link, t.url], color: '#0B57D0', textDecoration: 'none' },
          { tag: [t.processingInstruction, t.meta, t.punctuation], color: '#747775' },
          { tag: t.quote, color: '#444746', fontStyle: 'italic' },
          { tag: [t.keyword, t.controlKeyword, t.modifier], color: '#7E22CE' },
          { tag: [t.function(t.variableName), t.definition(t.variableName)], color: '#0B57D0' },
          { tag: [t.typeName, t.className, t.namespace], color: '#B06000' },
          { tag: [t.string, t.special(t.string)], color: '#137333' },
          { tag: [t.number, t.bool, t.atom], color: '#C5221F' },
          { tag: [t.comment, t.lineComment, t.blockComment], color: '#747775', fontStyle: 'italic' },
          { tag: [t.variableName, t.propertyName], color: '#1F1F1F' },
          { tag: t.operator, color: '#0B57D0' },
        ]
  );
  return syntaxHighlighting(style);
}

/** Тема CodeMirror целиком на CSS-переменных — меняется вместе с темой приложения. */
export function createEditorTheme(isDark: boolean): Extension {
  return [
    createGeminiHighlight(isDark),
    EditorView.theme(
      {
        '&': {
          backgroundColor: 'transparent',
          color: 'var(--text-primary)',
          height: '100%',
          fontFamily: 'var(--font-ui)',
        },
        '.cm-scroller': {
          fontFamily: 'var(--font-ui) !important',
          lineHeight: '1.75',
        },
        '.cm-content': {
          maxWidth: '760px',
          margin: '0 auto',
          padding: '12px 24px 180px 24px',
          caretColor: 'var(--accent-blue)',
          fontFamily: 'var(--font-ui)',
        },
        '.cm-cursor, .cm-dropCursor': {
          borderLeftColor: 'var(--accent-blue)',
          borderLeftWidth: '2px',
        },
        '.cm-activeLine': { backgroundColor: 'transparent' },
        '.cm-gutters': { display: 'none' },
        '.cm-tooltip.cm-tooltip-autocomplete': {
          backgroundColor: 'var(--bg-surface-elevated)',
          border: 'none',
          borderRadius: '18px',
          boxShadow: 'var(--elevation-float)',
          padding: '6px',
          overflow: 'hidden',
        },
        '.cm-tooltip.cm-tooltip-autocomplete > ul': {
          fontFamily: 'var(--font-ui)',
          maxHeight: '260px',
        },
        '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
          borderRadius: '9999px',
          padding: '6px 14px',
          color: 'var(--text-secondary)',
          lineHeight: '1.5',
        },
        '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
          backgroundColor: 'var(--bg-pill-active)',
          color: 'var(--text-pill-active)',
        },
        '.cm-completionDetail': {
          fontFamily: 'var(--font-mono)',
          fontSize: '11px',
          fontStyle: 'normal',
          marginLeft: '10px',
          opacity: '0.7',
        },
      },
      { dark: isDark }
    ),
  ];
}
