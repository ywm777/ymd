/**
 * 预览渲染 — 全场景流畅策略
 *
 * 1. 小文档：全量 DOM + 完整装饰，滚动零 JS
 * 2. 中档：全量 DOM + 轻装饰 + 轻 chrome；单次 parse
 * 3. 大档（≥64KB）：虚拟窗口，只渲染可视块；map 只 parse 不整页 HTML
 * 4. 防抖随上次渲染耗时自适应；预览不可见时只更新 map/脏标记
 * 5. 块锚点供编辑↔预览映射同步
 */

import { isTauri } from '@tauri-apps/api/core'
import type { EmbeddedDocumentImage } from '../../core/document'
import {
  parseMarkdownTopLevelLines,
  renderMarkdown,
  renderMarkdownWithTopLevelLines,
  sanitizeHtml,
} from '../../lib/markdown'
import {
  blockProgressToScrollTop,
  buildDocumentBlockMapFromLines,
  estimateBlockHeight,
  scrollTopToBlockProgress,
  type DocumentBlockMap,
  type DocumentViewport,
  type MarkdownBlock,
} from '../../lib/markdown-blocks'
import {
  enhanceCodeBlock,
  setCodeCopyButtonState,
} from '../../lib/code-highlight'
import { readFileBytes, resolveRelativePath } from '../../services/fs'
import {
  clearLazyDocumentImages,
  hydrateDocumentImagesLazily,
} from '../../lib/lazy-document-images'
import { isRelativeImageSource, imageMimeType } from './images'
import {
  canUseNativeEngine,
  nativeDocxPreviewImage,
  nativeXlsxPreviewImage,
} from '../../lib/native-engine'

/** 中等文档：简化装饰 + 编辑器轻 chrome；仍全量渲染 + 映射同步 */
export const MEDIUM_DOC_CHARS = 8_000
/**
 * 大文档：可视窗口虚拟预览。
 * 全量 DOM 在 ~64KB+ 时布局/滚动/同步几何成本陡增；虚拟化保滚动帧。
 */
export const VIRTUAL_DOC_CHARS = 64_000

/** 输入防抖基线；实际还会按上次渲染耗时上浮 */
const PREVIEW_DEBOUNCE_MS = 40
const PREVIEW_DEBOUNCE_MEDIUM_MS = 96
const PREVIEW_DEBOUNCE_VIRTUAL_MS = 180
/** 虚拟窗口 overscan：大屏/快速滚动时略增，减少白闪 */
const OVERSCAN_BLOCKS = 6
const SCROLL_RENDER_MIN_MS = 32
/** 渲染超过该耗时则拉长下一次防抖，避免输入队列堆积 */
const SLOW_RENDER_MS = 24

export type PreviewDom = {
  preview: HTMLElement
  rawOutput: HTMLElement
}

export type PreviewDeps = {
  getCurrentFile: () => string | null
  /** Office 源文件路径：Word 导入后 md 未绑定时，相对图片相对该路径解析 */
  getImageBaseFile?: () => string | null
  /** Word 源路径：解析 word-image-N 占位 */
  getOfficeSourcePath?: () => string | null
  /** anydoc 从 Document.assets 提取的轻量图片预览。 */
  getEmbeddedDocumentImages?: () => EmbeddedDocumentImage[]
  enhancePreviewTable: (table: HTMLTableElement, tableIndex: number) => void
  /** 预览 DOM / 虚拟高度变化后通知布局层重测（仅实际渲染完成后调用） */
  onPreviewMetricsChanged?: () => void
  /** 文档规模变化：编辑器可切换轻量 chrome（关行号等） */
  onDocModeChanged?: (mode: { medium: boolean; virtual: boolean; chars: number }) => void
  /** 预览面板是否在屏上需要 DOM（源码视图可返回 false） */
  isPreviewDomVisible?: () => boolean
}

export type PreviewScrollTarget = {
  scrollTop: number
  /** 是否有可靠块几何 */
  mapped: boolean
}

export type PreviewController = {
  clearPreviewImageCache: () => void
  schedulePreviewRender: (value: string) => void
  flushScheduledPreview: () => void
  renderPreview: (value: string, options?: { immediate?: boolean }) => void
  renderSourceHtml: (html: string) => void
  isLargeDocMode: () => boolean
  isVirtualMode: () => boolean
  getDocCharCount: () => number
  getBlockMap: () => DocumentBlockMap | null
  /** viewport → 预览 scrollTop（ViewportSync 主路径） */
  previewScrollForViewport: (viewport: DocumentViewport) => PreviewScrollTarget
  /** 预览 scrollTop → viewport */
  viewportAtPreviewScroll: (scrollTop: number) => DocumentViewport | null
  /** @deprecated 兼容旧调用；等同 previewScrollForViewport */
  previewScrollForBlock: (index: number, fraction: number) => PreviewScrollTarget
  /** @deprecated 兼容旧调用 */
  blockProgressAtPreviewScroll: (scrollTop: number) => DocumentViewport | null
  /** 静态几何缓存失效（布局变化后） */
  invalidateGeometry: () => void
}

type VirtualState = {
  blocks: MarkdownBlock[]
  heights: number[]
  prefix: number[]
  start: number
  end: number
  totalHeight: number
}

export function createPreviewController(dom: PreviewDom, deps: PreviewDeps): PreviewController {
  const previewImageObjectUrls = new Set<string>()
  const previewImageCache = new Map<string, string>()
  let previewRenderTimer: ReturnType<typeof setTimeout> | null = null
  let previewRenderRaf: number | null = null
  let scrollRaf: number | null = null
  let previewRenderToken = 0
  let pendingPreviewValue: string | null = null
  let lastRenderedMarkdown: string | null = null
  let lastRenderedSourceHtml: string | null = null
  let lastDocChars = 0
  /** 中等文档模式（轻量 CSS） */
  let mediumDocMode = false
  /** 超大虚拟预览 */
  let virtualMode = false
  let virtual: VirtualState | null = null
  let blockMap: DocumentBlockMap | null = null
  let scrollBound = false
  let lastScrollRenderAt = 0
  let shell: { top: HTMLElement; mid: HTMLElement; bottom: HTMLElement } | null = null
  /** 静态预览：块顶边相对内容的 offset + 高度（缓存，滚动帧不测 layout） */
  let staticGeometry: { tops: number[]; heights: number[]; prefix: number[] } | null = null
  let staticGeometryDirty = true
  /** 最近一次整页/虚拟重建耗时，用于自适应防抖 */
  let lastRenderCostMs = 0
  /** 预览 DOM 被跳过时，下次可见需强制重绘 */
  let previewDomStale = false
  /** 装饰懒加载：块进入视口才高亮/增强，避免高密度全量卡顿 */
  let decorateObserver: IntersectionObserver | null = null
  let currentDecorateLight = false

  function clearPreviewImageCache() {
    clearLazyDocumentImages(dom.preview)
    lastRenderedSourceHtml = null
    previewImageCache.forEach((url) => URL.revokeObjectURL(url))
    previewImageCache.clear()
    previewImageObjectUrls.forEach((url) => URL.revokeObjectURL(url))
    previewImageObjectUrls.clear()
  }

  function previewVisible() {
    if (deps.isPreviewDomVisible) return deps.isPreviewDomVisible()
    // 默认：未 hidden 且有布局盒
    if (dom.preview.hidden) return false
    return dom.preview.offsetParent != null || dom.preview.getClientRects().length > 0
  }

  function previewDebounceMs(length: number) {
    let base = PREVIEW_DEBOUNCE_MS
    if (length >= VIRTUAL_DOC_CHARS) base = PREVIEW_DEBOUNCE_VIRTUAL_MS
    else if (length >= MEDIUM_DOC_CHARS) base = PREVIEW_DEBOUNCE_MEDIUM_MS
    // 上次渲染慢 → 拉长防抖，避免键入期间连续全量重建
    if (lastRenderCostMs >= 80) base = Math.max(base, 220)
    else if (lastRenderCostMs >= SLOW_RENDER_MS) base = Math.max(base, base + 40)
    return base
  }

  function applyDocMode(chars: number) {
    mediumDocMode = chars >= MEDIUM_DOC_CHARS
    virtualMode = chars >= VIRTUAL_DOC_CHARS
    // 中等文档：轻量绘制；仍保留滚动同步
    dom.preview.classList.toggle('is-medium-doc', mediumDocMode)
    dom.preview.classList.toggle('is-large-doc', mediumDocMode)
    dom.preview.classList.toggle('is-virtual-doc', virtualMode)
    // largeDoc 仅表示「可关毛玻璃」的中等+文档
    document.documentElement.dataset.largeDoc = mediumDocMode ? '1' : '0'
    // virtualDoc 表示超大虚拟预览（有 map 后布局层仍可同步）
    document.documentElement.dataset.virtualDoc = virtualMode ? '1' : '0'
    const editor = document.getElementById('editor')
    editor?.classList.toggle('is-medium-doc', mediumDocMode)
    deps.onDocModeChanged?.({ medium: mediumDocMode, virtual: virtualMode, chars })
  }

  function syncRawOutput(value: string) {
    if (dom.rawOutput.hidden) return
    if (dom.rawOutput.textContent === value) return
    dom.rawOutput.textContent = value
  }

  function notifyMetrics() {
    deps.onPreviewMetricsChanged?.()
  }

  function schedulePreviewRender(value: string) {
    const text = typeof value === 'string' ? value : String(value ?? '')
    pendingPreviewValue = text
    if (previewRenderTimer) clearTimeout(previewRenderTimer)
    previewRenderTimer = setTimeout(() => {
      previewRenderTimer = null
      if (previewRenderRaf != null) cancelAnimationFrame(previewRenderRaf)
      previewRenderRaf = requestAnimationFrame(() => {
        previewRenderRaf = null
        const next = pendingPreviewValue
        pendingPreviewValue = null
        if (next != null) renderPreview(next, { immediate: true })
      })
    }, previewDebounceMs(text.length))
  }

  function flushScheduledPreview() {
    if (previewRenderTimer) {
      clearTimeout(previewRenderTimer)
      previewRenderTimer = null
    }
    if (previewRenderRaf != null) {
      cancelAnimationFrame(previewRenderRaf)
      previewRenderRaf = null
    }
    if (pendingPreviewValue != null) {
      const next = pendingPreviewValue
      pendingPreviewValue = null
      renderPreview(next, { immediate: true })
    }
  }

  async function resolvePreviewImages(token: number, root: ParentNode = dom.preview) {
    const baseFile = deps.getCurrentFile() || deps.getImageBaseFile?.() || null
    const officePath = deps.getOfficeSourcePath?.() || deps.getImageBaseFile?.() || null
    const anydocImages = new Map(
      (deps.getEmbeddedDocumentImages?.() ?? []).map((item) => [item.index, item.dataUrl]),
    )
    if (!isTauri()) return
    hydrateDocumentImagesLazily(
      root,
      dom.preview,
      deps.getEmbeddedDocumentImages?.() ?? [],
    )
    const images = [...root.querySelectorAll<HTMLImageElement>('img[src], img[data-mf-rel]')]
    for (const image of images) {
      if (token !== previewRenderToken) return
      const source = (image.getAttribute('src') || image.dataset.mfRel || '').trim()
      if (!source) continue
      if (source.startsWith('blob:') || source.startsWith('data:')) continue
      const anydocMatch = source.match(/^document-image-(\d+)$/)
      if (anydocMatch) {
        if (!anydocImages.has(Number(anydocMatch[1]))) {
          image.removeAttribute('src')
          image.classList.add('is-image-loading')
        }
        continue
      }
      const officePlaceholder = source.match(/^(word|excel)-image(?:-(\d+))?$/)
      if (officePlaceholder) {
        if (!canUseNativeEngine() || !officePath) continue
        const kind = officePlaceholder[1]
        const index = officePlaceholder[2] != null ? Number(officePlaceholder[2]) : 0
        if (!Number.isFinite(index)) continue
        try {
          const cacheKey = `${kind}:${officePath}#${index}`
          let url = previewImageCache.get(cacheKey)
          if (!url) {
            const preview = kind === 'excel'
              ? await nativeXlsxPreviewImage(officePath, index)
              : await nativeDocxPreviewImage(officePath, index)
            if (token !== previewRenderToken) return
            url = preview.dataUrl
            previewImageCache.set(cacheKey, url)
          }
          if (token === previewRenderToken && url) {
            image.loading = 'lazy'
            image.decoding = 'async'
            image.alt = image.alt || '图片'
            // 先占位，加载完成后再取消 minHeight，减少高度突变
            if (!image.style.minHeight) image.style.minHeight = '200px'
            const clearMin = () => {
              image.style.minHeight = ''
            }
            image.addEventListener('load', clearMin, { once: true })
            image.src = url
          }
        } catch (err) {
          console.warn('[preview] office-image resolve failed', { officePath, source, err })
        }
        continue
      }
      if (!baseFile) continue
      if (!isRelativeImageSource(source)) continue
      try {
        let rel = source
        try {
          rel = decodeURIComponent(source)
        } catch {
          rel = source
        }
        const path = await resolveRelativePath(baseFile, rel)
        if (token !== previewRenderToken) return
        let url = previewImageCache.get(path)
        if (!url) {
          const bytes = await readFileBytes(path)
          if (token !== previewRenderToken) return
          // readFileBytes 已返回 Uint8Array（兼容 Response 原始字节）
          const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayLike<number>)
          const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer
          url = URL.createObjectURL(new Blob([ab], { type: imageMimeType(rel) }))
          previewImageCache.set(path, url)
        }
        if (token === previewRenderToken) {
          image.loading = 'lazy'
          image.decoding = 'async'
          image.alt = image.alt || '图片'
          if (!image.style.minHeight) image.style.minHeight = '200px'
          image.addEventListener(
            'load',
            () => {
              image.style.minHeight = ''
            },
            { once: true },
          )
          image.src = url
          previewImageObjectUrls.add(url)
        }
      } catch (err) {
        // 解析失败时在控制台留下线索，界面保留破图
        console.warn('[preview] resolve image failed', { baseFile, source, err })
      }
    }
  }

  function decorateFragment(root: HTMLElement, token: number, light: boolean) {
    // 候选含 root 自身（顶层块可能是 pre/table）+ 后代，支持对单块调用（懒加载）
    const pres: HTMLPreElement[] = []
    if (root.tagName === 'PRE') pres.push(root as HTMLPreElement)
    root.querySelectorAll<HTMLPreElement>('pre').forEach((p) => pres.push(p))
    // 中等/超大：只加复制按钮，代码保持纯文本，表格只读
    for (const pre of pres) {
      if (token !== previewRenderToken) return
      if (pre.closest('.code-block')) continue
      const code = pre.querySelector<HTMLElement>('code')
      if (!code) continue
      const wrapper = document.createElement('div')
      const button = document.createElement('button')
      wrapper.className = 'code-block'
      button.type = 'button'
      button.className = 'code-copy-btn'
      setCodeCopyButtonState(button)
      pre.before(wrapper)
      wrapper.append(pre, button)
      enhanceCodeBlock(code, { plainOnly: light })
    }

    const tables: HTMLTableElement[] = []
    if (root.tagName === 'TABLE') tables.push(root as HTMLTableElement)
    root.querySelectorAll<HTMLTableElement>('table').forEach((tb) => tables.push(tb))

    if (light) {
      for (const table of tables) {
        if (table.closest('.preview-table-editor')) continue
        const wrapper = document.createElement('div')
        wrapper.className = 'preview-table-editor is-readonly-table'
        table.before(wrapper)
        wrapper.append(table)
      }
      return
    }

    for (const table of tables) {
      if (table.closest('.preview-table-editor')) continue
      const cells = table.querySelectorAll('th, td').length
      if (cells > 80 || table.rows.length > 30) {
        const wrapper = document.createElement('div')
        wrapper.className = 'preview-table-editor is-readonly-table'
        table.before(wrapper)
        wrapper.append(table)
        continue
      }
      // tableIndex 由 renderStatic 预打（全局序号），懒加载下编辑写回仍定位正确表格
      const idx = Number(table.dataset.tableIndex)
      deps.enhancePreviewTable(table, Number.isFinite(idx) ? idx : 0)
    }
  }

  /** 装饰懒加载：观察顶层块，进入视口（含 buffer）才高亮/增强，高密度内容不再全量卡顿 */
  function observeDecorate(token: number, light: boolean) {
    currentDecorateLight = light
    if (!decorateObserver) {
      decorateObserver = new IntersectionObserver(
        (entries) => {
          const t = previewRenderToken
          for (const entry of entries) {
            const el = entry.target as HTMLElement
            decorateObserver?.unobserve(el)
            if (!entry.isIntersecting || el.dataset.decorated || t !== previewRenderToken) continue
            el.dataset.decorated = '1'
            decorateFragment(el, t, currentDecorateLight)
            void resolvePreviewImages(t, el)
            invalidateGeometry()
          }
        },
        { root: dom.preview, rootMargin: '200px 0px' },
      )
    }
    const children = dom.preview.children
    for (let i = 0; i < children.length; i += 1) {
      const el = children[i] as HTMLElement
      if (el.dataset.blockIndex != null && !el.dataset.decorated) {
        decorateObserver.observe(el)
      }
    }
  }

  /**
   * 顶层 DOM 与 DocumentBlockMap 1:1 打锚（token 地图与 render 同序）。
   * 不按 token.map 二次对齐，避免 index 错位导致同步静默失败。
   */
  function tagBlockAnchors(root: HTMLElement, blocks: MarkdownBlock[], fromIndex = 0) {
    const children = [...root.children] as HTMLElement[]
    if (!children.length || !blocks.length) return
    const n = Math.min(children.length, blocks.length)
    for (let i = 0; i < n; i += 1) {
      const b = blocks[i]
      const el = children[i]
      el.dataset.blockIndex = String(fromIndex + i)
      el.dataset.sourceLine = String(b.startLine)
      el.dataset.sourceOffset = String(b.startOffset)
    }
    // 多余顶层节点（装饰插入）挂到最后一块，避免无锚点
    for (let i = n; i < children.length; i += 1) {
      const b = blocks[blocks.length - 1]
      const el = children[i]
      el.dataset.blockIndex = String(fromIndex + blocks.length - 1)
      el.dataset.sourceLine = String(b.startLine)
      el.dataset.sourceOffset = String(b.startOffset)
    }
  }

  function invalidateGeometry() {
    staticGeometryDirty = true
  }

  /** 测量静态预览块几何；结果缓存供滚动帧使用 */
  function ensureStaticGeometry(): typeof staticGeometry {
    if (!blockMap?.blocks.length) {
      staticGeometry = null
      return null
    }
    if (staticGeometry && !staticGeometryDirty) return staticGeometry
    const nodes = dom.preview.querySelectorAll<HTMLElement>('[data-block-index]')
    if (!nodes.length) {
      staticGeometry = null
      return null
    }
    const n = blockMap.blocks.length
    const tops = new Array<number>(n).fill(0)
    const heights = new Array<number>(n).fill(0)
    const seen = new Array<boolean>(n).fill(false)
    const rootTop = dom.preview.getBoundingClientRect().top
    const scrollTop = dom.preview.scrollTop
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i]
      const idx = Number(el.dataset.blockIndex)
      if (!Number.isFinite(idx) || idx < 0 || idx >= n || seen[idx]) continue
      const rect = el.getBoundingClientRect()
      tops[idx] = rect.top - rootTop + scrollTop
      heights[idx] = Math.max(1, rect.height)
      seen[idx] = true
    }
    // 未命中的块：用相邻估算，避免空洞
    let lastTop = 0
    let lastH = 28
    for (let i = 0; i < n; i += 1) {
      if (seen[i]) {
        lastTop = tops[i]
        lastH = heights[i]
      } else {
        tops[i] = lastTop + lastH
        heights[i] = estimateBlockHeight(blockMap.blocks[i])
        lastTop = tops[i]
        lastH = heights[i]
      }
    }
    const prefix = new Array<number>(n + 1)
    prefix[0] = tops[0] ?? 0
    // 用 tops 作为绝对位置；prefix[i]=tops[i] 供 scrollTop 二分
    for (let i = 0; i < n; i += 1) prefix[i] = tops[i]
    prefix[n] = (tops[n - 1] ?? 0) + (heights[n - 1] ?? 0)
    staticGeometry = { tops, heights, prefix }
    staticGeometryDirty = false
    return staticGeometry
  }

  function buildPrefix(heights: number[]) {
    const prefix = new Array<number>(heights.length + 1)
    prefix[0] = 0
    for (let i = 0; i < heights.length; i += 1) prefix[i + 1] = prefix[i] + heights[i]
    return prefix
  }

  function ensureShell() {
    if (shell && shell.mid.isConnected) return shell
    const top = document.createElement('div')
    const mid = document.createElement('div')
    const bottom = document.createElement('div')
    top.className = 'preview-virtual-spacer preview-virtual-top'
    mid.className = 'preview-virtual-window'
    bottom.className = 'preview-virtual-spacer preview-virtual-bottom'
    top.setAttribute('aria-hidden', 'true')
    bottom.setAttribute('aria-hidden', 'true')
    dom.preview.replaceChildren(top, mid, bottom)
    shell = { top, mid, bottom }
    return shell
  }

  function findStartIndex(prefix: number[], scrollTop: number) {
    let lo = 0
    let hi = prefix.length - 2
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (prefix[mid + 1] <= scrollTop) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  function visibleRange(state: VirtualState, scrollTop: number, viewH: number) {
    const startRaw = findStartIndex(state.prefix, Math.max(0, scrollTop))
    const endEdge = scrollTop + viewH
    let endRaw = startRaw
    while (endRaw < state.blocks.length && state.prefix[endRaw] < endEdge) endRaw += 1
    const start = Math.max(0, startRaw - OVERSCAN_BLOCKS)
    const end = Math.min(state.blocks.length, Math.max(endRaw, startRaw + 1) + OVERSCAN_BLOCKS)
    return { start, end }
  }

  /** 虚拟窗口 paint 后实测高度写回；保持当前阅读锚点，避免滚动条飞走 */
  function measureVirtualHeights(
    mid: HTMLElement,
    start: number,
    end: number,
    opts: { preserveScroll?: boolean } = {},
  ) {
    if (!virtual) return false
    const preserve = opts.preserveScroll !== false
    const beforeTop = dom.preview.scrollTop
    // 以视口中部附近的块作锚点
    const anchorIdx = Math.max(
      0,
      Math.min(virtual.blocks.length - 1, findStartIndex(virtual.prefix, beforeTop + 8)),
    )
    const anchorOffsetInBlock = Math.max(0, beforeTop - (virtual.prefix[anchorIdx] ?? 0))

    let changed = false
    const children = [...mid.children] as HTMLElement[]
    for (let i = 0; i < children.length; i += 1) {
      const abs = start + i
      if (abs >= end || abs >= virtual.heights.length) break
      const h = Math.max(8, Math.round(children[i].getBoundingClientRect().height))
      if (Math.abs(h - virtual.heights[abs]) > 1) {
        virtual.heights[abs] = h
        changed = true
      }
    }
    if (changed) {
      virtual.prefix = buildPrefix(virtual.heights)
      virtual.totalHeight = virtual.prefix[virtual.prefix.length - 1]
      if (preserve) {
        const nextTop = Math.max(0, (virtual.prefix[anchorIdx] ?? 0) + anchorOffsetInBlock)
        // 仅在偏差明显时纠正，避免细微抖动
        if (Math.abs(dom.preview.scrollTop - nextTop) > 2) {
          dom.preview.scrollTop = nextTop
        }
      }
    }
    return changed
  }

  function paintVirtualWindow(token: number, force = false) {
    if (!virtual || token !== previewRenderToken) return
    const { top, mid, bottom } = ensureShell()
    const scrollTop = dom.preview.scrollTop
    const viewH = Math.max(dom.preview.clientHeight, 1)
    const { start, end } = visibleRange(virtual, scrollTop, viewH)
    if (!force && start === virtual.start && end === virtual.end && mid.childNodes.length) return

    virtual.start = start
    virtual.end = end
    top.style.height = `${virtual.prefix[start]}px`
    bottom.style.height = `${Math.max(0, virtual.totalHeight - virtual.prefix[end])}px`

    const slice = virtual.blocks.slice(start, end)
    const host = document.createElement('div')
    host.innerHTML = renderMarkdown(slice.map((b) => b.text).join('\n\n'))
    // 图片未加载前也占位，降低高度跳动
    host.querySelectorAll('img').forEach((img) => {
      img.loading = 'lazy'
      img.decoding = 'async'
      if (!img.style.minHeight) img.style.minHeight = '200px'
    })
    mid.replaceChildren(...host.childNodes)
    decorateFragment(mid, token, true)
    tagBlockAnchors(mid, slice, start)
    void resolvePreviewImages(token, mid).then(() => {
      // 图片异步到位后再测高并稳住滚动
      if (!virtual || token !== previewRenderToken) return
      requestAnimationFrame(() => {
        if (!virtual || token !== previewRenderToken) return
        const changed = measureVirtualHeights(mid, start, end, { preserveScroll: true })
        if (changed) {
          top.style.height = `${virtual.prefix[virtual.start]}px`
          bottom.style.height = `${Math.max(0, virtual.totalHeight - virtual.prefix[virtual.end])}px`
          notifyMetrics()
        }
      })
    })

    // 下一帧测高，避免强制同步 layout 拖垮滚动帧
    requestAnimationFrame(() => {
      if (!virtual || token !== previewRenderToken) return
      const changed = measureVirtualHeights(mid, start, end, { preserveScroll: true })
      if (changed) {
        top.style.height = `${virtual.prefix[virtual.start]}px`
        bottom.style.height = `${Math.max(0, virtual.totalHeight - virtual.prefix[virtual.end])}px`
        notifyMetrics()
      }
    })
  }

  function onPreviewScroll() {
    if (!virtualMode || !virtual) return
    if (scrollRaf != null) return
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null
      lastScrollRenderAt = performance.now()
      paintVirtualWindow(previewRenderToken)
    })
  }

  function ensureScrollBinding() {
    if (scrollBound) return
    scrollBound = true
    dom.preview.addEventListener('scroll', onPreviewScroll, { passive: true })
  }

  /**
   * 中等及以下：整篇一次 render（打开更快），token.map + block map 打锚点；
   * 滚动路径零 JS。大中档（light）装饰延后 idle。
   * 热路径：单次 markdown-it parse 同时得到 HTML 与顶层行号。
   */
  function renderStatic(token: number, value: string, light: boolean) {
    virtual = null
    shell = null
    staticGeometry = null
    staticGeometryDirty = true
    const { html, lines } = renderMarkdownWithTopLevelLines(value)
    blockMap = buildDocumentBlockMapFromLines(value, lines)
    const blocks = blockMap.blocks

    if (!blocks.length) {
      dom.preview.replaceChildren()
      notifyMetrics()
      return
    }

    dom.preview.innerHTML = html
    tagBlockAnchors(dom.preview, blocks, 0)
    // 预打全局 table 序号：懒加载按块装饰时，编辑写回仍定位正确表格
    dom.preview.querySelectorAll<HTMLTableElement>('table').forEach((t, i) => {
      t.dataset.tableIndex = String(i)
    })

    // 装饰懒加载：只装饰进入视口的块（含 buffer），避免高密度全量 hljs/表格卡顿
    observeDecorate(token, light)
    // 相对路径本地图 → blob（Word 导入落盘图、md 旁图）
    void resolvePreviewImages(token, dom.preview)

    // 首次粗测几何；装饰会渐进改变块高，滚动同步时按 dirty 重测
    requestAnimationFrame(() => {
      if (token !== previewRenderToken) return
      tagBlockAnchors(dom.preview, blocks, 0)
      ensureStaticGeometry()
      notifyMetrics()
    })
  }

  function renderVirtual(token: number, value: string) {
    ensureScrollBinding()
    staticGeometry = null
    staticGeometryDirty = true
    // 虚拟路径：只要块边界，不做整页 HTML（可视窗口再 renderMarkdown 切片）
    const lines = parseMarkdownTopLevelLines(value)
    blockMap = buildDocumentBlockMapFromLines(value, lines)
    const blocks = blockMap.blocks
    if (!blocks.length) {
      virtual = null
      shell = null
      dom.preview.replaceChildren()
      notifyMetrics()
      return
    }
    const heights = blocks.map((b) => estimateBlockHeight(b))
    const prefix = buildPrefix(heights)
    virtual = {
      blocks,
      heights,
      prefix,
      start: -1,
      end: -1,
      totalHeight: prefix[prefix.length - 1],
    }
    shell = null
    paintVirtualWindow(token, true)
    notifyMetrics()
  }

  /**
   * 预览 DOM 不可见时：只刷新 block map + 模式，跳过 innerHTML/装饰，
   * 避免源码视图或隐藏预览时仍整页渲染。
   */
  function updateMapOnly(value: string) {
    const text = typeof value === 'string' ? value : String(value ?? '')
    // 取消未完成的可见渲染 token，避免隐藏期间异步装饰写回 DOM
    previewRenderToken += 1
    lastRenderedSourceHtml = null
    lastRenderedMarkdown = text
    lastDocChars = text.length
    applyDocMode(text.length)
    syncRawOutput(text)
    previewDomStale = true
    staticGeometry = null
    staticGeometryDirty = true
    const lines = parseMarkdownTopLevelLines(text) || []
    blockMap = buildDocumentBlockMapFromLines(text, lines)
    // 隐藏期间不维护虚拟窗口壳；切回可见时 renderVirtual 重建
    virtual = null
    shell = null
    // 不 notifyMetrics：无 DOM 几何变化，避免滚动同步重测
  }

  function renderPreview(value: string, options: { immediate?: boolean } = {}) {
    const text = typeof value === 'string' ? value : String(value ?? '')
    if (!options.immediate) {
      schedulePreviewRender(text)
      return
    }
    if (previewRenderTimer) {
      clearTimeout(previewRenderTimer)
      previewRenderTimer = null
    }
    if (previewRenderRaf != null) {
      cancelAnimationFrame(previewRenderRaf)
      previewRenderRaf = null
    }
    pendingPreviewValue = null

    const visible = previewVisible()
    const sameContent = lastRenderedMarkdown === text
    if (sameContent && !previewDomStale && dom.preview.childNodes.length > 0) {
      syncRawOutput(text)
      return
    }

    // 预览不可见：只维护 map，等切回预览再补 DOM
    if (!visible) {
      updateMapOnly(text)
      return
    }

    const token = ++previewRenderToken
    lastRenderedSourceHtml = null
    lastRenderedMarkdown = text
    lastDocChars = text.length
    applyDocMode(text.length)
    syncRawOutput(text)
    previewImageObjectUrls.clear()
    previewDomStale = false

    const t0 = performance.now()
    try {
      if (text.length < VIRTUAL_DOC_CHARS) {
        renderStatic(token, text, text.length >= MEDIUM_DOC_CHARS)
      } else {
        renderVirtual(token, text)
      }
    } catch (err) {
      // 预览失败不应阻断打开/导入；保留空预览并可重试
      console.error('[preview] render failed', err)
      try {
        dom.preview.replaceChildren()
      } catch {
        // ignore
      }
    }
    lastRenderCostMs = performance.now() - t0
  }

  /** Office/anydoc 原文预览：直接复用结构化 HTML，保留图片在正文中的位置。 */
  function renderSourceHtml(sourceHtml: string) {
    if (lastRenderedSourceHtml === sourceHtml && dom.preview.childNodes.length > 0) {
      hydrateDocumentImagesLazily(
        dom.preview,
        dom.preview,
        deps.getEmbeddedDocumentImages?.() ?? [],
      )
      notifyMetrics()
      return
    }
    previewRenderToken += 1
    const token = previewRenderToken
    lastRenderedSourceHtml = sourceHtml
    lastRenderedMarkdown = null
    pendingPreviewValue = null
    virtual = null
    shell = null
    invalidateGeometry()
    dom.preview.innerHTML = sanitizeHtml(sourceHtml)
    // Office 预览只读：不给大量表格逐个挂载编辑器事件。
    decorateFragment(dom.preview, token, true)
    void resolvePreviewImages(token, dom.preview).then(() => {
      if (token !== previewRenderToken) return
      requestAnimationFrame(() => notifyMetrics())
    })
    notifyMetrics()
  }

  function previewScrollForViewport(viewport: DocumentViewport): PreviewScrollTarget {
    const f = Math.max(0, Math.min(1, viewport.fraction))
    const index = viewport.index
    if (virtual && virtual.heights.length) {
      return {
        scrollTop: blockProgressToScrollTop(virtual.prefix, virtual.heights, index, f),
        mapped: true,
      }
    }
    const geo = ensureStaticGeometry()
    if (geo && geo.heights.length) {
      const i = Math.max(0, Math.min(index, geo.heights.length - 1))
      return {
        scrollTop: geo.tops[i] + f * geo.heights[i],
        mapped: true,
      }
    }
    return { scrollTop: 0, mapped: false }
  }

  function viewportAtPreviewScroll(scrollTop: number): DocumentViewport | null {
    if (virtual && virtual.heights.length) {
      return scrollTopToBlockProgress(virtual.prefix, virtual.heights, scrollTop)
    }
    const geo = ensureStaticGeometry()
    if (!geo || !geo.heights.length) return null
    // 用 tops 作 prefix 语义：找最后一个 top <= scrollTop
    const y = Math.max(0, scrollTop)
    let lo = 0
    let hi = geo.tops.length - 1
    let idx = 0
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (geo.tops[mid] <= y) {
        idx = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    const h = Math.max(1, geo.heights[idx])
    const fraction = Math.max(0, Math.min(0.999, (y - geo.tops[idx]) / h))
    return { index: idx, fraction }
  }

  function previewScrollForBlock(index: number, fraction: number): PreviewScrollTarget {
    return previewScrollForViewport({ index, fraction })
  }

  function blockProgressAtPreviewScroll(scrollTop: number): DocumentViewport | null {
    return viewportAtPreviewScroll(scrollTop)
  }

  return {
    clearPreviewImageCache,
    schedulePreviewRender,
    flushScheduledPreview,
    renderPreview,
    renderSourceHtml,
    isLargeDocMode: () => false,
    isVirtualMode: () => virtualMode,
    getDocCharCount: () => lastDocChars,
    getBlockMap: () => blockMap,
    previewScrollForViewport,
    viewportAtPreviewScroll,
    previewScrollForBlock,
    blockProgressAtPreviewScroll,
    invalidateGeometry,
  }
}
