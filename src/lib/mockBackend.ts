import type {
  BacklinkItem,
  DeviceInfo,
  DiscoveredPeer,
  FileNode,
  NoteMeta,
  PairedPeer,
  PinSession,
  SearchHit,
  SyncResult,
  VaultIndex,
} from '../types';

/**
 * Мок-бэкенд для запуска `npm run dev` в обычном браузере.
 * 4 корневые папки (Проекты, Идеи, Дневник, Ресурсы), 8 богатых заметок
 * с алиасами вики-ссылок и тегами, и ~30 связанных узлов для цветного графа.
 */

export const MOCK_VAULT_PATH = 'C:/Users/Анна/Documents/Мой Vault';

const files = new Map<string, { content: string; modified: number }>();
const folders = new Set<string>();

let vaultOpen = false;
let pin: PinSession | null = null;
let pairedPeers: PairedPeer[] = [];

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
    device_name: 'MacBook-Анны',
    host: '192.168.1.24',
    port: 49821,
    cert_fp_short: '5be2a0917cd34f88',
    last_seen_ms: Date.now(),
  },
  {
    device_id: 'b83f60aa-1d5e-4b97-8c42-6e0f7a2d9135',
    device_name: 'Рабочий-ПК',
    host: '192.168.1.37',
    port: 50317,
    cert_fp_short: 'd09c47e1ab6285f3',
    last_seen_ms: Date.now(),
  },
];

const day = 86_400_000;
const base = Date.now();

function put(path: string, content: string, ageDays = 0) {
  files.set(path, { content, modified: base - ageDays * day - files.size * 61_000 });
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    folders.add(parts.slice(0, i).join('/'));
  }
}

function seedVault() {
  files.clear();
  folders.clear();
  folders.add('attachments');
  folders.add('.obsidian');
  folders.add('.trash');
  folders.add('.git');

  // === 8 богатых основных заметок (корень + 4 папки) ===

  put(
    'Welcome.md',
    `# Добро пожаловать в LocalNotes

LocalNotes — быстрый редактор заметок в Markdown с **прямой P2P-синхронизацией по Wi-Fi** без облачных серверов.

## С чего начать

- Откройте [[Проекты/LocalNotes|Мой главный проект]] и посмотрите [[Идеи/Заметки о дизайне|идеи для интерфейса]]
- Ежедневные записи живут в [[Дневник/2026-12-08|сегодняшнем дневнике]]
- Горячие клавиши и протокол описаны в [[Ресурсы/Шпаргалка по синхронизации|шпаргалке по синхронизации]]
- Подборка полезных книг собрана в [[Ресурсы/Библиотека знаний|библиотеке знаний]]

## Чеклист первого запуска

- [x] Создать локальное хранилище
- [x] Открыть приветственную заметку
- [ ] Попробовать режим фокусировки «Дзен» в верхней панели
- [ ] Связать новую мысль через [[Идеи/Zettelkasten|метод Zettelkasten]]
- [ ] Сопрячь второе устройство по 6-значному PIN

> Все заметки хранятся как чистые \`.md\` файлы в кодировке UTF-8. Папку можно открыть в любом редакторе.

#добро-пожаловать #старт #localfirst
`,
    0
  );

  put(
    'Проекты/LocalNotes.md',
    `# LocalNotes

Кроссплатформенное **local-first** приложение для заметок на стеке Tauri v2, Rust, React и CodeMirror 6.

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

## Дорожная карта

- [x] Файловое хранилище и debounced watcher
- [x] Live Preview, граф-созвездие и режим фокусировки
- [x] LAN-синхронизация с 6-значным PIN
- [ ] Мобильные клиенты на iOS и Android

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
- Сохранение конфликтующих версий в отдельные файлы без потери данных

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

## Проверить перед релизом

- [x] Контраст блоков кода в тёмной и светлой теме
- [x] Плавный переход сайдбара в Mini-Rail
- [ ] Попробовать парящую панель форматирования при выделении текста

Связано с [[Проекты/LocalNotes|LocalNotes]] и [[Ресурсы/Дизайн-система M3|справочником Material 3]].

#дизайн #ui #material
`,
    1
  );

  put(
    'Идеи/Zettelkasten.md',
    `# Метод Zettelkasten

Система ведения атомарных заметок, где каждая карточка выражает одну законченную мысль и связана с другими через контекст.

## Правила метода

- Пишите своими словами, избегая слепого копирования цитат
- Связывайте новую мысль минимум с двумя существующими: например, [[Идеи/Фокус и внимание|фокус]] и [[Ресурсы/Библиотека знаний|библиотека]]
- Возвращайтесь к старым записям через [[Welcome|стартовую страницу]] и граф связей

> Хорошая база знаний работает как второй мозг и подсказывает неожиданные пересечения идей.

#методика #знания #идеи
`,
    3
  );

  put(
    'Дневник/2026-12-08.md',
    `# 8 декабря 2026

## Утро

Спокойный старт дня: [[Дневник/Бег|утренняя пробежка]], чашка [[Дневник/Кофе|кофе]] и разбор планов на неделю.

## Сделано за день

- [x] Доработал визуальный стиль [[Проекты/LocalNotes|LocalNotes]]
- [x] Настроил сопряжение между ноутбуком и рабочим ПК
- [x] Прочитал главу про [[Идеи/Zettelkasten|Zettelkasten]]
- [ ] Набросать заметку про [[Будущая идея|новую фичу]]

## Вечер

Запланировано чтение из [[Ресурсы/Библиотека знаний|списка книг]] и [[Дневник/Джаз|винил с джазом]].

#дневник #фокус #привычки
`,
    0
  );

  put(
    'Ресурсы/Шпаргалка по синхронизации.md',
    `# Шпаргалка по синхронизации

Вернуться в [[Welcome|начало]] или открыть [[Проекты/Архитектура синхронизации|архитектуру протокола]].

## Горячие клавиши

- \`Ctrl+O\` — быстрый поиск по названиям, тегам и содержимому
- \`Ctrl+N\` — создать новую заметку
- \`Ctrl+W\` — закрыть активную вкладку
- \`Ctrl+S\` — сохранить файл и запустить LAN-синхронизацию

## Безопасность

1. Соединение шифруется через [[Проекты/TLS|TLS]] с проверкой SHA-256 отпечатка
2. Синхронизация разрешена только с доверенными устройствами из \`peers.json\`
3. Конфликты сохраняются рядом как \`*.conflict-*.md\` — подробнее в [[Проекты/Конфликты слияния|разборе конфликтов]]

#синхронизация #горячие-клавиши #шпаргалка
`,
    2
  );

  put(
    'Ресурсы/Библиотека знаний.md',
    `# Библиотека знаний

Подборка книг и статей для глубокого чтения и вдохновения.

## Список на зиму

- [x] «Как вести полезные заметки» — основа [[Идеи/Zettelkasten|Zettelkasten]]
- [ ] «Глубокая работа» — практики [[Идеи/Фокус и внимание|фокуса и внимания]]
- [ ] «Дизайн привычных вещей» — связь с [[Идеи/Заметки о дизайне|заметками о дизайне]]
- [x] «Атомные привычки» — заметки в [[Дневник/Привычки|трекере привычек]]

Дополнительно: [[Ресурсы/Дизайн-система M3|руководство Material 3]] и [[Ресурсы/Markdown синтаксис|справочник Markdown]].

#книги #чтение #ресурсы
`,
    4
  );

  // === Дополнительные узлы для цветного графа (~30 узлов всего по 4 папкам) ===

  const extraProjects = [
    ['Проекты/Rust.md', 'Язык системного программирования для бэкенда [[Проекты/LocalNotes|LocalNotes]] и [[Проекты/TLS|TLS]]. #rust #проект'],
    ['Проекты/mDNS.md', 'Протокол нулевой конфигурации для обнаружения узлов в локальной сети. См. [[Проекты/Архитектура синхронизации|архитектуру]]. #wifi #проект'],
    ['Проекты/TLS.md', 'Самоподписанные сертификаты и проверка SHA-256 отпечатка. Используется в [[Проекты/Архитектура синхронизации|синхронизации]]. #безопасность #проект'],
    ['Проекты/CodeMirror.md', 'Модульный редактор кода и Markdown Live Preview для [[Проекты/LocalNotes|LocalNotes]]. #редактор #проект'],
    ['Проекты/Конфликты слияния.md', 'Алгоритм трёхстороннего сравнения хешей без потери данных. См. [[Ресурсы/Шпаргалка по синхронизации|шпаргалку]]. #синхронизация #проект'],
    ['Проекты/WebSocket.md', 'Двусторонний транспорт для передачи манифестов и бинарных чанков в [[Проекты/Архитектура синхронизации|протоколе]]. #сеть #проект'],
  ];

  const extraIdeas = [
    ['Идеи/Типографика.md', 'Иерархия заголовков, длина строки 760px и спокойный ритм чтения в [[Идеи/Заметки о дизайне|дизайне]]. #дизайн #идеи'],
    ['Идеи/Цвет и градиенты.md', 'Тональная глубина поверхностей и пастельные акценты из [[Ресурсы/Дизайн-система M3|Material 3]]. #дизайн #идеи'],
    ['Идеи/Анимации.md', 'Кривые Emphasized Motion, пружинные плашки и круговая волна темы. См. [[Идеи/Заметки о дизайне|заметки о дизайне]]. #анимации #идеи'],
    ['Идеи/Фокус и внимание.md', 'Режим Дзен, минимизация отвлечений и связь с [[Идеи/Zettelkasten|Zettelkasten]]. #фокус #идеи'],
    ['Идеи/Творчество.md', 'Свободные ассоциации между идеями в графе-созвездии и [[Ресурсы/Библиотека знаний|книгах]]. #творчество #идеи'],
  ];

  const extraDiary = [
    ['Дневник/2026-12-07.md', 'Воскресные итоги недели: работа над [[Проекты/LocalNotes|LocalNotes]] и прогулка. Связано с [[Дневник/2026-12-08|8 декабря]]. #дневник'],
    ['Дневник/Бег.md', 'Лёгкие утренние пробежки по 5 км для ясности ума. См. [[Дневник/Привычки|привычки]] и [[Дневник/2026-12-08|дневник]]. #привычки #дневник'],
    ['Дневник/Кофе.md', 'Рецепты воронки V60 и любимые обжарщики. Утренний ритуал из [[Дневник/2026-12-08|дневника]]. #дневник'],
    ['Дневник/Джаз.md', 'Плейлист для вечерней работы и чтения из [[Ресурсы/Библиотека знаний|библиотеки]]. #музыка #дневник'],
    ['Дневник/Привычки.md', 'Маленькие ежедневные шаги: [[Дневник/Бег|бег]], чтение и порядок в [[Идеи/Zettelkasten|заметках]]. #привычки #дневник'],
  ];

  const extraResources = [
    ['Ресурсы/Дизайн-система M3.md', 'Принципы Material Design 3: тональные поверхности, pill-геометрия и [[Идеи/Анимации|физика движения]]. #material #ресурсы'],
    ['Ресурсы/Markdown синтаксис.md', 'Справочник по заголовкам, чекбоксам, блокам кода и вики-ссылкам в [[Проекты/CodeMirror|CodeMirror]]. #markdown #ресурсы'],
    ['Ресурсы/Инструменты разработчика.md', 'Подборка утилит для [[Проекты/Rust|Rust]], профилирования и тестирования [[Проекты/WebSocket|WebSocket]]. #инструменты #ресурсы'],
    ['Ресурсы/Полезные ссылки.md', 'Архив статей по [[Идеи/Типографика|типографике]], [[Идеи/Цвет и градиенты|цвету]] и локальному ПО. #ресурсы'],
  ];

  let age = 5;
  for (const [p, body] of [...extraProjects, ...extraIdeas, ...extraDiary, ...extraResources]) {
    const title = p.split('/').pop()!.replace(/\.md$/, '');
    put(p, `# ${title}\n\n${body}\n`, age);
    age += 1;
  }

  // Служебные файлы для проверки фильтрации в UI
  put('.obsidian/app.json', '{}', 40);
  put('.trash/Старая заметка.md', '# Удалено\n', 40);
  put('.git/HEAD', 'ref: refs/heads/main\n', 40);
  put('attachments/схема-синхронизации.png', 'binary', 5);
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
  return name.replace(/\.md$/i, '');
}

function noExt(rel: string): string {
  return rel.replace(/\.md$/i, '');
}

function stripMarkdownForSnippet(line: string): string {
  return line
    .replace(/\[\[([^\[\]\n]+?)\|([^\[\]\n]+?)\]\]/g, '$2')
    .replace(/\[\[([^\[\]\n]+?)\]\]/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~)([\s\S]*?)\1/g, '$2')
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

    if (snippetParts.join(' ').length < 160 && trimmed) {
      const clean = stripMarkdownForSnippet(trimmed);
      if (clean) snippetParts.push(clean);
    }

    const noCode = raw.replace(/`[^`\n]*`/g, ' ');
    for (const m of noCode.matchAll(WIKILINK)) {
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
    const parent = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    if (parent === prefix) dirNames.add(dir);
  }
  for (const [path, meta] of files) {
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
      is_markdown: /\.md$/i.test(name),
      is_conflict: name.includes('.conflict-'),
      size: meta.content.length,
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

function buildIndex(): VaultIndex {
  const notes: NoteMeta[] = [];
  const allTags = new Set<string>();
  const occ: Array<{ source: string; title: string; target: string; line: number; context: string }> =
    [];

  for (const [path, meta] of files) {
    if (!/\.md$/i.test(path)) continue;
    if (path.split('/').some((seg) => seg.startsWith('.'))) continue;
    const parsed = parseNote(meta.content);
    parsed.tags.forEach((t) => allTags.add(t));
    const title = titleOf(path);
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
  }
  notes.sort((a, b) => a.rel_path.toLowerCase().localeCompare(b.rel_path.toLowerCase()));

  const lookup = new Map<string, string>();
  for (const n of notes) {
    lookup.set(noExt(n.rel_path).toLowerCase(), n.rel_path);
    if (!lookup.has(n.title.toLowerCase())) lookup.set(n.title.toLowerCase(), n.rel_path);
  }

  const backlinks: Record<string, BacklinkItem[]> = {};
  for (const o of occ) {
    const resolved = lookup.get(noExt(o.target).toLowerCase()) ?? `${noExt(o.target)}.md`;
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
  return hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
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
  await wait(12);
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
      } else if (folders.has(from)) {
        const prefix = `${from}/`;
        for (const [p, f] of [...files]) {
          if (p.startsWith(prefix)) {
            files.delete(p);
            put(`${to}/${p.slice(prefix.length)}`, f.content, 0);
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
      for (const p of [...files.keys()]) if (p.startsWith(prefix)) files.delete(p);
      for (const d of [...folders]) if (d === rel || d.startsWith(prefix)) folders.delete(d);
      return buildIndex();
    }

    case 'search_notes':
      return search(String(args.query ?? ''));

    case 'save_attachment': {
      const name = String(args.fileName);
      put(`attachments/${name}`, 'binary', 0);
      return `attachments/${name}`;
    }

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
      await wait(650);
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
      await wait(650);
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
      await wait(900);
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

    default:
      throw new Error(`Mock backend: unknown command ${cmd}`);
  }
}
