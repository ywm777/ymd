/**
 * 把 Markdown 切成顶层块，供大文档「可视窗口预览」使用。
 * 围栏代码块 / 表格保持完整，不在中间切开。
 */

export type MarkdownBlock = {
  /** 块源码（含尾部换行习惯：块与块之间用单个 \n\n 语义分隔，这里保留原始切片） */
  text: string
  /** 粗略行数，用于估算高度 */
  lines: number
}

/**
 * 按空行切分顶层块；``` / ~~~ 围栏内不切；表格连续行合并为一块。
 */
export function splitMarkdownBlocks(source: string): MarkdownBlock[] {
  if (!source) return []

  const blocks: MarkdownBlock[] = []
  let offset = 0
  let fence: { marker: string; len: number } | null = null
  let blockStart = 0
  let lineCount = 0
  let inTable = false

  const pushBlock = (end: number) => {
    if (end <= blockStart) return
    // 去掉块首多余空行，保留内容
    let start = blockStart
    while (start < end && (source[start] === '\n' || source[start] === '\r')) start += 1
    let finish = end
    while (finish > start && (source[finish - 1] === '\n' || source[finish - 1] === '\r')) finish -= 1
    if (finish <= start) {
      blockStart = end
      lineCount = 0
      inTable = false
      return
    }
    const text = source.slice(start, finish)
    let lines = 1
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) lines += 1
    }
    blocks.push({ text, lines })
    blockStart = end
    lineCount = 0
    inTable = false
  }

  while (offset <= source.length) {
    const nl = source.indexOf('\n', offset)
    const lineEnd = nl === -1 ? source.length : nl
    const raw = source.slice(offset, lineEnd)
    const line = raw.replace(/\r$/, '')
    const trimmed = line.trim()
    const isBlank = trimmed.length === 0

    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      const len = fenceMatch[1].length
      if (!fence) {
        // 新围栏开始：若前面有未提交内容，先收口
        if (lineCount > 0 && !inTable) pushBlock(offset)
        fence = { marker, len }
        if (blockStart < offset && lineCount === 0) blockStart = offset
        lineCount += 1
      } else if (marker === fence.marker && len >= fence.len && fenceMatch[2].trim() === '') {
        fence = null
        lineCount += 1
        // 围栏结束：整块代码作为一块
        const end = lineEnd + (nl === -1 ? 0 : 1)
        pushBlock(end)
        offset = end
        continue
      } else {
        lineCount += 1
      }
      offset = lineEnd + (nl === -1 ? 0 : 1)
      if (nl === -1) break
      continue
    }

    if (fence) {
      lineCount += 1
      offset = lineEnd + (nl === -1 ? 0 : 1)
      if (nl === -1) break
      continue
    }

    // 表格行：| ... |
    const isTableRow = /^\s*\|.*\|\s*$/.test(line) || /^\s*\|?[\s:|-]+\|\s*$/.test(line)
    if (isTableRow) {
      if (!inTable && lineCount > 0) pushBlock(offset)
      inTable = true
      lineCount += 1
      offset = lineEnd + (nl === -1 ? 0 : 1)
      if (nl === -1) break
      continue
    }

    if (inTable) {
      // 表格结束
      pushBlock(offset)
    }

    if (isBlank) {
      if (lineCount > 0) pushBlock(offset)
      // 跳过连续空行
      offset = lineEnd + (nl === -1 ? 0 : 1)
      blockStart = offset
      if (nl === -1) break
      continue
    }

    lineCount += 1
    offset = lineEnd + (nl === -1 ? 0 : 1)
    if (nl === -1) break
  }

  if (blockStart < source.length) pushBlock(source.length)
  // 全文无空行时可能整篇一块
  if (!blocks.length && source.trim()) {
    let lines = 1
    for (let i = 0; i < source.length; i += 1) {
      if (source.charCodeAt(i) === 10) lines += 1
    }
    blocks.push({ text: source.trimEnd(), lines })
  }
  return blocks
}

/** 估算块高度（px），渲染后会被实测值覆盖 */
export function estimateBlockHeight(block: MarkdownBlock, lineHeight = 28): number {
  // 代码/表格略高一点
  const text = block.text
  const looksCode = /^(`{3,}|~{3,})/m.test(text)
  const looksTable = /\|/.test(text) && /\n\s*\|?\s*:?-{3,}/.test(text)
  const base = Math.max(1, block.lines) * lineHeight
  if (looksCode) return Math.min(720, Math.max(base + 24, 80))
  if (looksTable) return Math.max(base + 16, 64)
  return Math.max(base, lineHeight + 8)
}
