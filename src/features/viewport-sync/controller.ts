/**
 * ViewportSync：编辑 ↔ 预览滚动同步的唯一入口。
 *
 * 坐标真相：DocumentViewport { index, fraction }
 * 关键：程序化改 scrollTop 会触发反向 scroll 事件；
 * 必须用「驱动侧锁 + 冷却」吞掉回声，否则编辑区滚一下就被拽回。
 */

import {
  offsetFromViewport,
  offsetToBlockProgress,
  type DocumentBlockMap,
  type DocumentViewport,
} from '../../lib/markdown-blocks'
import type { EditorPort } from '../editor/editor-port'

export type PreviewViewportBridge = {
  getBlockMap: () => DocumentBlockMap | null
  viewportAtPreviewScroll: (scrollTop: number) => DocumentViewport | null
  previewScrollForViewport: (viewport: DocumentViewport) => { scrollTop: number; mapped: boolean }
}

export type ViewportSyncDom = {
  editor: EditorPort
  preview: HTMLElement
  workspace: HTMLElement
}

export type ViewportSyncDeps = {
  isRestoringZoomScroll: () => boolean
  previewBridge: PreviewViewportBridge
}

export type ViewportSyncController = {
  invalidateMetrics: () => void
  setup: () => void
}

type SyncSide = 'editor' | 'preview'

export function createViewportSyncController(
  dom: ViewportSyncDom,
  deps: ViewportSyncDeps,
): ViewportSyncController {
  let scrollSyncFrame: number | null = null
  let pendingSide: SyncSide | null = null

  /** 当前由哪一侧驱动同步；冷却期内忽略另一侧的 scroll 回声 */
  let drivingSide: SyncSide | null = null
  let suppressUntil = 0
  const SUPPRESS_MS = 120

  let metricsDirty = true
  let editorRange = 0
  let previewRange = 0

  function isReadingMode() {
    return dom.workspace.classList.contains('editor-hidden')
  }

  function now() {
    return performance.now()
  }

  function measureScrollMetrics() {
    const scrollEl = dom.editor.getScrollEl()
    editorRange = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight)
    previewRange = Math.max(0, dom.preview.scrollHeight - dom.preview.clientHeight)
    metricsDirty = false
  }

  function ensureMetrics() {
    if (metricsDirty) measureScrollMetrics()
  }

  function invalidateMetrics() {
    metricsDirty = true
  }

  function beginDrive(side: SyncSide) {
    drivingSide = side
    suppressUntil = now() + SUPPRESS_MS
  }

  function shouldIgnore(side: SyncSide) {
    if (drivingSide && drivingSide !== side && now() < suppressUntil) return true
    // 冷却结束则释放驱动锁
    if (drivingSide && now() >= suppressUntil) drivingSide = null
    return false
  }

  function editorViewport(): DocumentViewport | null {
    const map = deps.previewBridge.getBlockMap()
    if (!map?.blocks.length) return null
    const offset = dom.editor.offsetNearScrollTop()
    return offsetToBlockProgress(map, offset)
  }

  function applyViewportToEditor(viewport: DocumentViewport) {
    const map = deps.previewBridge.getBlockMap()
    if (!map?.blocks.length) return false
    const offset = offsetFromViewport(map, viewport)
    beginDrive('preview')
    dom.editor.scrollOffsetToTop(offset, 0)
    return true
  }

  function applyViewportToPreview(viewport: DocumentViewport) {
    const target = deps.previewBridge.previewScrollForViewport(viewport)
    if (!target.mapped) return false
    const next = Math.max(0, target.scrollTop)
    // 已经对齐则不要再写 scrollTop，避免无意义回声
    if (Math.abs(dom.preview.scrollTop - next) < 1) return true
    beginDrive('editor')
    dom.preview.scrollTop = next
    return true
  }

  function ratioFallback(side: SyncSide) {
    ensureMetrics()
    if (side === 'editor') {
      const sourceTop = dom.editor.getScrollTop()
      const nextTop = editorRange > 0 ? (sourceTop / editorRange) * previewRange : 0
      if (Math.abs(dom.preview.scrollTop - nextTop) < 1) return
      beginDrive('editor')
      dom.preview.scrollTop = nextTop
    } else {
      const sourceTop = dom.preview.scrollTop
      const nextTop = previewRange > 0 ? (sourceTop / previewRange) * editorRange : 0
      if (Math.abs(dom.editor.getScrollTop() - nextTop) < 1) return
      beginDrive('preview')
      dom.editor.setScrollTop(nextTop)
    }
  }

  function flushScrollSync() {
    scrollSyncFrame = null
    const side = pendingSide
    pendingSide = null
    if (!side) return
    if (deps.isRestoringZoomScroll()) return
    if (isReadingMode()) return
    if (shouldIgnore(side)) return

    const map = deps.previewBridge.getBlockMap()
    let applied = false

    if (map?.blocks.length) {
      if (side === 'editor') {
        const vp = editorViewport()
        if (vp) applied = applyViewportToPreview(vp)
      } else {
        const vp = deps.previewBridge.viewportAtPreviewScroll(dom.preview.scrollTop)
        if (vp) applied = applyViewportToEditor(vp)
      }
    }

    if (!applied) {
      ratioFallback(side)
    }
  }

  function syncFrom(side: SyncSide) {
    if (isReadingMode()) return
    if (shouldIgnore(side)) return
    // 用户持续滚同一侧时，合并到同一帧；不要被回声侧覆盖 pending
    if (pendingSide && pendingSide !== side && drivingSide === pendingSide) {
      return
    }
    pendingSide = side
    if (scrollSyncFrame !== null) return
    scrollSyncFrame = requestAnimationFrame(flushScrollSync)
  }

  function setup() {
    dom.editor.onScroll(() => syncFrom('editor'))
    dom.preview.addEventListener('scroll', () => syncFrom('preview'), {
      passive: true,
    })
    window.addEventListener(
      'resize',
      () => {
        invalidateMetrics()
      },
      { passive: true },
    )
  }

  return {
    invalidateMetrics,
    setup,
  }
}
