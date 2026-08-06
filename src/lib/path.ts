/** 路径字符串小工具（不依赖 Node path / Tauri） */

export function fileNameFromPath(path: string) {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return separator >= 0 ? path.slice(separator + 1) : path
}

export function parentDirectoryFromPath(path: string) {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return separator >= 0 ? path.slice(0, separator) : ''
}

/** 规范化路径键：统一斜杠、去尾斜杠、小写（用于比较，不用于展示） */
export function normalizePathKey(path: string) {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function pathsEqual(a: string | null | undefined, b: string | null | undefined) {
  if (!a || !b) return false
  return normalizePathKey(a) === normalizePathKey(b)
}
