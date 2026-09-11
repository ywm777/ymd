/** 预览区相对路径图片解析辅助（纯函数） */

/** 本地相对路径（含中文目录）；排除 http(s)/data/blob/file 与绝对盘符 */
export function isRelativeImageSource(source: string) {
  const s = source.trim()
  if (!s) return false
  if (/^(?:https?:|data:|blob:|file:|mailto:|#)/i.test(s)) return false
  if (/^(?:word|excel)-image(?:-\d+)?$/i.test(s)) return false
  // Windows 绝对路径 D:\ 或 \\server
  if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\')) return false
  // Unix 绝对路径
  if (s.startsWith('/')) return false
  return true
}

export function imageMimeType(source: string) {
  const extension = source.split('?')[0].split('.').at(-1)?.toLowerCase()
  return (
    {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      gif: 'image/gif',
      webp: 'image/webp',
      bmp: 'image/bmp',
      svg: 'image/svg+xml',
      avif: 'image/avif',
    } as Record<string, string>
  )[extension || ''] || 'application/octet-stream'
}
