/** 查找 / 替换：匹配、CM Decoration 高亮、导航与替换（经 EditorPort） */

import {
  findAllMatches,
  nextMatchIndex,
  replaceAllMatches,
  replaceMatchAt,
  type SearchMatch,
} from '../../lib/markdown-search'
import { canUseNativeEngine, nativeAnalyzeSearch } from '../../lib/native-engine'
import type { EditorPort } from '../editor/editor-port'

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
  /** @deprecated 保留 DOM 兼容；高亮已走 CM Decoration */
  findHighlightLayer: HTMLElement
  replaceOneBtn: HTMLButtonElement
  replaceAllBtn: HTMLButtonElement
}

export type FindDeps = {
  editor: EditorPort
  isSourceModeActive: () => boolean
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  applyEdit: (next: string, start: number, end: number) => void
  /**
   * 单区预览时查找条随 editor-panel 隐藏：打开查找前先露出编辑表面。
   */
  ensureEditorSurfaceForFind?: () => void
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

/** 超大结果集只喂给装饰层附近匹配；计数仍用全量 */
const FIND_DECORATION_CAP = 400
/**
 * 原生搜索阈值：中档字面量查找 TS 很快；过早 IPC 反而增延迟。
 * 大文档或正则再走原生。
 */
const FIND_NATIVE_CHARS = 48_000

export function createFindController(dom: FindDom, deps: FindDeps): FindController {
  const editor = deps.editor
  let findMatches: SearchMatch[] = []
  let findActiveIndex = -1
  let findCaseSensitive = false
  let findUseRegex = false
  let findRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let findRefreshSeq = 0

  function scheduleFindRefresh() {
    if (dom.findReplaceBar.hidden) return
    if (findRefreshTimer) clearTimeout(findRefreshTimer)
    findRefreshTimer = setTimeout(() => {
      findRefreshTimer = null
      void refreshFindMatches({ keepIndex: true })
    }, 160)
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

  function clearFindHighlights() {
    editor.clearFindHighlights()
    // 旧 overlay 清空（兼容残留）
    dom.findHighlightLayer.replaceChildren()
    editor.classList.remove('is-find-active')
  }

  /** CM 装饰同步；不再在 scroll 上重绘 overlay */
  function paintFindHighlights() {
    if (dom.findReplaceBar.hidden || !findMatches.length) {
      clearFindHighlights()
      return
    }
    // 超大匹配集只送附近窗口，避免一次建上万 Range
    let payload = findMatches
    let activeInPayload = findActiveIndex
    if (findMatches.length > FIND_DECORATION_CAP) {
      const sliced = sliceMatchesNearActive(findMatches, findActiveIndex, FIND_DECORATION_CAP)
      payload = sliced.matches
      activeInPayload = sliced.activeIndex
    }
    editor.setFindHighlights(payload, activeInPayload)
    editor.classList.add('is-find-active')
    dom.findHighlightLayer.replaceChildren()
  }

  function scheduleFindHighlightPaint() {
    if (dom.findReplaceBar.hidden) {
      clearFindHighlights()
      return
    }
    // 装饰与文档绑定，无需 rAF 叠层；直接同步
    paintFindHighlights()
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
    if (options.focusEditor !== false) {
      editor.focus({ preventScroll: true })
    }
    editor.setSelection(match.start, match.end, {
      focus: options.focusEditor !== false,
      scrollIntoView: false,
    })
    editor.scrollToOffset(match.start)
    updateFindCount()
    scheduleFindHighlightPaint()
  }

  async function resolveFindMatches(source: string): Promise<SearchMatch[]> {
    const opts = currentFindOptions()
    const useNative = canUseNativeEngine() && source.length >= FIND_NATIVE_CHARS
    if (!useNative) return findAllMatches(source, opts)
    try {
      const matches = await nativeAnalyzeSearch(source, {
        query: opts.query,
        caseSensitive: opts.caseSensitive,
        useRegex: opts.useRegex,
      })
      return matches.map((m) => ({ start: m.start, end: m.end }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      deps.showToast(`查找失败：${message}`, 'error')
      throw error
    }
  }

  async function refreshFindMatches(options: { keepIndex?: boolean; preferOffset?: number } = {}) {
    const previous = findActiveIndex >= 0 ? findMatches[findActiveIndex] : null
    const source = editor.getValue()
    const seq = ++findRefreshSeq
    let nextMatches: SearchMatch[]
    try {
      nextMatches = await resolveFindMatches(source)
    } catch {
      if (seq !== findRefreshSeq) return
      // 桌面原生失败：不静默降级；保留现有高亮
      return
    }
    if (seq !== findRefreshSeq) return
    if (editor.getValue() !== source) return
    findMatches = nextMatches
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
      const caret =
        document.activeElement === dom.findInput || document.activeElement === dom.replaceInput
          ? 0
          : editor.getSelection().start
      findActiveIndex = nextMatchIndex(findMatches, -1, caret)
    }
    if (findActiveIndex < 0) findActiveIndex = 0
    updateFindCount()
    scheduleFindHighlightPaint()
  }

  async function revealCurrentFindMatch(options: { focusEditor?: boolean } = {}) {
    if (findActiveIndex < 0 || findActiveIndex >= findMatches.length) {
      await refreshFindMatches({ keepIndex: false })
    }
    if (findActiveIndex >= 0) selectFindMatch(findActiveIndex, options)
  }

  async function findNext() {
    await refreshFindMatches({ keepIndex: true })
    if (!findMatches.length) {
      updateFindCount()
      return
    }
    const index = findActiveIndex < 0 ? 0 : (findActiveIndex + 1) % findMatches.length
    selectFindMatch(index)
  }

  async function findPrevious() {
    await refreshFindMatches({ keepIndex: true })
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
    // 单区预览时 editor-panel 隐藏，查找条不可见：先切回源码表面
    deps.ensureEditorSurfaceForFind?.()
    const selected = editor.getSelectedText()
    if (selected && !selected.includes('\n') && selected.length < 200) {
      dom.findInput.value = selected
    }
    dom.findReplaceBar.hidden = false
    dom.findOpenBtn.setAttribute('aria-expanded', 'true')
    if (options.replace) setReplaceRowVisible(true)
    void (async () => {
      await refreshFindMatches({ keepIndex: false })
      await revealCurrentFindMatch({ focusEditor: false })
    })()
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
    editor.focus()
  }

  async function replaceCurrentMatch() {
    await refreshFindMatches({ keepIndex: true })
    if (findActiveIndex < 0 || !findMatches.length) {
      deps.showToast('没有可替换的匹配项', 'info')
      return
    }
    const active = findMatches[findActiveIndex]
    const sel = editor.getSelection()
    if (sel.start !== active.start || sel.end !== active.end) {
      selectFindMatch(findActiveIndex)
    }
    const result = replaceMatchAt(editor.getValue(), findMatches, findActiveIndex, dom.replaceInput.value)
    if (!result) return
    deps.applyEdit(result.text, result.selectionStart, result.selectionEnd)
    await refreshFindMatches({ preferOffset: result.selectionEnd })
    if (findMatches.length) selectFindMatch(findActiveIndex < 0 ? 0 : findActiveIndex)
    else updateFindCount()
  }

  async function replaceAllCurrentMatches() {
    await refreshFindMatches({ keepIndex: false })
    if (!findMatches.length) {
      deps.showToast('没有可替换的匹配项', 'info')
      return
    }
    const result = replaceAllMatches(editor.getValue(), findMatches, dom.replaceInput.value)
    deps.applyEdit(result.text, result.selectionStart, result.selectionEnd)
    await refreshFindMatches({ keepIndex: false })
    deps.showToast(`已替换 ${result.replaced} 处`, 'success')
  }

  function setup() {
    dom.findOpenBtn.addEventListener('click', () => {
      if (dom.findReplaceBar.hidden) openFindReplace({ replace: !dom.replaceRow.hidden })
      else closeFindReplace()
    })
    dom.findCloseBtn.addEventListener('click', () => closeFindReplace())
    dom.findNextBtn.addEventListener('click', () => { void findNext() })
    dom.findPrevBtn.addEventListener('click', () => { void findPrevious() })
    dom.replaceOneBtn.addEventListener('click', () => { void replaceCurrentMatch() })
    dom.replaceAllBtn.addEventListener('click', () => { void replaceAllCurrentMatches() })

    dom.findCaseBtn.addEventListener('click', () => {
      findCaseSensitive = !findCaseSensitive
      dom.findCaseBtn.setAttribute('aria-pressed', String(findCaseSensitive))
      void (async () => {
        await refreshFindMatches({ keepIndex: false })
        await revealCurrentFindMatch({ focusEditor: false })
      })()
      dom.findInput.focus()
    })
    dom.findRegexBtn.addEventListener('click', () => {
      findUseRegex = !findUseRegex
      dom.findRegexBtn.setAttribute('aria-pressed', String(findUseRegex))
      void (async () => {
        await refreshFindMatches({ keepIndex: false })
        await revealCurrentFindMatch({ focusEditor: false })
      })()
      dom.findInput.focus()
    })
    dom.findReplaceToggleBtn.addEventListener('click', () => {
      setReplaceRowVisible(dom.replaceRow.hidden)
      if (!dom.replaceRow.hidden) dom.replaceInput.focus()
      else dom.findInput.focus()
    })

    dom.findInput.addEventListener('input', () => {
      void (async () => {
        await refreshFindMatches({ keepIndex: false })
        if (findMatches.length) await revealCurrentFindMatch({ focusEditor: false })
      })()
    })
    dom.findInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        if (event.shiftKey) void findPrevious()
        else void findNext()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        closeFindReplace()
      }
    })
    dom.replaceInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.altKey) {
        event.preventDefault()
        void replaceCurrentMatch()
      } else if (event.key === 'Enter') {
        event.preventDefault()
        void replaceCurrentMatch()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        closeFindReplace()
      }
    })
    for (const btn of [dom.findNextBtn, dom.findPrevBtn, dom.replaceOneBtn, dom.replaceAllBtn]) {
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault()
      })
    }

    // 装饰随文档滚动由 CM 负责，无需 onScroll 重绘
    updateFindCount()
  }

  return {
    scheduleFindRefresh,
    refreshFindMatches: (options) => {
      void refreshFindMatches(options)
    },
    updateFindCount,
    clearFindHighlights,
    scheduleFindHighlightPaint,
    openFindReplace,
    closeFindReplace,
    findNext: () => {
      void findNext()
    },
    findPrevious: () => {
      void findPrevious()
    },
    replaceCurrentMatch: () => {
      void replaceCurrentMatch()
    },
    replaceAllCurrentMatches: () => {
      void replaceAllCurrentMatches()
    },
    setup,
    isOpen: () => !dom.findReplaceBar.hidden,
  }
}

function sliceMatchesNearActive(
  matches: SearchMatch[],
  activeIndex: number,
  cap: number,
): { matches: SearchMatch[]; activeIndex: number } {
  if (matches.length <= cap) return { matches, activeIndex }
  const center = activeIndex >= 0 ? activeIndex : 0
  const half = Math.floor(cap / 2)
  let start = Math.max(0, center - half)
  let end = Math.min(matches.length, start + cap)
  start = Math.max(0, end - cap)
  const slice = matches.slice(start, end)
  const localActive = activeIndex >= start && activeIndex < end ? activeIndex - start : 0
  return { matches: slice, activeIndex: localActive }
}
