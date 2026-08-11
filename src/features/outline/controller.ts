/** 大纲导航：解析标题、列表渲染、跳转与显隐（经 EditorPort） */

import { parseMarkdownOutline, type OutlineHeading } from '../../lib/markdown-outline'
import { canUseNativeEngine, nativeAnalyzeOutline } from '../../lib/native-engine'
import { isOutlineVisiblePref, setOutlineVisiblePref } from '../../core/layout'
import type { EditorPort } from '../editor/editor-port'

export type OutlineDom = {
  outlineToggleBtn: HTMLButtonElement
  outlinePanel: HTMLElement
  outlineList: HTMLElement
  outlineEmpty: HTMLElement
}

export type OutlineDeps = {
  editor: EditorPort
  isSourceModeActive: () => boolean
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  /**
   * 阅读模式（编辑区隐藏）时：把预览滚到对应源码偏移。
   * 返回 true 表示已处理预览侧。
   */
  scrollPreviewToOffset?: (offset: number) => boolean
  /** 是否处于阅读模式 */
  isReadingMode?: () => boolean
}

export type OutlineController = {
  scheduleOutlineRefresh: () => void
  refreshOutline: () => void
  jumpToOutlineHeading: (index: number) => void
  setOutlineVisible: (visible: boolean) => void
  toggleOutline: () => void
  isOutlineVisible: () => boolean
  setup: () => void
}

const OUTLINE_REFRESH_MS = 200
const OUTLINE_REFRESH_LARGE_MS = 400
const OUTLINE_LARGE_CHARS = 40_000
/**
 * 原生大纲阈值：过低会在中档文档每次防抖后 IPC 往返，拖输入体感。
 * 小/中档 TS 解析足够快；大文档再下沉。
 */
const OUTLINE_NATIVE_CHARS = 48_000
const OUTLINE_ACTIVE_SCROLL_MS = 80

export function createOutlineController(dom: OutlineDom, deps: OutlineDeps): OutlineController {
  const editor = deps.editor
  let outlineHeadings: OutlineHeading[] = []
  let outlineActiveIndex = -1
  let outlineRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let outlineActiveTimer: ReturnType<typeof setTimeout> | null = null
  let outlineVisible = false
  let lastOutlineSource: string | null = null
  let outlineRefreshSeq = 0
  let unsubSel: (() => void) | null = null

  function scheduleOutlineRefresh() {
    // 面板隐藏时不算大纲，避免与预览抢主线程
    if (!outlineVisible) {
      if (outlineRefreshTimer) {
        clearTimeout(outlineRefreshTimer)
        outlineRefreshTimer = null
      }
      lastOutlineSource = null
      return
    }
    if (outlineRefreshTimer) clearTimeout(outlineRefreshTimer)
    const delay = editor.getValue().length >= OUTLINE_LARGE_CHARS
      ? OUTLINE_REFRESH_LARGE_MS
      : OUTLINE_REFRESH_MS
    outlineRefreshTimer = setTimeout(() => {
      outlineRefreshTimer = null
      void refreshOutline()
    }, delay)
  }

  function findActiveIndex(caret: number) {
    let active = -1
    for (let i = 0; i < outlineHeadings.length; i += 1) {
      if (outlineHeadings[i].start <= caret) active = i
      else break
    }
    return active
  }

  function paintActiveIndex(nextIndex: number) {
    if (nextIndex === outlineActiveIndex) return
    const prev = outlineActiveIndex
    outlineActiveIndex = nextIndex
    if (prev >= 0) {
      dom.outlineList.querySelector<HTMLElement>(`.outline-item[data-index="${prev}"]`)
        ?.classList.remove('is-active')
    }
    if (nextIndex >= 0) {
      const next = dom.outlineList.querySelector<HTMLElement>(`.outline-item[data-index="${nextIndex}"]`)
      next?.classList.add('is-active')
    }
  }

  function updateOutlineActiveOnly() {
    if (!outlineVisible || !outlineHeadings.length) return
    const caret = editor.getSelection().start
    paintActiveIndex(findActiveIndex(caret))
  }

  function scheduleOutlineActiveUpdate() {
    if (!outlineVisible) return
    if (outlineActiveTimer) clearTimeout(outlineActiveTimer)
    outlineActiveTimer = setTimeout(() => {
      outlineActiveTimer = null
      updateOutlineActiveOnly()
    }, OUTLINE_ACTIVE_SCROLL_MS)
  }

  function paintOutlineList() {
    const caret = editor.getSelection().start
    outlineActiveIndex = findActiveIndex(caret)
    dom.outlineEmpty.hidden = outlineHeadings.length > 0
    const fragment = document.createDocumentFragment()
    outlineHeadings.forEach((heading, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'outline-item'
      button.dataset.level = String(heading.level)
      button.dataset.index = String(index)
      button.setAttribute('role', 'listitem')
      button.title = heading.text
      button.textContent = heading.text
      if (index === outlineActiveIndex) button.classList.add('is-active')
      fragment.append(button)
    })
    dom.outlineList.replaceChildren(fragment)
  }

  async function resolveOutlineHeadings(source: string): Promise<OutlineHeading[]> {
    const useNative =
      canUseNativeEngine() && source.length >= OUTLINE_NATIVE_CHARS
    if (!useNative) return parseMarkdownOutline(source)
    try {
      const headings = await nativeAnalyzeOutline(source)
      return headings.map((h) => ({
        level: h.level,
        text: h.text,
        start: h.start,
        end: h.end,
        line: h.line,
      }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      deps.showToast(`大纲分析失败：${message}`, 'error')
      throw error
    }
  }

  async function refreshOutline() {
    if (!outlineVisible) return
    const source = editor.getValue()
    if (source === lastOutlineSource && outlineHeadings.length >= 0 && dom.outlineList.childElementCount > 0) {
      updateOutlineActiveOnly()
      return
    }
    const seq = ++outlineRefreshSeq
    lastOutlineSource = source
    try {
      const headings = await resolveOutlineHeadings(source)
      if (seq !== outlineRefreshSeq) return
      // 源码在 await 期间可能已变；以当前编辑器为准再比对一次
      if (editor.getValue() !== source) return
      outlineHeadings = headings
      paintOutlineList()
    } catch {
      if (seq !== outlineRefreshSeq) return
      // 桌面原生失败：不静默降级；保留旧列表，清空缓存以便下次重试
      lastOutlineSource = null
    }
  }

  function jumpToOutlineHeading(index: number) {
    const heading = outlineHeadings[index]
    if (!heading) return
    paintActiveIndex(index)
    const reading = deps.isReadingMode?.() ?? false
    if (reading) {
      // 阅读模式：只滚预览锚点
      const ok = deps.scrollPreviewToOffset?.(heading.start)
      if (!ok) {
        // 回退：仍尝试编辑侧（用户退出阅读后位置正确）
        editor.setSelection(heading.start, heading.end, { focus: false, scrollIntoView: false })
        editor.scrollToOffset(heading.start)
      }
      return
    }
    editor.setSelection(heading.start, heading.end, { focus: true, scrollIntoView: false })
    editor.scrollToOffset(heading.start)
    // 分屏时顺带对齐预览（有 bridge 时）
    deps.scrollPreviewToOffset?.(heading.start)
  }

  function setOutlineVisible(visible: boolean) {
    outlineVisible = visible
    dom.outlinePanel.hidden = !visible
    dom.outlineToggleBtn.setAttribute('aria-expanded', String(visible))
    dom.outlineToggleBtn.title = visible ? '隐藏大纲 (Ctrl+Shift+O)' : '显示大纲 (Ctrl+Shift+O)'
    try {
      setOutlineVisiblePref(visible)
    } catch {
      // ignore
    }
    if (visible) void refreshOutline()
  }

  function toggleOutline() {
    if (deps.isSourceModeActive()) {
      deps.showToast('当前为 Word/Excel 原文展示，大纲仅适用于 Markdown', 'info')
      return
    }
    setOutlineVisible(!outlineVisible)
  }

  function setup() {
    dom.outlineToggleBtn.addEventListener('click', () => toggleOutline())
    dom.outlineList.addEventListener('click', (event) => {
      const button = (event.target as Element | null)?.closest<HTMLButtonElement>('.outline-item')
      if (!button) return
      const index = Number(button.dataset.index)
      if (Number.isFinite(index)) jumpToOutlineHeading(index)
    })

    unsubSel = editor.onSelectionChange(() => {
      if (outlineVisible) scheduleOutlineActiveUpdate()
    })
    // 不在 scroll 上更新大纲（长文档掉帧）

    const restoreOutline = isOutlineVisiblePref()
    setOutlineVisible(restoreOutline)
    if (!restoreOutline) void refreshOutline()
    void unsubSel
  }

  return {
    scheduleOutlineRefresh,
    refreshOutline: () => {
      void refreshOutline()
    },
    jumpToOutlineHeading,
    setOutlineVisible,
    toggleOutline,
    isOutlineVisible: () => outlineVisible,
    setup,
  }
}
