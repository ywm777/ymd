/** 文件树条目类型判定 */

import { importFileKind, isImagePath, specializedOfficeKind } from '../../core/file-kinds'

export type TreeEntryKind =
  | 'directory'
  | 'markdown'
  | 'docx'
  | 'xlsx'
  | 'document'
  | 'image'
  | 'file'

export function entryKindOf(path: string, isDir: boolean): TreeEntryKind {
  if (isDir) return 'directory'
  if (isImagePath(path)) return 'image'
  const specializedKind = specializedOfficeKind(path)
  if (specializedKind) return specializedKind
  const officeKind = importFileKind(path)
  if (officeKind === 'markdown') return 'markdown'
  if (officeKind === 'document') return 'document'
  return 'file'
}
