import katex from 'katex';
import { toCanvas } from 'html-to-image';
import { jsPDF } from 'jspdf';
import { getAttachmentObjectUrl, pickPdfSaveTarget, saveExportedPdf } from './ipc';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderKatexHtml(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return `<code>${escapeHtml(expr)}</code>`;
  }
}

const CALLOUT_STYLE: Record<string, { border: string; bg: string; title: string; color: string }> = {
  info: { border: '#1a73e8', bg: '#eff6ff', title: 'Информация', color: '#1a73e8' },
  tip: { border: '#137333', bg: '#ecfdf5', title: 'Совет', color: '#137333' },
  warning: { border: '#b45309', bg: '#fffbeb', title: 'Внимание', color: '#b45309' },
  danger: { border: '#c5221f', bg: '#fef2f2', title: 'Важно', color: '#c5221f' },
  note: { border: '#7e22ce', bg: '#f5f3ff', title: 'Заметка', color: '#7e22ce' },
  quote: { border: '#5f6368', bg: '#f8fafc', title: 'Цитата', color: '#444746' },
};

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

async function resolveImageDataUrl(rawPath: string): Promise<string | null> {
  const cleaned = rawPath.trim().replace(/^<|>$/g, '');
  if (!cleaned) return null;

  if (/^data:/i.test(cleaned)) {
    return cleaned;
  }
  if (/^(https?:|blob:)/i.test(cleaned)) {
    try {
      const resp = await fetch(cleaned);
      return await blobToDataUrl(await resp.blob());
    } catch {
      return null;
    }
  }

  const decoded = (() => {
    try {
      return decodeURIComponent(cleaned);
    } catch {
      return cleaned;
    }
  })();

  const candidates = [decoded];
  if (!decoded.includes('/')) {
    candidates.push(`attachments/${decoded}`);
  }

  for (const rel of candidates) {
    try {
      const objUrl = await getAttachmentObjectUrl(rel);
      const resp = await fetch(objUrl);
      return await blobToDataUrl(await resp.blob());
    } catch {
      // try next candidate
    }
  }
  return null;
}

function formatInlineMarkdown(raw: string): string {
  const tokens: string[] = [];
  const hold = (html: string) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000TOK${idx}\u0000`;
  };

  let s = raw.replace(/`([^`\n]+)`/g, (_, code) =>
    hold(
      `<code style="font-family:'JetBrains Mono',monospace;font-size:0.86em;background:#e9eef6;color:#1f1f1f;padding:1px 6px;border-radius:999px;">${escapeHtml(code)}</code>`
    )
  );

  s = s.replace(/(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, (_, math) => hold(renderKatexHtml(math, false)));

  s = escapeHtml(s);

  // Wikilinks [[Target|Label]] and [[Target]]
  s = s.replace(/\[\[([^\[\]\n]+?)\|([^\[\]\n]+?)\]\]/g, (_, _t, label) =>
    `<span style="color:#0b57d0;background:rgba(11,87,208,0.09);padding:1px 7px;border-radius:999px;font-weight:500;">${label}</span>`
  );
  s = s.replace(/\[\[([^\[\]\n]+?)\]\]/g, (_, target) =>
    `<span style="color:#0b57d0;background:rgba(11,87,208,0.09);padding:1px 7px;border-radius:999px;font-weight:500;">${target}</span>`
  );

  // Highlight ==text==
  s = s.replace(/==([^=\n]+?)==/g, (_, text) =>
    `<mark style="background:rgba(251,191,36,0.35);color:#1f1f1f;padding:1px 5px;border-radius:6px;">${text}</mark>`
  );

  // Bold, italic, strikethrough
  s = s.replace(/(\*\*|__)([^\s*_](?:.*?[^\s*_])?)\1/g, '<strong>$2</strong>');
  s = s.replace(/(^|[^*_])(\*|_)([^\s*_](?:[^*_]*?[^\s*_])?)\2(?![*_])/g, '$1<em>$3</em>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del style="opacity:0.6;">$1</del>');

  // #tags
  s = s.replace(/(^|[\s(\[{,;:])#([\p{L}_][\p{L}\p{N}_\-/]*)/gu, (_, pre, tag) =>
    `${pre}<span style="font-family:'JetBrains Mono',monospace;font-size:11.5px;color:#0b57d0;background:#e9eef6;padding:2px 8px;border-radius:999px;">#${tag}</span>`
  );

  return s.replace(/\u0000TOK(\d+)\u0000/g, (_, i) => tokens[Number(i)] ?? '');
}

async function renderMarkdownToPrintBlocks(markdown: string): Promise<string[]> {
  const lines = markdown.split(/\r?\n/);
  const parts: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      const fence = trimmed.slice(0, 3);
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      parts.push(
        `<pre style="background:#f0f4f9;padding:14px 18px;border-radius:14px;font-family:'JetBrains Mono',monospace;font-size:12.5px;line-height:1.65;overflow-x:auto;margin:10px 0;white-space:pre-wrap;color:#1f1f1f;">${escapeHtml(codeLines.join('\n'))}</pre>`
      );
      continue;
    }

    // Block math $$ ... $$
    if (trimmed.startsWith('$$')) {
      if (trimmed.length > 4 && trimmed.endsWith('$$')) {
        const expr = trimmed.slice(2, -2);
        parts.push(
          `<div style="margin:12px 0;text-align:center;">${renderKatexHtml(expr, true)}</div>`
        );
        i += 1;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i += 1;
      while (i < lines.length && !lines[i].trim().endsWith('$$')) {
        mathLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) {
        const lastRest = lines[i].trim().slice(0, -2).trim();
        if (lastRest) mathLines.push(lastRest);
        i += 1;
      }
      parts.push(
        `<div style="margin:12px 0;text-align:center;">${renderKatexHtml(mathLines.join('\n'), true)}</div>`
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      parts.push('<hr style="border:none;border-top:1px solid #d7dce2;margin:16px 0;" />');
      i += 1;
      continue;
    }

    // Embedded image ![[path|width]] or ![alt](<path with spaces>) or ![alt](path)
    const wikiImg = /^!\[\[([^\[\]\n]+?)\]\]$/.exec(trimmed);
    const mdImg = /^!\[([^\]]*)\]\((?:<([^>\n]+)>|([^)\n]+))\)$/.exec(trimmed);
    if (wikiImg || mdImg) {
      let relPath = '';
      let widthPx: number | null = null;
      if (wikiImg) {
        const [p, w] = wikiImg[1].split('|');
        relPath = p.trim();
        const parsedW = w ? parseInt(w.trim(), 10) : NaN;
        if (!Number.isNaN(parsedW) && parsedW > 40) widthPx = parsedW;
      } else if (mdImg) {
        relPath = (mdImg[2] ?? mdImg[3] ?? '').trim().replace(/\s+"[^"]*"$/, '');
      }
      const lower = relPath.toLowerCase();
      if (/\.(webm|ogg|mp3|m4a|wav)$/.test(lower)) {
        parts.push(
          `<div style="display:inline-flex;align-items:center;gap:8px;background:#f0f4f9;border:1px solid #dde3ea;border-radius:999px;padding:7px 14px;font-size:12.5px;color:#444746;margin:10px 0;">🎙 Голосовое сообщение: ${escapeHtml(relPath.split('/').pop() ?? relPath)}</div>`
        );
      } else {
        const dataUrl = await resolveImageDataUrl(relPath);
        if (dataUrl) {
          const wStyle = widthPx ? `width:${Math.min(widthPx, 628)}px;max-width:100%;` : 'max-width:100%;';
          parts.push(
            `<figure style="margin:12px 0;"><img src="${dataUrl}" style="${wStyle}max-height:820px;height:auto;border-radius:14px;display:block;object-fit:contain;" /></figure>`
          );
        }
      }
      i += 1;
      continue;
    }

    // Callout > [!type] Title
    const calloutMatch = /^>\s*\[!([a-zA-Z]+)\]\s*(.*)$/.exec(trimmed);
    if (calloutMatch) {
      const kind = calloutMatch[1].toLowerCase();
      const style = CALLOUT_STYLE[kind] ?? CALLOUT_STYLE.info;
      const customTitle = calloutMatch[2].trim() || style.title;
      const bodyLines: string[] = [];
      i += 1;
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        bodyLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      parts.push(
        `<div style="border-left:4px solid ${style.border};background:${style.bg};border-radius:14px;padding:12px 16px;margin:12px 0;">
          <div style="font-weight:700;font-size:13.5px;color:${style.color};margin-bottom:4px;">${escapeHtml(customTitle)}</div>
          <div style="font-size:14px;line-height:1.65;color:#1f1f1f;">${bodyLines.map((l) => formatInlineMarkdown(l)).join('<br/>')}</div>
        </div>`
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      parts.push(
        `<blockquote style="border-left:3px solid #0b57d0;background:#f0f4f9;border-radius:0 12px 12px 0;padding:10px 14px;margin:10px 0;color:#444746;font-style:italic;">${qLines.map((l) => formatInlineMarkdown(l)).join('<br/>')}</blockquote>`
      );
      continue;
    }

    // Markdown Table
    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|?$/.test(lines[i + 1].trim())
    ) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i += 1;
      }
      const ths = headers
        .map(
          (h) =>
            `<th style="text-align:left;padding:8px 12px;background:#f0f4f9;border-bottom:1.5px solid #d0d7de;font-weight:600;color:#1f1f1f;">${formatInlineMarkdown(h)}</th>`
        )
        .join('');
      const trs = rows
        .map(
          (r) =>
            `<tr>${r
              .map(
                (c) =>
                  `<td style="padding:8px 12px;border-bottom:1px solid #e5e9f0;color:#1f1f1f;">${formatInlineMarkdown(c)}</td>`
              )
              .join('')}</tr>`
        )
        .join('');
      parts.push(
        `<table style="width:100%;border-collapse:collapse;margin:12px 0;font-size:13.5px;border:1px solid #e5e9f0;border-radius:10px;overflow:hidden;"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`
      );
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      const sizes = [28, 22, 18, 16, 15, 14];
      parts.push(
        `<h${level} style="font-size:${sizes[level - 1]}px;font-weight:700;letter-spacing:-0.02em;margin:${level === 1 ? '4px 0 12px' : '16px 0 8px'};color:#1f1f1f;line-height:1.3;">${formatInlineMarkdown(heading[2])}</h${level}>`
      );
      i += 1;
      continue;
    }

    // Bullet / Task list (явно задаём list-style-type против Tailwind Preflight)
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const itemRaw = lines[i].trim().replace(/^[-*+]\s+/, '');
        const task = /^\[([ xX])\]\s+(.*)$/.exec(itemRaw);
        if (task) {
          const checked = task[1].toLowerCase() === 'x';
          items.push(
            `<li style="list-style-type:none;display:block;margin:4px 0;"><span style="display:inline-block;width:14px;height:14px;border-radius:999px;border:1.5px solid #0b57d0;background:${checked ? '#0b57d0' : 'transparent'};color:#fff;font-size:10px;line-height:12px;text-align:center;margin-right:8px;">${checked ? '✓' : ''}</span>${formatInlineMarkdown(task[2])}</li>`
          );
        } else {
          items.push(
            `<li style="list-style-type:disc;display:list-item;margin:4px 0;">${formatInlineMarkdown(itemRaw)}</li>`
          );
        }
        i += 1;
      }
      parts.push(
        `<ul style="list-style-type:disc;list-style-position:outside;margin:8px 0 10px;padding-left:22px;line-height:1.7;">${items.join('')}</ul>`
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const itemRaw = lines[i].trim().replace(/^\d+\.\s+/, '');
        items.push(
          `<li style="list-style-type:decimal;display:list-item;margin:4px 0;">${formatInlineMarkdown(itemRaw)}</li>`
        );
        i += 1;
      }
      parts.push(
        `<ol style="list-style-type:decimal;list-style-position:outside;margin:8px 0 10px;padding-left:24px;line-height:1.7;">${items.join('')}</ol>`
      );
      continue;
    }

    // Normal paragraph
    parts.push(
      `<p style="margin:8px 0;line-height:1.72;font-size:14.5px;color:#1f1f1f;">${formatInlineMarkdown(trimmed)}</p>`
    );
    i += 1;
  }

  return parts;
}

const PRINT_PAGE_W = 720;
const PRINT_PAGE_H = Math.round((720 * 297) / 210); // ~1018px matches exact A4 aspect ratio

function createPrintPageElement(title: string, pageNum: number): { page: HTMLDivElement; body: HTMLDivElement } {
  const page = document.createElement('div');
  page.style.cssText = `
    width:${PRINT_PAGE_W}px;
    height:${PRINT_PAGE_H}px;
    padding:38px 46px 34px 46px;
    background:#ffffff;
    color:#1f1f1f;
    color-scheme:light;
    font-family:'Plus Jakarta Sans','Segoe UI',system-ui,sans-serif;
    box-sizing:border-box;
    display:flex;
    flex-direction:column;
    overflow:hidden;
  `;

  const header = document.createElement('div');
  header.style.cssText =
    'display:flex;justify-content:space-between;align-items:center;padding-bottom:10px;margin-bottom:16px;border-bottom:1px solid #e2e8f0;font-size:11px;color:#747775;flex-shrink:0;';
  header.innerHTML = `<span>LocalNotes · ${escapeHtml(title)}</span><span>${new Date().toLocaleDateString('ru-RU')} · Стр. ${pageNum}</span>`;

  const body = document.createElement('div');
  body.style.cssText = 'flex:1;overflow:hidden;';

  page.appendChild(header);
  page.appendChild(body);
  return { page, body };
}

/**
 * Экспортирует Markdown-заметку в высокочёткий многостраничный A4 PDF
 * с постраничной вёрсткой (без обрезки строк и без превышения лимита GPU текстур на Android)
 * и 100% сохранением кириллицы, KaTeX-формул, коллаутов, таблиц и изображений.
 * Возвращает null, если пользователь отменил выбор пути на десктопе.
 */
export async function exportNoteToPdf(title: string, markdown: string): Promise<string | null> {
  const safeName = title.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'LocalNotes';
  const targetPick = await pickPdfSaveTarget(`${safeName}.pdf`);
  if (targetPick.cancelled) {
    return null;
  }

  const blockHtmls = await renderMarkdownToPrintBlocks(markdown);

  const host = document.createElement('div');
  host.style.cssText = `
    position:fixed;
    left:-10000px;
    top:0;
    width:${PRINT_PAGE_W}px;
    background:#ffffff;
    color:#1f1f1f;
    color-scheme:light;
    z-index:-1;
    --text-primary:#1f1f1f;
    --text-secondary:#444746;
    --text-muted:#747775;
    --bg-canvas:#ffffff;
    --bg-surface:#f0f4f9;
    --border-subtle:#e2e8f0;
  `;
  document.body.appendChild(host);

  try {
    // Собираем черновой контейнер всех блоков чтобы дождаться шрифтов и картинок
    const staging = document.createElement('div');
    staging.style.width = `${PRINT_PAGE_W - 92}px`;
    staging.innerHTML = blockHtmls.join('\n');
    host.appendChild(staging);

    if (document.fonts?.ready) {
      await document.fonts.ready;
    }
    const imgs = Array.from(staging.querySelectorAll('img'));
    await Promise.all(
      imgs.map(
        (img) =>
          img.complete ||
          new Promise<void>((res) => {
            img.onload = () => res();
            img.onerror = () => res();
          })
      )
    );

    const blocks = Array.from(staging.children) as HTMLElement[];
    host.removeChild(staging);

    // Постраничная раскладка: переносим целый блок на следующую страницу, если он не помещается по высоте
    const pages: HTMLDivElement[] = [];
    let current = createPrintPageElement(title, 1);
    host.appendChild(current.page);
    pages.push(current.page);

    for (const block of blocks) {
      current.body.appendChild(block);
      const overflows = current.body.scrollHeight > current.body.clientHeight + 2;
      if (overflows && current.body.children.length > 1) {
        current.body.removeChild(block);
        current = createPrintPageElement(title, pages.length + 1);
        host.appendChild(current.page);
        pages.push(current.page);
        current.body.appendChild(block);
      }
    }

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });
    const pageW = pdf.internal.pageSize.getWidth(); // 210mm
    const pageH = pdf.internal.pageSize.getHeight(); // 297mm

    for (let idx = 0; idx < pages.length; idx += 1) {
      const pageCanvas = await toCanvas(pages[idx], {
        pixelRatio: 2,
        backgroundColor: '#ffffff',
        cacheBust: false,
      });
      if (idx > 0) pdf.addPage();
      pdf.addImage(
        pageCanvas.toDataURL('image/png'),
        'PNG',
        0,
        0,
        pageW,
        pageH,
        undefined,
        'FAST'
      );
    }

    const pdfArrayBuffer = pdf.output('arraybuffer');
    const pdfBytes = new Uint8Array(pdfArrayBuffer);
    return await saveExportedPdf(`${safeName}.pdf`, pdfBytes, targetPick.targetPath);
  } finally {
    document.body.removeChild(host);
  }
}
