/** 文本查找 / 替换（用于编辑器） */

export interface SearchMatch {
  start: number
  end: number
}

export interface SearchOptions {
  query: string
  caseSensitive?: boolean
  /** 使用正则；非法正则时返回空结果 */
  useRegex?: boolean
}

function buildMatcher(options: SearchOptions): { findAll(source: string): SearchMatch[] } | null {
  const query = options.query
  if (!query) return null

  if (options.useRegex) {
    try {
      const flags = options.caseSensitive ? 'g' : 'gi'
      const re = new RegExp(query, flags)
      return {
        findAll(source: string) {
          const matches: SearchMatch[] = []
          re.lastIndex = 0
          let match: RegExpExecArray | null
          // 防止零宽匹配死循环
          while ((match = re.exec(source)) !== null) {
            const start = match.index
            const end = start + (match[0].length || 0)
            if (end === start) {
              re.lastIndex = start + 1
              continue
            }
            matches.push({ start, end })
            if (matches.length > 50_000) break
          }
          return matches
        },
      }
    } catch {
      return null
    }
  }

  const needle = options.caseSensitive ? query : query.toLowerCase()
  return {
    findAll(source: string) {
      const haystack = options.caseSensitive ? source : source.toLowerCase()
      const matches: SearchMatch[] = []
      let from = 0
      while (from <= haystack.length) {
        const index = haystack.indexOf(needle, from)
        if (index === -1) break
        matches.push({ start: index, end: index + query.length })
        from = index + Math.max(1, query.length)
        if (matches.length > 50_000) break
      }
      return matches
    },
  }
}

export function findAllMatches(source: string, options: SearchOptions): SearchMatch[] {
  const matcher = buildMatcher(options)
  if (!matcher) return []
  return matcher.findAll(source)
}

/** 在 current 之后找下一个匹配下标；若无则回到 0；无匹配返回 -1 */
export function nextMatchIndex(matches: SearchMatch[], current: number, fromOffset: number): number {
  if (!matches.length) return -1
  for (let i = 0; i < matches.length; i += 1) {
    if (matches[i].start >= fromOffset) return i
  }
  return 0
}

export function previousMatchIndex(matches: SearchMatch[], fromOffset: number): number {
  if (!matches.length) return -1
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    if (matches[i].start < fromOffset) return i
  }
  return matches.length - 1
}

export interface ReplaceResult {
  text: string
  /** 替换后的选区（单次替换时有用） */
  selectionStart: number
  selectionEnd: number
  replaced: number
}

/** 替换 matches[index] 这一处 */
export function replaceMatchAt(
  source: string,
  matches: SearchMatch[],
  index: number,
  replacement: string,
): ReplaceResult | null {
  if (index < 0 || index >= matches.length) return null
  const match = matches[index]
  const text = source.slice(0, match.start) + replacement + source.slice(match.end)
  return {
    text,
    selectionStart: match.start,
    selectionEnd: match.start + replacement.length,
    replaced: 1,
  }
}

/** 从后往前替换全部，避免偏移错位 */
export function replaceAllMatches(
  source: string,
  matches: SearchMatch[],
  replacement: string,
): ReplaceResult {
  if (!matches.length) {
    return { text: source, selectionStart: 0, selectionEnd: 0, replaced: 0 }
  }
  let text = source
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const match = matches[i]
    text = text.slice(0, match.start) + replacement + text.slice(match.end)
  }
  const last = matches[0]
  return {
    text,
    selectionStart: last.start,
    selectionEnd: last.start + replacement.length,
    replaced: matches.length,
  }
}
