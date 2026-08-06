/** 文件树条目类型判定 */

import { importFileKind, isImagePath } from '../../core/file-kinds'

export type TreeEntryKind =
  | 'directory'
  | 'markdown'
  | 'docx'
  | 'xlsx'
  | 'image'
  | 'file'

export function entryKindOf(path: string, isDir: boolean): TreeEntryKind {
  if (isDir) return 'directory'
  if (isImagePath(path)) return 'image'
  const officeKind = importFileKind(path)
  if (officeKind === 'markdown') return 'markdown'
  if (officeKind === 'docx') return 'docx'
  if (officeKind === 'xlsx') return 'xlsx'
  return 'file'
}
