import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import { buildFallbackWavBytes } from '../components/editor/VoiceRecorderPill';
import { getProviderPreset } from './aiPresets';
import { isBookPath, isHiddenPath, isMarkdownPath, isPdfPath, stripDocumentExtension } from './paths';
import type {
  AiActionCard,
  AiChatRequest,
  AiChatResponse,
  AiConfigPublic,
  AiConfirmResult,
  AiPendingAction,
  AiProfileInput,
  AiProfilePublic,
  AiProvider,
  AiTestResult,
  BacklinkItem,
  DeviceInfo,
  DiscoveredPeer,
  FileNode,
  NoteMeta,
  PairedPeer,
  PinSession,
  ReadingProgress,
  SearchHit,
  SyncResult,
  UpdateInfo,
  VaultIndex,
} from '../types';

/**
 * Мок-бэкенд для запуска `npm run dev` в обычном браузере и QA-тестирования.
 * Содержит:
 * - 360+ связанных узлов графа для проверки анти-перекрытия подписей и статики
 * - Заметку со всеми studio-элементами (KaTeX, ==выделение==, коллауты, таблица, фото, голосовое)
 * - Реальный 3-страничный PDF-документ
 * - Реальные русские книги .fb2 и .epub с главами, оглавлением и сносками
 * - Скрытые dot-файлы (.tmp.driveupload, .obsidian, .stfolder, .trash, .git) для проверки фильтрации
 */

export const MOCK_VAULT_PATH = 'C:/Users/Анна/Documents/Мой Vault';

const files = new Map<string, { content: string; modified: number }>();
const binaryFiles = new Map<string, Uint8Array>();
const folders = new Set<string>();
const readingProgressStore: Record<string, ReadingProgress> = {};

let vaultOpen = false;
let pin: PinSession | null = null;
let pairedPeers: PairedPeer[] = [];

interface MockAiProfile {
  id: string;
  name: string;
  provider: AiProvider;
  api_key: string;
  base_url: string;
  model: string;
  folder_id: string | null;
  confirm_destructive: boolean;
}

const mockAiProfiles: MockAiProfile[] = [];
let mockActiveAiProfileId: string | null = null;
const mockPendingAiActions = new Map<string, { action_id: string; kind: string; path: string }>();

function maskMockKey(key: string): string {
  const t = key.trim();
  if (!t) return '';
  if (t.length <= 8) return '••••••••';
  return `${t.slice(0, 4)}…${t.slice(-4)}`;
}

function isMockMasked(raw?: string | null): boolean {
  const t = (raw ?? '').trim();
  return !t || t.includes('…') || t.includes('••');
}

function getMockAiConfigPublic(): AiConfigPublic {
  const profiles: AiProfilePublic[] = mockAiProfiles.map((p) => ({
    id: p.id,
    name: p.name,
    provider: p.provider,
    api_key_masked: maskMockKey(p.api_key),
    has_key: p.api_key.trim().length > 0,
    base_url: p.base_url,
    model: p.model,
    folder_id: p.folder_id,
    confirm_destructive: p.confirm_destructive,
  }));
  return {
    profiles,
    active_profile_id: mockActiveAiProfileId,
  };
}

function resolveMockModel(provider: AiProvider, model: string, folderId?: string | null): string {
  const preset = getProviderPreset(provider);
  const raw = model.trim() || preset.defaultModel;
  if (provider === 'yandex') {
    if (raw.startsWith('gpt://')) return raw;
    const fid = (folderId ?? '').trim();
    return fid ? `gpt://${fid}/${raw}` : raw;
  }
  return raw;
}

const DEVICE: DeviceInfo = {
  device_id: '7c1e5b2a-3f4d-4c8e-9a61-2d7f0b9e8a14',
  device_name: 'ASUS-ZENBOOK',
  cert_fingerprint: 'a41c9e07d2b86f3510ce4b7a9d28f1630e5c7b94a2d81f06c3e957ab40d1e68f',
  cert_fp_short: 'a41c9e07d2b86f35',
  listen_port: 52841,
  local_ip: '192.168.1.42',
  local_addr: '192.168.1.42:52841',
};

const DISCOVERED: DiscoveredPeer[] = [
  {
    device_id: '0e9d4c1b-72a8-4f35-b6d0-91c8a3e5f720',
    device_name: 'OnePlus Pad Go 2',
    host: '192.168.1.24',
    port: 49821,
    cert_fp_short: '5be2a0917cd34f88',
    last_seen_ms: Date.now(),
  },
  {
    device_id: 'b83f60aa-1d5e-4b97-8c42-6e0f7a2d9135',
    device_name: 'Nothing Phone (3a) Pro',
    host: '192.168.1.37',
    port: 50317,
    cert_fp_short: 'd09c47e1ab6285f3',
    last_seen_ms: Date.now(),
  },
];

const day = 86_400_000;
const base = Date.now();

function put(path: string, content: string, ageDays = 0) {
  files.set(path, { content, modified: base - ageDays * day - files.size * 17_000 });
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    folders.add(parts.slice(0, i).join('/'));
  }
}

function putBinaryPlaceholder(path: string, approxSize: number, ageDays = 0) {
  files.set(path, { content: '', modified: base - ageDays * day - files.size * 17_000 });
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    folders.add(parts.slice(0, i).join('/'));
  }
  // Keep size hint in placeholder if binary isn't generated yet
  void approxSize;
}

/** Создаёт красивую PNG-картинку-пейзаж (720×420) через Canvas для демонстрации ресайза и обрезки. */
function generateDemoPngBytes(width = 720, height = 420, label = 'LocalNotes Studio'): Uint8Array {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      // Сумеречный градиент Google Gemini
      const sky = ctx.createLinearGradient(0, 0, width, height);
      sky.addColorStop(0, '#0f172a');
      sky.addColorStop(0.45, '#1e3a5f');
      sky.addColorStop(0.8, '#4c3b85');
      sky.addColorStop(1, '#c06c84');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, width, height);

      // Мягкое свечение
      const glow = ctx.createRadialGradient(width * 0.72, height * 0.28, 12, width * 0.72, height * 0.28, 180);
      glow.addColorStop(0, 'rgba(253, 226, 147, 0.92)');
      glow.addColorStop(0.45, 'rgba(138, 180, 248, 0.35)');
      glow.addColorStop(1, 'rgba(138, 180, 248, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      // Звёзды
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      for (let i = 0; i < 36; i += 1) {
        const sx = ((i * 197 + 37) % (width - 40)) + 20;
        const sy = ((i * 89 + 19) % Math.floor(height * 0.52)) + 16;
        const r = (i % 3) * 0.7 + 0.9;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Дальние горы
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.moveTo(0, height * 0.74);
      ctx.lineTo(width * 0.2, height * 0.52);
      ctx.lineTo(width * 0.42, height * 0.68);
      ctx.lineTo(width * 0.66, height * 0.44);
      ctx.lineTo(width * 0.88, height * 0.64);
      ctx.lineTo(width, height * 0.56);
      ctx.lineTo(width, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      ctx.fill();

      // Ближний силуэт холмов
      ctx.fillStyle = '#131314';
      ctx.beginPath();
      ctx.moveTo(0, height * 0.82);
      ctx.quadraticCurveTo(width * 0.28, height * 0.66, width * 0.54, height * 0.8);
      ctx.quadraticCurveTo(width * 0.8, height * 0.92, width, height * 0.74);
      ctx.lineTo(width, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      ctx.fill();

      // Аккуратная карточка-подпись
      ctx.fillStyle = 'rgba(19, 19, 20, 0.55)';
      ctx.beginPath();
      ctx.roundRect(24, height - 76, 265, 48, 24);
      ctx.fill();
      ctx.strokeStyle = 'rgba(168, 199, 250, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#e3e3e3';
      ctx.font = '600 18px system-ui, -apple-system, sans-serif';
      ctx.fillText(label, 44, height - 46);

      const dataUrl = canvas.toDataURL('image/png');
      const b64 = dataUrl.split(',')[1] ?? '';
      const raw = atob(b64);
      const out = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
      return out;
    }
  }
  // 1×1 PNG fallback
  return new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0,
    0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 207, 192, 0, 0, 3, 1, 1,
    0, 24, 221, 141, 176, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]);
}

/** Создаёт настоящий валидный 3-страничный PDF-документ через jsPDF для встроенного PDF-просмотрщика. */
function generateDemoPdfBytes(): Uint8Array {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pages = [
    {
      num: 1,
      badge: 'LOCALNOTES v2.0 · GUIDE',
      title: 'Offline-First Knowledge Studio',
      subtitle: 'Markdown, LaTeX, Voice Notes, PDF & E-Book Reader',
      accent: [66, 133, 244] as [number, number, number],
      bullets: [
        '1. Zero-Cloud Architecture: every note, image, voice memo and book lives inside your Vault.',
        '2. LAN P2P Wi-Fi Sync: TLS 1.3 + SHA-256 manifest diffing + 6-digit PIN pairing.',
        '3. 4000+ Node Constellation Graph: static physics after settle & collision-free LOD labels.',
        '4. Studio Preview: offline KaTeX formulas, callouts, ==highlights==, tables & media widgets.',
      ],
    },
    {
      num: 2,
      badge: 'MULTI-PLATFORM READING',
      title: 'Adaptive Reading Modes',
      subtitle: 'Automatic layout for Desktop, Tablet (OnePlus Pad Go 2) & Phone',
      accent: [155, 114, 203] as [number, number, number],
      bullets: [
        '1. Tablet Spread (2 Pages): side-by-side book layout with spine shadow and swipe flipping.',
        '2. Desktop & Smartphone: calm vertical scroll column with responsive typography.',
        '3. Fullscreen Reader (Hotkey F): hides all chrome with floating Gemini HUD capsule.',
        '4. Synced Progress: .localnotes/reading_progress.json travels across all paired devices.',
      ],
    },
    {
      num: 3,
      badge: 'FORMATS & PRIVACY',
      title: 'Supported Formats & Security',
      subtitle: 'EPUB, FB2, FB2.ZIP, PDF, TXT, CBZ, MOBI & Local Storage',
      accent: [52, 168, 83] as [number, number, number],
      bullets: [
        '1. Russian FictionBook (.fb2 / .fb2.zip): UTF-8 & Windows-1251, covers, TOC & footnotes.',
        '2. Built-in Offline PDF.js Viewer: page jump, zoom presets, night filter & 2-page spread.',
        '3. Interactive Media: drag-resize images, built-in cropper (Free/1:1/4:3/16:9) & Lightbox.',
        '4. Voice Memos: MediaRecorder pill with waveform player, 1x/1.5x/2x speed & attachments/.',
      ],
    },
  ];

  pages.forEach((p, idx) => {
    if (idx > 0) doc.addPage();
    // Фон карточки заголовка
    doc.setFillColor(240, 244, 249);
    doc.roundedRect(42, 42, 511, 148, 18, 18, 'F');

    // Акцентная полоса
    doc.setFillColor(p.accent[0], p.accent[1], p.accent[2]);
    doc.roundedRect(62, 64, 152, 22, 11, 11, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text(p.badge, 74, 78);

    // Заголовок и подзаголовок
    doc.setTextColor(31, 31, 31);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(24);
    doc.text(p.title, 62, 122);

    doc.setTextColor(95, 99, 104);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(12);
    doc.text(p.subtitle, 62, 148);

    // Список пунктов
    let y = 236;
    for (const b of p.bullets) {
      doc.setFillColor(248, 250, 253);
      doc.roundedRect(42, y - 22, 511, 66, 12, 12, 'F');
      doc.setDrawColor(220, 226, 236);
      doc.roundedRect(42, y - 22, 511, 66, 12, 12, 'S');
      doc.setTextColor(31, 31, 31);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(11.5);
      const wrapped = doc.splitTextToSize(b, 470);
      doc.text(wrapped, 62, y + 2);
      y += 84;
    }

    // Визуальная диаграмма внизу страницы
    doc.setFillColor(240, 244, 249);
    doc.roundedRect(42, 590, 511, 165, 16, 16, 'F');
    doc.setFillColor(p.accent[0], p.accent[1], p.accent[2]);
    doc.circle(130, 672, 34, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.text(`0${p.num}`, 120, 678);

    doc.setTextColor(31, 31, 31);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(`LocalNotes Reference Sheet — Page ${p.num} of 3`, 188, 660);
    doc.setTextColor(95, 99, 104);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.text(
      'Generated locally without external CDNs. Supports zoom, night filter & 2-page spread.',
      188,
      684,
      { maxWidth: 340 }
    );

    // Колонтитул
    doc.setTextColor(130, 136, 145);
    doc.setFontSize(9.5);
    doc.text(`LocalNotes v2.0.0`, 42, 812);
    doc.text(`Page ${p.num} / 3`, 510, 812);
  });

  return new Uint8Array(doc.output('arraybuffer'));
}

/** Создаёт полноценную русскую книгу в формате FictionBook 2.0 (.fb2) с 3 главами, обложкой и сносками. */
function generateDemoFb2Bytes(): Uint8Array {
  const coverPng = generateDemoPngBytes(420, 580, 'Мастер заметок');
  let binaryStr = '';
  for (let i = 0; i < coverPng.length; i += 1) {
    binaryStr += String.fromCharCode(coverPng[i]);
  }
  const coverB64 = typeof btoa === 'function' ? btoa(binaryStr) : '';

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
  <description>
    <title-info>
      <genre>nonf_publicism</genre>
      <author>
        <first-name>Анна</first-name>
        <last-name>Соколова</last-name>
      </author>
      <book-title>Мастер заметок: искусство цифрового сада</book-title>
      <annotation>
        <p>Практическое руководство о том, как выстроить личную оффлайн-библиотеку знаний, связать тысячи идей в спокойный граф и читать электронные книги на планшете, смартфоне и ноутбуке без облачных подписок.</p>
      </annotation>
      <coverpage>
        <image l:href="#cover.png"/>
      </coverpage>
      <lang>ru</lang>
    </title-info>
  </description>
  <body>
    <section>
      <title><p>Глава 1. Архитектура личной памяти</p></title>
      <epigraph>
        <p>Хорошая заметка не просто хранит прошлое — она подсвечивает путь к следующей мысли.</p>
      </epigraph>
      <p>Когда записей становится больше сотни, обычные папки перестают справляться с ролью навигатора. В этот момент на помощь приходит принцип цифрового сада: каждая заметка живёт в чистом текстовом файле Markdown, а связи между идеями образуют живую сеть.</p>
      <p>Главное преимущество локального хранилища — независимость от сторонних серверов и форматов<a l:href="#n1" type="note">[1]</a>. Вы открываете заметку в самолёте, в поезде или на даче, и всё работает мгновенно, без задержек и спиннеров загрузки.</p>
      <subtitle>Три опоры спокойного рабочего пространства</subtitle>
      <p>Первая опора — визуальная тишина. Когда интерфейс построен на мягких тональных поверхностях вместо резких рамок, внимание естественным образом остаётся на тексте, а не на кнопках.</p>
      <p>Вторая опора — единый поток для текста, схем, фотографий и голосовых мыслей. Иногда проще надиктовать тридцатисекундную заметку голосом во время прогулки и прикрепить фотографию доски, чем перепечатывать всё вручную.</p>
      <p>Третья опора — мгновенная прямая синхронизация по домашнему Wi-Fi между ноутбуком, планшетом и телефоном. Файлы передаются напрямую с проверкой SHA-256 и TLS-шифрованием.</p>
      <cite>
        <p>Порядок в заметках начинается не со сложной системы тегов, а с привычки возвращаться к написанному и связывать новые наблюдения со старыми.</p>
      </cite>
      <p>Даже если в вашей базе накопилось четыре тысячи файлов, правильно настроенный граф остаётся спокойным звёздным небом: при отдалении видны созвездия тем, а при приближении плавно проявляются названия узлов без наложения текста.</p>
    </section>
    <section>
      <title><p>Глава 2. Чтение на разных экранах</p></title>
      <p>У каждого устройства есть свой естественный ритм чтения. За ноутбуком удобно прокручивать текст вертикально колёсиком мыши, держа рядом рабочие заметки и выписывая цитаты.</p>
      <p>На большом планшете формата 7:5, таком как OnePlus Pad Go 2, экран естественным образом раскрывается как настоящая бумажная книга: две страницы рядом, мягкая тень корешка посередине и перелистывание лёгким свайпом или касанием края экрана.</p>
      <subtitle>Сепия, ночной режим и полноэкранное погружение</subtitle>
      <p>Вечером особенно приятно переключить читалку в тёплую тему «Сепия» или глубокую тёмную тему и нажать кнопку «На весь экран». Все боковые панели и вкладки исчезают, оставляя только книгу и тишину.</p>
      <p>А если вы закрыли главу на планшете и позже открыли ту же книгу на смартфоне в дороге, прогресс чтения уже подтянулся по локальной сети из файла reading_progress.json — вы продолжите ровно с того места, где остановились.</p>
      <poem>
        <stanza>
          <v>Страница к странице ложится легко,</v>
          <v>И мысли вплетаются в тихий узор.</v>
          <v>Всё важное рядом, не где-то далеко —</v>
          <v>Хранит твои книги локальный простор.</v>
        </stanza>
      </poem>
      <p>Такой подход объединяет библиотеку и рабочую тетрадь в одном приложении: прочитанные книги в форматах FB2, EPUB и PDF лежат рядом с вашими конспектами и доступны через мгновенный поиск.</p>
    </section>
    <section>
      <title><p>Глава 3. Формулы, таблицы и печать</p></title>
      <p>Современная база знаний давно вышла за рамки простого текста. Инженеры, исследователи и студенты записывают математические формулы в синтаксисе LaTeX, выделяют ключевые тезисы маркером и оформляют важные предупреждения в виде аккуратных карточек-коллаутов.</p>
      <p>Когда заметка готова к отправке коллеге или распечатке, достаточно одного нажатия «Экспорт в PDF». Приложение аккуратно собирает печатную версию с сохранением кириллицы, формул KaTeX, таблиц и кадрированных изображений.</p>
      <p>Так рождается замкнутый творческий цикл: от первой быстрой мысли и прочитанной главы — к структурированной статье и чистому документу, полностью принадлежащему только вам.</p>
    </section>
  </body>
  <body name="notes">
    <section id="n1">
      <title><p>1</p></title>
      <p>Принцип Local-First означает, что первичная копия всех данных всегда хранится на вашем устройстве в открытых форматах.</p>
    </section>
  </body>
  <binary id="cover.png" content-type="image/png">${coverB64}</binary>
</FictionBook>`;

  return new TextEncoder().encode(xml);
}

/** Создаёт настоящий валидный русский EPUB-архив (3 главы + оглавление) через JSZip. */
async function generateDemoEpubBytes(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Цифровой сад: заметки и книги</dc:title>
    <dc:creator>Дмитрий Волков</dc:creator>
    <dc:language>ru</dc:language>
    <dc:identifier id="BookId">localnotes-demo-epub-001</dc:identifier>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="ch3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="ch3"/>
  </spine>
</package>`
  );

  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="localnotes-demo-epub-001"/></head>
  <docTitle><text>Цифровой сад: заметки и книги</text></docTitle>
  <navMap>
    <navPoint id="p1" playOrder="1"><navLabel><text>1. Как устроен EPUB без облака</text></navLabel><content src="ch1.xhtml"/></navPoint>
    <navPoint id="p2" playOrder="2"><navLabel><text>2. Двухстраничный разворот на планшете</text></navLabel><content src="ch2.xhtml"/></navPoint>
    <navPoint id="p3" playOrder="3"><navLabel><text>3. Конспекты и граф связей</text></navLabel><content src="ch3.xhtml"/></navPoint>
  </navMap>
</ncx>`
  );

  zip.file(
    'OEBPS/ch1.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>1. Как устроен EPUB без облака</title></head><body>
<h1>1. Как устроен EPUB без облака</h1>
<p>Формат EPUB — это открытый ZIP-архив с главами в XHTML, оглавлением и встроенными иллюстрациями. В LocalNotes он распаковывается полностью локально, без обращения к интернету.</p>
<p>Вы можете свободно менять размер кегля, переключать гарнитуру между книжной антиквой с засечками и чистым гротеском, а также выбирать тёмную, светлую или тёплую тему Сепия.</p>
<p>Каждое изменение позиции чтения автоматически фиксируется в файле прогресса и синхронизируется по домашней сети Wi-Fi между вашими устройствами.</p>
<p>Больше не нужно держать отдельные программы для конспектов, PDF-справочников и художественной литературы: всё находится в одном быстром хранилище.</p>
</body></html>`
  );

  zip.file(
    'OEBPS/ch2.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>2. Двухстраничный разворот на планшете</title></head><body>
<h1>2. Двухстраничный разворот на планшете</h1>
<p>На широком экране планшета книга автоматически раскрывается на две колонки с деликатной тенью переплёта по центру. Такой формат снижает утомляемость глаз и позволяет охватывать взглядом сразу целый разворот.</p>
<p>Перелистывание работает интуитивно: достаточно смахнуть страницу влево или вправо, коснуться бокового края экрана или воспользоваться клавишами стрелок.</p>
<p>Если повернуть планшет вертикально или переключиться на смартфон, читалка мягко подстраивается под узкий экран, сохраняя читабельность и комфортные поля.</p>
</body></html>`
  );

  zip.file(
    'OEBPS/ch3.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>3. Конспекты и граф связей</text></title></head><body>
<h1>3. Конспекты и граф связей</h1>
<p>Настоящая сила электронной библиотеки проявляется, когда книги живут рядом с вашими заметками. Ссылку на книгу или PDF-документ можно вставить прямо в Markdown-конспект с помощью двойных квадратных скобок.</p>
<p>После завершения чтения вернитесь в граф связей и посмотрите, какие новые кластеры идей появились в вашем хранилище за эту неделю.</p>
</body></html>`
  );

  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return bytes;
}

function seedVault() {
  files.clear();
  binaryFiles.clear();
  folders.clear();
  folders.add('attachments');
  folders.add('Библиотека');
  folders.add('.obsidian');
  folders.add('.trash');
  folders.add('.git');
  folders.add('.tmp.driveupload');
  folders.add('.stfolder');
  folders.add('.localnotes');

  // === Главная студийная заметка со всеми возможностями LocalNotes v2.0 ===
  put(
    'Welcome.md',
    `# Добро пожаловать в LocalNotes 2.0

LocalNotes — студийный редактор заметок в Markdown с **прямой P2P-синхронизацией по Wi-Fi**, ==интерактивным медиа==, формулами LaTeX и встроенной читалкой PDF и книг.

> [!tip] Новое в версии 2.0
> Теперь в одном хранилище живут заметки, формулы, фото с обрезкой и ресайзом, голосовые сообщения, [[Ресурсы/Руководство LocalNotes.pdf|PDF-документы]] и электронные книги ([[Библиотека/Мастер заметок.fb2|Мастер заметок]] и [[Библиотека/Цифровой сад.epub|Цифровой сад]]).

## Формулы KaTeX и выделение

Энергия покоя описывается знаменитой формулой $E = mc^2$, а связь углов выражается как $\\alpha + \\beta = \\pi$. Важную мысль легко подсветить ==мягким маркером прямо в тексте==.

$$
\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
$$

## Фотография с ресайзом, кропом и Lightbox

![[attachments/demo-landscape.png|460]]

## Голосовая заметка

![[attachments/voice_demo.wav]]

## Сравнение режимов чтения

| Устройство | Профиль | Режим по умолчанию | Особенность |
| --- | --- | --- | --- |
| Ноутбук / ПК | Desktop | Вертикальная прокрутка | Колёсико мыши и хоткей \`F\` |
| OnePlus Pad Go 2 | Tablet 12.1" | Книжный разворот (2 стр.) | Тень корешка и свайп страниц |
| Nothing Phone (3a) Pro | Phone 6.77" | Вертикальная прокрутка | Крупный шрифт и safe-area |

> [!info] Локальная приватность
> Все заметки и вложения хранятся в \`attachments/\` и синхронизируются напрямую по Wi-Fi.

---

## Быстрые переходы

- Откройте [[Проекты/LocalNotes|Мой главный проект]] и **главные принципы** из [[Идеи/Заметки о дизайне|*заметок о дизайне*]]
- Посмотрите [[Дневник/2026-12-08|сегодняшний дневник]] и [[Ресурсы/Шпаргалка по синхронизации|шпаргалку по синхронизации]]
- Проверьте PDF: [[Ресурсы/Руководство LocalNotes.pdf]]
- Читайте книги: [[Библиотека/Мастер заметок.fb2]] и [[Библиотека/Цифровой сад.epub]]

- [x] Создать локальное хранилище
- [x] Проверить формулы KaTeX, таблицы и коллауты
- [ ] Попробовать обрезку фото и экспорт в PDF

#добро-пожаловать #старт #localfirst
`,
    0
  );

  put(
    'Проекты/LocalNotes.md',
    `# LocalNotes

Кроссплатформенное **local-first** приложение для заметок на стеке Tauri v2, Rust, React и CodeMirror 6.

> [!warning] Защита данных
> Все файлы в \`.obsidian\`, \`.tmp.driveupload\`, \`.stfolder\`, \`.trash\` и \`.git\` автоматически скрыты из дерева и поиска.

## Архитектура

- Бэкенд написан на [[Проекты/Rust|Rust]] с асинхронным движком \`tokio\` и шифрованием [[Проекты/TLS|TLS]]
- Интерфейс собран на React с редактором [[Проекты/CodeMirror|CodeMirror 6]]
- Узлы в локальной сети находятся через [[Проекты/mDNS|mDNS]]
- Расхождения решает [[Проекты/Конфликты слияния|трёхстороннее слияние]]

\`\`\`rust
fn compute_sync_plan(local: &[Entry], remote: &[Entry]) -> Vec<Action> {
    // Сравниваем SHA-256 и базовую версию из state.json
    local.iter().zip(remote.iter()).map(|_| Action::NoOp).collect()
}
\`\`\`

Принципы визуального стиля описаны в [[Идеи/Заметки о дизайне|заметках о дизайне]].

#проект #rust #tauri
`,
    1
  );

  put(
    'Проекты/Архитектура синхронизации.md',
    `# Архитектура синхронизации

Прямой обмен файлами по защищённому WebSocket поверх локальной сети без центрального сервера.

## Этапы протокола

- Обнаружение пиров через [[Проекты/mDNS|сервис mDNS]] с TXT-отпечатком
- Одноразовое сопряжение по 6-значному PIN с проверкой [[Проекты/TLS|сертификата TLS]]
- Обмен манифестами SHA-256 и передача бинарных чанков по 256 КБ
- Синхронизация прогресса чтения \`.localnotes/reading_progress.json\`

Подробности основного проекта — в [[Проекты/LocalNotes|LocalNotes]], а краткие советы в [[Ресурсы/Шпаргалка по синхронизации|шпаргалке]].

#архитектура #синхронизация #wifi
`,
    2
  );

  put(
    'Идеи/Заметки о дизайне.md',
    `# Заметки о дизайне

Интерфейс строится на **тональной глубине**: вместо жёстких рамок — мягкие перепады оттенков поверхностей и крупные скругления.

## Главные принципы

- Пилюли и мягкие карточки вместо острых углов
- Спокойная [[Идеи/Типографика|типографика]] и центрированная колонка чтения 760px
- Пастельные акценты из [[Идеи/Цвет и градиенты|палитры Google]]
- Шелковистые [[Идеи/Анимации|анимации Material 3]] с круговой волной смены темы

Связано с [[Проекты/LocalNotes|LocalNotes]] и [[Ресурсы/Дизайн-система M3|справочником Material 3]].

#дизайн #ui #material
`,
    1
  );

  put(
    'Идеи/Zettelkasten.md',
    `# Метод Zettelkasten

Система ведения атомарных заметок, где каждая карточка выражает одну законченную мысль и связана с другими через контекст.

- Связывайте новую мысль минимум с двумя существующими: [[Идеи/Фокус и внимание|фокус]] и [[Ресурсы/Библиотека знаний|библиотека]]
- Возвращайтесь к старым записям через [[Welcome|стартовую страницу]] и граф связей

#методика #знания #идеи
`,
    3
  );

  put(
    'Дневник/2026-12-08.md',
    `# 8 декабря 2026

Спокойный старт дня: [[Дневник/Бег|утренняя пробежка]], чашка [[Дневник/Кофе|кофе]] и разбор планов на неделю.

- [x] Доработал визуальный стиль [[Проекты/LocalNotes|LocalNotes]]
- [x] Прочитал главу книги [[Библиотека/Мастер заметок.fb2|Мастер заметок]]
- [ ] Проверить PDF [[Ресурсы/Руководство LocalNotes.pdf|Руководство LocalNotes]]

#дневник #фокус #привычки
`,
    0
  );

  put(
    'Ресурсы/Шпаргалка по синхронизации.md',
    `# Шпаргалка по синхронизации

Вернуться в [[Welcome|начало]] или открыть [[Проекты/Архитектура синхронизации|архитектуру протокола]].

- \`Ctrl+O\` — быстрый поиск по названиям, книгам, PDF и тегам
- \`Ctrl+N\` — создать новую заметку
- \`Ctrl+S\` — сохранить файл и запустить LAN-синхронизацию
- \`F\` — полноэкранный режим чтения для книг и PDF

#синхронизация #горячие-клавиши #шпаргалка
`,
    2
  );

  put(
    'Ресурсы/Библиотека знаний.md',
    `# Библиотека знаний

Подборка книг и статей для глубокого чтения и вдохновения:

- [[Библиотека/Мастер заметок.fb2|Мастер заметок (FB2)]]
- [[Библиотека/Цифровой сад.epub|Цифровой сад (EPUB)]]
- [[Ресурсы/Руководство LocalNotes.pdf|Руководство LocalNotes (PDF)]]

Связано с [[Идеи/Zettelkasten|Zettelkasten]] и [[Ресурсы/Дизайн-система M3|Material 3]].

#книги #чтение #ресурсы
`,
    4
  );

  // === Дополнительные тематические узлы ===
  const extraCore: Array<[string, string]> = [
    ['Проекты/Rust.md', 'Язык системного программирования для бэкенда [[Проекты/LocalNotes|LocalNotes]] и [[Проекты/TLS|TLS]]. #rust #проект'],
    ['Проекты/mDNS.md', 'Протокол обнаружения узлов в локальной сети. См. [[Проекты/Архитектура синхронизации|архитектуру]]. #wifi #проект'],
    ['Проекты/TLS.md', 'Самоподписанные сертификаты и SHA-256 отпечаток в [[Проекты/Архитектура синхронизации|синхронизации]]. #безопасность #проект'],
    ['Проекты/CodeMirror.md', 'Модульный редактор и Live Preview для [[Проекты/LocalNotes|LocalNotes]]. #редактор #проект'],
    ['Проекты/Конфликты слияния.md', 'Трёхстороннее слияние без потери данных. См. [[Ресурсы/Шпаргалка по синхронизации|шпаргалку]]. #синхронизация #проект'],
    ['Проекты/WebSocket.md', 'Двусторонний транспорт для манифестов и чанков в [[Проекты/Архитектура синхронизации|протоколе]]. #сеть #проект'],
    ['Идеи/Типографика.md', 'Иерархия заголовков и спокойный ритм чтения в [[Идеи/Заметки о дизайне|дизайне]]. #дизайн #идеи'],
    ['Идеи/Цвет и градиенты.md', 'Тональная глубина и пастельные акценты из [[Ресурсы/Дизайн-система M3|Material 3]]. #дизайн #идеи'],
    ['Идеи/Анимации.md', 'Кривые Emphasized Motion и круговая волна темы. См. [[Идеи/Заметки о дизайне|заметки о дизайне]]. #анимации #идеи'],
    ['Идеи/Фокус и внимание.md', 'Режим Дзен и связь с [[Идеи/Zettelkasten|Zettelkasten]]. #фокус #идеи'],
    ['Идеи/Творчество.md', 'Ассоциации между идеями в графе-созвездии и [[Ресурсы/Библиотека знаний|книгах]]. #творчество #идеи'],
    ['Дневник/2026-12-07.md', 'Воскресные итоги недели: работа над [[Проекты/LocalNotes|LocalNotes]]. Связано с [[Дневник/2026-12-08|8 декабря]]. #дневник'],
    ['Дневник/Бег.md', 'Утренние пробежки по 5 км. См. [[Дневник/Привычки|привычки]] и [[Дневник/2026-12-08|дневник]]. #привычки #дневник'],
    ['Дневник/Кофе.md', 'Рецепты воронки V60. Утренний ритуал из [[Дневник/2026-12-08|дневника]]. #дневник'],
    ['Дневник/Джаз.md', 'Плейлист для вечернего чтения из [[Ресурсы/Библиотека знаний|библиотеки]]. #музыка #дневник'],
    ['Дневник/Привычки.md', 'Маленькие ежедневные шаги: [[Дневник/Бег|бег]] и порядок в [[Идеи/Zettelkasten|заметках]]. #привычки #дневник'],
    ['Ресурсы/Дизайн-система M3.md', 'Принципы Material Design 3 и [[Идеи/Анимации|физика движения]]. #material #ресурсы'],
    ['Ресурсы/Markdown синтаксис.md', 'Справочник по заголовкам, формулам и таблицам в [[Проекты/CodeMirror|CodeMirror]]. #markdown #ресурсы'],
    ['Ресурсы/Инструменты разработчика.md', 'Подборка утилит для [[Проекты/Rust|Rust]] и [[Проекты/WebSocket|WebSocket]]. #инструменты #ресурсы'],
    ['Ресурсы/Полезные ссылки.md', 'Архив статей по [[Идеи/Типографика|типографике]] и [[Идеи/Цвет и градиенты|цвету]]. #ресурсы'],
  ];

  let age = 5;
  for (const [p, body] of extraCore) {
    const title = p.split('/').pop()!.replace(/\.md$/, '');
    put(p, `# ${title}\n\n${body}\n`, age);
    age += 1;
  }

  const smallGraphParam =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('smallGraph') : null;
  if (smallGraphParam === '3') {
    files.clear();
    folders.clear();
    put('Welcome.md', '# Привет, LocalNotes\n\nСвязано с [[Идеи]] и [[Проекты]].\n', 1);
    put('Идеи.md', '# Идеи\n\nОбратная ссылка на [[Welcome]] и [[Проекты]].\n', 2);
    put('Проекты.md', '# Проекты\n\nПлан работы из [[Welcome]].\n', 3);
    return;
  }

  // === 340 дополнительных узлов графа в подпапках (всего 368+ узлов) для стресс-теста LOD и анти-перекрытия ===
  if (smallGraphParam === '1') {
    return;
  }
  const clusters: Array<{ folder: string; prefix: string; hubs: string[]; tag: string }> = [
    {
      folder: 'Проекты/Архив',
      prefix: 'Модуль',
      hubs: ['Проекты/LocalNotes', 'Проекты/Rust', 'Проекты/Архитектура синхронизации', 'Проекты/CodeMirror'],
      tag: 'проект',
    },
    {
      folder: 'Идеи/Заметки',
      prefix: 'Концепт',
      hubs: ['Идеи/Заметки о дизайне', 'Идеи/Zettelkasten', 'Идеи/Типографика', 'Идеи/Анимации'],
      tag: 'идеи',
    },
    {
      folder: 'Дневник/Архив',
      prefix: 'Запись',
      hubs: ['Дневник/2026-12-08', 'Дневник/Привычки', 'Дневник/Бег', 'Дневник/Кофе'],
      tag: 'дневник',
    },
    {
      folder: 'Ресурсы/Справочник',
      prefix: 'Статья',
      hubs: ['Ресурсы/Библиотека знаний', 'Ресурсы/Дизайн-система M3', 'Ресурсы/Шпаргалка по синхронизации', 'Welcome'],
      tag: 'ресурсы',
    },
  ];

  const topics = [
    'Синхронизация', 'Типографика', 'Индексация', 'Кэширование', 'Графика',
    'Шифрование', 'Оглавление', 'Палитра', 'Жесты', 'Оффлайн',
    'Формулы', 'Читалка', 'Сжатие', 'Поиск', 'Виджеты',
    'Буфер', 'Память', 'Потоки', 'Вкладки', 'Ссылки',
  ];

  for (let c = 0; c < clusters.length; c += 1) {
    const cl = clusters[c];
    for (let i = 1; i <= 85; i += 1) {
      const topic = topics[(i + c * 3) % topics.length];
      const name = `${cl.prefix} ${String(i).padStart(3, '0')} — ${topic}`;
      const rel = `${cl.folder}/${name}.md`;
      const hub = cl.hubs[i % cl.hubs.length];
      const prev =
        i > 1
          ? `${cl.folder}/${cl.prefix} ${String(i - 1).padStart(3, '0')} — ${topics[(i - 1 + c * 3) % topics.length]}`
          : hub;
      const crossCluster = clusters[(c + 1) % clusters.length];
      const crossLink =
        i % 7 === 0 ? ` и [[${crossCluster.hubs[i % crossCluster.hubs.length]}]]` : '';
      put(
        rel,
        `# ${name}\n\nЗаметка из кластера [[${hub}]] и продолжение [[${prev}]]${crossLink}.\n\n#${cl.tag}\n`,
        10 + (i % 60)
      );
    }
  }

  // === PDF-документ и книги (FB2 + EPUB) ===
  putBinaryPlaceholder('Ресурсы/Руководство LocalNotes.pdf', 32_000, 1);
  putBinaryPlaceholder('Библиотека/Мастер заметок.fb2', 24_000, 1);
  putBinaryPlaceholder('Библиотека/Цифровой сад.epub', 18_000, 2);

  // === Вложения (PNG-фото + WAV-голосовое) ===
  putBinaryPlaceholder('attachments/demo-landscape.png', 48_000, 0);
  putBinaryPlaceholder('attachments/voice_demo.wav', 96_000, 0);

  // === Скрытые dot-файлы и dot-папки (должны быть полностью скрыты в UI) ===
  put('.obsidian/app.json', '{}', 40);
  put('.tmp.driveupload/pending.tmp', 'tmp', 40);
  put('.stfolder/syncthing', '', 40);
  put('.trash/Старая заметка.md', '# Удалено\n', 40);
  put('.git/HEAD', 'ref: refs/heads/main\n', 40);
  put('.localnotes/state.json', '{}', 40);
}

async function ensureBinary(relPath: string): Promise<Uint8Array> {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const existing = binaryFiles.get(norm);
  if (existing) return existing;

  if (norm === 'attachments/demo-landscape.png' || norm.endsWith('.png')) {
    const png = generateDemoPngBytes(720, 420, 'LocalNotes Studio');
    binaryFiles.set(norm, png);
    return png;
  }
  if (norm === 'attachments/voice_demo.wav' || norm.endsWith('.wav') || norm.endsWith('.webm')) {
    const wav = buildFallbackWavBytes(3);
    binaryFiles.set(norm, wav);
    return wav;
  }
  if (norm === 'Ресурсы/Руководство LocalNotes.pdf' || norm.endsWith('.pdf')) {
    const pdf = generateDemoPdfBytes();
    binaryFiles.set(norm, pdf);
    return pdf;
  }
  if (norm === 'Библиотека/Мастер заметок.fb2' || norm.endsWith('.fb2')) {
    const fb2 = generateDemoFb2Bytes();
    binaryFiles.set(norm, fb2);
    return fb2;
  }
  if (norm === 'Библиотека/Цифровой сад.epub' || norm.endsWith('.epub')) {
    const epub = await generateDemoEpubBytes();
    binaryFiles.set(norm, epub);
    return epub;
  }

  // Если запросили текстовый файл как бинарный (например .txt книга)
  const textEntry = files.get(norm);
  if (textEntry) {
    return new TextEncoder().encode(textEntry.content);
  }
  throw new Error(`Mock binary not found: ${norm}`);
}

export async function mockReadBinary(relPath: string): Promise<Uint8Array> {
  if (!vaultOpen && files.size === 0) {
    seedVault();
  }
  return ensureBinary(relPath);
}

const WIKILINK = /\[\[([^\[\]\n]+?)\]\]/g;
const TAG = /(?:^|[\s(\[{,;:])#([\p{L}_][\p{L}\p{N}_\-/]*)/gu;

function fakeHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    h1 = Math.imul(h1 ^ text.charCodeAt(i), 0x01000193);
    h2 = Math.imul(h2 + text.charCodeAt(i), 0x85ebca6b);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
  ).repeat(4);
}

function titleOf(rel: string): string {
  const name = rel.split('/').pop() ?? rel;
  return stripDocumentExtension(name);
}

function noExt(rel: string): string {
  return rel.replace(/\.md$/i, '');
}

function stripMarkdownForSnippet(line: string): string {
  return line
    .replace(/\[\[([^\[\]\n]+?)\|([^\[\]\n]+?)\]\]/g, '$2')
    .replace(/\[\[([^\[\]\n]+?)\]\]/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~|==)([\s\S]*?)\1/g, '$2')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/^>\s*/, '')
    .replace(/(?:^|\s)#[\p{L}_][\p{L}\p{N}_\-/]*/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNote(content: string) {
  const links: string[] = [];
  const seen = new Set<string>();
  const tags: string[] = [];
  const seenTags = new Set<string>();
  const occurrences: Array<{ target: string; line: number; context: string }> = [];
  const snippetParts: string[] = [];
  let inFence = false;

  content.split('\n').forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;

    if (snippetParts.join(' ').length < 160 && trimmed && !trimmed.startsWith('![[')) {
      const clean = stripMarkdownForSnippet(trimmed);
      if (clean) snippetParts.push(clean);
    }

    const noCode = raw.replace(/`[^`\n]*`/g, ' ');
    for (const m of noCode.matchAll(WIKILINK)) {
      // Пропускаем embed ![[...]]
      if (m.index !== undefined && m.index > 0 && noCode[m.index - 1] === '!') continue;
      const inner = m[1].trim();
      const target = inner.split('|')[0].split('#')[0].trim();
      if (!target) continue;
      if (!seen.has(target.toLowerCase())) {
        seen.add(target.toLowerCase());
        links.push(target);
      }
      occurrences.push({ target, line: idx + 1, context: trimmed });
    }
    const noUrl = noCode.replace(/https?:\/\/\S+/g, ' ');
    for (const m of noUrl.matchAll(TAG)) {
      const tag = m[1];
      if (!seenTags.has(tag.toLowerCase())) {
        seenTags.add(tag.toLowerCase());
        tags.push(tag);
      }
    }
  });

  let snippet = snippetParts.join(' ').replace(/\s+/g, ' ').trim();
  if (snippet.length > 160) snippet = `${snippet.slice(0, 157)}...`;
  return { links, tags, occurrences, snippet };
}

function buildTree(prefix: string): FileNode[] {
  const nodes: FileNode[] = [];
  const dirNames = new Set<string>();
  const fileEntries: Array<[string, { content: string; modified: number }]> = [];

  for (const dir of folders) {
    if (isHiddenPath(dir)) continue;
    const parent = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    if (parent === prefix) dirNames.add(dir);
  }
  for (const [path, meta] of files) {
    if (isHiddenPath(path)) continue;
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    if (parent === prefix) fileEntries.push([path, meta]);
  }

  for (const dir of dirNames) {
    nodes.push({
      name: dir.split('/').pop() ?? dir,
      rel_path: dir,
      is_dir: true,
      is_markdown: false,
      is_conflict: false,
      size: 0,
      modified_ms: base,
      children: buildTree(dir),
    });
  }
  for (const [path, meta] of fileEntries) {
    const name = path.split('/').pop() ?? path;
    nodes.push({
      name,
      rel_path: path,
      is_dir: false,
      is_markdown: isMarkdownPath(name),
      is_conflict: name.includes('.conflict-'),
      size: binaryFiles.get(path)?.byteLength ?? meta.content.length,
      modified_ms: meta.modified,
      children: undefined,
    });
  }

  nodes.sort(
    (a, b) =>
      Number(b.is_dir) - Number(a.is_dir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase())
  );
  return nodes;
}

function isIndexableDoc(path: string): boolean {
  return isMarkdownPath(path) || isPdfPath(path) || isBookPath(path);
}

function buildIndex(): VaultIndex {
  const notes: NoteMeta[] = [];
  const allTags = new Set<string>();
  const occ: Array<{ source: string; title: string; target: string; line: number; context: string }> =
    [];

  for (const [path, meta] of files) {
    if (isHiddenPath(path)) continue;
    if (!isIndexableDoc(path)) continue;

    const isMd = isMarkdownPath(path);
    const title = titleOf(path);

    if (isMd) {
      const parsed = parseNote(meta.content);
      parsed.tags.forEach((t) => allTags.add(t));
      parsed.occurrences.forEach((o) =>
        occ.push({ source: path, title, target: o.target, line: o.line, context: o.context })
      );
      notes.push({
        rel_path: path,
        title,
        sha256: fakeHash(meta.content),
        modified_ms: meta.modified,
        size: meta.content.length,
        links: parsed.links,
        tags: parsed.tags,
        snippet: parsed.snippet,
        is_conflict: path.includes('.conflict-'),
      });
    } else {
      const kindLabel = isPdfPath(path) ? 'PDF-документ' : 'Электронная книга';
      notes.push({
        rel_path: path,
        title,
        sha256: fakeHash(path),
        modified_ms: meta.modified,
        size: binaryFiles.get(path)?.byteLength ?? 20_000,
        links: [],
        tags: [],
        snippet: kindLabel,
        is_conflict: false,
      });
    }
  }
  notes.sort((a, b) => a.rel_path.toLowerCase().localeCompare(b.rel_path.toLowerCase()));

  const lookup = new Map<string, string>();
  for (const n of notes) {
    lookup.set(n.rel_path.toLowerCase(), n.rel_path);
    lookup.set(noExt(n.rel_path).toLowerCase(), n.rel_path);
    if (!lookup.has(n.title.toLowerCase())) lookup.set(n.title.toLowerCase(), n.rel_path);
  }

  const backlinks: Record<string, BacklinkItem[]> = {};
  for (const o of occ) {
    const resolved =
      lookup.get(o.target.toLowerCase()) ??
      lookup.get(noExt(o.target).toLowerCase()) ??
      `${noExt(o.target)}.md`;
    if (resolved === o.source) continue;
    (backlinks[resolved] ??= []).push({
      source_path: o.source,
      source_title: o.title,
      line_number: o.line,
      context: o.context,
    });
  }

  return {
    vault_path: MOCK_VAULT_PATH,
    vault_name: 'Мой Vault',
    tree: buildTree(''),
    notes,
    backlinks,
    all_tags: [...allTags].sort((a, b) => a.localeCompare(b)),
  };
}

function search(query: string): SearchHit[] {
  const index = buildIndex();
  const q = query.trim().toLowerCase();
  const qTag = q.replace(/^#/, '');
  if (!q) {
    return index.notes
      .slice()
      .sort((a, b) => b.modified_ms - a.modified_ms)
      .slice(0, 40)
      .map((n) => ({
        rel_path: n.rel_path,
        title: n.title,
        score: n.modified_ms,
        matched_line: n.snippet || undefined,
      }));
  }
  const hits: SearchHit[] = [];
  for (const n of index.notes) {
    const title = n.title.toLowerCase();
    let score = 0;
    if (title === q) score += 1000;
    else if (title.startsWith(q)) score += 600;
    else if (title.includes(q)) score += 400;
    else if (n.rel_path.toLowerCase().includes(q)) score += 250;
    else if (n.tags.some((t) => t.toLowerCase().includes(qTag))) score += 300;

    let matchedLine: string | undefined;
    let lineNo: number | undefined;
    if (isMarkdownPath(n.rel_path)) {
      const content = files.get(n.rel_path)?.content ?? '';
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].toLowerCase().includes(qTag)) {
          score += 120;
          matchedLine = lines[i].trim().slice(0, 160);
          lineNo = i + 1;
          break;
        }
      }
    }
    if (score > 0) {
      hits.push({
        rel_path: n.rel_path,
        title: n.title,
        score,
        matched_line: matchedLine || n.snippet || undefined,
        line_number: lineNo,
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, 40);
}

type Handler = (e: { payload: unknown }) => void;
const listeners = new Map<string, Set<Handler>>();

export function mockListen<T>(event: string, handler: (e: { payload: T }) => void) {
  const set = listeners.get(event) ?? new Set<Handler>();
  set.add(handler as Handler);
  listeners.set(event, set);
  return () => {
    set.delete(handler as Handler);
  };
}

function emit(event: string, payload: unknown) {
  listeners.get(event)?.forEach((h) => h({ payload }));
}

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function ensureNotExists(path: string) {
  if (files.has(path) || folders.has(path)) throw new Error(`Item already exists: ${path}`);
}

export async function mockInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  await wait(8);
  const result = await dispatch(cmd, args);
  return result as T;
}

async function dispatch(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  switch (cmd) {
    case 'get_vault_bootstrap':
      return vaultOpen ? buildIndex() : null;

    case 'select_vault': {
      seedVault();
      vaultOpen = true;
      return buildIndex();
    }

    case 'get_file_tree':
      return buildIndex();

    case 'read_note': {
      const rel = String(args.relPath);
      const f = files.get(rel);
      if (!f) throw new Error(`Failed to read ${rel}: not found`);
      return f.content;
    }

    case 'write_note': {
      const rel = String(args.relPath);
      files.set(rel, { content: String(args.content), modified: Date.now() });
      return buildIndex();
    }

    case 'create_item': {
      const rel = String(args.relPath);
      ensureNotExists(rel);
      if (args.isDir) {
        folders.add(rel);
      } else {
        put(rel, String(args.initialContent ?? ''), 0);
        files.get(rel)!.modified = Date.now();
      }
      return buildIndex();
    }

    case 'rename_item': {
      const from = String(args.oldRelPath);
      const to = String(args.newRelPath);
      ensureNotExists(to);
      if (files.has(from)) {
        const f = files.get(from)!;
        files.delete(from);
        put(to, f.content, 0);
        files.get(to)!.modified = f.modified;
        if (binaryFiles.has(from)) {
          binaryFiles.set(to, binaryFiles.get(from)!);
          binaryFiles.delete(from);
        }
      } else if (folders.has(from)) {
        const prefix = `${from}/`;
        for (const [p, f] of [...files]) {
          if (p.startsWith(prefix)) {
            files.delete(p);
            const nextP = `${to}/${p.slice(prefix.length)}`;
            put(nextP, f.content, 0);
            if (binaryFiles.has(p)) {
              binaryFiles.set(nextP, binaryFiles.get(p)!);
              binaryFiles.delete(p);
            }
          }
        }
        for (const d of [...folders]) {
          if (d === from || d.startsWith(prefix)) folders.delete(d);
        }
        folders.add(to);
      }
      return buildIndex();
    }

    case 'delete_item': {
      const rel = String(args.relPath);
      const prefix = `${rel}/`;
      files.delete(rel);
      binaryFiles.delete(rel);
      for (const p of [...files.keys()]) {
        if (p.startsWith(prefix)) {
          files.delete(p);
          binaryFiles.delete(p);
        }
      }
      for (const d of [...folders]) if (d === rel || d.startsWith(prefix)) folders.delete(d);
      return buildIndex();
    }

    case 'search_notes':
      return search(String(args.query ?? ''));

    case 'save_attachment': {
      const name = String(args.fileName);
      const rel = `attachments/${name}`;
      const rawBytes = args.bytes as number[] | Uint8Array | undefined;
      if (rawBytes) {
        binaryFiles.set(rel, rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes));
      }
      putBinaryPlaceholder(rel, rawBytes?.length ?? 0, 0);
      return rel;
    }

    case 'save_binary_file': {
      const rel = String(args.relPath).replace(/\\/g, '/').replace(/^\/+/, '');
      const rawBytes = args.bytes as number[] | Uint8Array | undefined;
      if (rawBytes) {
        binaryFiles.set(rel, rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes));
      }
      putBinaryPlaceholder(rel, rawBytes?.length ?? 0, 0);
      return rel;
    }

    case 'save_exported_pdf': {
      const fileName = String(args.fileName ?? 'note.pdf');
      return fileName;
    }

    case 'get_reading_progress':
      return { ...readingProgressStore };

    case 'save_reading_progress': {
      const relPath = String(args.relPath ?? '');
      const progress = args.progress as ReadingProgress | undefined;
      if (relPath && progress) {
        readingProgressStore[relPath] = progress;
      }
      return { ...readingProgressStore };
    }

    case 'open_with_system_app':
      return null;

    case 'get_device_info':
    case 'get_sync_info':
      return DEVICE;

    case 'get_discovered_peers':
      return DISCOVERED;

    case 'get_paired_peers':
      return pairedPeers;

    case 'remove_paired_peer': {
      pairedPeers = pairedPeers.filter((p) => p.device_id !== args.deviceId);
      return pairedPeers;
    }

    case 'generate_pairing_pin': {
      const code = Math.floor(Math.random() * 1_000_000)
        .toString()
        .padStart(6, '0');
      pin = { pin: code, expires_at_ms: Date.now() + 120_000 };
      return pin;
    }

    case 'cancel_pairing_pin':
      pin = null;
      return null;

    case 'pair_with_peer': {
      await wait(400);
      const given = String(args.pin ?? '');
      if (!/^\d{6}$/.test(given)) throw new Error('Неверный PIN-код');
      const target =
        DISCOVERED.find((d) => d.host === args.host && d.port === args.port) ?? DISCOVERED[0];
      const paired: PairedPeer = {
        device_id: target.device_id,
        device_name: target.device_name,
        cert_fingerprint: `${target.cert_fp_short}${target.cert_fp_short}${target.cert_fp_short}${target.cert_fp_short}`,
        last_seen: Date.now(),
        last_known_addr: `${target.host}:${target.port}`,
      };
      pairedPeers = [...pairedPeers.filter((p) => p.device_id !== paired.device_id), paired];
      emit('pairing-completed', paired);
      return paired;
    }

    case 'pair_manual_peer': {
      await wait(400);
      const hostPort = String(args.hostPort ?? '').trim();
      const given = String(args.pin ?? '').trim();
      if (!/^.+:\d+$/.test(hostPort)) {
        throw new Error('Укажите адрес в формате IP:Порт (например, 192.168.1.42:54321)');
      }
      if (!/^\d{6}$/.test(given)) throw new Error('Неверный PIN-код');
      const idSuffix = hostPort.replace(/[^0-9a-zA-Z]/g, '').slice(-6) || 'manual';
      const paired: PairedPeer = {
        device_id: `manual-${idSuffix}-4c8e-9a61-2d7f0b9e8a14`,
        device_name: `Устройство (${hostPort.split(':')[0]})`,
        cert_fingerprint: 'c72f91e04b83a516d0e94c72f91e04b83a516d0e94c72f91e04b83a516d0e94c',
        last_seen: Date.now(),
        last_known_addr: hostPort,
      };
      pairedPeers = [...pairedPeers.filter((p) => p.device_id !== paired.device_id), paired];
      emit('pairing-completed', paired);
      return paired;
    }

    case 'sync_now': {
      await wait(500);
      const results: SyncResult[] = pairedPeers.map((p) => ({
        peer_id: p.device_id,
        peer_name: p.device_name,
        downloaded: 0,
        uploaded: 0,
        trashed: 0,
        conflicts: [],
      }));
      return results;
    }

    case 'get_app_version':
      return '2.1.0';

    case 'check_for_app_update': {
      const params =
        typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const mockVer = params?.get('mockUpdate')?.trim();
      const platform =
        typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)
          ? 'android'
          : 'windows';
      const currentVersion = '2.1.0';

      if (mockVer) {
        const cleanVer = mockVer.replace(/^v/i, '');
        const assetName =
          platform === 'android'
            ? 'LocalNotes-Android-arm64.apk'
            : 'LocalNotes-Windows-Setup.exe';
        const info: UpdateInfo = {
          update_available: true,
          current_version: currentVersion,
          latest_version: cleanVer,
          release_title: `LocalNotes v${cleanVer} — Быстрые обновления`,
          release_notes: [
            '- Добавлена автоматическая проверка релизов GitHub в фоновом режиме',
            '- Реализована загрузка и установка обновлений прямо из приложения для Windows и Android',
            '- Улучшена стабильность Wi-Fi синхронизации прогресса чтения',
          ].join('\n'),
          published_at: new Date().toISOString(),
          html_url: `https://github.com/aiyanabhanda/LocalNotes/releases/tag/v${cleanVer}`,
          platform,
          asset_name: assetName,
          download_url: `https://github.com/aiyanabhanda/LocalNotes/releases/download/v${cleanVer}/${assetName}`,
          asset_size: platform === 'android' ? 24_424_133 : 8_937_206,
        };
        return info;
      }

      const resp = await fetch(
        'https://api.github.com/repos/aiyanabhanda/LocalNotes/releases/latest',
        { headers: { Accept: 'application/vnd.github+json' } }
      );
      if (!resp.ok) {
        throw new Error(`GitHub API вернул статус ${resp.status}`);
      }
      const rel = (await resp.json()) as {
        tag_name: string;
        name?: string;
        body?: string;
        html_url?: string;
        published_at?: string;
        assets?: Array<{ name: string; browser_download_url: string; size?: number }>;
      };
      const cleanLatest = String(rel.tag_name ?? currentVersion).replace(/^v/i, '');
      const assets = rel.assets ?? [];
      const asset =
        platform === 'android'
          ? assets.find((a) => a.name.toLowerCase().endsWith('.apk'))
          : assets.find((a) => a.name.toLowerCase().endsWith('.exe'));

      const compareSemver = (a: string, b: string) => {
        const pa = a.split('-')[0].split('.').map((n) => Number(n) || 0);
        const pb = b.split('-')[0].split('.').map((n) => Number(n) || 0);
        for (let i = 0; i < 3; i += 1) {
          if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
        }
        return 0;
      };

      const info: UpdateInfo = {
        update_available: compareSemver(cleanLatest, currentVersion) > 0,
        current_version: currentVersion,
        latest_version: cleanLatest,
        release_title: rel.name || rel.tag_name,
        release_notes: rel.body || '',
        published_at: rel.published_at || '',
        html_url: rel.html_url || 'https://github.com/aiyanabhanda/LocalNotes/releases',
        platform,
        asset_name: asset?.name ?? '',
        download_url: asset?.browser_download_url ?? '',
        asset_size: asset?.size ?? 0,
      };
      return info;
    }

    case 'parse_github_release_json': {
      const rel = JSON.parse(String(args.json ?? '{}')) as {
        tag_name?: string;
        name?: string;
        body?: string;
        html_url?: string;
        published_at?: string;
        assets?: Array<{ name: string; browser_download_url: string; size?: number }>;
      };
      const currentVersion = '2.1.0';
      const cleanLatest = String(rel.tag_name ?? currentVersion).replace(/^v/i, '');
      const asset = (rel.assets ?? []).find((a) => a.name.toLowerCase().endsWith('.apk'));
      return {
        update_available: cleanLatest !== currentVersion,
        current_version: currentVersion,
        latest_version: cleanLatest,
        release_title: rel.name || rel.tag_name || '',
        release_notes: rel.body || '',
        published_at: rel.published_at || '',
        html_url: rel.html_url || 'https://github.com/aiyanabhanda/LocalNotes/releases',
        platform: 'android',
        asset_name: asset?.name ?? '',
        download_url: asset?.browser_download_url ?? '',
        asset_size: asset?.size ?? 0,
      } satisfies UpdateInfo;
    }

    case 'download_app_update': {
      const total = Number(args.expectedSize ?? 8_937_206) || 8_937_206;
      const filePath = `/mock-cache/updates/${String(args.assetName ?? 'LocalNotes-Setup.exe')}`;
      for (let pct = 15; pct <= 90; pct += 25) {
        emit('app-update-progress', {
          downloaded: Math.round((total * pct) / 100),
          total,
          percent: pct,
          stage: 'downloading',
          file_path: null,
        });
        await wait(120);
      }
      emit('app-update-progress', {
        downloaded: total,
        total,
        percent: 100,
        stage: 'ready',
        file_path: filePath,
      });
      return filePath;
    }

    case 'install_downloaded_update': {
      await wait(150);
      return null;
    }

    case 'get_ai_config':
      return getMockAiConfigPublic();

    case 'save_ai_profile': {
      const input = args.profile as AiProfileInput;
      const preset = getProviderPreset(input.provider);
      const name = input.name.trim() || preset.defaultName;
      const base_url = input.base_url.trim().replace(/\/+$/, '') || preset.baseUrl;
      const model = input.model.trim() || preset.defaultModel;
      const folder_id = input.folder_id?.trim() || null;
      const incomingKey = (input.api_key ?? '').trim();

      const existing = input.id ? mockAiProfiles.find((p) => p.id === input.id) : undefined;
      if (existing) {
        existing.name = name;
        existing.provider = input.provider;
        if (!isMockMasked(incomingKey)) {
          existing.api_key = incomingKey;
        }
        existing.base_url = base_url;
        existing.model = model;
        existing.folder_id = folder_id;
        existing.confirm_destructive = input.confirm_destructive;
        if (input.set_active || !mockActiveAiProfileId) {
          mockActiveAiProfileId = existing.id;
        }
      } else {
        const id = input.id?.trim() || `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        mockAiProfiles.push({
          id,
          name,
          provider: input.provider,
          api_key: isMockMasked(incomingKey) ? '' : incomingKey,
          base_url,
          model,
          folder_id,
          confirm_destructive: input.confirm_destructive,
        });
        if (input.set_active !== false || !mockActiveAiProfileId) {
          mockActiveAiProfileId = id;
        }
      }
      return getMockAiConfigPublic();
    }

    case 'delete_ai_profile': {
      const profileId = String(args.profileId ?? '');
      const idx = mockAiProfiles.findIndex((p) => p.id === profileId);
      if (idx >= 0) mockAiProfiles.splice(idx, 1);
      if (mockActiveAiProfileId === profileId) {
        mockActiveAiProfileId = mockAiProfiles[0]?.id ?? null;
      }
      return getMockAiConfigPublic();
    }

    case 'set_active_ai_profile': {
      const profileId = String(args.profileId ?? '');
      if (!mockAiProfiles.some((p) => p.id === profileId)) {
        throw new Error('Выбранный профиль ИИ не найден.');
      }
      mockActiveAiProfileId = profileId;
      return getMockAiConfigPublic();
    }

    case 'test_ai_connection': {
      await wait(260);
      const input = args.profile as AiProfileInput;
      const saved = input.id ? mockAiProfiles.find((p) => p.id === input.id) : undefined;
      const effectiveKey = !isMockMasked(input.api_key)
        ? (input.api_key ?? '').trim()
        : saved?.api_key ?? '';
      const folderId = input.folder_id?.trim() || saved?.folder_id || '';
      const preset = getProviderPreset(input.provider);

      if (input.provider !== 'custom' && !effectiveKey) {
        return {
          ok: false,
          message: `Укажите API-ключ для провайдера ${preset.label}.`,
          resolved_model: resolveMockModel(input.provider, input.model, folderId),
          latency_ms: 85,
        } satisfies AiTestResult;
      }
      if (input.provider === 'yandex' && !folderId) {
        return {
          ok: false,
          message: 'Для Yandex Cloud необходимо указать ID каталога (Folder ID), например b1g...',
          resolved_model: resolveMockModel(input.provider, input.model, folderId),
          latency_ms: 92,
        } satisfies AiTestResult;
      }
      const resolvedModel = resolveMockModel(input.provider, input.model, folderId);
      return {
        ok: true,
        message: `Подключение успешно (138 мс): «ОК»`,
        resolved_model: resolvedModel,
        latency_ms: 138,
      } satisfies AiTestResult;
    }

    case 'ai_chat_send': {
      await wait(320);
      const req = args.request as AiChatRequest;
      const profile =
        mockAiProfiles.find((p) => p.id === (req.profile_id ?? mockActiveAiProfileId)) ??
        mockAiProfiles[0];
      if (!profile) {
        throw new Error('Сначала добавьте API-ключ ИИ в настройках ассистента.');
      }
      const resolvedModel = resolveMockModel(profile.provider, profile.model, profile.folder_id);
      const msg = req.message.trim();
      const lower = msg.toLowerCase();
      const action_cards: AiActionCard[] = [];
      const pending_actions: AiPendingAction[] = [];

      // 1) Удаление заметки
      if (/(удал|сотри|убери|в корзину)/i.test(lower)) {
        const quoted = /[«"']([^»"']+)["'»]/.exec(msg)?.[1]?.trim();
        let targetPath = quoted
          ? quoted.endsWith('.md')
            ? quoted
            : `${quoted}.md`
          : req.active_note?.path ?? '';

        if (!targetPath || !files.has(targetPath)) {
          const allMd = [...files.keys()].filter((k) => !isHiddenPath(k) && isMarkdownPath(k));
          const matchBySub = quoted
            ? allMd.find((p) => p.toLowerCase().includes(quoted.toLowerCase()))
            : undefined;
          targetPath = matchBySub ?? (req.active_note?.path && files.has(req.active_note.path) ? req.active_note.path : allMd[allMd.length - 1] ?? 'Черновик.md');
        }

        if (profile.confirm_destructive) {
          const actionId = `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          mockPendingAiActions.set(actionId, {
            action_id: actionId,
            kind: 'delete_note',
            path: targetPath,
          });
          pending_actions.push({
            action_id: actionId,
            kind: 'delete_note',
            path: targetPath,
            description: `Удалить заметку «${targetPath}»? (будет перемещена в корзину)`,
          });
          return {
            reply: `Я нашёл заметку **${targetPath}**. Подтвердите перемещение в корзину ниже — вы всегда сможете восстановить её из \`.localnotes/trash\`.`,
            action_cards,
            pending_actions,
            tools_unsupported_hint: null,
            model_used: resolvedModel,
            profile_name: profile.name,
          } satisfies AiChatResponse;
        } else {
          files.delete(targetPath);
          emit('vault-changed', buildIndex());
          action_cards.push({
            kind: 'deleted',
            path: targetPath,
            summary: `Перемещено в корзину: ${targetPath}`,
          });
          return {
            reply: `Готово! Заметка **${targetPath}** перемещена в корзину.`,
            action_cards,
            pending_actions,
            tools_unsupported_hint: null,
            model_used: resolvedModel,
            profile_name: profile.name,
          } satisfies AiChatResponse;
        }
      }

      // 2) Создание новой заметки
      if (/(создай|сделай|напиши новую|новую заметку|конспект)/i.test(lower)) {
        const quoted = /[«"']([^»"']+)["'»]/.exec(msg)?.[1]?.trim();
        const rawPath = quoted || 'Учеба/Конспект.md';
        const targetPath = rawPath.toLowerCase().endsWith('.md') ? rawPath : `${rawPath}.md`;
        const title = stripDocumentExtension(targetPath.split('/').pop() ?? targetPath);
        const body = [
          `# ${title}`,
          '',
          `Создано ИИ-ассистентом (**${profile.name}** · \`${profile.model}\`).`,
          '',
          '## Ключевые тезисы',
          '- Локальное хранение заметок в чистом Markdown без облака.',
          '- Формула энергии: $$E = mc^2$$',
          '- Поддержка вики-ссылок и графа связей.',
          '',
          '#ai #конспект',
        ].join('\n');

        put(targetPath, body, 0);
        files.get(targetPath)!.modified = Date.now();
        emit('vault-changed', buildIndex());
        emit('file-updated', [targetPath]);

        action_cards.push({
          kind: 'created',
          path: targetPath,
          summary: `Создана заметка: ${targetPath}`,
        });

        return {
          reply: `Готово! Я создал новую заметку **${targetPath}** с тезисами и примером формулы $E = mc^2$. Вы можете сразу открыть её в редакторе.`,
          action_cards,
          pending_actions,
          tools_unsupported_hint: null,
          model_used: resolvedModel,
          profile_name: profile.name,
        } satisfies AiChatResponse;
      }

      // 3) Редактирование заметки
      if (/(отредактируй|обнови|дополни|добавь в)/i.test(lower) && req.active_note) {
        const targetPath = req.active_note.path;
        const prev = files.get(targetPath)?.content ?? req.active_note.content;
        const next = `${prev.trimEnd()}\n\n## Дополнение от ИИ (${profile.name})\n- Добавлены структурированные выводы по вашему запросу.\n`;
        put(targetPath, next, 0);
        files.get(targetPath)!.modified = Date.now();
        emit('vault-changed', buildIndex());
        emit('file-updated', [targetPath]);
        action_cards.push({
          kind: 'edited',
          path: targetPath,
          summary: `Обновлена заметка: ${targetPath}`,
        });
        return {
          reply: `Обновил заметку **${targetPath}** и добавил структурированный раздел в конец документа.`,
          action_cards,
          pending_actions,
          tools_unsupported_hint: null,
          model_used: resolvedModel,
          profile_name: profile.name,
        } satisfies AiChatResponse;
      }

      // 4) Обычный ответ / поиск
      const mdCount = [...files.keys()].filter((k) => !isHiddenPath(k) && isMarkdownPath(k)).length;
      const ctxNote = req.active_note
        ? `\n\n> Контекст подключён: **${req.active_note.path}**`
        : '';
      return {
        reply: `Профиль **${profile.name}** (\`${resolvedModel}\`) активен. В вашем хранилище сейчас **${mdCount}** заметок.${ctxNote}\n\nМожете попросить меня создать заметку, дополнить текущую или безопасно удалить черновик.`,
        action_cards,
        pending_actions,
        tools_unsupported_hint: null,
        model_used: resolvedModel,
        profile_name: profile.name,
      } satisfies AiChatResponse;
    }

    case 'ai_confirm_action': {
      await wait(160);
      const actionId = String(args.actionId ?? '');
      const approved = Boolean(args.approved);
      const pending = mockPendingAiActions.get(actionId);
      if (!pending) {
        throw new Error('Запрос на подтверждение не найден или уже обработан.');
      }
      mockPendingAiActions.delete(actionId);

      if (!approved) {
        return {
          action_id: actionId,
          approved: false,
          path: pending.path,
          message: 'Удаление отменено пользователем.',
          action_card: null,
        } satisfies AiConfirmResult;
      }

      files.delete(pending.path);
      binaryFiles.delete(pending.path);
      emit('vault-changed', buildIndex());
      return {
        action_id: actionId,
        approved: true,
        path: pending.path,
        message: `Заметка «${pending.path}» перемещена в корзину.`,
        action_card: {
          kind: 'deleted',
          path: pending.path,
          summary: `Перемещено в корзину: ${pending.path}`,
        },
      } satisfies AiConfirmResult;
    }

    default:
      throw new Error(`Mock backend: unknown command ${cmd}`);
  }
}
