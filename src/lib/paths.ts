/** Служебные папки, которые не должны попадать в интерфейс. */
export const HIDDEN_NAMES = new Set(['.obsidian', '.stfolder', '.trash', '.git', '.localnotes']);

export function isHiddenName(name: string): boolean {
  return HIDDEN_NAMES.has(name);
}

export function isHiddenPath(relPath: string): boolean {
  return relPath.split('/').some((segment) => HIDDEN_NAMES.has(segment));
}
