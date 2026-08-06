/** 预览区代码块高亮与复制文本提取 */

import hljs from 'highlight.js/lib/core'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import dos from 'highlight.js/lib/languages/dos'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import pgsql from 'highlight.js/lib/languages/pgsql'
import powershell from 'highlight.js/lib/languages/powershell'
import python from 'highlight.js/lib/languages/python'
import sql from 'highlight.js/lib/languages/sql'

let registered = false

/** 超过该行数：紧凑单容器（无逐行 DOM） */
const COMPACT_LINE_THRESHOLD = 40
/** 超过该字符：紧凑单容器 */
const COMPACT_CHAR_THRESHOLD = 3_000
/** 超过该行数：纯文本，跳过高亮（Obsidian/VS Code 对超大块的常见策略） */
const PLAIN_LINE_THRESHOLD = 100
/** 超过该字符：纯文本 */
const PLAIN_CHAR_THRESHOLD = 8_000

export function ensureHighlightLanguages() {
  if (registered) return
  hljs.registerLanguage('c', c)
  hljs.registerLanguage('cpp', cpp)
  hljs.registerLanguage('csharp', csharp)
  hljs.registerLanguage('dos', dos)
  hljs.registerLanguage('java', java)
  hljs.registerLanguage('javascript', javascript)
  hljs.registerLanguage('pgsql', pgsql)
  hljs.registerLanguage('powershell', powershell)
  hljs.registerLanguage('python', python)
  hljs.registerLanguage('sql', sql)
  registered = true
}

const JSON_TOKEN = /"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g

const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  c: 'c',
  'c++': 'cpp',
  cc: 'cpp',
  cpp: 'cpp',
  csharp: 'csharp',
  'c#': 'csharp',
  cs: 'csharp',
  bat: 'dos',
  batch: 'dos',
  cmd: 'dos',
  dos: 'dos',
  java: 'java',
  javascript: 'javascript',
  js: 'javascript',
  node: 'javascript',
  'node.js': 'javascript',
  nodejs: 'javascript',
  postgres: 'pgsql',
  postgresql: 'pgsql',
  pgsql: 'pgsql',
  powershell: 'powershell',
  ps: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell',
  py: 'python',
  python: 'python',
  mysql: 'sql',
  plsql: 'sql',
  sql: 'sql',
  sqlite: 'sql',
  tsql: 'sql',
}

export function codeLanguage(code: HTMLElement) {
  return [...code.classList]
    .find((className) => className.startsWith('language-'))
    ?.slice('language-'.length)
    .toLowerCase() || ''
}

export function isJsonLanguage(language: string) {
  return language === 'json' || language === 'jsonc' || language === 'application/json'
}

export function codeHighlightLanguage(language: string) {
  return CODE_LANGUAGE_ALIASES[language] || ''
}

function appendJsonTokens(container: HTMLElement, line: string) {
  let previousEnd = 0
  for (const match of line.matchAll(JSON_TOKEN)) {
    const token = match[0]
    const start = match.index ?? 0
    const end = start + token.length
    container.append(document.createTextNode(line.slice(previousEnd, start)))

    const span = document.createElement('span')
    const following = line.slice(end)
    if (token.startsWith('"')) {
      span.className = /^\s*:/.test(following) ? 'json-key' : 'json-string'
    } else if (token === 'true' || token === 'false') {
      span.className = 'json-boolean'
    } else if (token === 'null') {
      span.className = 'json-null'
    } else {
      span.className = 'json-number'
    }
    span.textContent = token
    container.append(span)
    previousEnd = end
  }
  container.append(document.createTextNode(line.slice(previousEnd)))
}

function appendHighlightedLine(container: HTMLElement, line: string, language: string) {
  container.innerHTML = hljs.highlight(line, { language, ignoreIllegals: true }).value
}

function countLines(source: string) {
  if (!source) return 1
  let count = 1
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) count += 1
  }
  return count
}

function enhanceCodeBlockPlain(code: HTMLElement, source: string) {
  code.classList.add('code-with-line-numbers', 'code-compact', 'code-plain')
  code.classList.remove('json-highlight', 'syntax-highlight')
  code.dataset.trailingNewline = String(source.endsWith('\n'))
  code.dataset.lineCount = String(countLines(source))
  code.textContent = source
}

function enhanceCodeBlockCompact(
  code: HTMLElement,
  source: string,
  json: boolean,
  highlightLanguage: string,
) {
  const lineCount = countLines(source)
  code.classList.add('code-with-line-numbers', 'code-compact')
  code.classList.remove('code-plain')
  code.classList.toggle('json-highlight', json)
  code.classList.toggle('syntax-highlight', Boolean(highlightLanguage))
  code.dataset.trailingNewline = String(source.endsWith('\n'))
  code.dataset.lineCount = String(lineCount)

  if (json) {
    // 中等 JSON 仍可 token 化；超大已在 plain 分支
    const hasTrailingNewline = source.endsWith('\n')
    const lines = (hasTrailingNewline ? source.slice(0, -1) : source).split('\n')
    const host = document.createElement('div')
    lines.forEach((line, index) => {
      if (index > 0) host.append('\n')
      appendJsonTokens(host, line)
    })
    code.innerHTML = host.innerHTML
    return
  }

  if (highlightLanguage) {
    try {
      code.innerHTML = hljs.highlight(source, { language: highlightLanguage, ignoreIllegals: true }).value
      return
    } catch {
      // fall through
    }
  }
  code.textContent = source
}

function enhanceCodeBlockDetailed(
  code: HTMLElement,
  source: string,
  json: boolean,
  highlightLanguage: string,
) {
  const hasTrailingNewline = source.endsWith('\n')
  const lines = (hasTrailingNewline ? source.slice(0, -1) : source).split('\n')

  code.textContent = ''
  code.classList.add('code-with-line-numbers')
  code.classList.remove('code-compact', 'code-plain')
  code.classList.toggle('json-highlight', json)
  code.classList.toggle('syntax-highlight', Boolean(highlightLanguage))
  code.dataset.trailingNewline = String(hasTrailingNewline)
  delete code.dataset.lineCount

  const fragment = document.createDocumentFragment()
  lines.forEach((line, index) => {
    const row = document.createElement('span')
    const lineNumber = document.createElement('span')
    const lineContent = document.createElement('span')
    row.className = 'code-line'
    lineNumber.className = 'code-line-number'
    lineNumber.setAttribute('aria-hidden', 'true')
    lineNumber.textContent = String(index + 1)
    lineContent.className = 'code-line-content'

    if (json) appendJsonTokens(lineContent, line)
    else if (highlightLanguage) appendHighlightedLine(lineContent, line, highlightLanguage)
    else lineContent.textContent = line

    row.append(lineNumber, lineContent)
    fragment.append(row)
  })
  code.append(fragment)
}

export type EnhanceCodeOptions = {
  /** 大文档模式：强制纯文本，不做语法高亮/行号 DOM */
  plainOnly?: boolean
}

export function enhanceCodeBlock(code: HTMLElement, options: EnhanceCodeOptions = {}) {
  const source = code.textContent || ''
  if (options.plainOnly) {
    enhanceCodeBlockPlain(code, source)
    return
  }

  ensureHighlightLanguages()
  const language = codeLanguage(code)
  const json = isJsonLanguage(language)
  const highlightLanguage = codeHighlightLanguage(language)
  const lineCount = countLines(source)

  if (lineCount >= PLAIN_LINE_THRESHOLD || source.length >= PLAIN_CHAR_THRESHOLD) {
    enhanceCodeBlockPlain(code, source)
    return
  }
  if (lineCount >= COMPACT_LINE_THRESHOLD || source.length >= COMPACT_CHAR_THRESHOLD) {
    enhanceCodeBlockCompact(code, source, json, highlightLanguage)
    return
  }
  enhanceCodeBlockDetailed(code, source, json, highlightLanguage)
}

export function codeBlockText(code: HTMLElement) {
  if (code.classList.contains('code-compact') || code.classList.contains('code-plain')) {
    return code.textContent || ''
  }
  const lines = [...code.querySelectorAll<HTMLElement>('.code-line-content')]
  if (!lines.length) return code.textContent || ''
  const source = lines.map((line) => line.textContent || '').join('\n')
  return code.dataset.trailingNewline === 'true' ? `${source}\n` : source
}

export function setCodeCopyButtonState(button: HTMLButtonElement, copied = false) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  path.setAttribute('d', copied
    ? 'm5 12 4 4L19 6'
    : 'M8 8h10v12H8zM6 16H5V4h10v2')
  svg.append(path)
  button.replaceChildren(svg)
  button.title = copied ? '已复制' : '复制代码'
  button.setAttribute('aria-label', copied ? '已复制代码' : '复制代码')
}
