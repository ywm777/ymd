/**
 * 文档块地图：编辑 / 预览 / 大纲共用的唯一「文档坐标」源。
 *
 * 主路径：markdown-it 顶层 token.map（与渲染 DOM 顶层节点同序）
 * 回退：空行切分（无 token / 纯文本边界情况）
 */

import MarkdownIt from 'markdown-it'

export type MarkdownBlock = {
  /** 块源码（去掉尾部空行） */
  text: string
  /** 粗略行数，用于估算高度 */
  lines: number
  /** 源码中的起止偏移 [start, end) */
  startOffset: number
  endOffset: number
  /** 1-based 起止行号（与 markdown-it token.map 习惯一致） */
  startLine: number
  endLine: number
}

export type DocumentBlockMap = {
  blocks: MarkdownBlock[]
  sourceLength: number
  /** 构建方式：token = 与预览 DOM 对齐；split = 空行回退 */
  origin: 'token' | 'split'
}

/** 轻量解析器：只为块边界，关 linkify 降成本 */
const blockParser = new MarkdownIt({
  html: true,
  linkify: false,
  breaks: true,
})

/** 每行起始 offset（0-based line → offset），末尾再补 source.length 哨兵 */
export function buildLineStartOffsets(source: string): number[] {
  const starts = [0]
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1)
  }
  return starts
}

function lineRangeToOffsets(
  source: string,
  lineStarts: number[],
  map0: number,
  map1: number,
): { startOffset: number; endOffset: number; startLine: number; endLine: number; text: string; lines: number } {
  // markdown-it: map[0] 含首行 0-based，map[1] 不含末行 0-based
  const startLine0 = Math.max(0, map0)
  const endLine0Excl = Math.max(startLine0 + 1, map1)
  const startOffset = lineStarts[Math.min(startLine0, lineStarts.length - 1)] ?? 0
  const endOffset =
    endLine0Excl < lineStarts.length ? lineStarts[endLine0Excl] : source.length
  let finish = endOffset
  while (finish > startOffset && (source[finish - 1] === '\n' || source[finish - 1] === '\r')) {
    finish -= 1
  }
  const text = source.slice(startOffset, finish)
  let lines = 1
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) lines += 1
  }
  const startLine = startLine0 + 1
  // 1-based 含尾行：exclusive end line index 即为含尾行号
  const endLine = Math.max(startLine, endLine0Excl)
  return { startOffset, endOffset: finish, startLine, endLine, text, lines }
}

/**
 * 从 markdown-it 顶层 block token 构建地图（与 render 后顶层 DOM 同序）。
 */
export function buildTokenDocumentBlockMap(source: string): DocumentBlockMap {
  if (!source) return { blocks: [], sourceLength: 0, origin: 'token' }
  const lineStarts = buildLineStartOffsets(source)
  const tokens = blockParser.parse(source, {})
  const blocks: MarkdownBlock[] = []
  for (const token of tokens) {
    if (token.level !== 0) continue
    if (token.nesting === -1) continue
    if (!token.map || token.map.length < 2) continue
    const range = lineRangeToOffsets(source, lineStarts, token.map[0], token.map[1])
    if (range.endOffset <= range.startOffset && !range.text.trim()) continue
    blocks.push({
      text: range.text,
      lines: range.lines,
      startOffset: range.startOffset,
      endOffset: range.endOffset,
      startLine: range.startLine,
      endLine: range.endLine,
    })
  }
  if (!blocks.length) {
    // 无 token 时回退空行切分
    return { blocks: splitMarkdownBlocks(source), sourceLength: source.length, origin: 'split' }
  }
  return { blocks, sourceLength: source.length, origin: 'token' }
}

/**
 * 按空行切分顶层块；``` / ~~~ 围栏内不切；表格连续行合并为一块。
 * 仅作 token 路径失败时的回退（及 smoke 兼容）。
 */
export function splitMarkdownBlocks(source: string): MarkdownBlock[] {
  if (!source) return []

  const blocks: MarkdownBlock[] = []
  let offset = 0
  let fence: { marker: string; len: number } | null = null
  let blockStart = 0
  let lineCount = 0
  let inTable = false
  let lineNo = 1
  let blockStartLine = 1

  const pushBlock = (end: number, endLine: number) => {
    if (end <= blockStart) return
    let start = blockStart
    let startLine = blockStartLine
    while (start < end && (source[start] === '\n' || source[start] === '\r')) {
      if (source[start] === '\n') startLine += 1
      start += 1
    }
    let finish = end
    let finishLine = endLine
    while (finish > start && (source[finish - 1] === '\n' || source[finish - 1] === '\r')) {
      if (source[finish - 1] === '\n') finishLine -= 1
      finish -= 1
    }
    if (finish <= start) {
      blockStart = end
      blockStartLine = endLine
      lineCount = 0
      inTable = false
      return
    }
    const text = source.slice(start, finish)
    let lines = 1
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) lines += 1
    }
    blocks.push({
      text,
      lines,
      startOffset: start,
      endOffset: finish,
      startLine,
      endLine: Math.max(startLine, finishLine),
    })
    blockStart = end
    blockStartLine = endLine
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
    const nextOffset = lineEnd + (nl === -1 ? 0 : 1)
    const nextLineNo = nl === -1 ? lineNo : lineNo + 1

    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      const len = fenceMatch[1].length
      if (!fence) {
        if (lineCount > 0 && !inTable) pushBlock(offset, lineNo)
        fence = { marker, len }
        if (blockStart < offset && lineCount === 0) {
          blockStart = offset
          blockStartLine = lineNo
        }
        lineCount += 1
      } else if (marker === fence.marker && len >= fence.len && fenceMatch[2].trim() === '') {
        fence = null
        lineCount += 1
        pushBlock(nextOffset, nextLineNo)
        offset = nextOffset
        lineNo = nextLineNo
        if (nl === -1) break
        continue
      } else {
        lineCount += 1
      }
      offset = nextOffset
      lineNo = nextLineNo
      if (nl === -1) break
      continue
    }

    if (fence) {
      lineCount += 1
      offset = nextOffset
      lineNo = nextLineNo
      if (nl === -1) break
      continue
    }

    const isTableRow = /^\s*\|.*\|\s*$/.test(line) || /^\s*\|?[\s:|-]+\|\s*$/.test(line)
    if (isTableRow) {
      if (!inTable && lineCount > 0) pushBlock(offset, lineNo)
      if (!inTable) {
        blockStart = offset
        blockStartLine = lineNo
      }
      inTable = true
      lineCount += 1
      offset = nextOffset
      lineNo = nextLineNo
      if (nl === -1) break
      continue
    }

    if (inTable) {
      pushBlock(offset, lineNo)
    }

    if (isBlank) {
      if (lineCount > 0) pushBlock(offset, lineNo)
      offset = nextOffset
      lineNo = nextLineNo
      blockStart = offset
      blockStartLine = lineNo
      if (nl === -1) break
      continue
    }

    if (lineCount === 0) {
      blockStart = offset
      blockStartLine = lineNo
    }
    lineCount += 1
    offset = nextOffset
    lineNo = nextLineNo
    if (nl === -1) break
  }

  if (blockStart < source.length) pushBlock(source.length, lineNo)
  if (!blocks.length && source.trim()) {
    let lines = 1
    for (let i = 0; i < source.length; i += 1) {
      if (source.charCodeAt(i) === 10) lines += 1
    }
    const text = source.trimEnd()
    blocks.push({
      text,
      lines,
      startOffset: 0,
      endOffset: text.length,
      startLine: 1,
      endLine: lines,
    })
  }
  return blocks
}

/**
 * 构建文档块地图（主路径 token，保证与预览顶层节点可 1:1 对齐）。
 */
export function buildDocumentBlockMap(source: string): DocumentBlockMap {
  return buildTokenDocumentBlockMap(source)
}

/**
 * 由「已解析的顶层行号」构建地图，避免预览路径二次 markdown-it parse。
 * lines 为 1-based 起止行（与 token.map 习惯一致：endLine 为 exclusive 的 0-based 行号值）。
 */
export function buildDocumentBlockMapFromLines(
  source: string,
  lines: Array<{ startLine: number; endLine: number }> | null | undefined,
): DocumentBlockMap {
  const src = typeof source === 'string' ? source : String(source ?? '')
  if (!src) return { blocks: [], sourceLength: 0, origin: 'token' }
  const lineList = Array.isArray(lines) ? lines : []
  if (!lineList.length) {
    return { blocks: splitMarkdownBlocks(src), sourceLength: src.length, origin: 'split' }
  }
  const lineStarts = buildLineStartOffsets(src)
  const blocks: MarkdownBlock[] = []
  for (const line of lineList) {
    if (!line) continue
    // startLine 1-based inclusive；endLine 与 extractTopLevelSourceLines 一致（token.map[1]）
    const map0 = Math.max(0, Number(line.startLine || 1) - 1)
    const map1 = Math.max(map0 + 1, Number(line.endLine || map0 + 1))
    const range = lineRangeToOffsets(src, lineStarts, map0, map1)
    if (range.endOffset <= range.startOffset && !range.text.trim()) continue
    blocks.push({
      text: range.text,
      lines: range.lines,
      startOffset: range.startOffset,
      endOffset: range.endOffset,
      startLine: range.startLine,
      endLine: range.endLine,
    })
  }
  if (!blocks.length) {
    return { blocks: splitMarkdownBlocks(src), sourceLength: src.length, origin: 'split' }
  }
  return { blocks, sourceLength: src.length, origin: 'token' }
}

/**
 * 源码偏移 → 块索引 + 块内比例 [0,1)
 */
export function offsetToBlockProgress(
  map: DocumentBlockMap,
  offset: number,
): { index: number; fraction: number } | null {
  const { blocks } = map
  if (!blocks.length) return null
  const o = Math.max(0, Math.min(offset, map.sourceLength))
  let lo = 0
  let hi = blocks.length - 1
  let idx = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (blocks[mid].startOffset <= o) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  const b = blocks[idx]
  const span = Math.max(1, b.endOffset - b.startOffset)
  const fraction = Math.max(0, Math.min(0.999, (o - b.startOffset) / span))
  return { index: idx, fraction }
}

/**
 * 行号（1-based）→ 块索引
 */
export function lineToBlockIndex(map: DocumentBlockMap, line: number): number {
  const { blocks } = map
  if (!blocks.length) return 0
  const L = Math.max(1, line)
  let lo = 0
  let hi = blocks.length - 1
  let idx = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (blocks[mid].startLine <= L) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return idx
}

/**
 * 预览 scrollTop（基于 prefix 高度数组）→ 块索引 + 块内比例
 */
export function scrollTopToBlockProgress(
  prefix: number[],
  heights: number[],
  scrollTop: number,
): { index: number; fraction: number } {
  if (!heights.length) return { index: 0, fraction: 0 }
  const y = Math.max(0, scrollTop)
  let lo = 0
  let hi = heights.length - 1
  let idx = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (prefix[mid] <= y) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  const h = Math.max(1, heights[idx])
  const fraction = Math.max(0, Math.min(0.999, (y - prefix[idx]) / h))
  return { index: idx, fraction }
}

/** 块索引 + 比例 → 目标 scrollTop */
export function blockProgressToScrollTop(
  prefix: number[],
  heights: number[],
  index: number,
  fraction: number,
): number {
  if (!heights.length) return 0
  const i = Math.max(0, Math.min(index, heights.length - 1))
  return prefix[i] + Math.max(0, Math.min(1, fraction)) * heights[i]
}

/** 估算块高度（px），渲染后会被实测值覆盖 */
export function estimateBlockHeight(block: MarkdownBlock, lineHeight = 28): number {
  const text = block.text
  // 图片块：先按预览区常见高度占位，避免异步出图后总高度暴涨、滚动条飞走
  const looksImage =
    /!\[[^\]]*\]\([^)]+\)/.test(text)
    || /<(?:img)\b/i.test(text)
    || /(?:word|excel)-image(?:-\d+)?/i.test(text)
  const looksCode = /^(`{3,}|~{3,})/m.test(text)
  const looksTable = /\|/.test(text) && /\n\s*\|?\s*:?-{3,}/.test(text)
  const base = Math.max(1, block.lines) * lineHeight
  if (looksImage) {
    // 与 CSS max-height:70vh / 常见截图高度对齐的保守占位
    return Math.max(base + 24, 280)
  }
  if (looksCode) return Math.min(720, Math.max(base + 24, 80))
  if (looksTable) return Math.max(base + 16, 64)
  return Math.max(base, lineHeight + 8)
}

/** 文档视口：唯一同步坐标（块索引 + 块内比例） */
export type DocumentViewport = {
  index: number
  fraction: number
}

export function viewportFromOffset(map: DocumentBlockMap, offset: number): DocumentViewport | null {
  return offsetToBlockProgress(map, offset)
}

export function offsetFromViewport(map: DocumentBlockMap, viewport: DocumentViewport): number {
  const { blocks } = map
  if (!blocks.length) return 0
  const i = Math.max(0, Math.min(viewport.index, blocks.length - 1))
  const b = blocks[i]
  const span = Math.max(1, b.endOffset - b.startOffset)
  return b.startOffset + Math.floor(Math.max(0, Math.min(0.999, viewport.fraction)) * span)
}
