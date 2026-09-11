// Markdown 渲染：把 Markdown 源码转成可安全插入页面的 HTML
import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'

const renderer = new MarkdownIt({
  html: true,
  linkify: true,
  breaks: true,
})

/** 大文档关闭 linkify，降低 markdown-it 全文字符扫描成本（VS Code / Typora 同类策略） */
const largeRenderer = new MarkdownIt({
  html: true,
  linkify: false,
  breaks: true,
})

/** 中等文档：关 linkify 等昂贵选项 */
export const LARGE_MARKDOWN_CHARS = 8_000
export const HUGE_MARKDOWN_CHARS = 200_000

function pickRenderer(markdown: string) {
  return markdown.length >= LARGE_MARKDOWN_CHARS ? largeRenderer : renderer
}

/**
 * 允许：http(s)/mailto/…、data:/blob:/file:、以及相对路径（含中文目录名）。
 * 默认正则要求「以拉丁字母开头的相对路径」，会误删 `图片测试_images/a.png`。
 */
const ALLOWED_URI_REGEXP =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|data|blob|file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$)|[^:]*\/|\.{0,2}\/)/i

const PURIFY_PREVIEW = {
  ADD_ATTR: [
    'style',
    'target',
    'data-block-index',
    'data-source-line',
    'data-source-offset',
    'class',
    'loading',
    'decoding',
    'alt',
    'src',
  ],
  ADD_DATA_URI_TAGS: ['img'] as string[],
  ALLOWED_URI_REGEXP,
} as const

function attachImageFallbackAttrs(html: string): string {
  // 给 img 补 data-mf-rel，避免某些消毒/编码后 src 难还原
  return html.replace(/<img\b([^>]*?)\bsrc=(["'])(.*?)\2([^>]*)>/gi, (_m, pre, q, src, post) => {
    if (/\bdata-mf-rel=/.test(pre + post)) {
      return `<img${pre}src=${q}${src}${q}${post}>`
    }
    return `<img${pre}src=${q}${src}${q} data-mf-rel=${q}${src}${q}${post}>`
  })
}

/** 把 Markdown 渲染成预览用的 HTML（经过消毒，防 XSS） */
export function renderMarkdown(markdown: string): string {
  const raw = pickRenderer(markdown).render(markdown)
  const cleaned = DOMPurify.sanitize(raw, {
    ADD_TAGS: ['img'],
    ADD_ATTR: [...PURIFY_PREVIEW.ADD_ATTR, 'data-mf-rel'],
    ADD_DATA_URI_TAGS: [...PURIFY_PREVIEW.ADD_DATA_URI_TAGS],
    ALLOWED_URI_REGEXP: PURIFY_PREVIEW.ALLOWED_URI_REGEXP,
  })
  return attachImageFallbackAttrs(cleaned)
}

function collectTopLevelLines(
  tokens: ReturnType<typeof renderer.parse>,
): Array<{ startLine: number; endLine: number }> {
  const lines: Array<{ startLine: number; endLine: number }> = []
  for (const token of tokens) {
    if (token.level !== 0) continue
    if (token.nesting === -1) continue
    if (!token.map || token.map.length < 2) continue
    // 与 extractTopLevelSourceLines 一致：start 1-based，end 为 map[1]（exclusive 行界）
    const startLine = token.map[0] + 1
    const endLine = token.map[1]
    lines.push({ startLine, endLine })
  }
  return lines
}

/**
 * 仅解析顶层块行号（虚拟预览 / 只要 map 时用），不做 HTML 渲染。
 */
export function parseMarkdownTopLevelLines(
  markdown: string,
): Array<{ startLine: number; endLine: number }> {
  if (!markdown) return []
  const md = pickRenderer(markdown)
  return collectTopLevelLines(md.parse(markdown, {}))
}

/**
 * 预览热路径：一次 markdown-it parse → 顶层块行号 + HTML。
 * 避免原先「buildDocumentBlockMap 全量 parse + renderMarkdown 再 parse」双倍成本。
 */
export function renderMarkdownWithTopLevelLines(markdown: string): {
  html: string
  lines: Array<{ startLine: number; endLine: number }>
} {
  if (!markdown) return { html: '', lines: [] }
  const md = pickRenderer(markdown)
  const tokens = md.parse(markdown, {})
  const lines = collectTopLevelLines(tokens)
  const cleaned = DOMPurify.sanitize(md.renderer.render(tokens, md.options, {}), {
    ADD_TAGS: ['img'],
    ADD_ATTR: [...PURIFY_PREVIEW.ADD_ATTR, 'data-mf-rel'],
    ADD_DATA_URI_TAGS: [...PURIFY_PREVIEW.ADD_DATA_URI_TAGS],
    ALLOWED_URI_REGEXP: PURIFY_PREVIEW.ALLOWED_URI_REGEXP,
  })
  return { html: attachImageFallbackAttrs(cleaned), lines }
}

/**
 * @deprecated 块地图已统一走 buildDocumentBlockMap（token 路径）。
 * 保留导出供 smoke / 旧调用兼容。
 */
export function extractTopLevelSourceLines(markdown: string): Array<{ startLine: number; endLine: number }> {
  if (!markdown) return []
  const md = pickRenderer(markdown)
  const tokens = md.parse(markdown, {})
  const lines: Array<{ startLine: number; endLine: number }> = []
  for (const token of tokens) {
    if (token.level !== 0) continue
    if (!token.map || token.map.length < 2) continue
    if (token.nesting === -1) continue
    const startLine = token.map[0] + 1
    const endLine = token.map[1]
    lines.push({ startLine, endLine: Math.max(startLine, endLine) })
  }
  return lines
}

/**
 * 渲染为未挂载的子节点列表，供预览区分批 append。
 * 借鉴浏览器大文档插入实践：先 parse，再分帧挂载，避免一次 layout 整棵树。
 */
export function renderMarkdownNodes(markdown: string): ChildNode[] {
  const html = renderMarkdown(markdown)
  const template = document.createElement('template')
  template.innerHTML = html
  return [...template.content.childNodes]
}

/** 消毒任意 HTML 片段（Word/Excel 原文预览）
 *  Word 导入图：data:image 缩略图，或相对路径（已落盘）。
 *  必须显式允许 data:/blob:，并保留 img 的 src/class/loading。
 */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ADD_TAGS: ['img'],
    ADD_ATTR: [
      'style',
      'target',
      'colspan',
      'rowspan',
      'align',
      'class',
      'loading',
      'decoding',
      'alt',
      'src',
      'data-mf-rel',
    ],
    ADD_DATA_URI_TAGS: ['img'],
    ALLOWED_URI_REGEXP,
  })
}

/** 把 Markdown 渲染成纯 HTML 片段（不消毒，仅用于导出受信任内容） */
export function markdownToHtml(markdown: string): string {
  return renderer.render(markdown)
}

/** 生成一份完整的、可直接打开的 HTML 文档 */
export function buildHtmlDocument(markdown: string, title: string): string {
  const body = markdownToHtml(markdown)
  const safeTitle = escapeHtml(title)
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `  <title>${safeTitle}</title>`,
    '  <style>',
    "    body { font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif; margin: 40px auto; max-width: 920px; line-height: 1.7; color: #1c1917; padding: 0 24px; }",
    '    h1, h2, h3 { color: #1f1a12; }',
    '    table { border-collapse: collapse; width: 100%; margin: 24px 0; }',
    '    th, td { border: 1px solid #d6d3d1; padding: 10px 12px; text-align: left; }',
    '    th { background: #f5f2ee; }',
    '    pre { background: #111827; color: #f9fafb; padding: 16px; overflow: auto; border-radius: 8px; }',
    "    code { font-family: 'Cascadia Code', Consolas, monospace; }",
    '    blockquote { border-left: 4px solid #c96f2d; margin: 0; padding: 4px 16px; color: #6a5c49; background: #faf6ef; }',
    '    img { max-width: 100%; }',
    '  </style>',
    '</head>',
    '<body>',
    body,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
