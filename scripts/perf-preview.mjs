// 预览渲染性能实测：复现应用 markdown-it 配置，按「大小 × 密度」矩阵测 parse/render 耗时。
// 用法：node scripts/perf-preview.mjs
import MarkdownIt from 'markdown-it'

const renderer = new MarkdownIt({ html: true, linkify: true, breaks: true })
const largeRenderer = new MarkdownIt({ html: true, linkify: false, breaks: true })
const LARGE = 8000

const pick = (src) => (src.length >= LARGE ? largeRenderer : renderer)

// —— 数据生成器 ——
function genParagraphs(blocks) {
  const out = []
  for (let i = 0; i < blocks; i += 1) {
    out.push(`## 标题 ${i}\n\n这是一段普通正文，描述第 ${i} 个要点的含义与背景。内容连贯、句式接近真实文档。`)
  }
  return out.join('\n\n')
}

function genCodeBlocks(blocks) {
  const out = []
  for (let i = 0; i < blocks; i += 1) {
    out.push('```js\n' + `const x${i} = ${i};\nfunction fn${i}() { return ${i} * 2; }\n`.repeat(6) + '```')
  }
  return out.join('\n\n')
}

function genTables(blocks) {
  const out = []
  for (let i = 0; i < blocks; i += 1) {
    out.push('| 列A | 列B | 列C |\n| --- | --- | --- |\n' + '| 数据 | 值 | 说明 |\n'.repeat(8))
  }
  return out.join('\n\n')
}

function genMixed(blocks) {
  const out = []
  for (let i = 0; i < blocks; i += 1) {
    out.push(`## 章节 ${i}\n\n正文段落 ${i}，描述实现细节。\n\n\`\`\`js\nconst v${i}=${i};\n\`\`\`\n\n| 项 | 值 |\n| - | - |\n| a | ${i} |`)
  }
  return out.join('\n\n')
}

// —— 测量 ——
function bench(label, src) {
  const md = pick(src)
  // warmup
  md.parse(src, {})
  const N = 5
  let parseSum = 0
  let renderSum = 0
  for (let i = 0; i < N; i += 1) {
    const t0 = performance.now()
    const tokens = md.parse(src, {})
    const t1 = performance.now()
    md.renderer.render(tokens, md.options, {})
    const t2 = performance.now()
    parseSum += t1 - t0
    renderSum += t2 - t1
  }
  const parse = parseSum / N
  const render = renderSum / N
  const topBlocks = md.parse(src, {}).filter((t) => t.level === 0 && t.map).length
  console.log(
    `${label.padEnd(34)} chars=${String(src.length).padStart(7)}  blocks=${String(topBlocks).padStart(4)}  parse=${parse.toFixed(1).padStart(6)}ms  render=${render.toFixed(1).padStart(6)}ms  total=${(parse + render).toFixed(1).padStart(6)}ms`,
  )
}

console.log('=== 预览渲染性能（markdown-it parse + render，不含 DOMPurify/DOM）===\n')

// 大小维度（低密度段落）
bench('小·低密度', genParagraphs(20))
bench('中·低密度', genParagraphs(120))
bench('大·低密度', genParagraphs(800))
bench('超大·低密度', genParagraphs(2000))

console.log('')

// 密度维度（控制在 ~8k-15k 字符，看密度影响）
bench('中·代码密集(~8k)', genCodeBlocks(60))
bench('中·表格密集(~8k)', genTables(40))
bench('中·混合密集(~8k)', genMixed(80))

console.log('')

// 大文档 × 高密度
bench('大·代码密集', genCodeBlocks(600))
bench('大·表格密集', genTables(400))
bench('大·混合密集', genMixed(800))

console.log('')
console.log('注：DOMPurify sanitize 与 DOM innerHTML/decorate/geometry 成本未含；')
console.log('    renderStatic 全量路径 = 上述 total + sanitize + innerHTML + decorate(遍历所有 pre/table) + geometry(遍历所有块 getBoundingClientRect)。')
