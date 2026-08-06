/** 查找 / 替换：匹配、高亮、导航与替换 */

import {
  findAllMatches,
  nextMatchIndex,
  replaceAllMatches,
  replaceMatchAt,
  type SearchMatch,
} from '../../lib/markdown-search'

export type FindDom = {
  findReplaceBar: HTMLElement
  findInput: HTMLInputElement
  replaceInput: HTMLInputElement
  replaceRow: HTMLElement
  findCountEl: HTMLElement
  findPrevBtn: HTMLButtonElement
  findNextBtn: HTMLButtonElement
  findCaseBtn: HTMLButtonElement
  findRegexBtn: HTMLButtonElement
  findReplaceToggleBtn: HTMLButtonElement
  findCloseBtn: HTMLButtonElement
  findOpenBtn: HTMLButtonElement
  findHighlightLayer: HTMLElement
  replaceOneBtn: HTMLButtonElement
  replaceAllBtn: HTMLButtonElement
}

export type FindDeps = {
  editor: HTMLTextAreaElement
  isSourceModeActive: () => boolean
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  applyEdit: (next: string, start: number, end: number) => void
}

export type FindController = {
  scheduleFindRefresh: () => void
  refreshFindMatches: (options?: { keepIndex?: boolean; preferOffset?: number }) => void
  updateFindCount: () => void
  clearFindHighlights: () => void
  scheduleFindHighlightPaint: () => void
  openFindReplace: (options?: { replace?: boolean }) => void
  closeFindReplace: () => void
  findNext: () => void
  findPrevious: () => void
  replaceCurrentMatch: () => void
  replaceAllCurrentMatches: () => void
  setup: () => void
  isOpen: () => boolean
}

const FIND_MIRROR_PROPS = [
  'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'textTransform',
  'lineHeight', 'tabSize', 'wordBreak', 'overflowWrap', 'whiteSpace',
] as const

export function createFindController(dom: FindDom, deps: FindDeps): FindController {
  let findMatches: SearchMatch[] = []
  let findActiveIndex = -1
  let findCaseSensitive = false
  let findUseRegex = false
  let findRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let findHighlightRaf: number | null = null
  let findMirrorEl: HTMLDivElement | null = null

  function scheduleFindRefresh() {
    if (findRefreshTimer) clearTimeout(findRefreshTimer)
    findRefreshTimer = setTimeout(() => {
      findRefreshTimer = null
      refreshFindMatches({ keepIndex: true })
    }, 120)
  }

  function currentFindOptions() {
    return {
      query: dom.findInput.value,
      caseSensitive: findCaseSensitive,
      useRegex: findUseRegex,
    }
  }

  function updateFindCount() {
    if (!dom.findInput.value) {
      dom.findCountEl.textContent = '0/0'
      dom.findCountEl.classList.remove('is-empty')
      return
    }
    if (!findMatches.length) {
      dom.findCountEl.textContent = '0/0'
      dom.findCountEl.classList.add('is-empty')
      return
    }
    dom.findCountEl.classList.remove('is-empty')
    dom.findCountEl.textContent = `${findActiveIndex + 1}/${findMatches.length}`
  }

  function ensureFindMirror() {
    if (findMirrorEl) return findMirrorEl
    const mirror = document.createElement('div')
    mirror.setAttribute('aria-hidden', 'true')
    mirror.style.position = 'absolute'
    mirror.style.visibility = 'hidden'
    mirror.style.pointerEvents = 'none'
    mirror.style.top = '0'
    mirror.style.left = '-99999px'
    mirror.style.height = 'auto'
    mirror.style.overflow = 'hidden'
    mirror.style.whiteSpace = 'pre-wrap'
    mirror.style.wordWrap = 'break-word'
    mirror.style.overflowWrap = 'anywhere'
    document.body.append(mirror)
    findMirrorEl = mirror
    return mirror
  }

  function syncFindMirrorStyles(mirror: HTMLDivElement) {
    const style = getComputedStyle(deps.editor)
    for (const prop of FIND_MIRROR_PROPS) mirror.style[prop] = style[prop]
    mirror.style.width = `${deps.editor.clientWidth}px`
  }

  function measureEditorOffsets(offsets: number[]): Array<{ top: number; left: number; height: number }> {
    const value = deps.editor.value
    const unique = [...new Set(offsets.map((n) => Math.max(0, Math.min(n, value.length))))].sort((a, b) => a - b)
    if (!unique.length) return []

    const mirror = ensureFindMirror()
    syncFindMirrorStyles(mirror)
    mirror.replaceChildren()

    const markers = new Map<number, HTMLSpanElement>()
    let cursor = 0
    for (const offset of unique) {
      if (offset > cursor) mirror.append(document.createTextNode(value.slice(cursor, offset)))
      const marker = document.createElement('span')
      marker.textContent = '\u200b'
      mirror.append(marker)
      markers.set(offset, marker)
      cursor = offset
    }
    if (cursor < value.length) {
      mirror.append(document.createTextNode(value.slice(cursor, Math.min(value.length, cursor + 80))))
    } else {
      mirror.append(document.createTextNode('.'))
    }

    const style = getComputedStyle(deps.editor)
    const fallbackHeight = Number.parseFloat(style.lineHeight) || 24
    const byOffset = new Map<number, { top: number; left: number; height: number }>()
    for (const offset of unique) {
      const marker = markers.get(offset)!
      byOffset.set(offset, {
        top: marker.offsetTop,
        left: marker.offsetLeft,
        height: marker.offsetHeight || fallbackHeight,
      })
    }
    return offsets.map((offset) => {
      const clamped = Math.max(0, Math.min(offset, value.length))
      return byOffset.get(clamped) || { top: 0, left: 0, height: fallbackHeight }
    })
  }

  function scrollEditorToOffset(offset: number) {
    const [point] = measureEditorOffsets([offset])
    if (!point) return
    const style = getComputedStyle(deps.editor)
    const paddingTop = Number.parseFloat(style.paddingTop) || 0
    const view = deps.editor.clientHeight
    const desired = point.top - paddingTop - Math.max(24, view * 0.3 - point.height / 2)
    const maxScroll = Math.max(0, deps.editor.scrollHeight - view)
    deps.editor.scrollTop = Math.max(0, Math.min(desired, maxScroll))
  }

  function clearFindHighlights() {
    if (findHighlightRaf != null) {
      cancelAnimationFrame(findHighlightRaf)
      findHighlightRaf = null
    }
    dom.findHighlightLayer.replaceChildren()
    deps.editor.classList.remove('is-find-active')
  }

  function scheduleFindHighlightPaint() {
    if (dom.findReplaceBar.hidden) {
      clearFindHighlights()
      return
    }
    if (findHighlightRaf != null) cancelAnimationFrame(findHighlightRaf)
    findHighlightRaf = requestAnimationFrame(() => {
      findHighlightRaf = null
      paintFindHighlights()
    })
  }

  /** 在编辑器下方绘制琥珀色查找高亮；当前匹配更亮 */
  function paintFindHighlights() {
    if (dom.findReplaceBar.hidden || !findMatches.length || findActiveIndex < 0) {
      clearFindHighlights()
      return
    }

    deps.editor.classList.add('is-find-active')
    const scrollTop = deps.editor.scrollTop
    const scrollLeft = deps.editor.scrollLeft
    const viewTop = scrollTop
    const viewBottom = scrollTop + deps.editor.clientHeight
    const active = findMatches[findActiveIndex]
    // 优先画当前匹配 + 视口附近匹配，避免超长文档一次塞太多节点
    const nearby = findMatches
      .map((match, index) => ({ match, index }))
      .filter(({ match, index }) => {
        if (index === findActiveIndex) return true
        const ratio = match.start / Math.max(1, deps.editor.value.length)
        const approxTop = ratio * deps.editor.scrollHeight
        return approxTop >= viewTop - 800 && approxTop <= viewBottom + 800
      })
      .slice(0, 80)

    if (active && !nearby.some((item) => item.index === findActiveIndex)) {
      nearby.unshift({ match: active, index: findActiveIndex })
    }

    const points = measureEditorOffsets(nearby.flatMap(({ match }) => [match.start, match.end]))
    const fragment = document.createDocumentFragment()
    nearby.forEach(({ match, index }, i) => {
      const start = points[i * 2]
      const end = points[i * 2 + 1]
      if (!start || !end) return
      const top = start.top - scrollTop
      const left = Math.min(start.left, end.left) - scrollLeft
      const sameLine = Math.abs(end.top - start.top) < start.height * 0.6
      const width = sameLine
        ? Math.max(12, Math.abs(end.left - start.left))
        : Math.max(12, deps.editor.clientWidth - left - 12)
      const height = sameLine ? Math.max(start.height, end.height) : start.height
      if (top + height < -48 || top > deps.editor.clientHeight + 48) return
      if (index !== findActiveIndex && (top + height < 0 || top > deps.editor.clientHeight)) return

      const mark = document.createElement('span')
      mark.className = index === findActiveIndex ? 'find-highlight is-current' : 'find-highlight'
      mark.style.top = `${top}px`
      mark.style.left = `${left}px`
      mark.style.width = `${width}px`
      mark.style.height = `${height}px`
      fragment.append(mark)
    })

    dom.findHighlightLayer.replaceChildren(fragment)
  }

  function selectFindMatch(index: number, options: { focusEditor?: boolean } = {}) {
    if (!findMatches.length) {
      findActiveIndex = -1
      updateFindCount()
      clearFindHighlights()
      return
    }
    const normalized = ((index % findMatches.length) + findMatches.length) % findMatches.length
    findActiveIndex = normalized
    const match = findMatches[normalized]
    // 查找框输入过程中不抢焦点；仍设置选区 + 滚动 + 高亮层
    if (options.focusEditor !== false) {
      deps.editor.focus({ preventScroll: true })
    }
    try {
      deps.editor.setSelectionRange(match.start, match.end)
    } catch {
      // ignore
    }
    scrollEditorToOffset(match.start)
    updateFindCount()
    scheduleFindHighlightPaint()
  }

  function refreshFindMatches(options: { keepIndex?: boolean; preferOffset?: number } = {}) {
    const previous = findActiveIndex >= 0 ? findMatches[findActiveIndex] : null
    findMatches = findAllMatches(deps.editor.value, currentFindOptions())
    if (!findMatches.length) {
      findActiveIndex = -1
      updateFindCount()
      clearFindHighlights()
      return
    }

    if (typeof options.preferOffset === 'number') {
      findActiveIndex = nextMatchIndex(findMatches, findActiveIndex, options.preferOffset)
    } else if (options.keepIndex && previous) {
      const still = findMatches.findIndex((item) => item.start === previous.start && item.end === previous.end)
      if (still >= 0) findActiveIndex = still
      else findActiveIndex = nextMatchIndex(findMatches, findActiveIndex, previous.start)
    } else {
      // 在查找框输入时，从文档开头找首个匹配，体验更稳定
      const caret = document.activeElement === dom.findInput || document.activeElement === dom.replaceInput
        ? 0
        : (deps.editor.selectionStart ?? 0)
      findActiveIndex = nextMatchIndex(findMatches, -1, caret)
    }
    if (findActiveIndex < 0) findActiveIndex = 0
    updateFindCount()
    scheduleFindHighlightPaint()
  }

  function revealCurrentFindMatch(options: { focusEditor?: boolean } = {}) {
    if (findActiveIndex < 0 || findActiveIndex >= findMatches.length) {
      refreshFindMatches({ keepIndex: false })
    }
    if (findActiveIndex >= 0) selectFindMatch(findActiveIndex, options)
  }

  function findNext() {
    refreshFindMatches({ keepIndex: true })
    if (!findMatches.length) {
      updateFindCount()
      return
    }
    // 以活动匹配序号推进，避免焦点在查找框时 selection 未更新导致“卡住”
    const index = findActiveIndex < 0 ? 0 : (findActiveIndex + 1) % findMatches.length
    selectFindMatch(index)
  }

  function findPrevious() {
    refreshFindMatches({ keepIndex: true })
    if (!findMatches.length) {
      updateFindCount()
      return
    }
    const index = findActiveIndex <= 0 ? findMatches.length - 1 : findActiveIndex - 1
    selectFindMatch(index)
  }

  function setReplaceRowVisible(visible: boolean) {
    dom.replaceRow.hidden = !visible
    dom.findReplaceToggleBtn.setAttribute('aria-pressed', String(visible))
    dom.findReplaceToggleBtn.title = visible ? '收起替换' : '展开替换'
  }

  function openFindReplace(options: { replace?: boolean } = {}) {
    if (deps.isSourceModeActive()) {
      deps.showToast('当前为 Word/Excel 原文展示，查找仅适用于 Markdown', 'info')
      return
    }
    const selected = deps.editor.value.slice(deps.editor.selectionStart ?? 0, deps.editor.selectionEnd ?? 0)
    if (selected && !selected.includes('\n') && selected.length < 200) {
      dom.findInput.value = selected
    }
    dom.findReplaceBar.hidden = false
    dom.findOpenBtn.setAttribute('aria-expanded', 'true')
    if (options.replace) setReplaceRowVisible(true)
    refreshFindMatches({ keepIndex: false })
    // 打开时只在编辑器里高亮匹配，焦点留在查找框
    revealCurrentFindMatch({ focusEditor: false })
    dom.findInput.focus()
    dom.findInput.select()
  }

  function closeFindReplace() {
    dom.findReplaceBar.hidden = true
    dom.findOpenBtn.setAttribute('aria-expanded', 'false')
    findMatches = []
    findActiveIndex = -1
    updateFindCount()
    clearFindHighlights()
    deps.editor.focus()
  }

  function replaceCurrentMatch() {
    refreshFindMatches({ keepIndex: true })
    if (findActiveIndex < 0 || !findMatches.length) {
      deps.showToast('没有可替换的匹配项', 'info')
      return
    }
    // 若当前选区不是活动匹配，先跳到匹配再替换
    const active = findMatches[findActiveIndex]
    const selStart = deps.editor.selectionStart ?? 0
    const selEnd = deps.editor.selectionEnd ?? 0
    if (selStart !== active.start || selEnd !== active.end) {
      selectFindMatch(findActiveIndex)
    }
    const result = replaceMatchAt(deps.editor.value, findMatches, findActiveIndex, dom.replaceInput.value)
    if (!result) return
    deps.applyEdit(result.text, result.selectionStart, result.selectionEnd)
    refreshFindMatches({ preferOffset: result.selectionEnd })
    if (findMatches.length) selectFindMatch(findActiveIndex < 0 ? 0 : findActiveIndex)
    else updateFindCount()
  }

  function replaceAllCurrentMatches() {
    refreshFindMatches({ keepIndex: false })
    if (!findMatches.length) {
      deps.showToast('没有可替换的匹配项', 'info')
      return
    }
    const result = replaceAllMatches(deps.editor.value, findMatches, dom.replaceInput.value)
    deps.applyEdit(result.text, result.selectionStart, result.selectionEnd)
    refreshFindMatches({ keepIndex: false })
    deps.showToast(`已替换 ${result.replaced} 处`, 'success')
  }

  function setup() {
    dom.findOpenBtn.addEventListener('click', () => {
      if (dom.findReplaceBar.hidden) openFindReplace({ replace: !dom.replaceRow.hidden })
      else closeFindReplace()
    })
    dom.findCloseBtn.addEventListener('click', () => closeFindReplace())
    dom.findNextBtn.addEventListener('click', () => findNext())
    dom.findPrevBtn.addEventListener('click', () => findPrevious())
    dom.replaceOneBtn.addEventListener('click', () => replaceCurrentMatch())
    dom.replaceAllBtn.addEventListener('click', () => replaceAllCurrentMatches())

    dom.findCaseBtn.addEventListener('click', () => {
      findCaseSensitive = !findCaseSensitive
      dom.findCaseBtn.setAttribute('aria-pressed', String(findCaseSensitive))
      refreshFindMatches({ keepIndex: false })
      revealCurrentFindMatch({ focusEditor: false })
      dom.findInput.focus()
    })
    dom.findRegexBtn.addEventListener('click', () => {
      findUseRegex = !findUseRegex
      dom.findRegexBtn.setAttribute('aria-pressed', String(findUseRegex))
      refreshFindMatches({ keepIndex: false })
      revealCurrentFindMatch({ focusEditor: false })
      dom.findInput.focus()
    })
    dom.findReplaceToggleBtn.addEventListener('click', () => {
      setReplaceRowVisible(dom.replaceRow.hidden)
      if (!dom.replaceRow.hidden) dom.replaceInput.focus()
      else dom.findInput.focus()
    })

    dom.findInput.addEventListener('input', () => {
      // 输入时立即刷新并滚动到当前匹配，但不抢走查找框焦点
      refreshFindMatches({ keepIndex: false })
      if (findMatches.length) revealCurrentFindMatch({ focusEditor: false })
    })
    dom.findInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        if (event.shiftKey) findPrevious()
        else findNext()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        closeFindReplace()
      }
    })
    dom.replaceInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.altKey) {
        event.preventDefault()
        replaceCurrentMatch()
      } else if (event.key === 'Enter') {
        event.preventDefault()
        replaceCurrentMatch()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        closeFindReplace()
      }
    })
    // 按钮 mousedown 时先 preventDefault，避免焦点从查找框跳到按钮导致后续定位抖动
    for (const btn of [dom.findNextBtn, dom.findPrevBtn, dom.replaceOneBtn, dom.replaceAllBtn]) {
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault()
      })
    }

    deps.editor.addEventListener('scroll', () => {
      if (!dom.findReplaceBar.hidden) scheduleFindHighlightPaint()
    })
    window.addEventListener('resize', () => {
      if (!dom.findReplaceBar.hidden) scheduleFindHighlightPaint()
    })

    updateFindCount()
  }

  return {
    scheduleFindRefresh,
    refreshFindMatches,
    updateFindCount,
    clearFindHighlights,
    scheduleFindHighlightPaint,
    openFindReplace,
    closeFindReplace,
    findNext,
    findPrevious,
    replaceCurrentMatch,
    replaceAllCurrentMatches,
    setup,
    isOpen: () => !dom.findReplaceBar.hidden,
  }
}
