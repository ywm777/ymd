/** 分栏布局、文件树显隐、编辑器/预览同步滚动 */

import {
  migrateLayoutKeys,
  getSavedSplitPercent,
  setSavedSplitPercent,
  getSavedFileTreeWidth,
  setSavedFileTreeWidth,
  isFileTreeHidden,
  setFileTreeHidden,
} from '../../core/layout'

export type LayoutDom = {
  editor: HTMLTextAreaElement
  preview: HTMLElement
  fileTreeToggleBtn: HTMLButtonElement
  workspace: HTMLElement
  splitter: HTMLElement
  fileTreeSplitter: HTMLElement
  editorToggleBtn: HTMLButtonElement
  editorToggleLabel: HTMLElement
}

export type LayoutDeps = {
  isRestoringZoomScroll: () => boolean
  /** 大文档模式：关闭双向滚动同步（VS Code / 多数 Markdown 预览的成功取舍） */
  isLargeDocMode?: () => boolean
}

export type LayoutController = {
  toggleFileTree: () => void
  setup: () => void
}

export function createLayoutController(
  dom: LayoutDom,
  deps: LayoutDeps,
): LayoutController {
  let scrollSyncSource: HTMLElement | null = null
  let scrollSyncFrame: number | null = null
  let pendingSource: HTMLElement | null = null
  let pendingTarget: HTMLElement | null = null
  let unlockFrame: number | null = null

  function isLargeDoc() {
    if (deps.isLargeDocMode?.()) return true
    return document.documentElement.dataset.largeDoc === '1'
  }

  function flushScrollSync() {
    scrollSyncFrame = null
    const source = pendingSource
    const target = pendingTarget
    pendingSource = null
    pendingTarget = null
    if (!source || !target) return
    if (deps.isRestoringZoomScroll()) return
    // 大文档关闭同步：双边 scrollHeight 读取是滚动卡顿头号元凶
    if (isLargeDoc()) return
    if (scrollSyncSource && scrollSyncSource !== source) return

    const sourceRange = source.scrollHeight - source.clientHeight
    const targetRange = target.scrollHeight - target.clientHeight
    scrollSyncSource = source
    target.scrollTop = sourceRange > 0 ? (source.scrollTop / sourceRange) * targetRange : 0

    if (unlockFrame !== null) cancelAnimationFrame(unlockFrame)
    unlockFrame = requestAnimationFrame(() => {
      scrollSyncSource = null
      unlockFrame = null
    })
  }

  function syncScroll(source: HTMLElement, target: HTMLElement) {
    if (isLargeDoc()) return
    pendingSource = source
    pendingTarget = target
    if (scrollSyncFrame !== null) return
    scrollSyncFrame = requestAnimationFrame(flushScrollSync)
  }

  function setFileTreeVisible(visible: boolean) {
    dom.workspace.classList.toggle('file-tree-hidden', !visible)
    dom.fileTreeToggleBtn.setAttribute('aria-expanded', String(visible))
    dom.fileTreeToggleBtn.title = visible ? '收起文件树' : '展开文件树'
  }

  function toggleFileTree() {
    const visible = dom.workspace.classList.contains('file-tree-hidden')
    setFileTreeVisible(visible)
    setFileTreeHidden(!visible)
  }

  function applySplit(pct: number): number {
    const clamped = Math.min(80, Math.max(20, pct))
    dom.workspace.style.setProperty('--split', `${clamped}%`)
    return clamped
  }

  function resetSplit() {
    const split = applySplit(50)
    setSavedSplitPercent(split)
  }

  function applyFileTreeWidth(width: number): number {
    const max = Math.max(160, Math.min(640, dom.workspace.clientWidth - 530))
    const clamped = Math.min(max, Math.max(160, width))
    dom.workspace.style.setProperty('--tree-width', `${clamped}px`)
    dom.workspace.style.setProperty('--tree-editor-offset', `${Math.round(clamped / 2)}px`)
    return clamped
  }

  function startDrag(_clientX: number) {
    dom.splitter.classList.add('dragging')
    document.body.style.cursor = 'col-resize'
    const rect = dom.workspace.getBoundingClientRect()
    const onMove = (ev: MouseEvent) => applySplit(((ev.clientX - rect.left) / rect.width) * 100)
    const onUp = () => {
      dom.splitter.classList.remove('dragging')
      document.body.style.cursor = ''
      setSavedSplitPercent(parseFloat(dom.workspace.style.getPropertyValue('--split')) || 50)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function startFileTreeDrag(_clientX: number) {
    dom.fileTreeSplitter.classList.add('dragging')
    document.body.style.cursor = 'col-resize'
    const rect = dom.workspace.getBoundingClientRect()
    const onMove = (ev: MouseEvent) => applyFileTreeWidth(ev.clientX - rect.left)
    const onUp = () => {
      dom.fileTreeSplitter.classList.remove('dragging')
      document.body.style.cursor = ''
      setSavedFileTreeWidth(dom.workspace.style.getPropertyValue('--tree-width') || '230px')
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function setup() {
    migrateLayoutKeys()
    setFileTreeVisible(!isFileTreeHidden())

    const savedSplit = getSavedSplitPercent()
    if (savedSplit != null) applySplit(savedSplit)
    const savedFileTreeWidth = getSavedFileTreeWidth()
    if (savedFileTreeWidth != null) applyFileTreeWidth(savedFileTreeWidth)

    dom.editor.addEventListener('scroll', () => syncScroll(dom.editor, dom.preview), { passive: true })
    dom.preview.addEventListener('scroll', () => syncScroll(dom.preview, dom.editor), { passive: true })

    dom.fileTreeToggleBtn.addEventListener('click', toggleFileTree)

    dom.editorToggleBtn.addEventListener('click', () => {
      const hidden = !dom.workspace.classList.contains('editor-hidden')
      dom.workspace.classList.toggle('editor-hidden', hidden)
      dom.editorToggleBtn.setAttribute('aria-expanded', String(!hidden))
      dom.editorToggleBtn.title = hidden ? '展开输入区' : '隐藏输入区'
      dom.editorToggleLabel.textContent = hidden ? '展开输入区' : '隐藏输入区'
    })

    dom.splitter.addEventListener('mousedown', (e) => {
      e.preventDefault()
      startDrag(e.clientX)
    })
    dom.splitter.addEventListener('dblclick', (e) => {
      e.preventDefault()
      resetSplit()
    })
    dom.fileTreeSplitter.addEventListener('mousedown', (e) => {
      e.preventDefault()
      startFileTreeDrag(e.clientX)
    })

    dom.splitter.addEventListener('keydown', (e) => {
      const cur = parseFloat(dom.workspace.style.getPropertyValue('--split')) || 50
      if (e.key === 'ArrowLeft') { e.preventDefault(); setSavedSplitPercent(applySplit(cur - 2)) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setSavedSplitPercent(applySplit(cur + 2)) }
      else if (e.key === 'Home') { e.preventDefault(); resetSplit() }
    })
    dom.fileTreeSplitter.addEventListener('keydown', (e) => {
      const current = parseFloat(dom.workspace.style.getPropertyValue('--tree-width')) || 230
      if (e.key === 'ArrowLeft') { e.preventDefault(); setSavedFileTreeWidth(applyFileTreeWidth(current - 20)) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setSavedFileTreeWidth(applyFileTreeWidth(current + 20)) }
    })
  }

  return {
    toggleFileTree,
    setup,
  }
}
