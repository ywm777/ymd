/** 大纲导航：解析标题、列表渲染、跳转与显隐 */

import { parseMarkdownOutline, type OutlineHeading } from '../../lib/markdown-outline'
import { isOutlineVisiblePref, setOutlineVisiblePref } from '../../core/layout'

export type OutlineDom = {
  outlineToggleBtn: HTMLButtonElement
  outlinePanel: HTMLElement
  outlineList: HTMLElement
  outlineEmpty: HTMLElement
}

export type OutlineDeps = {
  editor: HTMLTextAreaElement
  isSourceModeActive: () => boolean
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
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

const OUTLINE_REFRESH_MS = 160
const OUTLINE_REFRESH_LARGE_MS = 320
const OUTLINE_LARGE_CHARS = 40_000
const OUTLINE_ACTIVE_SCROLL_MS = 80

export function createOutlineController(dom: OutlineDom, deps: OutlineDeps): OutlineController {
  let outlineHeadings: OutlineHeading[] = []
  let outlineActiveIndex = -1
  let outlineRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let outlineActiveTimer: ReturnType<typeof setTimeout> | null = null
  let outlineVisible = false
  let lastOutlineSource: string | null = null

  function scheduleOutlineRefresh() {
    if (outlineRefreshTimer) clearTimeout(outlineRefreshTimer)
    const delay = deps.editor.value.length >= OUTLINE_LARGE_CHARS
      ? OUTLINE_REFRESH_LARGE_MS
      : OUTLINE_REFRESH_MS
    outlineRefreshTimer = setTimeout(() => {
      outlineRefreshTimer = null
      refreshOutline()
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

  /** 仅根据光标/滚动位置更新高亮，不重解析全文 */
  function updateOutlineActiveOnly() {
    if (!outlineVisible || !outlineHeadings.length) return
    const caret = deps.editor.selectionStart ?? 0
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

  function refreshOutline() {
    const source = deps.editor.value
    // 正文未变时只刷新活动项，避免滚动/点击触发全量重建
    if (source === lastOutlineSource && outlineHeadings.length >= 0 && dom.outlineList.childElementCount > 0) {
      updateOutlineActiveOnly()
      return
    }
    lastOutlineSource = source
    outlineHeadings = parseMarkdownOutline(source)
    const caret = deps.editor.selectionStart ?? 0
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

  function jumpToOutlineHeading(index: number) {
    const heading = outlineHeadings[index]
    if (!heading) return
    paintActiveIndex(index)
    deps.editor.focus()
    deps.editor.setSelectionRange(heading.start, heading.end)
    // 把选中行滚到编辑区中部附近
    const lineHeight = Number.parseFloat(getComputedStyle(deps.editor).lineHeight) || 24
    const approxTop = heading.line * lineHeight - deps.editor.clientHeight * 0.3
    deps.editor.scrollTop = Math.max(0, approxTop)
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
    // 展开时强制用当前编辑器内容重算，避免空白/过期列表
    if (visible) {
      if (outlineRefreshTimer) {
        clearTimeout(outlineRefreshTimer)
        outlineRefreshTimer = null
      }
      lastOutlineSource = null
      refreshOutline()
    }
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

    deps.editor.addEventListener('keyup', () => {
      if (outlineVisible) scheduleOutlineActiveUpdate()
    })
    deps.editor.addEventListener('click', () => {
      if (outlineVisible) scheduleOutlineActiveUpdate()
    })
    // 滚动只更新活动高亮，绝不重解析大文件
    deps.editor.addEventListener('scroll', () => {
      if (outlineVisible) scheduleOutlineActiveUpdate()
    }, { passive: true })

    // 默认隐藏大纲；仅当用户曾展开并写入 false 时恢复显示
    const restoreOutline = isOutlineVisiblePref()
    setOutlineVisible(restoreOutline)
    // 即使默认隐藏也先解析一次，打开面板时立刻有内容
    if (!restoreOutline) refreshOutline()
  }

  return {
    scheduleOutlineRefresh,
    refreshOutline,
    jumpToOutlineHeading,
    setOutlineVisible,
    toggleOutline,
    isOutlineVisible: () => outlineVisible,
    setup,
  }
}
