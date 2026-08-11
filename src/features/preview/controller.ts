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
import {
  parseMarkdownTopLevelLines,
  renderMarkdown,
  renderMarkdownWithTopLevelLines,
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
import { isRelativeImageSource, imageMimeType } from './images'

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

  function clearPreviewImageCache() {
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
    pendingPreviewValue = value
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
    }, previewDebounceMs(value.length))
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
    const currentFile = deps.getCurrentFile()
    if (!isTauri() || !currentFile) return
    const images = [...root.querySelectorAll<HTMLImageElement>('img[src]')]
    for (const image of images) {
      if (token !== previewRenderToken) return
      const source = image.getAttribute('src') || ''
      if (!isRelativeImageSource(source)) continue
      try {
        const path = await resolveRelativePath(currentFile, decodeURIComponent(source))
        if (token !== previewRenderToken) return
        let url = previewImageCache.get(path)
        if (!url) {
          const bytes = await readFileBytes(path)
          if (token !== previewRenderToken) return
          url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: imageMimeType(source) }))
          previewImageCache.set(path, url)
        }
        if (token === previewRenderToken) {
          image.src = url
          previewImageObjectUrls.add(url)
        }
      } catch {
        // keep original
      }
    }
  }

  function decorateFragment(root: HTMLElement, token: number, light: boolean) {
    // 中等/超大：只加复制按钮，代码保持纯文本，表格只读
    root.querySelectorAll<HTMLPreElement>('pre').forEach((pre) => {
      if (token !== previewRenderToken) return
      if (pre.closest('.code-block')) return
      const code = pre.querySelector<HTMLElement>('code')
      if (!code) return
      const wrapper = document.createElement('div')
      const button = document.createElement('button')
      wrapper.className = 'code-block'
      button.type = 'button'
      button.className = 'code-copy-btn'
      setCodeCopyButtonState(button)
      pre.before(wrapper)
      wrapper.append(pre, button)
      enhanceCodeBlock(code, { plainOnly: light })
    })

    if (light) {
      root.querySelectorAll<HTMLTableElement>('table').forEach((table) => {
        if (table.closest('.preview-table-editor')) return
        const wrapper = document.createElement('div')
        wrapper.className = 'preview-table-editor is-readonly-table'
        table.before(wrapper)
        wrapper.append(table)
      })
      return
    }

    root.querySelectorAll<HTMLTableElement>('table').forEach((table, index) => {
      if (table.closest('.preview-table-editor')) return
      const cells = table.querySelectorAll('th, td').length
      if (cells > 80 || table.rows.length > 30) {
        const wrapper = document.createElement('div')
        wrapper.className = 'preview-table-editor is-readonly-table'
        table.before(wrapper)
        wrapper.append(table)
        return
      }
      deps.enhancePreviewTable(table, index)
    })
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

  /** 虚拟窗口 paint 后实测高度写回，减少估高漂移 */
  function measureVirtualHeights(mid: HTMLElement, start: number, end: number) {
    if (!virtual) return false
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
    mid.replaceChildren(...host.childNodes)
    decorateFragment(mid, token, true)
    tagBlockAnchors(mid, slice, start)
    void resolvePreviewImages(token, mid)

    // 下一帧测高，避免强制同步 layout 拖垮滚动帧
    requestAnimationFrame(() => {
      if (!virtual || token !== previewRenderToken) return
      const changed = measureVirtualHeights(mid, start, end)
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
    const now = performance.now()
    void now
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null
      lastScrollRenderAt = performance.now()
      paintVirtualWindow(previewRenderToken)
    })
    if (performance.now() - lastScrollRenderAt < SCROLL_RENDER_MIN_MS) {
      // already scheduled via rAF
    }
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

    const afterDecorate = () => {
      if (token !== previewRenderToken) return
      tagBlockAnchors(dom.preview, blocks, 0)
      staticGeometryDirty = true
      // 下一帧测几何，避免与 decorate 同步 layout 打架
      requestAnimationFrame(() => {
        if (token !== previewRenderToken) return
        ensureStaticGeometry()
        notifyMetrics()
      })
    }

    if (light) {
      const run = () => {
        if (token !== previewRenderToken) return
        decorateFragment(dom.preview, token, true)
        void resolvePreviewImages(token)
        afterDecorate()
      }
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(run, { timeout: 400 })
      } else {
        setTimeout(run, 0)
      }
      // 先粗测一版，同步立即可用
      requestAnimationFrame(() => {
        if (token !== previewRenderToken) return
        ensureStaticGeometry()
        notifyMetrics()
      })
      return
    }
    decorateFragment(dom.preview, token, false)
    void resolvePreviewImages(token)
    afterDecorate()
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
    // 取消未完成的可见渲染 token，避免隐藏期间异步装饰写回 DOM
    previewRenderToken += 1
    lastRenderedMarkdown = value
    lastDocChars = value.length
    applyDocMode(value.length)
    syncRawOutput(value)
    previewDomStale = true
    staticGeometry = null
    staticGeometryDirty = true
    const lines = parseMarkdownTopLevelLines(value)
    blockMap = buildDocumentBlockMapFromLines(value, lines)
    // 隐藏期间不维护虚拟窗口壳；切回可见时 renderVirtual 重建
    virtual = null
    shell = null
    // 不 notifyMetrics：无 DOM 几何变化，避免滚动同步重测
  }

  function renderPreview(value: string, options: { immediate?: boolean } = {}) {
    if (!options.immediate) {
      schedulePreviewRender(value)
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
    const sameContent = lastRenderedMarkdown === value
    if (sameContent && !previewDomStale && dom.preview.childNodes.length > 0) {
      syncRawOutput(value)
      return
    }

    // 预览不可见：只维护 map，等切回预览再补 DOM
    if (!visible) {
      updateMapOnly(value)
      return
    }

    const token = ++previewRenderToken
    lastRenderedMarkdown = value
    lastDocChars = value.length
    applyDocMode(value.length)
    syncRawOutput(value)
    previewImageObjectUrls.clear()
    previewDomStale = false

    const t0 = performance.now()
    if (value.length < VIRTUAL_DOC_CHARS) {
      renderStatic(token, value, value.length >= MEDIUM_DOC_CHARS)
    } else {
      renderVirtual(token, value)
    }
    lastRenderCostMs = performance.now() - t0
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
