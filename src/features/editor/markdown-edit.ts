/** 纯文本编辑变换：对 Markdown 字符串做选区级操作（无 DOM） */

export type TextSelection = {
  text: string
  start: number
  end: number
}

export function wrapSelectionText(sel: TextSelection, wrapper: string): { next: string; start: number; end: number } {
  const selected = sel.text.slice(sel.start, sel.end) || '文字'
  const next = sel.text.slice(0, sel.start) + wrapper + selected + wrapper + sel.text.slice(sel.end)
  return {
    next,
    start: sel.start + wrapper.length,
    end: sel.start + wrapper.length + selected.length,
  }
}

export function prefixLinesText(sel: TextSelection, prefix: string): { next: string; start: number; end: number } {
  const lineStart = sel.text.lastIndexOf('\n', sel.start - 1) + 1
  const nl = sel.text.indexOf('\n', sel.end)
  const lineEnd = nl === -1 ? sel.text.length : nl
  const block = sel.text.slice(lineStart, lineEnd)
  const prefixed = block.split('\n').map((l) => prefix + l).join('\n')
  const next = sel.text.slice(0, lineStart) + prefixed + sel.text.slice(lineEnd)
  return { next, start: lineStart, end: lineStart + prefixed.length }
}

export function insertBlockText(sel: TextSelection, block: string): { next: string; start: number; end: number } {
  const next = sel.text.slice(0, sel.start) + block + sel.text.slice(sel.end)
  return {
    next,
    start: sel.start + block.length,
    end: sel.start + block.length,
  }
}

export function insertCodeBlockText(
  sel: TextSelection,
  language: string,
): { next: string; start: number; end: number } {
  const selected = sel.text.slice(sel.start, sel.end)
  const prefix = sel.start > 0 && sel.text[sel.start - 1] !== '\n' ? '\n' : ''
  const suffix = sel.end < sel.text.length && sel.text[sel.end] !== '\n' ? '\n' : ''
  const opening = `\`\`\`${language}\n`
  const block = `${prefix}${opening}${selected}\n\`\`\`${suffix}`
  const contentStart = sel.start + prefix.length + opening.length
  return {
    next: sel.text.slice(0, sel.start) + block + sel.text.slice(sel.end),
    start: contentStart,
    end: contentStart + selected.length,
  }
}

/** Tab：无选区插入两个空格；有选区则给选中的每一行加两格缩进 */
export function indentOrInsertText(sel: TextSelection): { next: string; start: number; end: number } {
  if (sel.start === sel.end) {
    return insertBlockText(sel, '  ')
  }
  const lineStart = sel.text.lastIndexOf('\n', sel.start - 1) + 1
  const nl = sel.text.indexOf('\n', sel.end)
  // 选区末尾若停在换行符上，不把下一行算进来
  const lineEnd = nl === -1 ? sel.text.length : (sel.text[sel.end - 1] === '\n' ? sel.end : nl)
  const block = sel.text.slice(lineStart, lineEnd)
  const indented = block.split('\n').map((l) => '  ' + l).join('\n')
  const next = sel.text.slice(0, lineStart) + indented + sel.text.slice(lineEnd)
  return { next, start: lineStart, end: lineStart + indented.length }
}

/** Shift+Tab：去掉选中每一行开头的最多两个空格 */
export function outdentSelectionText(sel: TextSelection): { next: string; start: number; end: number } {
  const lineStart = sel.text.lastIndexOf('\n', sel.start - 1) + 1
  const nl = sel.text.indexOf('\n', sel.end)
  const lineEnd = nl === -1 ? sel.text.length : (sel.text[sel.end - 1] === '\n' ? sel.end : nl)
  const block = sel.text.slice(lineStart, lineEnd)
  const outdented = block.split('\n').map((l) => l.replace(/^ {1,2}/, '')).join('\n')
  const next = sel.text.slice(0, lineStart) + outdented + sel.text.slice(lineEnd)
  return { next, start: lineStart, end: lineStart + outdented.length }
}

/**
 * Enter 续写列表/引用。
 * 返回 null 表示未处理，应由调用方插入普通换行。
 */
export function continueMarkdownStructureText(
  sel: TextSelection,
): { next: string; start: number; end: number } | null {
  if (sel.start !== sel.end) return null

  const lineStart = sel.text.lastIndexOf('\n', sel.start - 1) + 1
  const nextLine = sel.text.indexOf('\n', sel.start)
  const lineEnd = nextLine === -1 ? sel.text.length : nextLine
  const lineBeforeCaret = sel.text.slice(lineStart, sel.start)
  const fullLine = sel.text.slice(lineStart, lineEnd)
  const emptyList = fullLine.match(/^(\s*)(?:[-+*]|\d+[.)])\s*$/)
  const emptyQuote = fullLine.match(/^(\s*)(?:>\s*)+$/)

  if (emptyList || emptyQuote) {
    const indent = (emptyList ?? emptyQuote)![1]
    const next = sel.text.slice(0, lineStart) + indent + sel.text.slice(lineEnd)
    return { next, start: lineStart + indent.length, end: lineStart + indent.length }
  }

  const list = lineBeforeCaret.match(/^(\s*)([-+*]|\d+[.)])\s+/)
  if (list) {
    const [, indent, marker] = list
    const nextMarker = /^\d+[.)]$/.test(marker)
      ? `${Number.parseInt(marker, 10) + 1}${marker.at(-1)} `
      : `${marker} `
    const next = sel.text.slice(0, sel.start) + `\n${indent}${nextMarker}` + sel.text.slice(sel.start)
    const caret = sel.start + indent.length + nextMarker.length + 1
    return { next, start: caret, end: caret }
  }

  const quote = lineBeforeCaret.match(/^(\s*(?:>\s*)+)/)
  if (quote) {
    const prefix = quote[1].endsWith(' ') ? quote[1] : `${quote[1]} `
    const next = sel.text.slice(0, sel.start) + `\n${prefix}` + sel.text.slice(sel.start)
    const caret = sel.start + prefix.length + 1
    return { next, start: caret, end: caret }
  }

  return null
}

export function describeJsonParseError(error: unknown, source: string, errMsg: (err: unknown) => string) {
  const message = errMsg(error)
  const match = message.match(/\bposition (\d+)\b/i)
  if (!match) return `JSON 格式错误：${message}`

  const position = Math.min(Number(match[1]), source.length)
  const beforeError = source.slice(0, position)
  const line = beforeError.split('\n').length
  const column = position - beforeError.lastIndexOf('\n')
  const reason = message
    .replace(/\s*at position \d+(?:\s*\(line \d+ column \d+\))?/i, '')
    .trim()
  return `JSON 格式错误：第 ${line} 行，第 ${column} 列，${reason}`
}
