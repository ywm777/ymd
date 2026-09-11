/**
 * TS 分析契约：fixtures/analyze/*
 * - outline: *.md + *.outline.json（校验 level/text/line；并自洽 start/end）
 * - search: search-cases.json
 *
 * 与 Rust `cargo test --test contract_analyze` 共用同一批 fixture。
 * 桌面大文档走 Rust，小文档走 TS —— 两边必须同结果。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseMarkdownOutline } from '../src/lib/markdown-outline.ts'
import { findAllMatches } from '../src/lib/markdown-search.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(__dirname, '..', 'fixtures', 'analyze')

let pass = 0
let fail = 0

function check(name, cond, detail = '') {
  if (cond) {
    pass += 1
    console.log('  ✓', name)
  } else {
    fail += 1
    console.error('  ✗', name, detail ? `— ${detail}` : '')
  }
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

// ---------- outline ----------
console.log('契约：大纲 parseMarkdownOutline')
const mdFiles = readdirSync(FIXTURES).filter((f) => f.endsWith('.md')).sort()
for (const file of mdFiles) {
  const base = file.replace(/\.md$/, '')
  const expectPath = join(FIXTURES, `${base}.outline.json`)
  let expected
  try {
    expected = loadJson(expectPath)
  } catch {
    console.log(`  · 跳过 ${file}（无 ${base}.outline.json）`)
    continue
  }
  const source = readFileSync(join(FIXTURES, file), 'utf8')
  // 统一换行：fixture 可能是 CRLF
  const normalized = source.replace(/\r\n/g, '\n')
  const actual = parseMarkdownOutline(normalized)

  check(`${base}: 条数=${expected.length}`, actual.length === expected.length, `got ${actual.length}`)
  const n = Math.min(actual.length, expected.length)
  for (let i = 0; i < n; i += 1) {
    const a = actual[i]
    const e = expected[i]
    check(`${base}[${i}].level`, a.level === e.level, `got ${a.level} want ${e.level}`)
    check(`${base}[${i}].text`, a.text === e.text, `got ${JSON.stringify(a.text)}`)
    check(`${base}[${i}].line`, a.line === e.line, `got ${a.line} want ${e.line}`)
    // 自洽：start/end 为 UTF-16/JS 下标。
    // ATX/Setext：slice === text；TOC 链接：slice 为链接标签原文（可能含页码），须包含清洗后的 text。
    if (typeof a.start === 'number' && typeof a.end === 'number' && a.end >= a.start) {
      const slice = normalized.slice(a.start, a.end)
      const ok = slice === a.text || slice.includes(a.text)
      check(`${base}[${i}].offset→text`, ok, `slice=${JSON.stringify(slice)} text=${JSON.stringify(a.text)}`)
    }
  }
}

// ---------- search ----------
console.log('契约：查找 findAllMatches')
const searchCases = loadJson(join(FIXTURES, 'search-cases.json'))
for (const c of searchCases) {
  const actual = findAllMatches(c.source, {
    query: c.options.query,
    caseSensitive: Boolean(c.options.caseSensitive),
    useRegex: Boolean(c.options.useRegex),
  })
  check(`${c.id}: 条数=${c.matches.length}`, actual.length === c.matches.length, `got ${actual.length}`)
  const n = Math.min(actual.length, c.matches.length)
  for (let i = 0; i < n; i += 1) {
    check(
      `${c.id}[${i}]`,
      actual[i].start === c.matches[i].start && actual[i].end === c.matches[i].end,
      `got ${JSON.stringify(actual[i])} want ${JSON.stringify(c.matches[i])}`,
    )
  }
}

console.log(`\n结果：${pass} 通过，${fail} 失败`)
if (fail > 0) process.exit(1)
