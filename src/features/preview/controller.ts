/**
 * 预览渲染
 *
 * 小文档：全量渲染（体验不变）
 * 大文档：可视窗口虚拟预览（只渲染屏幕附近块）—— 借鉴 VS Code / 虚拟列表成功实践
 */

import { isTauri } from '@tauri-apps/api/core'
import {
  HUGE_MARKDOWN_CHARS,
  LARGE_MARKDOWN_CHARS,
  renderMarkdown,
} from '../../lib/markdown'
import {
  estimateBlockHeight,
  splitMarkdownBlocks,
  type MarkdownBlock,
} from '../../lib/markdown-blocks'
import {
  enhanceCodeBlock,
  setCodeCopyButtonState,
} from '../../lib/code-highlight'
import { readFileBytes, resolveRelativePath } from '../../services/fs'
import { isRelativeImageSource, imageMimeType } from './images'

const PREVIEW_DEBOUNCE_MS = 100
const PREVIEW_DEBOUNCE_LARGE_MS = 500
const PREVIEW_DEBOUNCE_HUGE_MS = 1000
/** 可视区上下额外保留的块数 */
const OVERSCAN_BLOCKS = 4
/** 滚动后合并重绘的 rAF 节流 */
const SCROLL_RENDER_MIN_MS = 32

export type PreviewDom = {
  preview: HTMLElement
  rawOutput: HTMLElement
}

export type PreviewDeps = {
  getCurrentFile: () => string | null
  enhancePreviewTable: (table: HTMLTableElement, tableIndex: number) => void
}

export type PreviewController = {
  clearPreviewImageCache: () => void
  schedulePreviewRender: (value: string) => void
  flushScheduledPreview: () => void
  renderPreview: (value: string, options?: { immediate?: boolean }) => void
  isLargeDocMode: () => boolean
  getDocCharCount: () => number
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
  let largeDocMode = false
  let virtual: VirtualState | null = null
  let scrollBound = false
  let lastScrollRenderAt = 0
  let shell: {
    top: HTMLElement
    mid: HTMLElement
    bottom: HTMLElement
  } | null = null

  function clearPreviewImageCache() {
    previewImageCache.forEach((url) => URL.revokeObjectURL(url))
    previewImageCache.clear()
    previewImageObjectUrls.forEach((url) => URL.revokeObjectURL(url))
    previewImageObjectUrls.clear()
  }

  function previewDebounceMs(length: number) {
    if (length >= HUGE_MARKDOWN_CHARS) return PREVIEW_DEBOUNCE_HUGE_MS
    if (length >= LARGE_MARKDOWN_CHARS) return PREVIEW_DEBOUNCE_LARGE_MS
    return PREVIEW_DEBOUNCE_MS
  }

  function setLargeDocMode(enabled: boolean) {
    largeDocMode = enabled
    dom.preview.classList.toggle('is-large-doc', enabled)
    document.documentElement.dataset.largeDoc = enabled ? '1' : '0'
  }

  function syncRawOutput(value: string) {
    if (dom.rawOutput.hidden) return
    if (dom.rawOutput.textContent === value) return
    dom.rawOutput.textContent = value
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
        if (token === previewRenderToken && (root === dom.preview ? dom.preview.contains(image) : true)) {
          image.src = url
          previewImageObjectUrls.add(url)
        }
      } catch {
        // keep original
      }
    }
  }

  function decorateFragment(root: HTMLElement, token: number, plainOnly: boolean) {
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
      enhanceCodeBlock(code, { plainOnly })
    })

    if (plainOnly) {
      // 大文档：表格只读，不挂编辑监听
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
      if (cells > 100 || table.rows.length > 36) {
        const wrapper = document.createElement('div')
        wrapper.className = 'preview-table-editor is-readonly-table'
        table.before(wrapper)
        wrapper.append(table)
        return
      }
      deps.enhancePreviewTable(table, index)
    })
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
    // 二分：第一个 prefix[i+1] > scrollTop 的 i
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

  function paintVirtualWindow(token: number, force = false) {
    if (!virtual || token !== previewRenderToken) return
    const { top, mid, bottom } = ensureShell()
    const scrollTop = dom.preview.scrollTop
    const viewH = Math.max(dom.preview.clientHeight, 1)
    const { start, end } = visibleRange(virtual, scrollTop, viewH)
    if (!force && start === virtual.start && end === virtual.end && mid.childNodes.length) return

    virtual.start = start
    virtual.end = end
    const topH = virtual.prefix[start]
    const bottomH = virtual.totalHeight - virtual.prefix[end]
    top.style.height = `${topH}px`
    bottom.style.height = `${Math.max(0, bottomH)}px`

    const frag = document.createDocumentFragment()
    const host = document.createElement('div')
    // 合并渲染可见块，减少 markdown-it 调用次数
    const slice = virtual.blocks.slice(start, end).map((b) => b.text).join('\n\n')
    host.innerHTML = renderMarkdown(slice)
    while (host.firstChild) frag.append(host.firstChild)
    mid.replaceChildren(frag)
    decorateFragment(mid, token, true)
    void resolvePreviewImages(token, mid)

    // 实测高度回写，下次滚动更准（不强制同步 layout 风暴：下一帧量）
    requestAnimationFrame(() => {
      if (!virtual || token !== previewRenderToken) return
      const kids = [...mid.children] as HTMLElement[]
      // 子节点数可能因 markdown 合并块与 DOM 不完全 1:1；用 mid 总高均摊修正
      if (end > start) {
        const measured = mid.scrollHeight
        const estimated = virtual.prefix[end] - virtual.prefix[start]
        if (measured > 0 && Math.abs(measured - estimated) > 24) {
          const avg = measured / (end - start)
          for (let i = start; i < end; i += 1) {
            // 向实测靠拢，保留单块下限
            virtual.heights[i] = Math.max(24, Math.round(avg * 0.35 + virtual.heights[i] * 0.65))
          }
          // 若 DOM 子项与块数接近，优先用各子项高度
          if (kids.length === end - start) {
            kids.forEach((el, i) => {
              const h = el.offsetHeight
              if (h > 0) virtual!.heights[start + i] = Math.max(24, h + 12)
            })
          }
          virtual.prefix = buildPrefix(virtual.heights)
          virtual.totalHeight = virtual.prefix[virtual.prefix.length - 1]
          top.style.height = `${virtual.prefix[virtual.start]}px`
          bottom.style.height = `${Math.max(0, virtual.totalHeight - virtual.prefix[virtual.end])}px`
        }
      }
    })
  }

  function onPreviewScroll() {
    if (!largeDocMode || !virtual) return
    const now = performance.now()
    if (scrollRaf != null) return
    if (now - lastScrollRenderAt < SCROLL_RENDER_MIN_MS) {
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null
        lastScrollRenderAt = performance.now()
        paintVirtualWindow(previewRenderToken)
      })
      return
    }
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

  function renderSmallDoc(token: number, value: string) {
    virtual = null
    shell = null
    dom.preview.innerHTML = renderMarkdown(value)
    decorateFragment(dom.preview, token, false)
    void resolvePreviewImages(token)
  }

  function renderLargeDoc(token: number, value: string) {
    ensureScrollBinding()
    const blocks = splitMarkdownBlocks(value)
    if (!blocks.length) {
      virtual = null
      shell = null
      dom.preview.replaceChildren()
      return
    }

    // 占位提示：首帧极轻，随后立刻画窗口
    if (blocks.length > 80) {
      dom.preview.innerHTML = '<p class="preview-large-hint">大文档预览模式：仅渲染可见区域…</p>'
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
    // 保持当前滚动位置（若用户已在滚）
    paintVirtualWindow(token, true)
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

    // 内容相同：跳过重解析；虚拟模式仅在需要时由滚动触发重绘
    if (lastRenderedMarkdown === value && dom.preview.childNodes.length > 0) {
      syncRawOutput(value)
      return
    }

    const token = ++previewRenderToken
    lastRenderedMarkdown = value
    lastDocChars = value.length
    const isLarge = value.length >= LARGE_MARKDOWN_CHARS
    setLargeDocMode(isLarge)
    syncRawOutput(value)
    previewImageObjectUrls.clear()

    if (!isLarge) {
      renderSmallDoc(token, value)
      return
    }

    // 大文档：切块 + 虚拟窗口（DOM 节点数与文档长度脱钩）
    renderLargeDoc(token, value)
  }

  return {
    clearPreviewImageCache,
    schedulePreviewRender,
    flushScheduledPreview,
    renderPreview,
    isLargeDocMode: () => largeDocMode,
    getDocCharCount: () => lastDocChars,
  }
}
