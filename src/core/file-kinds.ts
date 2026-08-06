/** 文档/资源扩展名判定（纯函数，无 DOM / 无 IO） */

export type ImportFileKind = 'markdown' | 'docx' | 'xlsx'

export function isMarkdownPath(path: string) {
  return /\.(md|markdown|mdown|txt)$/i.test(path)
}

export function importFileKind(pathOrName: string): ImportFileKind | null {
  if (isMarkdownPath(pathOrName)) return 'markdown'
  if (/\.docx$/i.test(pathOrName)) return 'docx'
  if (/\.xlsx$/i.test(pathOrName)) return 'xlsx'
  return null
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
