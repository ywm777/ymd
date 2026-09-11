/** 文档/资源扩展名判定（纯函数，无 DOM / 无 IO） */

export type ImportFileKind = 'markdown' | 'docx' | 'xlsx' | 'document'

export const SUPPORTED_IMPORT_EXTENSIONS = [
  'md', 'markdown', 'mdown', 'txt',
  'doc', 'docx', 'docm',
  'ppt', 'pps', 'pot', 'pptx', 'pptm', 'ppsx', 'ppsm',
  'xls', 'xlsx', 'xlsm', 'xlsb',
  'odt', 'ods', 'odp',
  'rtf', 'epub', 'csv', 'pdf',
] as const

const ANYDOC_EXTENSION_RE =
  /\.(doc|docx|docm|ppt|pps|pot|pptx|pptm|ppsx|ppsm|xls|xlsx|xlsm|xlsb|odt|ods|odp|rtf|epub|csv|pdf)$/i

export function isMarkdownPath(path: string) {
  return /\.(md|markdown|mdown|txt)$/i.test(path)
}

export function importFileKind(pathOrName: string): ImportFileKind | null {
  if (isMarkdownPath(pathOrName)) return 'markdown'
  if (ANYDOC_EXTENSION_RE.test(pathOrName)) return 'document'
  return null
}

/** 文件树只用它保留 Word / Excel 图标；默认打开仍统一交给 anydoc。 */
export function specializedOfficeKind(pathOrName: string): 'docx' | 'xlsx' | null {
  if (/\.docx$/i.test(pathOrName)) return 'docx'
  if (/\.xlsx$/i.test(pathOrName)) return 'xlsx'
  return null
}

/** anydoc 显式格式名；主要用于无本地路径的浏览器 File 拖放。 */
export function documentFormatFromPath(pathOrName: string): string | null {
  const match = pathOrName.match(/\.([^.\\/]+)$/)
  return match ? match[1].toLowerCase() : null
}

export function documentKindLabel(pathOrName: string): string {
  const ext = documentFormatFromPath(pathOrName) || ''
  if (['doc', 'docx', 'docm'].includes(ext)) return 'Word'
  if (['ppt', 'pps', 'pot', 'pptx', 'pptm', 'ppsx', 'ppsm'].includes(ext)) return 'PowerPoint'
  if (['xls', 'xlsx', 'xlsm', 'xlsb', 'ods'].includes(ext)) return 'Excel'
  if (ext === 'pdf') return 'PDF'
  if (ext === 'epub') return 'EPUB'
  if (ext === 'rtf') return 'RTF'
  if (ext === 'csv') return 'CSV'
  if (ext === 'odt') return 'OpenDocument'
  if (ext === 'odp') return 'OpenDocument 演示文稿'
  return '文档'
}

export function isImagePath(path: string) {
  return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(path)
}

export function imageAltFromPath(fileName: string) {
  return fileName.replace(/\.[^.]+$/, '') || '图片'
}

/** Markdown 图片路径：含空格或括号时用尖括号包裹 */
export function markdownImagePath(path: string) {
  return /[\s()]/.test(path) ? `<${path}>` : path
}
