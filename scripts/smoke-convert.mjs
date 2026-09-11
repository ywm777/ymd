// 转换逻辑冒烟测试：不依赖 Tauri，直接验证 docx/xlsx/md 互转
import { markdownToDocxBlob, docxToMarkdown, xlsxToMarkdown } from '../src/lib/convert.ts'
import { buildHtmlDocument } from '../src/lib/markdown.ts'
import { normalizeTocLabel, parseMarkdownOutline } from '../src/lib/markdown-outline.ts'
import {
  documentFormatFromPath,
  documentKindLabel,
  importFileKind,
} from '../src/core/file-kinds.ts'
import * as XLSX from 'xlsx'
import { Document, Packer, Paragraph, Table, TableRow, TableCell, TextRun, WidthType } from 'docx'
import mammoth from 'mammoth'

let pass = 0
let fail = 0
function check(name, cond) {
  if (cond) { pass++; console.log('  ✓', name) }
  else { fail++; console.error('  ✗', name) }
}

console.log('测试：anydoc 导入格式路由')
check('DOCX 默认进入 anydoc 通用导入', importFileKind('report.docx') === 'document')
check('XLSX 默认进入 anydoc 通用导入', importFileKind('sheet.xlsx') === 'document')
check('PPTX 进入通用文档导入', importFileKind('slides.pptx') === 'document')
check('PDF 进入通用文档导入', importFileKind('paper.PDF') === 'document')
check('RTF 进入通用文档导入', importFileKind('notes.rtf') === 'document')
check('不支持的二进制文件被拒绝', importFileKind('payload.bin') === null)
check('CSV 文件名提供显式格式', documentFormatFromPath('table.csv') === 'csv')
check('演示文稿显示友好名称', documentKindLabel('slides.pptx') === 'PowerPoint')

// 1) Markdown → HTML 文档
console.log('测试：Markdown → HTML')
const html = buildHtmlDocument('# 标题\n\n正文 **加粗**。', '测试')
check('包含 <h1>', html.includes('<h1>标题</h1>'))
check('lang=zh-CN', html.includes('<html lang="zh-CN">'))
check('加粗渲染', html.includes('<strong>加粗</strong>'))

// 2) Markdown → docx → Markdown 往返
console.log('测试：Markdown → Word → Markdown 往返')
const md = ['# 文档标题', '', '- 第一项', '- 第二项', '', '## 小节', '', '普通段落文字。', '', '| 列名 | 数值 |', '| --- | --- |', '| 苹果 | 5 |', ''].join('\n')
const blob = await markdownToDocxBlob(md)
const buf = await blob.arrayBuffer()
check('生成 docx Blob (非空)', buf.byteLength > 0)
const backMd = await docxToMarkdown(buf)
console.log('  (往返结果片段):', JSON.stringify(backMd.slice(0, 80)))
check('往返含标题文字', backMd.includes('文档标题'))
check('往返含列表项', backMd.includes('第一项') || backMd.includes('第二项'))
check('往返含表格内容', backMd.includes('苹果') || backMd.includes('列名'))

// 2b) 表格解析健壮性：表格内不能混入换行（会破坏 GFM 表格）
console.log('测试：Word 表格解析（无破坏性格式）')
const tableLines = backMd.split('\n').filter((l) => l.trim().startsWith('|'))
check('表格行数 >= 3（表头+分隔+数据）', tableLines.length >= 3)
check('表格行内无裸换行污染', tableLines.every((l) => !l.includes('\n')))
check('表格每行首尾都是 |', tableLines.every((l) => l.startsWith('|') && l.endsWith('|')))
check('第二行是分隔行', /^\|\s*---(\s*\|\s*---)*\s*\|$/.test(tableLines[1] || ''))

// 2c) 复杂表格：跨列合并 + 跨行合并 + 单元格内多段落
console.log('测试：复杂 Word 表格（合并单元格 / 多段）')
const cell = (text, opts = {}) => new TableCell({
  children: [new Paragraph({ children: [new TextRun(text)] })],
  ...opts,
})
const multiParaCell = new TableCell({
  children: [
    new Paragraph({ children: [new TextRun('第一段')] }),
    new Paragraph({ children: [new TextRun('第二段')] }),
  ],
})
const complexTable = new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  rows: [
    new TableRow({ children: [
      cell('合并表头', { columnSpan: 2 }),   // 跨 2 列
      cell('C'),
    ]}),
    new TableRow({ children: [
      cell('跨两行', { rowSpan: 2 }),         // 跨 2 行
      multiParaCell,
      cell('x'),
    ]}),
    new TableRow({ children: [
      // 第一个位置被上面的 rowSpan 占用，这里只填后两列
      cell('y'),
      cell('z'),
    ]}),
  ],
})
const complexDoc = new Document({ sections: [{ children: [complexTable] }] })
const complexBlob = await Packer.toBlob(complexDoc)
const complexMd = await docxToMarkdown(await complexBlob.arrayBuffer())
console.log('  (复杂表格结果):\n' + complexMd.split('\n').map((l) => '    ' + l).join('\n'))
const complexRows = complexMd.split('\n').filter((l) => l.trim().startsWith('|'))
check('复杂表格至少 4 行（表头+分隔+2 数据）', complexRows.length >= 4)
check('每行列宽一致（3 列）', complexRows.every((l) => (l.match(/\|/g) || []).length === 4))
check('保留合并表头文字', complexMd.includes('合并表头'))
check('保留跨行单元格文字', complexMd.includes('跨两行'))
check('多段单元格压成一行（含两段文字）', complexRows.some((l) => l.includes('第一段') && l.includes('第二段')))
check('无裸换行污染表格行', complexRows.every((l) => !l.slice(1, -1).includes('\n')))

// 2d-2) md→docx：表格内转义竖线 \| 不能错列
console.log('测试：md→Word 表格转义竖线（\\| 不错列）')
const pipeMd = ['| 名字 | 值 |', '| --- | --- |', '| a\\|b | c |'].join('\n')
const pipeBlob = await markdownToDocxBlob(pipeMd)
const pipeHtml = (await mammoth.convertToHtml({ buffer: Buffer.from(await pipeBlob.arrayBuffer()) })).value
check('转义竖线还原为 |', pipeHtml.includes('a|b'))
check('同行另一列 c 未丢失', pipeHtml.includes('c'))
check('表格仍是 2 列（a|b 与 c 分属不同单元格）', (pipeHtml.match(/<td/g) || []).length >= 2)

// 2d) md→docx 高级元素：链接 / 有序列表 / 代码块 / 嵌套格式（用 mammoth 读回 HTML 断言）
console.log('测试：md→Word 高级元素（链接/有序列表/代码块/嵌套）')
const FENCE = '```'
const advMd = [
  '# 高级元素测试',
  '',
  '含 [示例链接](https://example.com)，以及 **加粗**、***粗斜体***、`行内代码`。',
  '',
  '1. 第一项',
  '2. 第二项',
  '',
  FENCE,
  'const x = 1',
  'const y = 2',
  FENCE,
  '',
  '> 这是一段引用',
].join('\n')
const advBlob = await markdownToDocxBlob(advMd)
const advHtml = (await mammoth.convertToHtml({ buffer: Buffer.from(await advBlob.arrayBuffer()) })).value
check('链接保留为可点超链接', /<a [^>]*href="https:\/\/example\.com"/.test(advHtml))
check('有序列表渲染为 ol/li', /<ol>|<li>/.test(advHtml))
check('代码块内容保留', advHtml.includes('const x = 1') && advHtml.includes('const y = 2'))
check('嵌套粗斜体文字保留', advHtml.includes('粗斜体'))
check('行内代码文字保留', advHtml.includes('行内代码'))
check('引用保留', advHtml.includes('这是一段引用'))

// 3) xlsx → Markdown
console.log('测试：Excel → Markdown')
const wb = XLSX.utils.book_new()
const ws = XLSX.utils.aoa_to_sheet([['姓名', '分数'], ['张三', 90], ['李四', 85]])
XLSX.utils.book_append_sheet(wb, ws, '成绩单')
const emptyWs = XLSX.utils.aoa_to_sheet([[]])
XLSX.utils.book_append_sheet(wb, emptyWs, '空表')
const multiWs = XLSX.utils.aoa_to_sheet([['A', 'B'], ['1', '2']])
XLSX.utils.book_append_sheet(wb, multiWs, '第二页')
const xlsxBuf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
const xmd = xlsxToMarkdown(xlsxBuf)
check('含工作表名', xmd.includes('成绩单'))
check('含表头', xmd.includes('姓名') && xmd.includes('分数'))
check('含数据', xmd.includes('张三') && xmd.includes('90'))
check('含表格分隔行', xmd.includes('---'))
check('多工作表都转换', xmd.includes('第二页') && xmd.includes('| A | B |'))
check('空工作表有占位', xmd.includes('空表') && xmd.includes('空工作表'))

// 4) 中英文混排 / 水平线 / 多级标题往返
console.log('测试：中英文混排与结构往返')
const mixedMd = [
  '# Title 标题',
  '',
  'Hello 世界，这是 **bold 加粗** 与 *italic 斜体*。',
  '',
  '### H3 小节',
  '',
  '---',
  '',
  '- item 一',
  '- item 二',
  '',
  '访问 [GitHub](https://github.com) 了解更多。',
].join('\n')
const mixedBlob = await markdownToDocxBlob(mixedMd)
const mixedBack = await docxToMarkdown(await mixedBlob.arrayBuffer())
check('往返保留中英标题', mixedBack.includes('Title') && mixedBack.includes('标题'))
check('往返保留中英段落', mixedBack.includes('Hello') && mixedBack.includes('世界'))
check('往返保留列表', mixedBack.includes('item 一') || mixedBack.includes('item 二'))
check('往返保留链接文字', mixedBack.includes('GitHub'))

// 5) 连续空行不应产生异常空文档
console.log('测试：空输入与仅空白')
const emptyBlob = await markdownToDocxBlob('')
check('空 Markdown 也能生成 docx', (await emptyBlob.arrayBuffer()).byteLength > 0)
const spacesBlob = await markdownToDocxBlob('\n\n   \n')
check('空白 Markdown 也能生成 docx', (await spacesBlob.arrayBuffer()).byteLength > 0)

// 6) HTML 导出转义标题
console.log('测试：HTML 导出安全')
const evilHtml = buildHtmlDocument('# 正文', '标题 <script>alert(1)</script>')
check('标题中的 < 被转义', evilHtml.includes('&lt;script&gt;') || !evilHtml.includes('<script>alert(1)</script>'))
check('title 标签存在', /<title>.*<\/title>/.test(evilHtml))

// 7) 有序/无序列表混排导出
console.log('测试：列表混排导出')
const listMd = ['- a', '- b', '', '1. one', '2. two', '', '普通段'].join('\n')
const listHtml = (await mammoth.convertToHtml({
  buffer: Buffer.from(await (await markdownToDocxBlob(listMd)).arrayBuffer()),
})).value
check('无序列表项保留', listHtml.includes('a') && listHtml.includes('b'))
check('有序列表项保留', listHtml.includes('one') && listHtml.includes('two'))
check('普通段落保留', listHtml.includes('普通段'))

// 8) 多列表格列对齐
console.log('测试：多列表格')
const wideMd = [
  '| 一 | 二 | 三 | 四 |',
  '| --- | --- | --- | --- |',
  '| a | b | c | d |',
  '| e | f | g | h |',
].join('\n')
const wideBlob = await markdownToDocxBlob(wideMd)
const wideHtml = (await mammoth.convertToHtml({ buffer: Buffer.from(await wideBlob.arrayBuffer()) })).value
check('四列表格单元格齐全', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].every((x) => wideHtml.includes(x)))
const wideBack = await docxToMarkdown(await wideBlob.arrayBuffer())
const wideRows = wideBack.split('\n').filter((l) => l.trim().startsWith('|'))
check('往返后仍是表格', wideRows.length >= 3)
check('往返后列数稳定', wideRows.every((l) => (l.match(/\|/g) || []).length === 5))

// 9) 大纲：ATX + Word 目录链接
console.log('测试：大纲解析')
const atxOutline = parseMarkdownOutline('# 欢迎\n\n## 小节\n\n正文\n')
check('ATX 识别两级标题', atxOutline.length === 2 && atxOutline[0].text === '欢迎' && atxOutline[1].level === 2)

const wordTocMd = [
  '目录',
  '',
  '[1 基本信息 4](#_Toc187060783)',
  '',
  '[2 业务需求说明 4](#_Toc187060784)',
  '',
  '[2.1 业务需求概述 4](#_Toc187060785)',
  '',
  '[3 功能设计 5](#_Toc187060786)',
  '',
  '[3.1.1 自定义表/结构 5](#_Toc187060788)',
  '',
].join('\n')
const tocOutline = parseMarkdownOutline(wordTocMd)
check('Word 目录链接生成大纲', tocOutline.length === 5)
check('目录项去掉页码', tocOutline[0]?.text === '1 基本信息')
check('多级编号映射 level', tocOutline[2]?.level === 2 && tocOutline[4]?.level === 3)
check('3 级标题文案保留', tocOutline[4]?.text === '3.1.1 自定义表/结构')

const tocOnlyTitleMd = [
  '# 目录',
  '',
  '[1 基本信息 4](#_Toc1)',
  '[2 说明 5](#_Toc2)',
  '[3 设计 6](#_Toc3)',
  '',
].join('\n')
const tocOnlyTitleOutline = parseMarkdownOutline(tocOnlyTitleMd)
check('仅有“目录”标题时优先用 TOC 链接', tocOnlyTitleOutline.length === 3 && tocOnlyTitleOutline[0].text === '1 基本信息')

const realHeadings = parseMarkdownOutline('# A\n\n## B\n\n### C\n\n[1 目录项 1](#_TocX)\n')
check('实质 ATX 标题优先于 TOC 链接', realHeadings.map((h) => h.text).join('|') === 'A|B|C')

const label = normalizeTocLabel('3.2.1 选择屏幕 5')
check('normalizeTocLabel 解析编号与页码', label.level === 3 && label.text === '3.2.1 选择屏幕')

// 块地图：token 主路径 + 偏移映射（与预览 DOM 同序）
console.log('测试：DocumentBlockMap')
const {
  buildDocumentBlockMap,
  buildTokenDocumentBlockMap,
  offsetToBlockProgress,
  offsetFromViewport,
  splitMarkdownBlocks,
} = await import('../src/lib/markdown-blocks.ts')
const blockMd = [
  '# 标题 A',
  '',
  '段落一内容。',
  '',
  '```js',
  'const x = 1',
  '```',
  '',
  '| a | b |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '结尾段落。',
  '',
].join('\n')
const map = buildDocumentBlockMap(blockMd)
check('token 地图 origin', map.origin === 'token')
check('切出多块', map.blocks.length >= 4)
check('首块 startLine=1', map.blocks[0]?.startLine === 1)
check('首块含标题', map.blocks[0]?.text.includes('标题 A'))
const midOffset = blockMd.indexOf('段落一')
const midProg = offsetToBlockProgress(map, midOffset)
check('offset 映射到段落块', midProg != null && midProg.index >= 1)
const fenceOffset = blockMd.indexOf('```js')
const fenceProg = offsetToBlockProgress(map, fenceOffset)
check('围栏块独立', fenceProg != null && map.blocks[fenceProg.index].text.includes('```'))
// viewport 往返
if (midProg) {
  const back = offsetFromViewport(map, midProg)
  check('viewport→offset 落在段落内', back >= midOffset - 2 && back <= midOffset + 20)
}
const plain = splitMarkdownBlocks('无空行整篇')
check('无空行仍成块', plain.length === 1 && plain[0].text.includes('无空行'))
const tokenAgain = buildTokenDocumentBlockMap(blockMd)
check('token 与 buildDocumentBlockMap 块数一致', tokenAgain.blocks.length === map.blocks.length)

console.log('测试：token.map 顶层行号')
const { extractTopLevelSourceLines } = await import('../src/lib/markdown.ts')
const lines = extractTopLevelSourceLines(blockMd)
check('token.map 产出顶层行', lines.length >= 3)
check('首 token 行号为 1', lines[0]?.startLine === 1)
// 关键：token 行列表与块地图同序同数（预览 1:1 前提）
check('token 行数与块数一致', lines.length === map.blocks.length)

console.log(`\n结果：${pass} 通过，${fail} 失败`)
process.exit(fail ? 1 : 0)
