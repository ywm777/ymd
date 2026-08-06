/** 从 Markdown 源码解析文档大纲（跳过围栏代码块） */

export interface OutlineHeading {
  level: number
  text: string
  /** 标题行在全文中的起始偏移 */
  start: number
  /** 标题行结束偏移（不含换行） */
  end: number
  /** 0-based 行号 */
  line: number
}

const ATX_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const TOC_LINK = /^\[([^\]]+)\]\((#[^)\s]+)\)\s*$/
const SETEXT_UNDERLINE = /^(=+|-+)\s*$/
const TOC_TITLE_ONLY = /^(目录|目次|contents|table of contents)$/i

/**
 * 解析大纲：
 * 1. ATX 标题 `#` ~ `######`
 * 2. Setext 标题（`===` / `---`）
 * 3. Word/目录风格的站内链接：`[1 基本信息 4](#_Toc…)`
 *
 * 当文档几乎只有目录链接、没有实质 ATX 标题时，用目录链接生成大纲。
 */
export function parseMarkdownOutline(source: string): OutlineHeading[] {
  const atxAndSetext: OutlineHeading[] = []
  const tocLinks: OutlineHeading[] = []

  let offset = 0
  let lineIndex = 0
  let fenceMarker: string | null = null
  let prevLine: { text: string; offset: number; line: number; empty: boolean } | null = null

  while (offset <= source.length) {
    const nextNl = source.indexOf('\n', offset)
    const lineEnd = nextNl === -1 ? source.length : nextNl
    const rawLine = source.slice(offset, lineEnd)
    const trimmedStart = rawLine.replace(/^\s+/, '')
    const trimmed = trimmedStart.trimEnd()

    const fence = trimmedStart.match(/^(`{3,}|~{3,})(.*)$/)
    if (fence) {
      const marker = fence[1][0]
      const count = fence[1].length
      if (!fenceMarker) {
        fenceMarker = fence[1][0].repeat(count)
      } else if (marker === fenceMarker[0] && count >= fenceMarker.length && fence[2].trim() === '') {
        fenceMarker = null
      }
      prevLine = null
    } else if (!fenceMarker) {
      // Setext：上一非空行 + 本行 === / ---
      if (
        prevLine
        && !prevLine.empty
        && SETEXT_UNDERLINE.test(trimmed)
        && !ATX_HEADING.test(prevLine.text.trimStart())
        && !TOC_LINK.test(prevLine.text.trimStart())
      ) {
        const level = trimmed.startsWith('=') ? 1 : 2
        const text = prevLine.text.trim()
        if (text) {
          const lead = prevLine.text.match(/^\s*/)?.[0].length ?? 0
          const start = prevLine.offset + lead
          const end = start + text.length
          atxAndSetext.push({ level, text, start, end, line: prevLine.line })
        }
        prevLine = null
      } else {
        const atx = trimmedStart.match(ATX_HEADING)
        if (atx && atx[2].trim()) {
          const leading = rawLine.length - trimmedStart.length
          const hashes = atx[1]
          const text = atx[2].trim()
          const afterHashes = rawLine.slice(leading + hashes.length)
          const textLead = afterHashes.match(/^\s*/)?.[0].length ?? 0
          const textStartInLine = leading + hashes.length + textLead
          const textInLine = rawLine.slice(textStartInLine)
          const trailingClose = textInLine.match(/\s+#+\s*$/)
          const textEndInLine = trailingClose
            ? textStartInLine + textInLine.length - trailingClose[0].length
            : textStartInLine + text.length
          atxAndSetext.push({
            level: hashes.length,
            text,
            start: offset + textStartInLine,
            end: offset + Math.max(textStartInLine, textEndInLine),
            line: lineIndex,
          })
          prevLine = null
        } else {
          const toc = trimmedStart.match(TOC_LINK)
          if (toc) {
            const label = toc[1].trim()
            if (label) {
              const { text, level } = normalizeTocLabel(label)
              if (text) {
                const leading = rawLine.length - trimmedStart.length
                // 选中链接可见文字：从 [ 后到 ] 前
                const labelStart = leading + 1
                const labelEnd = labelStart + toc[1].length
                tocLinks.push({
                  level,
                  text,
                  start: offset + labelStart,
                  end: offset + labelEnd,
                  line: lineIndex,
                })
              }
            }
          }
          prevLine = { text: rawLine, offset, line: lineIndex, empty: !trimmed }
        }
      }
    } else {
      prevLine = null
    }

    if (nextNl === -1) break
    offset = nextNl + 1
    lineIndex += 1
  }

  // 有实质 ATX/Setext 标题时用它们；仅有「目录」类标题或完全没有时，回退到 Word 目录链接
  if (shouldPreferTocLinks(atxAndSetext, tocLinks)) return tocLinks
  return atxAndSetext
}

function shouldPreferTocLinks(headings: OutlineHeading[], tocLinks: OutlineHeading[]): boolean {
  if (!tocLinks.length) return false
  if (!headings.length) return true
  // 只有「目录 / Contents」这类标题，正文结构在 TOC 链接里
  if (headings.length === 1 && TOC_TITLE_ONLY.test(headings[0].text.trim())) return true
  // ATX 很少而目录链接很多（典型 Word 导出）时，用目录链接
  if (headings.length <= 2 && tocLinks.length >= 3) return true
  return false
}

/**
 * 规范化 Word 目录项文案：
 * - `1 基本信息 4` → text=`1 基本信息`, level=1（末尾页码去掉）
 * - `3.1.1 自定义表/结构 5` → level=3
 */
export function normalizeTocLabel(label: string): { text: string; level: number } {
  let raw = label.replace(/\s+/g, ' ').trim()
  if (!raw) return { text: '', level: 1 }

  // 编号 + 标题 + 可选页码
  const numbered = raw.match(/^(\d+(?:\.\d+)*)(?:\s+)(.+?)(?:\s+(\d{1,4}))?$/)
  if (numbered) {
    const numbering = numbered[1]
    let title = numbered[2].trim()
    // 若标题末尾仍残留页码（正则把页码吃进 title 的情况）
    title = title.replace(/\s+\d{1,4}$/, '').trim() || title
    const level = Math.min(6, Math.max(1, numbering.split('.').length))
    // 大纲展示保留编号，方便对照
    const text = `${numbering} ${title}`.trim()
    return { text, level }
  }

  // 无编号：去掉末尾页码
  const text = raw.replace(/\s+\d{1,4}$/, '').trim() || raw
  return { text, level: 1 }
}
