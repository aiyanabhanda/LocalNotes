import {
  autocompletion,
  type Completion,
  type CompletionContext,
} from '@codemirror/autocomplete';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { StateField, type EditorState, type Extension } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import katex from 'katex';
import { getAttachmentObjectUrl } from '../../lib/ipc';
import type { NoteMeta } from '../../types';
import { playPop, playTick } from '../../utils/sound';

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

const AUDIO_EXT_RE = /\.(webm|ogg|mp3|m4a|wav)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp)$/i;

function livePosFromWidget(view: EditorView, dom: HTMLElement, fallback: number): number {
  try {
    const pos = view.posAtDOM(dom);
    if (typeof pos === 'number' && pos >= 0 && pos <= view.state.doc.length) {
      return pos;
    }
  } catch {
    // fallback below
  }
  return Math.max(0, Math.min(view.state.doc.length, fallback));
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
      const basePos = livePosFromWidget(view, input, this.bracketFrom);
      const line = view.state.doc.lineAt(Math.min(view.state.doc.length, basePos));
      const m = /^(\s*[-*+]\s+)\[([ xX])\]/.exec(line.text);
      const from = m ? line.from + m[1].length : basePos;
      const slice = view.state.doc.sliceString(from, from + 3);
      if (slice.length === 3 && slice.startsWith('[') && slice.endsWith(']')) {
        playTick();
        view.dispatch({
          changes: {
            from,
            to: from + 3,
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

class KatexWidget extends WidgetType {
  constructor(
    private readonly expr: string,
    private readonly displayMode: boolean,
    private readonly sourcePos: number
  ) {
    super();
  }

  eq(other: KatexWidget): boolean {
    return (
      other.expr === this.expr &&
      other.displayMode === this.displayMode &&
      other.sourcePos === this.sourcePos
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.displayMode ? 'div' : 'span');
    el.className = this.displayMode ? 'cm-katex-block' : 'cm-katex-inline';
    el.title = 'Нажмите, чтобы редактировать формулу LaTeX';
    try {
      katex.render(this.expr.trim(), el, {
        displayMode: this.displayMode,
        throwOnError: false,
        strict: false,
      });
    } catch {
      el.textContent = this.expr;
    }
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const livePos = livePosFromWidget(view, el, this.sourcePos);
      view.dispatch({
        selection: {
          anchor: Math.min(view.state.doc.length, livePos + (this.displayMode ? 2 : 1)),
        },
      });
      view.focus();
    });
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const CALLOUT_LABELS: Record<string, { label: string; icon: string }> = {
  info: { label: 'Информация', icon: 'ℹ' },
  tip: { label: 'Совет', icon: '✦' },
  warning: { label: 'Внимание', icon: '⚠' },
  danger: { label: 'Важно', icon: '⛔' },
  note: { label: 'Заметка', icon: '✎' },
  quote: { label: 'Цитата', icon: '❝' },
};

class CalloutHeaderWidget extends WidgetType {
  constructor(
    private readonly kind: string,
    private readonly customTitle: string
  ) {
    super();
  }

  eq(other: CalloutHeaderWidget): boolean {
    return other.kind === this.kind && other.customTitle === this.customTitle;
  }

  toDOM(): HTMLElement {
    const meta = CALLOUT_LABELS[this.kind] ?? CALLOUT_LABELS.info;
    const wrap = document.createElement('span');
    wrap.className = `cm-callout-header cm-callout-header-${this.kind}`;
    const icon = document.createElement('span');
    icon.className = 'cm-callout-icon';
    icon.textContent = meta.icon;
    const title = document.createElement('span');
    title.className = 'cm-callout-title';
    title.textContent = this.customTitle || meta.label;
    wrap.appendChild(icon);
    wrap.appendChild(title);
    return wrap;
  }
}

class HrWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const hr = document.createElement('div');
    hr.className = 'cm-md-hr';
    return hr;
  }
}

class MarkdownTableWidget extends WidgetType {
  constructor(
    private readonly headers: string[],
    private readonly rows: string[][],
    private readonly sourceFrom: number
  ) {
    super();
  }

  eq(other: MarkdownTableWidget): boolean {
    return (
      other.sourceFrom === this.sourceFrom &&
      other.headers.join('|') === this.headers.join('|') &&
      other.rows.map((r) => r.join('|')).join('\n') ===
        this.rows.map((r) => r.join('|')).join('\n')
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-md-table-wrap';
    wrap.title = 'Нажмите, чтобы редактировать таблицу';

    const table = document.createElement('table');
    table.className = 'cm-md-table';

    const thead = document.createElement('thead');
    const htr = document.createElement('tr');
    for (const h of this.headers) {
      const th = document.createElement('th');
      th.textContent = h;
      htr.appendChild(th);
    }
    thead.appendChild(htr);
    table.appendChild(thead);

    const renderCellInline = (cell: HTMLElement, raw: string) => {
      const tokenRe = /`([^`]+)`|==([^=]+)==|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = tokenRe.exec(raw)) !== null) {
        if (m.index > last) {
          cell.appendChild(document.createTextNode(raw.slice(last, m.index)));
        }
        if (m[1] !== undefined) {
          const code = document.createElement('code');
          code.className = 'cm-md-code';
          code.textContent = m[1];
          cell.appendChild(code);
        } else if (m[2] !== undefined) {
          const mark = document.createElement('span');
          mark.className = 'cm-md-highlight';
          mark.textContent = m[2];
          cell.appendChild(mark);
        } else if (m[3] !== undefined) {
          const strong = document.createElement('strong');
          strong.textContent = m[3];
          cell.appendChild(strong);
        } else if (m[4] !== undefined) {
          const em = document.createElement('em');
          em.textContent = m[4];
          cell.appendChild(em);
        }
        last = m.index + m[0].length;
      }
      if (last < raw.length) {
        cell.appendChild(document.createTextNode(raw.slice(last)));
      }
    };

    const tbody = document.createElement('tbody');
    for (const row of this.rows) {
      const tr = document.createElement('tr');
      for (let c = 0; c < this.headers.length; c += 1) {
        const td = document.createElement('td');
        renderCellInline(td, row[c] ?? '');
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);

    wrap.addEventListener('click', () => {
      const livePos = livePosFromWidget(view, wrap, this.sourceFrom);
      view.dispatch({ selection: { anchor: livePos } });
      view.focus();
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class ImageEmbedWidget extends WidgetType {
  constructor(
    private readonly relPath: string,
    private readonly alt: string,
    private readonly widthPx: number | null,
    private readonly from: number,
    private readonly to: number
  ) {
    super();
  }

  eq(other: ImageEmbedWidget): boolean {
    return (
      other.relPath === this.relPath &&
      other.widthPx === this.widthPx &&
      other.from === this.from &&
      other.to === this.to
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const figure = document.createElement('div');
    figure.className = 'cm-media-image-wrap';
    figure.setAttribute('data-image-path', this.relPath);

    const box = document.createElement('div');
    box.className = 'cm-media-image-box';
    if (this.widthPx) {
      box.style.width = `${this.widthPx}px`;
      box.style.maxWidth = '100%';
    } else {
      box.style.maxWidth = '100%';
    }

    const img = document.createElement('img');
    img.className = 'cm-media-image';
    img.alt = this.alt || this.relPath;
    img.draggable = false;

    let resolvedUrl = '';
    if (/^(https?:|data:|blob:)/i.test(this.relPath)) {
      resolvedUrl = this.relPath;
      img.src = resolvedUrl;
    } else {
      void getAttachmentObjectUrl(this.relPath)
        .then((url) => {
          resolvedUrl = url;
          img.src = url;
        })
        .catch(() => {
          box.classList.add('cm-media-image-error');
        });
    }

    const resolveEmbedRange = (): { from: number; to: number } => {
      const base = livePosFromWidget(view, figure, this.from);
      const line = view.state.doc.lineAt(Math.min(view.state.doc.length, base));
      const trimmed = line.text.trim();
      if (trimmed.startsWith('![[') || trimmed.startsWith('![')) {
        const startOff = Math.max(0, line.text.indexOf('!'));
        return { from: line.from + startOff, to: line.to };
      }
      return {
        from: Math.max(0, Math.min(view.state.doc.length, this.from)),
        to: Math.max(0, Math.min(view.state.doc.length, this.to)),
      };
    };

    const commitWidth = (nextWidthPx: number) => {
      const clamped = Math.max(120, Math.min(720, Math.round(nextWidthPx)));
      const range = resolveEmbedRange();
      const replacement = `![[${this.relPath}|${clamped}]]`;
      playTick();
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: replacement },
      });
    };

    img.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!resolvedUrl) return;
      playPop();
      window.dispatchEvent(
        new CustomEvent('localnotes:lightbox-image', {
          detail: { url: resolvedUrl, alt: this.alt || this.relPath },
        })
      );
    });

    // Плавающая мини-панель пресетов ширины + Обрезать + Увеличить
    const toolbar = document.createElement('div');
    toolbar.className = 'cm-media-image-toolbar';

    const presets: Array<{ label: string; pct: number }> = [
      { label: '25%', pct: 0.25 },
      { label: '50%', pct: 0.5 },
      { label: '75%', pct: 0.75 },
      { label: '100%', pct: 1.0 },
    ];
    for (const p of presets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cm-media-btn';
      btn.textContent = p.label;
      btn.title = `Ширина ${p.label}`;
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const containerW = Math.min(712, figure.parentElement?.clientWidth || 680);
        commitWidth(Math.round(containerW * p.pct));
      });
      toolbar.appendChild(btn);
    }

    const sep = document.createElement('span');
    sep.className = 'cm-media-sep';
    toolbar.appendChild(sep);

    const cropBtn = document.createElement('button');
    cropBtn.type = 'button';
    cropBtn.className = 'cm-media-btn cm-media-btn-accent';
    cropBtn.textContent = 'Обрезать';
    cropBtn.setAttribute('aria-label', 'Обрезать изображение');
    cropBtn.addEventListener('mousedown', (e) => e.preventDefault());
    cropBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!resolvedUrl) return;
      const range = resolveEmbedRange();
      playPop();
      window.dispatchEvent(
        new CustomEvent('localnotes:crop-image', {
          detail: {
            relPath: this.relPath,
            imageUrl: resolvedUrl,
            from: range.from,
            to: range.to,
            width: this.widthPx ?? undefined,
          },
        })
      );
    });
    toolbar.appendChild(cropBtn);

    const zoomBtn = document.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'cm-media-btn';
    zoomBtn.textContent = '⤢';
    zoomBtn.title = 'Открыть на весь экран';
    zoomBtn.setAttribute('aria-label', 'Открыть на весь экран');
    zoomBtn.addEventListener('mousedown', (e) => e.preventDefault());
    zoomBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!resolvedUrl) return;
      playPop();
      window.dispatchEvent(
        new CustomEvent('localnotes:lightbox-image', {
          detail: { url: resolvedUrl, alt: this.alt || this.relPath },
        })
      );
    });
    toolbar.appendChild(zoomBtn);

    // Боковая ручка плавного перетаскивания ширины
    const handle = document.createElement('div');
    handle.className = 'cm-media-resize-handle';
    handle.title = 'Потяните для изменения размера';
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = box.getBoundingClientRect().width;
      let latestW = startW;

      const onMove = (ev: PointerEvent) => {
        latestW = Math.max(120, Math.min(720, startW + (ev.clientX - startX)));
        box.style.width = `${Math.round(latestW)}px`;
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (Math.abs(latestW - startW) >= 4) {
          commitWidth(latestW);
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    box.appendChild(img);
    box.appendChild(toolbar);
    box.appendChild(handle);
    figure.appendChild(box);
    return figure;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function fmtAudioTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

class AudioEmbedWidget extends WidgetType {
  constructor(
    private readonly relPath: string,
    private readonly from: number,
    private readonly to: number
  ) {
    super();
  }

  eq(other: AudioEmbedWidget): boolean {
    return other.relPath === this.relPath && other.from === this.from && other.to === this.to;
  }

  toDOM(view: EditorView): HTMLElement {
    const pill = document.createElement('div');
    pill.className = 'cm-media-audio-pill';
    pill.setAttribute('data-audio-path', this.relPath);

    const audio = document.createElement('audio');
    audio.preload = 'metadata';

    void getAttachmentObjectUrl(this.relPath)
      .then((url) => {
        audio.src = url;
      })
      .catch(() => {
        // leave empty on error
      });

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'cm-audio-play-btn';
    playBtn.setAttribute('aria-label', 'Воспроизвести голосовое');
    playBtn.textContent = '▶';

    // Кликабельная волна / прогресс-бар
    const waveWrap = document.createElement('div');
    waveWrap.className = 'cm-audio-wave';
    const barHeights = [35, 65, 48, 88, 72, 42, 95, 60, 78, 52, 90, 64, 44, 80, 56, 70, 38, 62];
    const barEls: HTMLSpanElement[] = [];
    for (const h of barHeights) {
      const b = document.createElement('span');
      b.className = 'cm-audio-bar';
      b.style.height = `${Math.round((h / 100) * 22)}px`;
      waveWrap.appendChild(b);
      barEls.push(b);
    }

    const timeEl = document.createElement('span');
    timeEl.className = 'cm-audio-time';
    timeEl.textContent = '0:00 / 0:00';

    const speeds = [1, 1.5, 2];
    let speedIdx = 0;
    const speedBtn = document.createElement('button');
    speedBtn.type = 'button';
    speedBtn.className = 'cm-audio-speed-btn';
    speedBtn.textContent = '1x';
    speedBtn.title = 'Скорость воспроизведения';
    speedBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      playTick();
      speedIdx = (speedIdx + 1) % speeds.length;
      const rate = speeds[speedIdx];
      audio.playbackRate = rate;
      speedBtn.textContent = `${rate}x`;
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'cm-audio-del-btn';
    delBtn.setAttribute('aria-label', 'Удалить голосовое');
    delBtn.title = 'Удалить из заметки';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      playTick();
      audio.pause();
      const base = livePosFromWidget(view, pill, this.from);
      const line = view.state.doc.lineAt(Math.min(view.state.doc.length, base));
      const startOff = Math.max(0, line.text.indexOf('!'));
      const from = line.text.includes('![[') || line.text.includes('![') ? line.from + startOff : this.from;
      const to = line.text.includes('![[') || line.text.includes('![') ? line.to : this.to;
      view.dispatch({ changes: { from, to, insert: '' } });
    });

    let probingDuration = false;

    const syncUI = () => {
      if (probingDuration) return;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const cur = audio.currentTime || 0;
      timeEl.textContent = `${fmtAudioTime(cur)} / ${fmtAudioTime(dur)}`;
      const progress = dur > 0 ? cur / dur : 0;
      const litCount = Math.round(progress * barEls.length);
      barEls.forEach((b, idx) => {
        b.classList.toggle('cm-audio-bar-active', idx < litCount);
      });
    };

    const resolveInfinityDuration = () => {
      if (audio.duration === Infinity && !probingDuration) {
        probingDuration = true;
        const finishProbe = () => {
          audio.removeEventListener('timeupdate', finishProbe);
          audio.removeEventListener('seeked', finishProbe);
          probingDuration = false;
          audio.currentTime = 0;
          syncUI();
        };
        audio.addEventListener('timeupdate', finishProbe);
        audio.addEventListener('seeked', finishProbe);
        try {
          audio.currentTime = 1e101;
        } catch {
          probingDuration = false;
        }
      } else {
        syncUI();
      }
    };

    audio.addEventListener('loadedmetadata', resolveInfinityDuration);
    audio.addEventListener('durationchange', syncUI);
    audio.addEventListener('timeupdate', syncUI);
    audio.addEventListener('ended', () => {
      playBtn.textContent = '▶';
      syncUI();
    });

    playBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      playTick();
      if (audio.paused) {
        void audio.play().catch(() => {});
        playBtn.textContent = '⏸';
      } else {
        audio.pause();
        playBtn.textContent = '▶';
      }
    });

    waveWrap.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
      const rect = waveWrap.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      audio.currentTime = ratio * audio.duration;
      syncUI();
    });

    pill.appendChild(playBtn);
    pill.appendChild(waveWrap);
    pill.appendChild(timeEl);
    pill.appendChild(speedBtn);
    pill.appendChild(delBtn);
    pill.appendChild(audio);
    return pill;
  }

  destroy(dom: HTMLElement): void {
    const audio = dom.querySelector('audio');
    if (audio) {
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {
        // ignore cleanup errors
      }
    }
  }

  ignoreEvent(): boolean {
    return true;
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

  const trimmed = text.trim();

  // 0a. Горизонтальный разделитель --- / *** / ___
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) && !lineActive) {
    addReplace(
      lineFrom,
      lineFrom + text.length,
      Decoration.replace({ widget: new HrWidget() })
    );
    return;
  }

  // 0b. Однострочная блочная формула $$ ... $$
  if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4 && !lineActive) {
    const expr = trimmed.slice(2, -2);
    addReplace(
      lineFrom,
      lineFrom + text.length,
      Decoration.replace({ widget: new KatexWidget(expr, true, lineFrom) })
    );
    return;
  }

  // 0c. Встроенные медиа: ![[attachments/img.png|480]] или ![[attachments/voice.webm]] или ![alt](path)
  const wikiEmbed = /^!\[\[([^\[\]\n]+?)\]\]$/.exec(trimmed);
  const mdEmbed = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(trimmed);
  if ((wikiEmbed || mdEmbed) && !lineActive) {
    let relPath = '';
    let alt = '';
    let widthPx: number | null = null;
    if (wikiEmbed) {
      const parts = wikiEmbed[1].split('|');
      relPath = parts[0].trim();
      if (parts[1]) {
        const w = parseInt(parts[1].trim(), 10);
        if (!Number.isNaN(w) && w >= 60) widthPx = w;
        else alt = parts[1].trim();
      }
    } else if (mdEmbed) {
      alt = mdEmbed[1].trim();
      relPath = mdEmbed[2].trim();
    }

    const startOffset = text.indexOf('!');
    const absFrom = lineFrom + Math.max(0, startOffset);
    const absTo = lineFrom + text.length;

    if (AUDIO_EXT_RE.test(relPath)) {
      addReplace(
        absFrom,
        absTo,
        Decoration.replace({ widget: new AudioEmbedWidget(relPath, absFrom, absTo) })
      );
      return;
    }
    if (IMAGE_EXT_RE.test(relPath) || /^(https?:|data:|blob:)/i.test(relPath)) {
      addReplace(
        absFrom,
        absTo,
        Decoration.replace({
          widget: new ImageEmbedWidget(relPath, alt, widthPx, absFrom, absTo),
        })
      );
      return;
    }
  }

  // 1. Заголовки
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

  // 3. Инлайн-код (приоритет выше остальных инлайн-конструкций)
  const codeRe = /`([^`\n]+)`/g;
  const codeSpans: Array<{ from: number; to: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = codeRe.exec(text)) !== null) {
    const s = lineFrom + m.index;
    const e = s + m[0].length;
    codeSpans.push({ from: s, to: e });
    if (touches(s, e)) continue;
    addReplace(s, s + 1, Decoration.replace({}));
    addMark(s + 1, e - 1, Decoration.mark({ class: 'cm-md-code' }));
    addReplace(e - 1, e, Decoration.replace({}));
  }

  const insideCode = (from: number, to: number) =>
    codeSpans.some((c) => from < c.to && to > c.from);

  // 4. Инлайн LaTeX $...$
  const mathRe = /(?<!\\|\$)\$([^$\n]+?)(?<!\\)\$(?!\$)/g;
  while ((m = mathRe.exec(text)) !== null) {
    const s = lineFrom + m.index;
    const e = s + m[0].length;
    if (insideCode(s, e) || touches(s, e)) continue;
    addReplace(s, e, Decoration.replace({ widget: new KatexWidget(m[1], false, s) }));
  }

  // 5. Вики-ссылки: [[Цель]] и [[Цель|Отображаемое имя]] (не ![[...]])
  const wikiRe = /(?<!!)\[\[([^\[\]\n]+?)\]\]/g;
  while ((m = wikiRe.exec(text)) !== null) {
    const start = lineFrom + m.index;
    const end = start + m[0].length;
    if (insideCode(start, end) || touches(start, end)) continue;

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

  // 6. Выделение маркером ==текст==
  const highlightRe = /==([^=\n]+?)==/g;
  while ((m = highlightRe.exec(text)) !== null) {
    const s = lineFrom + m.index;
    const e = s + m[0].length;
    if (insideCode(s, e) || touches(s, e)) continue;
    addReplace(s, s + 2, Decoration.replace({}));
    addMark(s + 2, e - 2, Decoration.mark({ class: 'cm-md-highlight' }));
    addReplace(e - 2, e, Decoration.replace({}));
  }

  // 7. Жирный (**...** или __...__)
  const boldRe = /(\*\*|__)([^\s*_](?:.*?[^\s*_])?)\1/g;
  while ((m = boldRe.exec(text)) !== null) {
    const s = lineFrom + m.index;
    const e = s + m[0].length;
    if (insideCode(s, e) || touches(s, e)) continue;
    addReplace(s, s + 2, Decoration.replace({}));
    addMark(s + 2, e - 2, Decoration.mark({ class: 'cm-md-bold' }));
    addReplace(e - 2, e, Decoration.replace({}));
  }

  // 8. Курсив (*...* или _..._) — безопасно внутри списков и цитат
  const italicRe = /(^|[\s(>\[,;:—–-])(\*|_)([^\s*_](?:[^*_]*?[^\s*_])?)\2(?![*_\p{L}\p{N}])/gu;
  while ((m = italicRe.exec(text)) !== null) {
    const s = lineFrom + m.index + m[1].length;
    const e = s + 1 + m[3].length + 1;
    if (insideCode(s, e) || touches(s, e)) continue;
    addReplace(s, s + 1, Decoration.replace({}));
    addMark(s + 1, e - 1, Decoration.mark({ class: 'cm-md-italic' }));
    addReplace(e - 1, e, Decoration.replace({}));
  }

  // 9. Зачёркнутый
  const strikeRe = /~~([^~\n]+)~~/g;
  while ((m = strikeRe.exec(text)) !== null) {
    const s = lineFrom + m.index;
    const e = s + m[0].length;
    if (insideCode(s, e) || touches(s, e)) continue;
    addReplace(s, s + 2, Decoration.replace({}));
    addMark(s + 2, e - 2, Decoration.mark({ class: 'cm-md-strike' }));
    addReplace(e - 2, e, Decoration.replace({}));
  }

  // 10. #Теги — компактные чипы
  const tagRe = /(^|[\s(\[{,;:])#([\p{L}_][\p{L}\p{N}_\-/]*)/gu;
  while ((m = tagRe.exec(text)) !== null) {
    const s = lineFrom + m.index + m[1].length;
    const e = s + 1 + m[2].length;
    if (insideCode(s, e)) continue;
    addMark(s, e, Decoration.mark({ class: 'cm-md-tag' }));
  }
}

/**
 * Собирает многострочные block-декорации ($$...$$ формулы и Markdown-таблицы).
 * В CodeMirror 6 декорации с `block: true` обязаны поставляться через StateField.
 */
function buildBlockPreviewDecorations(state: EditorState): DecorationSet {
  const doc = state.doc;
  const selection: SelRange[] = state.selection.ranges.map((r) => ({ from: r.from, to: r.to }));
  const touchesRange = (from: number, to: number) =>
    selection.some((r) => r.from <= to && r.to >= from);

  const specs: DecoSpec[] = [];
  let inFence = false;
  let ln = 1;

  while (ln <= doc.lines) {
    const line = doc.line(ln);
    const trimmed = line.text.trim();
    const fenceMarker = isFenceLine(line.text);

    if (fenceMarker || inFence) {
      if (fenceMarker) inFence = !inFence;
      ln += 1;
      continue;
    }

    // Многострочный блок LaTeX: $$\n...\n$$
    if (trimmed === '$$') {
      let endLn = ln + 1;
      const mathLines: string[] = [];
      while (endLn <= doc.lines) {
        const t = doc.line(endLn).text.trim();
        if (t === '$$') break;
        mathLines.push(doc.line(endLn).text);
        endLn += 1;
      }
      if (endLn <= doc.lines && doc.line(endLn).text.trim() === '$$') {
        const blockFrom = line.from;
        const blockTo = doc.line(endLn).to;
        if (!touchesRange(blockFrom, blockTo)) {
          specs.push({
            from: blockFrom,
            to: blockTo,
            deco: Decoration.replace({
              widget: new KatexWidget(mathLines.join('\n'), true, blockFrom),
              block: true,
            }),
            isReplace: true,
          });
        }
        ln = endLn + 1;
        continue;
      }
    }

    // Таблицы Markdown: | col1 | col2 | + разделитель | --- | --- |
    if (
      trimmed.startsWith('|') &&
      ln + 1 <= doc.lines &&
      /^\|[\s:|-]+\|?$/.test(doc.line(ln + 1).text.trim())
    ) {
      let endLn = ln + 1;
      while (endLn + 1 <= doc.lines && doc.line(endLn + 1).text.trim().startsWith('|')) {
        endLn += 1;
      }
      const blockFrom = line.from;
      const blockTo = doc.line(endLn).to;
      if (!touchesRange(blockFrom, blockTo)) {
        const parseRow = (raw: string) =>
          raw
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => c.trim());
        const headers = parseRow(line.text);
        const rows: string[][] = [];
        for (let r = ln + 2; r <= endLn; r += 1) {
          rows.push(parseRow(doc.line(r).text));
        }
        specs.push({
          from: blockFrom,
          to: blockTo,
          deco: Decoration.replace({
            widget: new MarkdownTableWidget(headers, rows, blockFrom),
            block: true,
          }),
          isReplace: true,
        });
      }
      ln = endLn + 1;
      continue;
    }

    ln += 1;
  }

  return Decoration.set(
    specs.map((s) => s.deco.range(s.from, s.to)),
    true
  );
}

const liveBlockDecorationsField = StateField.define<DecorationSet>({
  create(state) {
    return buildBlockPreviewDecorations(state);
  },
  update(value, tr) {
    if (tr.docChanged || tr.selection) {
      return buildBlockPreviewDecorations(tr.state);
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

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
  const doc = view.state.doc;

  for (const { from, to } of view.visibleRanges) {
    const firstLine = doc.lineAt(from).number;
    const lastLine = doc.lineAt(to).number;
    let inFence = isInsideFence(view, firstLine);

    let ln = firstLine;
    while (ln <= lastLine) {
      if (processed.has(ln)) {
        ln += 1;
        continue;
      }

      const line = doc.line(ln);
      const trimmed = line.text.trim();
      const fenceMarker = isFenceLine(line.text);

      // Блоки кода
      if (fenceMarker || inFence) {
        processed.add(ln);
        const cls = ['cm-md-cb'];
        if (fenceMarker && !inFence) cls.push('cm-md-cb-start');
        if (fenceMarker && inFence) cls.push('cm-md-cb-end');
        specs.push({
          from: line.from,
          to: line.from,
          deco: Decoration.line({ class: cls.join(' ') }),
          isReplace: false,
        });
        if (fenceMarker) inFence = !inFence;
        ln += 1;
        continue;
      }

      // Многострочные $$...$$ обрабатываются в liveBlockDecorationsField
      if (trimmed === '$$') {
        let endLn = ln + 1;
        while (endLn <= doc.lines && doc.line(endLn).text.trim() !== '$$') {
          endLn += 1;
        }
        if (endLn <= doc.lines && doc.line(endLn).text.trim() === '$$') {
          for (let k = ln; k <= endLn; k += 1) processed.add(k);
          ln = endLn + 1;
          continue;
        }
      }

      // Коллаут-блоки: > [!info|warning|tip|danger|note|quote]
      const calloutStart = /^>\s*\[!(info|warning|tip|danger|note|quote)\]\s*(.*)$/i.exec(trimmed);
      if (calloutStart) {
        const kind = calloutStart[1].toLowerCase();
        const customTitle = calloutStart[2].trim();
        let endLn = ln;
        while (endLn + 1 <= doc.lines && doc.line(endLn + 1).text.trim().startsWith('>')) {
          endLn += 1;
        }
        for (let k = ln; k <= endLn; k += 1) {
          processed.add(k);
          const curLine = doc.line(k);
          const cls = ['cm-md-callout', `cm-md-callout-${kind}`];
          if (k === ln) cls.push('cm-md-callout-start');
          if (k === endLn) cls.push('cm-md-callout-end');
          specs.push({
            from: curLine.from,
            to: curLine.from,
            deco: Decoration.line({ class: cls.join(' ') }),
            isReplace: false,
          });
          if (k === ln && !activeLines.has(k)) {
            specs.push({
              from: curLine.from,
              to: curLine.to,
              deco: Decoration.replace({ widget: new CalloutHeaderWidget(kind, customTitle) }),
              isReplace: true,
            });
          } else if (k > ln) {
            const gtMatch = /^(\s*>\s?)/.exec(curLine.text);
            if (gtMatch && !activeLines.has(k)) {
              specs.push({
                from: curLine.from,
                to: curLine.from + gtMatch[0].length,
                deco: Decoration.replace({}),
                isReplace: true,
              });
            }
            collectLineDecorations(curLine.from, curLine.text, activeLines.has(k), selection, specs);
          }
        }
        ln = endLn + 1;
        continue;
      }

      // Многострочные таблицы обрабатываются в liveBlockDecorationsField
      if (
        trimmed.startsWith('|') &&
        ln + 1 <= doc.lines &&
        /^\|[\s:|-]+\|?$/.test(doc.line(ln + 1).text.trim())
      ) {
        let endLn = ln + 1;
        while (endLn + 1 <= doc.lines && doc.line(endLn + 1).text.trim().startsWith('|')) {
          endLn += 1;
        }
        for (let k = ln; k <= endLn; k += 1) processed.add(k);
        ln = endLn + 1;
        continue;
      }

      // Обычная цитата >
      if (trimmed.startsWith('>')) {
        specs.push({
          from: line.from,
          to: line.from,
          deco: Decoration.line({ class: 'cm-md-quote' }),
          isReplace: false,
        });
      }

      processed.add(ln);
      collectLineDecorations(line.from, line.text, activeLines.has(ln), selection, specs);
      ln += 1;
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
  return [
    liveBlockDecorationsField,
    ViewPlugin.fromClass(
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
    ),
  ];
}

function buildZenDecorations(view: EditorView): DecorationSet {
  const doc = view.state.doc;
  const cursorLine = view.state.selection.main.head
    ? doc.lineAt(view.state.selection.main.head).number
    : 1;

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

          const linkTarget = note.rel_path.toLowerCase().endsWith('.md')
            ? note.title
            : note.rel_path;

          options.push({
            label: note.title,
            detail: note.rel_path !== `${note.title}.md` ? note.rel_path : undefined,
            apply: (view) => {
              const insertion = `[[${linkTarget}]]`;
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

export function createGeminiHighlight(isDark: boolean): Extension {
  const style = HighlightStyle.define(
    isDark
      ? [
          { tag: t.heading, color: '#F2F4F8', fontWeight: '700', textDecoration: 'none' },
          { tag: t.strong, fontWeight: '700', color: '#F2F4F8' },
          { tag: t.emphasis, fontStyle: 'italic', color: '#E5E7EB' },
          { tag: t.strikethrough, textDecoration: 'line-through', color: '#6E7480' },
          { tag: [t.link, t.url], color: '#C2CADF', textDecoration: 'none' },
          { tag: [t.processingInstruction, t.meta, t.punctuation], color: '#6E7480' },
          { tag: t.quote, color: '#9CA3AF', fontStyle: 'italic' },
          { tag: [t.keyword, t.controlKeyword, t.modifier], color: '#C4B8DF' },
          { tag: [t.function(t.variableName), t.definition(t.variableName)], color: '#B8C7E8' },
          { tag: [t.typeName, t.className, t.namespace], color: '#DFCFA6' },
          { tag: [t.string, t.special(t.string)], color: '#A7CBB5' },
          { tag: [t.number, t.bool, t.atom], color: '#DDA8A4' },
          { tag: [t.comment, t.lineComment, t.blockComment], color: '#6E7480', fontStyle: 'italic' },
          { tag: [t.variableName, t.propertyName], color: '#E5E7EB' },
          { tag: t.operator, color: '#B8C7E8' },
        ]
      : [
          { tag: t.heading, color: '#16181D', fontWeight: '700', textDecoration: 'none' },
          { tag: t.strong, fontWeight: '700', color: '#16181D' },
          { tag: t.emphasis, fontStyle: 'italic', color: '#1F2937' },
          { tag: t.strikethrough, textDecoration: 'line-through', color: '#6E7480' },
          { tag: [t.link, t.url], color: '#4C5D8A', textDecoration: 'none' },
          { tag: [t.processingInstruction, t.meta, t.punctuation], color: '#6E7480' },
          { tag: t.quote, color: '#4B5563', fontStyle: 'italic' },
          { tag: [t.keyword, t.controlKeyword, t.modifier], color: '#6D28D9' },
          { tag: [t.function(t.variableName), t.definition(t.variableName)], color: '#374B7A' },
          { tag: [t.typeName, t.className, t.namespace], color: '#92400E' },
          { tag: [t.string, t.special(t.string)], color: '#166534' },
          { tag: [t.number, t.bool, t.atom], color: '#B91C1C' },
          { tag: [t.comment, t.lineComment, t.blockComment], color: '#6E7480', fontStyle: 'italic' },
          { tag: [t.variableName, t.propertyName], color: '#16181D' },
          { tag: t.operator, color: '#4C5D8A' },
        ]
  );
  return syntaxHighlighting(style);
}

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
          padding: '18px 20px 140px 20px',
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
          backgroundColor: 'var(--glass-elevated)',
          backdropFilter: 'blur(24px)',
          border: '1px solid var(--glass-border-strong)',
          borderRadius: '18px',
          boxShadow: 'var(--elevation-modal)',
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
