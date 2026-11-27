/** Markdown 图片目标提取与定向改写（不触碰普通链接或图片标题）。 */
import MarkdownIt from 'markdown-it'

const IMAGE_SOURCE_PATTERN = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|((?:\\.|[^\s()\\]+|\([^()]*\))+))(?=\s*(?:["'][^"']*["'])?\s*\))/g
const parser = new MarkdownIt({ html: true })

type ImageOccurrence = { start: number; end: number; source: string; replace: (source: string) => string }

function imageOccurrences(markdown: string): ImageOccurrence[] {
  const env: { references?: Record<string, { href: string; title: string }> } = {}
  const tokens = parser.parse(markdown, env) as { type: string; map: [number, number] | null }[]
  const lines = [0]
  for (let i = 0; i < markdown.length; i++) if (markdown[i] === '\n') lines.push(i + 1)
  const protectedSpans: [number, number][] = tokens
    .filter((token) => (token.type === 'fence' || token.type === 'code_block') && token.map)
    .map((token) => [lines[token.map![0]], lines[token.map![1]] ?? markdown.length])
  // 行内代码中的示例路径不是图片，不能读取或改写。
  for (const match of markdown.matchAll(/(`+)([\s\S]*?)\1(?!`)/g)) {
    protectedSpans.push([match.index, match.index + match[0].length])
  }
  const isProtected = (position: number) => {
    let slashes = 0
    for (let i = position - 1; i >= 0 && markdown[i] === '\\'; i--) slashes++
    return slashes % 2 === 1 || protectedSpans.some(([start, end]) => position >= start && position < end)
  }
  const occurrences: ImageOccurrence[] = []
  for (const match of markdown.matchAll(IMAGE_SOURCE_PATTERN)) {
    if (isProtected(match.index)) continue
    const source = match[1] || match[2]
    const offset = match[0].lastIndexOf(source)
    occurrences.push({ start: match.index, end: match.index + match[0].length, source,
      replace: (value) => match[0].slice(0, offset) + value + match[0].slice(offset + source.length) })
  }
  // 引用式图片改为内联图片；不修改共享定义，普通超链接保持原样。
  for (const match of markdown.matchAll(/!\[([^\]\n]*)\](?:\[([^\]\n]*)\])?(?![\[(])/g)) {
    if (isProtected(match.index) || occurrences.some((entry) => entry.start === match.index)) continue
    const label = (match[2] || match[1]).trim().replace(/\s+/g, ' ').toUpperCase()
    const reference = env.references?.[label]
    if (!reference) continue
    occurrences.push({ start: match.index, end: match.index + match[0].length, source: reference.href,
      replace: (value) => `![${match[1]}](<${value}>${reference.title ? ` "${reference.title.replace(/"/g, '\\"')}"` : ''})` })
  }
  for (const tag of markdown.matchAll(/<img\b[^>]*>/gi)) {
    if (isProtected(tag.index)) continue
    const src = /\ssrc\s*=\s*(["'])(.*?)\1/i.exec(tag[0])
    if (!src) continue
    const start = tag.index + src.index
    occurrences.push({ start, end: start + src[0].length, source: src[2],
      replace: (value) => ` src=${src[1]}${value}${src[1]}` })
  }
  return occurrences.sort((a, b) => a.start - b.start)
}

export function listMarkdownImageSources(markdown: string): string[] {
  const sources = new Set<string>()
  for (const { source } of imageOccurrences(markdown)) {
    if (source) sources.add(source)
  }
  return [...sources]
}

export function rewriteMarkdownImageSources(
  markdown: string,
  replacements: ReadonlyMap<string, string>,
): string {
  const parts: string[] = []
  let cursor = 0
  for (const entry of imageOccurrences(markdown)) {
    const replacement = replacements.get(entry.source)
    if (!replacement || entry.start < cursor) continue
    parts.push(markdown.slice(cursor, entry.start), entry.replace(replacement))
    cursor = entry.end
  }
  parts.push(markdown.slice(cursor))
  return parts.join('')
}

export function isSyntheticImageSource(source: string): boolean {
  return /^(?:word|excel|document)-image(?:-\d+)?$/i.test(source.trim())
}

export function isLocalImageSource(source: string): boolean {
  const value = source.trim()
  if (!value || isSyntheticImageSource(value)) return false
  return !/^(?:https?:|data:|blob:|file:|mailto:|#)/i.test(value)
}
