import katex from 'katex';
import { toCanvas } from 'html-to-image';
import { jsPDF } from 'jspdf';
import { getAttachmentObjectUrl, saveExportedPdf } from './ipc';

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

async function resolveImageDataUrl(relPath: string): Promise<string | null> {
  try {
    const objUrl = await getAttachmentObjectUrl(relPath);
    const resp = await fetch(objUrl);
    const blob = await resp.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('FileReader error'));
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function formatInlineMarkdown(raw: string): string {
  // Protect inline code & inline math first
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

async function renderMarkdownToPrintHtml(markdown: string, title: string): Promise<string> {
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
        `<pre style="page-break-inside:avoid;background:#f0f4f9;padding:14px 18px;border-radius:14px;font-family:'JetBrains Mono',monospace;font-size:12.5px;line-height:1.65;overflow-x:auto;margin:12px 0;white-space:pre-wrap;color:#1f1f1f;">${escapeHtml(codeLines.join('\n'))}</pre>`
      );
      continue;
    }

    // Block math $$ ... $$
    if (trimmed.startsWith('$$')) {
      if (trimmed.length > 4 && trimmed.endsWith('$$')) {
        const expr = trimmed.slice(2, -2);
        parts.push(
          `<div style="page-break-inside:avoid;margin:14px 0;text-align:center;">${renderKatexHtml(expr, true)}</div>`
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
        `<div style="page-break-inside:avoid;margin:14px 0;text-align:center;">${renderKatexHtml(mathLines.join('\n'), true)}</div>`
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      parts.push('<hr style="border:none;border-top:1px solid #d7dce2;margin:18px 0;" />');
      i += 1;
      continue;
    }

    // Embedded image ![[path|width]] or ![alt](path)
    const wikiImg = /^!\[\[([^\[\]\n]+?)\]\]$/.exec(trimmed);
    const mdImg = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(trimmed);
    if (wikiImg || mdImg) {
      let relPath = '';
      let widthPx: number | null = null;
      if (wikiImg) {
        const [p, w] = wikiImg[1].split('|');
        relPath = p.trim();
        const parsedW = w ? parseInt(w.trim(), 10) : NaN;
        if (!Number.isNaN(parsedW) && parsedW > 40) widthPx = parsedW;
      } else if (mdImg) {
        relPath = mdImg[2].trim();
      }
      const lower = relPath.toLowerCase();
      if (/\.(webm|ogg|mp3|m4a|wav)$/.test(lower)) {
        parts.push(
          `<div style="page-break-inside:avoid;display:inline-flex;align-items:center;gap:8px;background:#f0f4f9;border:1px solid #dde3ea;border-radius:999px;padding:7px 14px;font-size:12.5px;color:#444746;margin:10px 0;">🎙 Голосовое сообщение: ${escapeHtml(relPath.split('/').pop() ?? relPath)}</div>`
        );
      } else {
        const dataUrl = await resolveImageDataUrl(relPath);
        if (dataUrl) {
          const wStyle = widthPx ? `width:${Math.min(widthPx, 680)}px;max-width:100%;` : 'max-width:100%;';
          parts.push(
            `<figure style="page-break-inside:avoid;margin:14px 0;"><img src="${dataUrl}" style="${wStyle}height:auto;border-radius:14px;display:block;" /></figure>`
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
        `<div style="page-break-inside:avoid;border-left:4px solid ${style.border};background:${style.bg};border-radius:14px;padding:12px 16px;margin:14px 0;">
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
        `<blockquote style="page-break-inside:avoid;border-left:3px solid #0b57d0;background:#f0f4f9;border-radius:0 12px 12px 0;padding:10px 14px;margin:12px 0;color:#444746;font-style:italic;">${qLines.map((l) => formatInlineMarkdown(l)).join('<br/>')}</blockquote>`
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
            `<th style="text-align:left;padding:8px 12px;background:#f0f4f9;border-bottom:1.5px solid #d0d7de;font-weight:600;">${formatInlineMarkdown(h)}</th>`
        )
        .join('');
      const trs = rows
        .map(
          (r) =>
            `<tr>${r
              .map(
                (c) =>
                  `<td style="padding:8px 12px;border-bottom:1px solid #e5e9f0;">${formatInlineMarkdown(c)}</td>`
              )
              .join('')}</tr>`
        )
        .join('');
      parts.push(
        `<table style="page-break-inside:avoid;width:100%;border-collapse:collapse;margin:14px 0;font-size:13.5px;border:1px solid #e5e9f0;border-radius:10px;overflow:hidden;"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`
      );
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      const sizes = [28, 22, 18, 16, 15, 14];
      parts.push(
        `<h${level} style="page-break-after:avoid;font-size:${sizes[level - 1]}px;font-weight:700;letter-spacing:-0.02em;margin:${level === 1 ? '4px 0 12px' : '18px 0 8px'};color:#1f1f1f;line-height:1.3;">${formatInlineMarkdown(heading[2])}</h${level}>`
      );
      i += 1;
      continue;
    }

    // Bullet / Task list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const itemRaw = lines[i].trim().replace(/^[-*+]\s+/, '');
        const task = /^\[([ xX])\]\s+(.*)$/.exec(itemRaw);
        if (task) {
          const checked = task[1].toLowerCase() === 'x';
          items.push(
            `<li style="list-style:none;margin:4px 0;"><span style="display:inline-block;width:14px;height:14px;border-radius:999px;border:1.5px solid #0b57d0;background:${checked ? '#0b57d0' : 'transparent'};color:#fff;font-size:10px;line-height:12px;text-align:center;margin-right:8px;">${checked ? '✓' : ''}</span>${formatInlineMarkdown(task[2])}</li>`
          );
        } else {
          items.push(`<li style="margin:4px 0;">${formatInlineMarkdown(itemRaw)}</li>`);
        }
        i += 1;
      }
      parts.push(`<ul style="margin:8px 0 12px;padding-left:20px;line-height:1.7;">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const itemRaw = lines[i].trim().replace(/^\d+\.\s+/, '');
        items.push(`<li style="margin:4px 0;">${formatInlineMarkdown(itemRaw)}</li>`);
        i += 1;
      }
      parts.push(`<ol style="margin:8px 0 12px;padding-left:22px;line-height:1.7;">${items.join('')}</ol>`);
      continue;
    }

    // Normal paragraph
    parts.push(`<p style="margin:8px 0;line-height:1.72;font-size:14.5px;color:#1f1f1f;">${formatInlineMarkdown(trimmed)}</p>`);
    i += 1;
  }

  return `
    <div style="width:720px;padding:42px 46px;background:#ffffff;color:#1f1f1f;font-family:'Plus Jakarta Sans','Segoe UI',system-ui,sans-serif;box-sizing:border-box;">
      <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:12px;margin-bottom:20px;border-bottom:1px solid #e2e8f0;font-size:11.5px;color:#747775;">
        <span>LocalNotes · ${escapeHtml(title)}</span>
        <span>${new Date().toLocaleDateString('ru-RU')}</span>
      </div>
      ${parts.join('\n')}
    </div>
  `;
}

/**
 * Экспортирует Markdown-заметку в высокочёткий многостраничный A4 PDF
 * со 100% сохранением кириллицы, KaTeX-формул, коллаутов, таблиц и изображений.
 */
export async function exportNoteToPdf(title: string, markdown: string): Promise<string> {
  const html = await renderMarkdownToPrintHtml(markdown, title);

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-10000px';
  host.style.top = '0';
  host.style.width = '720px';
  host.style.background = '#ffffff';
  host.style.color = '#1f1f1f';
  host.style.zIndex = '-1';
  host.innerHTML = html;
  document.body.appendChild(host);

  try {
    // Wait for fonts & images inside the offscreen container
    if (document.fonts?.ready) {
      await document.fonts.ready;
    }
    const imgs = Array.from(host.querySelectorAll('img'));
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

    const targetEl = host.firstElementChild as HTMLElement;
    const canvas = await toCanvas(targetEl, {
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      cacheBust: true,
    });

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const pageW = pdf.internal.pageSize.getWidth(); // 210mm
    const pageH = pdf.internal.pageSize.getHeight(); // 297mm
    const margin = 8;
    const contentW = pageW - margin * 2;
    const contentH = pageH - margin * 2;

    const pxPerMm = canvas.width / contentW;
    const pageSliceHeightPx = Math.floor(contentH * pxPerMm);

    let offsetY = 0;
    let pageIndex = 0;
    while (offsetY < canvas.height) {
      const sliceH = Math.min(pageSliceHeightPx, canvas.height - offsetY);
      const pageCanvas = document.createElement('canvas');
      pageCanvas.width = canvas.width;
      pageCanvas.height = sliceH;
      const ctx = pageCanvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
        ctx.drawImage(canvas, 0, offsetY, canvas.width, sliceH, 0, 0, canvas.width, sliceH);
      }

      if (pageIndex > 0) pdf.addPage();
      const sliceHm = sliceH / pxPerMm;
      pdf.addImage(pageCanvas.toDataURL('image/png'), 'PNG', margin, margin, contentW, sliceHm, undefined, 'FAST');

      offsetY += sliceH;
      pageIndex += 1;
    }

    const pdfArrayBuffer = pdf.output('arraybuffer');
    const pdfBytes = new Uint8Array(pdfArrayBuffer);
    const safeName = title.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'LocalNotes';
    return await saveExportedPdf(`${safeName}.pdf`, pdfBytes);
  } finally {
    document.body.removeChild(host);
  }
}
