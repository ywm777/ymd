/**
 * CodeMirror 6 实现的 EditorPort。
 * 文档真源为 EditorState.doc；特性层只经本端口读写。
 */

import {
  EditorView,
  keymap,
  lineNumbers,
  gutters,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  rectangularSelection,
  crosshairCursor,
  Decoration,
  type DecorationSet,
} from '@codemirror/view'
import {
  EditorState,
  EditorSelection,
  Transaction,
  StateEffect,
  StateField,
  Compartment,
  type Extension,
  type Range,
} from '@codemirror/state'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { bracketMatching, indentOnInput } from '@codemirror/language'
import type {
  EditorCoords,
  EditorDisplayPreferences,
  EditorKeyHandlers,
  EditorPort,
  EditorSelection as PortSelection,
  SetValueOptions,
} from './editor-port'

export type CreateCm6EditorPortOptions = {
  parent: HTMLElement
  doc?: string
  keyHandlers?: EditorKeyHandlers
}

/** 查找装饰上限：避免万级匹配一次建 Range 卡顿 */
const MAX_FIND_DECORATIONS = 400

/**
 * CodeMirror 的 Markdown Lezer 解析器在超大正文或超长单行上会同步占用 UI 线程。
 * 大文档仍保留编辑、选区、撤销与换行，只暂停语法相关扩展；重新打开小文档时自动恢复。
 */
const LIGHT_SYNTAX_DOC_CHARS = 250_000
const LIGHT_SYNTAX_LINE_CHARS = 50_000

function needsLightSyntax(text: string) {
  if (text.length >= LIGHT_SYNTAX_DOC_CHARS) return true
  let lineChars = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lineChars = 0
      continue
    }
    lineChars += 1
    if (lineChars >= LIGHT_SYNTAX_LINE_CHARS) return true
  }
  return false
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n))
}

type FindHighlightPayload = {
  matches: Array<{ start: number; end: number }>
  activeIndex: number
}

const setFindHighlightsEffect = StateEffect.define<FindHighlightPayload | null>()

const findMatchMark = Decoration.mark({ class: 'cm-find-match' })
const findActiveMark = Decoration.mark({ class: 'cm-find-match cm-find-match-active' })

function buildFindDecorations(
  docLen: number,
  payload: FindHighlightPayload | null,
): DecorationSet {
  if (!payload || !payload.matches.length) return Decoration.none
  const { matches, activeIndex } = payload
  const ranges: Range<Decoration>[] = []

  // 优先当前匹配，再向两侧扩展，控制总量
  const indices: number[] = []
  if (activeIndex >= 0 && activeIndex < matches.length) indices.push(activeIndex)
  let radius = 1
  while (indices.length < Math.min(MAX_FIND_DECORATIONS, matches.length)) {
    const before = activeIndex - radius
    const after = activeIndex + radius
    let added = false
    if (before >= 0) {
      indices.push(before)
      added = true
    }
    if (indices.length >= MAX_FIND_DECORATIONS) break
    if (after < matches.length) {
      indices.push(after)
      added = true
    }
    if (!added) break
    radius += 1
  }
  // activeIndex 无效时取前 N 个
  if (!indices.length) {
    for (let i = 0; i < Math.min(MAX_FIND_DECORATIONS, matches.length); i += 1) indices.push(i)
  }

  const seen = new Set<number>()
  for (const i of indices) {
    if (seen.has(i)) continue
    seen.add(i)
    const m = matches[i]
    if (!m) continue
    const from = clamp(m.start, 0, docLen)
    const to = clamp(m.end, 0, docLen)
    if (to <= from) continue
    ranges.push((i === activeIndex ? findActiveMark : findMatchMark).range(from, to))
  }
  ranges.sort((a, b) => a.from - b.from || a.to - b.to)
  return Decoration.set(ranges, true)
}

const findHighlightsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco
    for (const effect of tr.effects) {
      if (effect.is(setFindHighlightsEffect)) {
        next = buildFindDecorations(tr.state.doc.length, effect.value)
      }
    }
    if (tr.docChanged && next !== Decoration.none) {
      next = next.map(tr.changes)
    }
    return next
  },
  provide: (field) => EditorView.decorations.from(field),
})

export function createCm6EditorPort(options: CreateCm6EditorPortOptions): EditorPort {
  const changeListeners = new Set<(text: string) => void>()
  const selectionListeners = new Set<(sel: PortSelection) => void>()
  const scrollListeners = new Set<() => void>()
  let suppressChange = false
  let destroyed = false
  let lightChrome = false
  let lightSyntax = false
  let displayPreferences: EditorDisplayPreferences = {
    fontSize: 14,
    lineHeight: 1.75,
    showLineNumbers: true,
    highlightActiveLine: true,
    lineWrapping: true,
    spellCheck: false,
  }

  const keyHandlers = options.keyHandlers ?? {}
  const chromeCompartment = new Compartment()
  const syntaxCompartment = new Compartment()
  const wrappingCompartment = new Compartment()

  function chromeExtensions(light: boolean): Extension {
    if (light) {
      // 大文档：去掉行号与当前行高亮，减 gutter/layer 开销
      return []
    }
    const extensions: Extension[] = []
    if (displayPreferences.showLineNumbers) {
      // fixed:false 避免 WebView2 下 gutter 不占 flex 宽、叠到正文。
      extensions.push(gutters({ fixed: false }), lineNumbers())
      if (displayPreferences.highlightActiveLine) extensions.push(highlightActiveLineGutter())
    }
    if (displayPreferences.highlightActiveLine) extensions.push(highlightActiveLine())
    return extensions
  }

  function syntaxExtensions(light: boolean): Extension {
    if (light) return []
    return [indentOnInput(), bracketMatching(), markdown()]
  }

  function setLightSyntax(enabled: boolean) {
    if (lightSyntax === enabled) return
    lightSyntax = enabled
    view.dispatch({
      effects: syntaxCompartment.reconfigure(syntaxExtensions(enabled)),
    })
    host.classList.toggle('is-light-syntax', enabled)
  }

  const appKeymap = keymap.of([
    {
      key: 'Enter',
      run: () => Boolean(keyHandlers.onEnter?.()),
    },
    {
      key: 'Tab',
      run: () => {
        if (keyHandlers.onTab) return Boolean(keyHandlers.onTab(false))
        return false
      },
      shift: () => {
        if (keyHandlers.onTab) return Boolean(keyHandlers.onTab(true))
        return false
      },
    },
    {
      key: 'Mod-i',
      run: () => Boolean(keyHandlers.onModI?.()),
    },
  ])

  const updateListener = EditorView.updateListener.of((update) => {
    if (destroyed) return
    if (update.docChanged && !suppressChange) {
      const text = update.state.doc.toString()
      changeListeners.forEach((cb) => cb(text))
    }
    if (update.selectionSet || update.docChanged) {
      const main = update.state.selection.main
      const sel = { start: main.from, end: main.to }
      selectionListeners.forEach((cb) => cb(sel))
    }
  })

  const extensions: Extension[] = [
    chromeCompartment.of(chromeExtensions(false)),
    syntaxCompartment.of(syntaxExtensions(false)),
    wrappingCompartment.of(EditorView.lineWrapping),
    drawSelection(),
    rectangularSelection(),
    crosshairCursor(),
    history({ minDepth: 100 }),
    keymap.of([...historyKeymap, ...defaultKeymap, indentWithTab]),
    appKeymap,
    updateListener,
    findHighlightsField,
    EditorView.theme({
      '&': {
        height: '100%',
        minHeight: '0',
        fontSize: 'calc(var(--editor-font-size, 14px) * var(--content-scale))',
        outline: 'none',
        border: 'none',
      },
      // 与 baseTheme 对齐并加固：gutter 必须与正文横排，避免叠在上方
      '.cm-scroller': {
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'flex-start',
        fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
        lineHeight: 'var(--editor-line-height, 1.75)',
        overflow: 'auto',
        height: '100%',
        minHeight: '0',
      },
      '.cm-content': {
        padding: '18px 0',
        caretColor: 'var(--primary-deep)',
        outline: 'none',
        border: 'none',
        boxShadow: 'none',
      },
      '.cm-line': {
        padding: '0 18px',
        border: 'none',
        outline: 'none',
        boxShadow: 'none',
      },
      '&.cm-focused': {
        outline: 'none',
      },
      '.cm-gutters': {
        display: 'flex',
        flexDirection: 'row',
        flexShrink: '0',
        position: 'relative',
        minWidth: '2.75em',
        background: 'transparent',
        border: 'none',
        color: 'var(--text-soft)',
      },
      '.cm-lineNumbers .cm-gutterElement': {
        minWidth: '2em',
        padding: '0 8px 0 10px',
        textAlign: 'right',
      },
      '.cm-activeLineGutter': {
        background: 'transparent',
      },
      '.cm-activeLine': {
        background: 'rgba(37, 99, 235, 0.06)',
        outline: 'none',
        border: 'none',
        boxShadow: 'none',
      },
      '.cm-find-match': {
        backgroundColor: 'rgba(253, 224, 71, 0.42)',
        borderRadius: '3px',
      },
      '.cm-find-match-active': {
        backgroundColor: 'rgba(251, 191, 36, 0.72)',
        boxShadow: 'inset 0 0 0 1px rgba(217, 119, 6, 0.35)',
      },
    }),
  ]

  const host = options.parent
  host.classList.add('cm-host')
  host.replaceChildren()

  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: options.doc ?? '',
      extensions,
    }),
  })

  const scrollEl = view.scrollDOM

  const onScroll = () => {
    scrollListeners.forEach((cb) => cb())
  }
  scrollEl.addEventListener('scroll', onScroll, { passive: true })

  // host 可能从 display:none 变可见（默认预览 → 切编辑）或随窗口缩放：
  // CM6 不会自动重测 viewport，这里观察尺寸变化，可见时强制刷新，避免编辑区空白/错位
  const resizeObserver = new ResizeObserver(() => {
    if (host.offsetParent == null || destroyed) return
    view.requestMeasure()
  })
  resizeObserver.observe(host)

  function getValue() {
    return view.state.doc.toString()
  }

  function getSelection(): PortSelection {
    const main = view.state.selection.main
    return { start: main.from, end: main.to }
  }

  function setSelection(start: number, end: number, opts?: { focus?: boolean; scrollIntoView?: boolean }) {
    const len = view.state.doc.length
    const from = clamp(start, 0, len)
    const to = clamp(end, 0, len)
    view.dispatch({
      selection: EditorSelection.single(from, to),
      scrollIntoView: opts?.scrollIntoView ?? false,
    })
    if (opts?.focus !== false) {
      view.focus()
    }
  }

  function setValue(text: string, opts: SetValueOptions = {}) {
    const scroll = opts.scroll ?? 'preserve'
    const select = opts.select ?? 'preserve'
    const prevSel = getSelection()
    const safeText = typeof text === 'string' ? text : String(text ?? '')
    const len = safeText.length
    // 必须在整篇 dispatch 前切轻量模式；dispatch 后再切已来不及阻止同步解析卡顿。
    setLightSyntax(needsLightSyntax(safeText))
    let anchor = 0
    let head = 0
    if (select === 'start') {
      anchor = head = 0
    } else if (select === 'end') {
      anchor = head = len
    } else {
      anchor = clamp(prevSel.start, 0, len)
      head = clamp(prevSel.end, 0, len)
    }

    suppressChange = true
    try {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: safeText },
        selection: EditorSelection.single(anchor, head),
        annotations: Transaction.addToHistory.of(false),
      })
    } finally {
      suppressChange = false
    }

    if (scroll === 'top') {
      scrollEl.scrollTop = 0
      scrollEl.scrollLeft = 0
      requestAnimationFrame(() => {
        scrollEl.scrollTop = 0
        scrollEl.scrollLeft = 0
      })
    }
  }

  function applyEdit(next: string, start: number, end: number) {
    if (next === getValue()) {
      setSelection(start, end, { focus: true, scrollIntoView: true })
      return
    }
    const len = next.length
    const from = clamp(start, 0, len)
    const to = clamp(end, 0, len)
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
      selection: EditorSelection.single(from, to),
      scrollIntoView: true,
    })
    view.focus()
  }

  function coordsAt(offset: number): EditorCoords | null {
    const pos = clamp(offset, 0, view.state.doc.length)
    const coords = view.coordsAtPos(pos)
    if (!coords) return null
    const rect = scrollEl.getBoundingClientRect()
    return {
      top: coords.top - rect.top + scrollEl.scrollTop,
      left: coords.left - rect.left + scrollEl.scrollLeft,
      bottom: coords.bottom - rect.top + scrollEl.scrollTop,
      right: coords.right - rect.left + scrollEl.scrollLeft,
    }
  }

  function scrollToOffset(offset: number) {
    const pos = clamp(offset, 0, view.state.doc.length)
    view.dispatch({
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    })
  }

  function offsetNearScrollTop(): number {
    try {
      // 视口约 15% 处，减少顶部落在块缝上的抖动
      const y = scrollEl.scrollTop + Math.min(48, scrollEl.clientHeight * 0.15)
      const block = view.lineBlockAtHeight(y)
      return clamp(block.from, 0, view.state.doc.length)
    } catch {
      return 0
    }
  }

  function scrollOffsetToTop(offset: number, _fraction = 0) {
    const pos = clamp(offset, 0, view.state.doc.length)
    try {
      const block = view.lineBlockAt(pos)
      scrollEl.scrollTop = Math.max(0, block.top)
    } catch {
      view.dispatch({
        effects: EditorView.scrollIntoView(pos, { y: 'start' }),
      })
    }
  }

  function setFindHighlights(
    matches: Array<{ start: number; end: number }>,
    activeIndex: number,
  ) {
    view.dispatch({
      effects: setFindHighlightsEffect.of({ matches, activeIndex }),
    })
    host.classList.toggle('is-find-active', matches.length > 0)
  }

  function clearFindHighlights() {
    view.dispatch({
      effects: setFindHighlightsEffect.of(null),
    })
    host.classList.remove('is-find-active')
  }

  function setLightChrome(enabled: boolean) {
    if (lightChrome === enabled) return
    lightChrome = enabled
    view.dispatch({
      effects: chromeCompartment.reconfigure(chromeExtensions(enabled)),
    })
    host.classList.toggle('is-light-chrome', enabled)
  }

  function setDisplayPreferences(preferences: EditorDisplayPreferences) {
    if (
      displayPreferences.showLineNumbers === preferences.showLineNumbers
      && displayPreferences.highlightActiveLine === preferences.highlightActiveLine
      && displayPreferences.lineWrapping === preferences.lineWrapping
      && displayPreferences.fontSize === preferences.fontSize
      && displayPreferences.lineHeight === preferences.lineHeight
      && displayPreferences.spellCheck === preferences.spellCheck
    ) return
    displayPreferences = { ...preferences }
    view.dispatch({
      effects: [
        chromeCompartment.reconfigure(chromeExtensions(lightChrome)),
        wrappingCompartment.reconfigure(
          displayPreferences.lineWrapping ? EditorView.lineWrapping : [],
        ),
      ],
    })
    host.classList.toggle('is-line-wrapping-disabled', !displayPreferences.lineWrapping)
    host.style.setProperty('--editor-font-size', `${displayPreferences.fontSize}px`)
    host.style.setProperty('--editor-line-height', String(displayPreferences.lineHeight))
    view.contentDOM.spellcheck = displayPreferences.spellCheck
  }

  const port: EditorPort = {
    host,
    getScrollEl: () => scrollEl,
    getValue,
    setValue,
    getSelection,
    setSelection,
    getSelectedText: () => {
      const { start, end } = getSelection()
      if (start === end) return ''
      return getValue().slice(Math.min(start, end), Math.max(start, end))
    },
    focus: (opts) => {
      if (opts?.preventScroll) {
        const top = scrollEl.scrollTop
        const left = scrollEl.scrollLeft
        view.focus()
        scrollEl.scrollTop = top
        scrollEl.scrollLeft = left
        return
      }
      view.focus()
    },
    getScrollTop: () => scrollEl.scrollTop,
    setScrollTop: (y) => {
      scrollEl.scrollTop = y
    },
    getScrollLeft: () => scrollEl.scrollLeft,
    setScrollLeft: (x) => {
      scrollEl.scrollLeft = x
    },
    getClientHeight: () => scrollEl.clientHeight,
    getClientWidth: () => scrollEl.clientWidth,
    getScrollHeight: () => scrollEl.scrollHeight,
    coordsAt,
    scrollToOffset,
    offsetNearScrollTop,
    scrollOffsetToTop,
    applyEdit,
    classList: host.classList,
    onChange: (cb) => {
      changeListeners.add(cb)
      return () => changeListeners.delete(cb)
    },
    onSelectionChange: (cb) => {
      selectionListeners.add(cb)
      return () => selectionListeners.delete(cb)
    },
    onScroll: (cb) => {
      scrollListeners.add(cb)
      return () => scrollListeners.delete(cb)
    },
    getStyleSourceEl: () => view.contentDOM,
    setFindHighlights,
    clearFindHighlights,
    setLightChrome,
    setDisplayPreferences,
    destroy: () => {
      destroyed = true
      resizeObserver.disconnect()
      scrollEl.removeEventListener('scroll', onScroll)
      changeListeners.clear()
      selectionListeners.clear()
      scrollListeners.clear()
      view.destroy()
    },
  }

  ;(host as HTMLElement & { __cmView?: EditorView }).__cmView = view

  return port
}
