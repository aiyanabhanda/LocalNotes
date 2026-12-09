import JSZip from 'jszip';

export interface BookChapter {
  id: string;
  title: string;
  /** Готовый безопасный HTML-контент главы для рендеринга в читалке. */
  html: string;
}

export interface ParsedBook {
  title: string;
  author: string;
  format: string;
  coverUrl?: string;
  chapters: BookChapter[];
  /** Если формат редкий/защищённый DRM — причина и предложение открыть системным приложением. */
  unsupportedReason?: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeXmlBytes(bytes: Uint8Array): string {
  // Читаем первые 256 байт как ASCII чтобы определить encoding="..."
  const head = new TextDecoder('ascii', { fatal: false }).decode(bytes.subarray(0, 256));
  const encMatch = /encoding=["']([^"']+)["']/i.exec(head);
  const declared = encMatch?.[1]?.toLowerCase().trim();

  if (declared && (declared.includes('1251') || declared === 'cp1251')) {
    return new TextDecoder('windows-1251', { fatal: false }).decode(bytes);
  }
  if (declared && declared.includes('koi8')) {
    return new TextDecoder('koi8-r', { fatal: false }).decode(bytes);
  }

  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (utf8.includes('\uFFFD')) {
    try {
      return new TextDecoder('windows-1251', { fatal: false }).decode(bytes);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

function decodeTextBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (utf8.includes('\uFFFD')) {
    try {
      return new TextDecoder('windows-1251', { fatal: false }).decode(bytes);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

function fb2InlineToHtml(node: Node, binaries: Map<string, string>, notesMap: Map<string, string>): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return escapeHtml(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  const tag = el.localName.toLowerCase();
  const children = () =>
    Array.from(el.childNodes)
      .map((c) => fb2InlineToHtml(c, binaries, notesMap))
      .join('');

  switch (tag) {
    case 'strong':
      return `<strong>${children()}</strong>`;
    case 'emphasis':
      return `<em>${children()}</em>`;
    case 'strikethrough':
      return `<del>${children()}</del>`;
    case 'code':
      return `<code class="book-code">${children()}</code>`;
    case 'sup':
      return `<sup>${children()}</sup>`;
    case 'sub':
      return `<sub>${children()}</sub>`;
    case 'a': {
      const href =
        el.getAttribute('l:href') ??
        el.getAttribute('xlink:href') ??
        el.getAttribute('href') ??
        '';
      const noteId = href.replace(/^#/, '');
      const noteText = notesMap.get(noteId);
      if (noteText) {
        const rawLabel = (children() || '*').trim();
        const label =
          rawLabel.startsWith('[') && rawLabel.endsWith(']') ? rawLabel : `[${rawLabel}]`;
        return `<sup class="book-footnote" title="${escapeHtml(noteText)}">${label}</sup>`;
      }
      return `<span class="book-link">${children()}</span>`;
    }
    case 'image': {
      const href =
        el.getAttribute('l:href') ??
        el.getAttribute('xlink:href') ??
        el.getAttribute('href') ??
        '';
      const id = href.replace(/^#/, '');
      const src = binaries.get(id);
      return src ? `<img src="${src}" class="book-img" alt="" />` : '';
    }
    default:
      return children();
  }
}

function fb2BlockToHtml(el: Element, binaries: Map<string, string>, notesMap: Map<string, string>): string {
  const tag = el.localName.toLowerCase();
  switch (tag) {
    case 'p':
      return `<p>${Array.from(el.childNodes)
        .map((c) => fb2InlineToHtml(c, binaries, notesMap))
        .join('')}</p>`;
    case 'subtitle':
      return `<h3 class="book-subtitle">${Array.from(el.childNodes)
        .map((c) => fb2InlineToHtml(c, binaries, notesMap))
        .join('')}</h3>`;
    case 'empty-line':
      return '<div class="book-spacer"></div>';
    case 'epigraph':
      return `<blockquote class="book-epigraph">${Array.from(el.children)
        .map((c) => fb2BlockToHtml(c, binaries, notesMap))
        .join('')}</blockquote>`;
    case 'cite':
      return `<blockquote class="book-cite">${Array.from(el.children)
        .map((c) => fb2BlockToHtml(c, binaries, notesMap))
        .join('')}</blockquote>`;
    case 'text-author':
      return `<p class="book-text-author">${Array.from(el.childNodes)
        .map((c) => fb2InlineToHtml(c, binaries, notesMap))
        .join('')}</p>`;
    case 'poem':
      return `<div class="book-poem">${Array.from(el.children)
        .map((c) => fb2BlockToHtml(c, binaries, notesMap))
        .join('')}</div>`;
    case 'stanza':
      return `<div class="book-stanza">${Array.from(el.children)
        .map((c) => fb2BlockToHtml(c, binaries, notesMap))
        .join('')}</div>`;
    case 'v':
      return `<div class="book-verse">${Array.from(el.childNodes)
        .map((c) => fb2InlineToHtml(c, binaries, notesMap))
        .join('')}</div>`;
    case 'image': {
      const href =
        el.getAttribute('l:href') ??
        el.getAttribute('xlink:href') ??
        el.getAttribute('href') ??
        '';
      const id = href.replace(/^#/, '');
      const src = binaries.get(id);
      return src ? `<figure class="book-figure"><img src="${src}" class="book-img" alt="" /></figure>` : '';
    }
    case 'title':
      return `<h2 class="book-chapter-title">${escapeHtml(el.textContent?.trim() ?? '')}</h2>`;
    case 'section':
      return Array.from(el.children)
        .map((c) => fb2BlockToHtml(c, binaries, notesMap))
        .join('');
    default:
      return '';
  }
}

function parseFb2Xml(xmlText: string, fallbackTitle: string): ParsedBook {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');

  const getTagText = (parent: Document | Element, local: string): string => {
    const found = parent.getElementsByTagName(local)[0];
    return found?.textContent?.trim() ?? '';
  };

  const titleInfo = doc.getElementsByTagName('title-info')[0];
  const title = (titleInfo ? getTagText(titleInfo, 'book-title') : '') || fallbackTitle;

  const authorEls = titleInfo ? Array.from(titleInfo.getElementsByTagName('author')) : [];
  const authorNames = authorEls
    .map((a) =>
      [
        getTagText(a, 'first-name'),
        getTagText(a, 'middle-name'),
        getTagText(a, 'last-name'),
        getTagText(a, 'nickname'),
      ]
        .filter(Boolean)
        .join(' ')
    )
    .filter(Boolean);
  const author = authorNames.join(', ') || 'Неизвестный автор';

  // Встроенные изображения (<binary id="..." content-type="...">base64</binary>)
  const binaries = new Map<string, string>();
  for (const bin of Array.from(doc.getElementsByTagName('binary'))) {
    const id = bin.getAttribute('id');
    const ct = bin.getAttribute('content-type') || 'image/jpeg';
    const b64 = (bin.textContent ?? '').replace(/\s+/g, '');
    if (id && b64) {
      binaries.set(id, `data:${ct};base64,${b64}`);
    }
  }

  let coverUrl: string | undefined;
  const coverImg = titleInfo?.getElementsByTagName('coverpage')[0]?.getElementsByTagName('image')[0];
  if (coverImg) {
    const href =
      coverImg.getAttribute('l:href') ??
      coverImg.getAttribute('xlink:href') ??
      coverImg.getAttribute('href') ??
      '';
    coverUrl = binaries.get(href.replace(/^#/, ''));
  }

  // Сноски из <body name="notes">
  const notesMap = new Map<string, string>();
  const bodies = Array.from(doc.getElementsByTagName('body'));
  const mainBody = bodies.find((b) => b.getAttribute('name') !== 'notes') ?? bodies[0];
  const notesBody = bodies.find((b) => b.getAttribute('name') === 'notes');
  if (notesBody) {
    for (const sec of Array.from(notesBody.getElementsByTagName('section'))) {
      const id = sec.getAttribute('id');
      if (id) notesMap.set(id, sec.textContent?.trim() ?? '');
    }
  }

  const chapters: BookChapter[] = [];
  if (mainBody) {
    const topSections = Array.from(mainBody.children).filter(
      (el) => el.localName.toLowerCase() === 'section'
    );
    if (topSections.length > 0) {
      topSections.forEach((sec, idx) => {
        const titleEl = Array.from(sec.children).find(
          (c) => c.localName.toLowerCase() === 'title'
        );
        const chTitle =
          titleEl?.textContent?.replace(/\s+/g, ' ').trim() || `Глава ${idx + 1}`;
        const html = Array.from(sec.children)
          .map((c) => fb2BlockToHtml(c, binaries, notesMap))
          .join('\n');
        chapters.push({ id: `ch-${idx}`, title: chTitle, html });
      });
    } else {
      const html = Array.from(mainBody.children)
        .map((c) => fb2BlockToHtml(c, binaries, notesMap))
        .join('\n');
      chapters.push({ id: 'ch-0', title, html });
    }
  }

  if (chapters.length === 0) {
    chapters.push({
      id: 'ch-0',
      title,
      html: `<p>${escapeHtml(doc.documentElement?.textContent?.trim() || 'Пустой документ FB2')}</p>`,
    });
  }

  return { title, author, format: 'FB2', coverUrl, chapters };
}

function resolveRelativePath(baseDir: string, rel: string): string {
  const cleanRel = rel.split('#')[0].split('?')[0];
  const decodedRel = (() => {
    try {
      return decodeURIComponent(cleanRel);
    } catch {
      return cleanRel;
    }
  })();
  const stack = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const part of decodedRel.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

function findZipEntry(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const direct = zip.file(targetPath);
  if (direct) return direct;
  const decoded = (() => {
    try {
      return decodeURIComponent(targetPath);
    } catch {
      return targetPath;
    }
  })();
  if (decoded !== targetPath) {
    const decFile = zip.file(decoded);
    if (decFile) return decFile;
  }
  const lowerTarget = decoded.toLowerCase();
  const key = Object.keys(zip.files).find((k) => !zip.files[k].dir && k.toLowerCase() === lowerTarget);
  return key ? zip.file(key) : null;
}

/** Строгий DOM-санитайзер HTML для сторонних книг (.epub / .mobi / .azw3) против XSS. */
function sanitizeBookHtml(root: Element): void {
  root
    .querySelectorAll('script, style, link, iframe, object, embed, form, meta, base')
    .forEach((el) => el.remove());

  const all = [root, ...Array.from(root.querySelectorAll('*'))];
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (
        (name === 'href' || name === 'src' || name === 'xlink:href') &&
        (val.startsWith('javascript:') ||
          val.startsWith('vbscript:') ||
          (val.startsWith('data:') && !val.startsWith('data:image/')))
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }
}

async function parseEpubBytes(bytes: Uint8Array, fallbackTitle: string): Promise<ParsedBook> {
  const zip = await JSZip.loadAsync(bytes);
  const parser = new DOMParser();

  // 1. META-INF/container.xml -> путь к .opf
  const containerFile = findZipEntry(zip, 'META-INF/container.xml');
  let opfPath = '';
  if (containerFile) {
    const xml = await containerFile.async('string');
    const cDoc = parser.parseFromString(xml, 'application/xml');
    opfPath =
      cDoc.getElementsByTagName('rootfile')[0]?.getAttribute('full-path') ?? '';
  }
  if (!opfPath || !findZipEntry(zip, opfPath)) {
    opfPath = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.opf')) ?? '';
  }
  const opfFile = opfPath ? findZipEntry(zip, opfPath) : null;
  if (!opfPath || !opfFile) {
    throw new Error('Не найден OPF-манифест внутри EPUB');
  }

  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
  const opfXml = await opfFile.async('string');
  const opfDoc = parser.parseFromString(opfXml, 'application/xml');

  const title =
    opfDoc.getElementsByTagName('dc:title')[0]?.textContent?.trim() ||
    opfDoc.getElementsByTagName('title')[0]?.textContent?.trim() ||
    fallbackTitle;
  const creators = Array.from(opfDoc.getElementsByTagName('dc:creator'))
    .map((c) => c.textContent?.trim())
    .filter((s): s is string => Boolean(s));
  const author =
    creators.join(', ') ||
    opfDoc.getElementsByTagName('creator')[0]?.textContent?.trim() ||
    'Неизвестный автор';

  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  for (const item of Array.from(opfDoc.getElementsByTagName('item'))) {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    const mediaType = item.getAttribute('media-type') || '';
    const properties = item.getAttribute('properties') || '';
    if (id && href) manifest.set(id, { href, mediaType, properties });
  }

  // Извлекаем заголовки глав из EPUB 2 NCX или EPUB 3 Nav
  const tocLabels = new Map<string, string>();
  const ncxEntry = Array.from(manifest.values()).find(
    (m) => m.mediaType.includes('ncx') || m.href.toLowerCase().endsWith('.ncx')
  );
  if (ncxEntry) {
    const ncxPath = resolveRelativePath(opfDir, ncxEntry.href);
    const ncxFile = findZipEntry(zip, ncxPath);
    if (ncxFile) {
      const ncxDoc = parser.parseFromString(await ncxFile.async('string'), 'application/xml');
      const ncxDir = ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/')) : '';
      for (const np of Array.from(ncxDoc.getElementsByTagName('navPoint'))) {
        const lbl = np.getElementsByTagName('text')[0]?.textContent?.trim();
        const src = np.getElementsByTagName('content')[0]?.getAttribute('src');
        if (lbl && src) {
          const full = resolveRelativePath(ncxDir, src);
          tocLabels.set(full.toLowerCase(), lbl);
        }
      }
    }
  }
  const navEntry = Array.from(manifest.values()).find((m) =>
    m.properties.split(/\s+/).includes('nav')
  );
  if (navEntry && tocLabels.size === 0) {
    const navPath = resolveRelativePath(opfDir, navEntry.href);
    const navFile = findZipEntry(zip, navPath);
    if (navFile) {
      const navDoc = parser.parseFromString(await navFile.async('string'), 'text/html');
      const navDir = navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/')) : '';
      for (const a of Array.from(navDoc.querySelectorAll('nav a[href]'))) {
        const lbl = a.textContent?.replace(/\s+/g, ' ').trim();
        const href = a.getAttribute('href');
        if (lbl && href) {
          const full = resolveRelativePath(navDir, href);
          if (!tocLabels.has(full.toLowerCase())) {
            tocLabels.set(full.toLowerCase(), lbl);
          }
        }
      }
    }
  }

  const spineIds = Array.from(opfDoc.getElementsByTagName('itemref'))
    .map((ir) => ir.getAttribute('idref'))
    .filter((id): id is string => Boolean(id));

  const chapters: BookChapter[] = [];
  for (let i = 0; i < spineIds.length; i += 1) {
    const item = manifest.get(spineIds[i]);
    if (!item) continue;
    const itemPath = resolveRelativePath(opfDir, item.href);
    const f = findZipEntry(zip, itemPath);
    if (!f) continue;

    const rawHtml = await f.async('string');
    const htmlDoc = parser.parseFromString(rawHtml, 'text/html');
    const body = htmlDoc.body;
    if (!body) continue;

    // Санитизируем HTML перед вставкой в DOM
    sanitizeBookHtml(body);

    // Разрешаем встроенные картинки (<img> и SVG <image>) в data URLs
    const itemDir = itemPath.includes('/') ? itemPath.slice(0, itemPath.lastIndexOf('/')) : '';
    const imgs = Array.from(body.querySelectorAll('img'));
    for (const img of imgs) {
      const src = img.getAttribute('src');
      if (!src || /^(https?:|data:)/i.test(src)) continue;
      const imgPath = resolveRelativePath(itemDir, src);
      const imgFile = findZipEntry(zip, imgPath);
      if (imgFile) {
        const b64 = await imgFile.async('base64');
        const ext = imgPath.split('.').pop()?.toLowerCase() ?? 'png';
        const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : `image/${ext}`;
        img.setAttribute('src', `data:${mime};base64,${b64}`);
        img.classList.add('book-img');
      }
    }
    for (const svgImg of Array.from(body.querySelectorAll('svg image'))) {
      const href = svgImg.getAttribute('xlink:href') ?? svgImg.getAttribute('href');
      if (!href || /^(https?:|data:)/i.test(href)) continue;
      const imgPath = resolveRelativePath(itemDir, href);
      const imgFile = findZipEntry(zip, imgPath);
      if (imgFile) {
        const b64 = await imgFile.async('base64');
        const ext = imgPath.split('.').pop()?.toLowerCase() ?? 'png';
        const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
        const replacement = htmlDoc.createElement('img');
        replacement.src = `data:${mime};base64,${b64}`;
        replacement.className = 'book-img';
        svgImg.closest('svg')?.replaceWith(replacement);
      }
    }

    const heading =
      tocLabels.get(itemPath.toLowerCase()) ||
      body.querySelector('h1, h2, h3')?.textContent?.trim() ||
      `Глава ${chapters.length + 1}`;
    const inner = body.innerHTML.trim();
    if (!inner) continue;

    chapters.push({
      id: `epub-${i}`,
      title: heading,
      html: inner,
    });
  }

  if (chapters.length === 0) {
    chapters.push({ id: 'epub-0', title, html: '<p>Содержимое EPUB не найдено.</p>' });
  }

  return { title, author, format: 'EPUB', chapters };
}

function parseTxtBytes(bytes: Uint8Array, fallbackTitle: string): ParsedBook {
  const text = decodeTextBytes(bytes);
  const blocks = text.split(/\r?\n\s*\r?\n/);
  const chapters: BookChapter[] = [];
  let curTitle = fallbackTitle;
  let curParas: string[] = [];

  const flush = () => {
    if (curParas.length === 0) return;
    chapters.push({
      id: `txt-${chapters.length}`,
      title: curTitle,
      html: `<h2 class="book-chapter-title">${escapeHtml(curTitle)}</h2>${curParas
        .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br/>')}</p>`)
        .join('')}`,
    });
    curParas = [];
  };

  for (const b of blocks) {
    const trimmed = b.trim();
    if (!trimmed) continue;
    if (/^(глава|часть|chapter|part)\s+[\dIVXLCDM]+/i.test(trimmed) && trimmed.length < 90) {
      flush();
      curTitle = trimmed;
    } else {
      curParas.push(trimmed);
    }
  }
  flush();

  if (chapters.length === 0) {
    chapters.push({ id: 'txt-0', title: fallbackTitle, html: `<p>${escapeHtml(text)}</p>` });
  }

  return { title: fallbackTitle, author: 'TXT', format: 'TXT', chapters };
}

async function parseCbzBytes(bytes: Uint8Array, fallbackTitle: string): Promise<ParsedBook> {
  const zip = await JSZip.loadAsync(bytes);
  const imgKeys = Object.keys(zip.files)
    .filter((k) => !zip.files[k].dir && /\.(jpe?g|png|webp|gif)$/i.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const chapters: BookChapter[] = [];
  for (let i = 0; i < imgKeys.length; i += 1) {
    const key = imgKeys[i];
    const b64 = await zip.file(key)!.async('base64');
    const ext = key.split('.').pop()?.toLowerCase() ?? 'jpeg';
    const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    chapters.push({
      id: `cbz-${i}`,
      title: `Страница ${i + 1}`,
      html: `<figure class="book-figure"><img src="data:${mime};base64,${b64}" class="book-img" alt="Страница ${i + 1}" /></figure>`,
    });
  }

  return {
    title: fallbackTitle,
    author: 'Комикс CBZ',
    format: 'CBZ',
    chapters:
      chapters.length > 0
        ? chapters
        : [{ id: 'cbz-0', title: fallbackTitle, html: '<p>Изображения внутри CBZ не найдены.</p>' }],
  };
}

function decompressPalmDoc(src: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < src.length) {
    const b = src[i++];
    if (b === 0) {
      out.push(0);
    } else if (b >= 1 && b <= 8) {
      for (let k = 0; k < b && i < src.length; k += 1) out.push(src[i++]);
    } else if (b <= 0x7f) {
      out.push(b);
    } else if (b >= 0xc0) {
      out.push(0x20, b ^ 0x80);
    } else if (i < src.length) {
      const next = src[i++];
      const pair = (b << 8) | next;
      const dist = (pair >> 3) & 0x7ff;
      const len = (pair & 0x07) + 3;
      const start = out.length - dist;
      for (let k = 0; k < len; k += 1) {
        out.push(out[start + k] ?? 0x20);
      }
    }
  }
  return new Uint8Array(out);
}

function parseMobiBytes(bytes: Uint8Array, fallbackTitle: string, fmt: string): ParsedBook {
  if (bytes.length < 100) {
    return {
      title: fallbackTitle,
      author: fmt,
      format: fmt,
      chapters: [],
      unsupportedReason: `Файл ${fmt} повреждён или имеет нестандартный заголовок.`,
    };
  }
  try {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const numRecords = dv.getUint16(76, false);
    if (numRecords < 2) throw new Error('No PalmDB records');
    const offsets: number[] = [];
    for (let i = 0; i < numRecords; i += 1) {
      offsets.push(dv.getUint32(78 + i * 8, false));
    }
    const r0 = offsets[0];
    const compression = dv.getUint16(r0, false);
    const textRecordCount = dv.getUint16(r0 + 8, false);
    const encryption = dv.getUint16(r0 + 12, false);
    if (encryption !== 0) {
      return {
        title: fallbackTitle,
        author: fmt,
        format: fmt,
        chapters: [],
        unsupportedReason: `Книга ${fmt} защищена DRM-шифрованием. Откройте её в системном приложении.`,
      };
    }

    const parts: Uint8Array[] = [];
    const maxRec = Math.min(numRecords - 1, textRecordCount);
    for (let i = 1; i <= maxRec; i += 1) {
      const start = offsets[i];
      const end = i + 1 < offsets.length ? offsets[i + 1] : bytes.length;
      const slice = bytes.subarray(start, end);
      if (compression === 1) parts.push(slice);
      else if (compression === 2) parts.push(decompressPalmDoc(slice));
      else {
        return {
          title: fallbackTitle,
          author: fmt,
          format: fmt,
          chapters: [],
          unsupportedReason: `Сжатие HUFF/CDIC внутри ${fmt} требует внешнего просмотрщика.`,
        };
      }
    }

    const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
    const merged = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of parts) {
      merged.set(p, pos);
      pos += p.length;
    }
    const rawHtml = decodeTextBytes(merged);
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawHtml, 'text/html');
    if (doc.body) sanitizeBookHtml(doc.body);
    const cleanHtml = doc.body?.innerHTML?.trim() || `<p>${escapeHtml(rawHtml)}</p>`;
    return {
      title: fallbackTitle,
      author: fmt,
      format: fmt,
      chapters: [{ id: 'mobi-0', title: fallbackTitle, html: cleanHtml }],
    };
  } catch {
    return {
      title: fallbackTitle,
      author: fmt,
      format: fmt,
      chapters: [],
      unsupportedReason: `Бинарный формат ${fmt} не удалось декодировать встроенным парсером. Вы можете открыть файл в системном приложении.`,
    };
  }
}

export async function parseBookBinary(relPath: string, bytes: Uint8Array): Promise<ParsedBook> {
  const lower = relPath.toLowerCase();
  const baseName = relPath.split('/').pop() ?? relPath;
  const fallbackTitle = lower.endsWith('.fb2.zip')
    ? baseName.slice(0, -8)
    : baseName.replace(/\.[^.]+$/, '');

  if (lower.endsWith('.fb2.zip')) {
    const zip = await JSZip.loadAsync(bytes);
    const fb2Key = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.fb2'));
    if (!fb2Key) throw new Error('Внутри архива .fb2.zip не найден файл .fb2');
    const fb2Bytes = await zip.file(fb2Key)!.async('uint8array');
    return parseFb2Xml(decodeXmlBytes(fb2Bytes), fallbackTitle);
  }

  if (lower.endsWith('.fb2')) {
    return parseFb2Xml(decodeXmlBytes(bytes), fallbackTitle);
  }

  if (lower.endsWith('.epub')) {
    return parseEpubBytes(bytes, fallbackTitle);
  }

  if (lower.endsWith('.txt')) {
    return parseTxtBytes(bytes, fallbackTitle);
  }

  if (lower.endsWith('.cbz')) {
    return parseCbzBytes(bytes, fallbackTitle);
  }

  if (lower.endsWith('.mobi') || lower.endsWith('.azw3') || lower.endsWith('.kf8')) {
    const fmt = lower.endsWith('.mobi') ? 'MOBI' : lower.endsWith('.azw3') ? 'AZW3' : 'KF8';
    return parseMobiBytes(bytes, fallbackTitle, fmt);
  }

  const ext = baseName.split('.').pop()?.toUpperCase() ?? 'FILE';
  return {
    title: fallbackTitle,
    author: ext,
    format: ext,
    chapters: [],
    unsupportedReason: `Формат ${ext} требует внешнего декодера. Нажмите кнопку ниже, чтобы открыть книгу в системном приложении устройства.`,
  };
}
