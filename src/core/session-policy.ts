/** 会话正文持久化策略（无浏览器依赖，便于覆盖重启回归） */

export function shouldStoreSessionBody(options: {
  currentFile: string | null
  sourceMode: boolean
}): boolean {
  // 已绑定的 Markdown 以磁盘为准；Office/PDF 原文态只是只读浏览缓存。
  return !options.currentFile && !options.sourceMode
}
