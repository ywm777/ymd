/** 侧边栏重命名名称解析（纯函数） */

/** 重命名时若用户未写扩展名，自动保留原文件扩展名（文件夹不处理） */
export function resolveRenameName(currentName: string, nextName: string, isDirectory: boolean) {
  const cleaned = nextName.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
  if (!cleaned) return ''
  if (isDirectory) return cleaned

  const originalExt = currentName.match(/(\.[^./\\]+)$/)?.[1] || ''
  // 新名称已带扩展名（如 .md / .docx）则尊重用户输入
  if (/\.[^./\\]+$/.test(cleaned)) return cleaned
  // 原文件有扩展名且用户只改了主文件名 → 自动补回，避免 .md 变成无扩展名
  if (originalExt) return `${cleaned}${originalExt}`
  return cleaned
}
