/**
 * 工作区布局：固定单区 + 主表面（源码 | 预览）+ 文件树。
 *
 * 产品收敛：不再提供左右分屏；editor/preview 同一区域切换。
 */

import {
  migrateLayoutKeys,
  getSavedFileTreeWidth,
  setSavedFileTreeWidth,
  isFileTreeHidden,
  setFileTreeHidden,
  getMainSurface,
  setMainSurface as persistMainSurface,
  type MainSurface,
} from '../../core/layout'
import type { EditorPort } from '../editor/editor-port'

export type LayoutDom = {
  editor: EditorPort
  preview: HTMLElement
  fileTreeToggleBtn: HTMLButtonElement
  workspace: HTMLElement
  fileTreeSplitter: HTMLElement
  /** 单区源码/预览切换（与 output-view-toggle 同款） */
  surfaceToggle?: HTMLButtonElement
}

export type LayoutDeps = {
  onLayoutMetricsChanged?: () => void
  /** 切到预览表面时强制刷预览 DOM */
  onRevealPreview?: () => void
}

export type LayoutController = {
  toggleFileTree: () => void
  getMainSurface: () => MainSurface
  setMainSurface: (surface: MainSurface) => void
  toggleMainSurface: () => void
  /** 当前是否预览表面（旧 isReadingChrome） */
  isReadingChrome: () => boolean
  isPreviewPaneVisible: () => boolean
  /** 始终单区 */
  getWorkspaceLayoutMode: () => 'single'
  setWorkspaceLayoutMode: (mode: 'single' | 'split') => void
  /**
   * 外部打开文件：保证源码可编辑、收起文件树（仅本次）。
   */
  applyExternalFileOpenLayout: () => void
  setup: () => void
}

export function createLayoutController(dom: LayoutDom, deps: LayoutDeps = {}): LayoutController {
  let mainSurface: MainSurface = 'editor'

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

  function applyFileTreeWidth(width: number): number {
    const max = Math.max(160, Math.min(640, dom.workspace.clientWidth - 320))
    const clamped = Math.min(max, Math.max(160, width))
    dom.workspace.style.setProperty('--tree-width', `${clamped}px`)
    notifyMetrics()
    return clamped
  }

  function syncSurfaceToggle() {
    const btn = dom.surfaceToggle
    if (!btn) return
    btn.hidden = false
    btn.setAttribute('aria-hidden', 'false')
    // data-view：preview | source，与既有 output-view-toggle 样式一致
    const view = mainSurface === 'editor' ? 'source' : 'preview'
    btn.dataset.view = view
    const isSource = view === 'source'
    btn.setAttribute('aria-pressed', String(isSource))
    btn.setAttribute(
      'aria-label',
      isSource
        ? '当前为源码，点击切换至预览'
        : '当前为预览，点击切换至源码',
    )
    btn.title = isSource ? '切换至预览' : '切换至源码'
  }

  function applyLayoutChrome() {
    const ws = dom.workspace
    const reading = mainSurface === 'preview'
    const singleEditor = mainSurface === 'editor'

    // 固定单区 class
    ws.classList.add('pane-single')
    ws.classList.remove('pane-split')
    ws.classList.toggle('main-editor', singleEditor)
    ws.classList.toggle('main-preview', reading)
    ws.classList.toggle('editor-hidden', reading)
    ws.classList.toggle('is-reading-mode', reading)

    const stageHeader = document.getElementById('content-stage-header')
    if (stageHeader) {
      stageHeader.hidden = false
      stageHeader.removeAttribute('hidden')
    }

    syncSurfaceToggle()
    notifyMetrics()
  }

  function setMainSurface(surface: MainSurface) {
    if (surface !== 'editor' && surface !== 'preview') return
    const prev = mainSurface
    mainSurface = surface
    persistMainSurface(surface)
    applyLayoutChrome()
    if (surface === 'preview' && prev !== 'preview') {
      deps.onRevealPreview?.()
    }
  }

  function toggleMainSurface() {
    setMainSurface(mainSurface === 'editor' ? 'preview' : 'editor')
  }

  function applyExternalFileOpenLayout() {
    // 外部打开文件：本次切到编辑便于修改，但不持久化——避免覆盖用户的默认预览偏好
    if (mainSurface === 'preview') {
      mainSurface = 'editor'
    }
    applyLayoutChrome()
    setFileTreeVisible(false)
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

    const savedFileTreeWidth = getSavedFileTreeWidth()
    if (savedFileTreeWidth != null) applyFileTreeWidth(savedFileTreeWidth)

    mainSurface = getMainSurface()
    applyLayoutChrome()

    dom.fileTreeToggleBtn.addEventListener('click', toggleFileTree)

    dom.fileTreeSplitter.addEventListener('mousedown', (e) => {
      e.preventDefault()
      startFileTreeDrag(e.clientX)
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

    dom.surfaceToggle?.addEventListener('click', () => {
      toggleMainSurface()
    })
  }

  return {
    toggleFileTree,
    getMainSurface: () => mainSurface,
    setMainSurface,
    toggleMainSurface,
    isReadingChrome: () => mainSurface === 'preview',
    isPreviewPaneVisible: () => mainSurface === 'preview',
    getWorkspaceLayoutMode: () => 'single',
    setWorkspaceLayoutMode: () => {
      // 已取消分屏：忽略，保持单区
      applyLayoutChrome()
    },
    applyExternalFileOpenLayout,
    setup,
  }
}
