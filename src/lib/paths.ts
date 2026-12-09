/** Служебные папки и все скрытые файлы/папки, начинающиеся с точки. */
export const HIDDEN_NAMES = new Set([
  '.obsidian',
  '.stfolder',
  '.trash',
  '.git',
  '.localnotes',
  '.tmp.driveupload',
]);

export function isHiddenName(name: string): boolean {
  return name.startsWith('.') || HIDDEN_NAMES.has(name);
}

export function isHiddenPath(relPath: string): boolean {
  return relPath
    .replace(/\\/g, '/')
    .split('/')
    .some((segment) => segment.length > 0 && isHiddenName(segment));
}

export type DocumentKind = 'markdown' | 'pdf' | 'book' | 'other';

export const BOOK_EXTENSIONS = [
  '.fb2.zip',
  '.epub',
  '.fb2',
  '.txt',
  '.mobi',
  '.azw3',
  '.kf8',
  '.cbz',
  '.cbr',
  '.djvu',
] as const;

export function isMarkdownPath(relPath: string): boolean {
  return relPath.toLowerCase().endsWith('.md');
}

export function isPdfPath(relPath: string): boolean {
  return relPath.toLowerCase().endsWith('.pdf');
}

export function isBookPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return BOOK_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function getDocumentKind(relPath: string): DocumentKind {
  if (isMarkdownPath(relPath)) return 'markdown';
  if (isPdfPath(relPath)) return 'pdf';
  if (isBookPath(relPath)) return 'book';
  return 'other';
}

export function getFileBadge(relPath: string): string | null {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.pdf')) return 'PDF';
  if (lower.endsWith('.fb2.zip')) return 'FB2';
  if (lower.endsWith('.epub')) return 'EPUB';
  if (lower.endsWith('.fb2')) return 'FB2';
  if (lower.endsWith('.txt')) return 'TXT';
  if (lower.endsWith('.mobi')) return 'MOBI';
  if (lower.endsWith('.azw3')) return 'AZW3';
  if (lower.endsWith('.kf8')) return 'KF8';
  if (lower.endsWith('.cbz')) return 'CBZ';
  if (lower.endsWith('.cbr')) return 'CBR';
  if (lower.endsWith('.djvu')) return 'DJVU';
  return null;
}

export function stripDocumentExtension(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.fb2.zip')) return name.slice(0, -8);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}
