/** Markdown 表格源码解析（纯函数，预览表格编辑复用） */

export interface MarkdownTableSource {
  start: number
  end: number
  rows: string[][]
  divider: string[]
}

export function splitMarkdownTableRow(line: string): string[] {
  const content = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let cell = ''
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]
    if (char === '\\' && content[index + 1] === '|') {
      cell += '|'
      index += 1
    } else if (char === '|') {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += char
    }
  }
  cells.push(cell.trim())
  return cells
}

export function isMarkdownTableDivider(cells: string[]) {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell))
}

export function findMarkdownTables(source: string): MarkdownTableSource[] {
  const lines = source.split('\n')
  const tables: MarkdownTableSource[] = []
  let fenced = false
  for (let start = 0; start < lines.length - 1; start += 1) {
    if (/^\s*(`{3,}|~{3,})/.test(lines[start])) {
      fenced = !fenced
      continue
    }
    if (fenced || !lines[start].includes('|') || !lines[start + 1].includes('|')) continue
    const header = splitMarkdownTableRow(lines[start])
    const divider = splitMarkdownTableRow(lines[start + 1])
    if (header.length < 2 || header.length !== divider.length || !isMarkdownTableDivider(divider)) continue

    const rows = [header]
    let end = start + 1
    while (end + 1 < lines.length && lines[end + 1].includes('|')) {
      const row = splitMarkdownTableRow(lines[end + 1])
      if (row.length !== header.length) break
      rows.push(row)
      end += 1
    }
    tables.push({ start, end, rows, divider })
    start = end
  }
  return tables
}

export function tableCellMarkdown(value: string) {
  return value.trim().replace(/\|/g, '\\|')
}
