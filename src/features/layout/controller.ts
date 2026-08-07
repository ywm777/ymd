/** 分栏布局、文件树显隐、阅读模式（滚动同步见 viewport-sync） */

import {
  migrateLayoutKeys,
  getSavedSplitPercent,
  setSavedSplitPercent,
  getSavedFileTreeWidth,
  setSavedFileTreeWidth,
  isFileTreeHidden,
  setFileTreeHidden,
} from '../../core/layout'
import type { EditorPort } from '../editor/editor-port'

export type LayoutDom = {
  editor: EditorPort
  preview: HTMLElement
  fileTreeToggleBtn: HTMLButtonElement
  workspace: HTMLElement
  splitter: HTMLElement
  fileTreeSplitter: HTMLElement
  editorToggleBtn: HTMLButtonElement
  editorToggleLabel: HTMLElement
}

export type LayoutDeps = {
  /** 布局尺寸变化时通知（ViewportSync 重测） */
  onLayoutMetricsChanged?: () => void
}

export type LayoutController = {
  toggleFileTree: () => void
  /**
   * 桌面 / 默认程序「带文件打开」时的界面：
   * 文档优先双栏、退出阅读模式、收起文件树（仅本次，不改全局树偏好）。
   */
  applyExternalFileOpenLayout: () => void
  setup: () => void
}

export function createLayoutController(dom: LayoutDom, deps: LayoutDeps = {}): LayoutController {
  function notifyMetrics() {
    deps.onLayoutMetricsChanged?.()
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
    notifyMetrics()
  }

  function applySplit(pct: number): number {
    const clamped = Math.min(80, Math.max(20, pct))
    dom.workspace.style.setProperty('--split', `${clamped}%`)
    notifyMetrics()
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
    notifyMetrics()
    return clamped
  }

  function setEditorVisible(visible: boolean) {
    const hidden = !visible
    dom.workspace.classList.toggle('editor-hidden', hidden)
    dom.workspace.classList.toggle('is-reading-mode', hidden)
    dom.editorToggleBtn.setAttribute('aria-expanded', String(visible))
    if (dom.editorToggleLabel) {
      dom.editorToggleLabel.textContent = hidden ? '编辑模式' : '阅读模式'
    }
    dom.editorToggleBtn.title = hidden ? '显示编辑区' : '阅读模式（仅预览）'
    notifyMetrics()
  }

  /** 外部文件打开：文档优先，不写全局 fileTreeHidden 偏好 */
  function applyExternalFileOpenLayout() {
    setEditorVisible(true)
    setFileTreeVisible(false)
    // 不调用 setFileTreeHidden —— 仅本次会话
  }

  function startDrag(startX: number) {
    const startPct = parseFloat(dom.workspace.style.getPropertyValue('--split')) || 50
    const rect = dom.workspace.getBoundingClientRect()
    const treeW = parseFloat(dom.workspace.style.getPropertyValue('--tree-width')) || 230
    const treeHidden = dom.workspace.classList.contains('file-tree-hidden')
    const contentLeft = treeHidden ? rect.left : rect.left + treeW
    const contentWidth = Math.max(1, rect.right - contentLeft)
    dom.splitter.classList.add('dragging')
    document.body.style.cursor = 'col-resize'
    const onMove = (ev: MouseEvent) => {
      const x = ev.clientX - contentLeft
      applySplit((x / contentWidth) * 100)
    }
    const onUp = () => {
      dom.splitter.classList.remove('dragging')
      document.body.style.cursor = ''
      setSavedSplitPercent(parseFloat(dom.workspace.style.getPropertyValue('--split')) || startPct)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function startFileTreeDrag(_startX: number) {
    const rect = dom.workspace.getBoundingClientRect()
    dom.fileTreeSplitter.classList.add('dragging')
    document.body.style.cursor = 'col-resize'
    const onMove = (ev: MouseEvent) => applyFileTreeWidth(ev.clientX - rect.left)
    const onUp = () => {
      dom.fileTreeSplitter.classList.remove('dragging')
      document.body.style.cursor = ''
      setSavedFileTreeWidth(dom.workspace.style.getPropertyValue('--tree-width') || '230px')
      notifyMetrics()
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

    // 阅读模式
    const editorHidden = dom.workspace.classList.contains('editor-hidden')
    setEditorVisible(!editorHidden)
    dom.editorToggleBtn.addEventListener('click', () => {
      const visible = dom.workspace.classList.contains('editor-hidden')
      setEditorVisible(visible)
    })

    dom.fileTreeToggleBtn.addEventListener('click', toggleFileTree)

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
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setSavedSplitPercent(applySplit(cur - 2))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        setSavedSplitPercent(applySplit(cur + 2))
      } else if (e.key === 'Home') {
        e.preventDefault()
        resetSplit()
      }
    })
    dom.fileTreeSplitter.addEventListener('keydown', (e) => {
      const current = parseFloat(dom.workspace.style.getPropertyValue('--tree-width')) || 230
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setSavedFileTreeWidth(applyFileTreeWidth(current - 20))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        setSavedFileTreeWidth(applyFileTreeWidth(current + 20))
      }
    })
  }

  return {
    toggleFileTree,
    applyExternalFileOpenLayout,
    setup,
  }
}
