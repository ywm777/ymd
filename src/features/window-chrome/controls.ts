/** 无边框窗口：拖动、最大化、最小化、关闭 + 尺寸记忆 */

import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { setupWindowGeometryPersistence } from './geometry'

export type WindowChromeDom = {
  windowTitlebar: HTMLElement
  windowMaximizeBtn: HTMLButtonElement
}

export type WindowChromeDeps = {
  /** 返回 true 后才允许原生窗口真正关闭。 */
  beforeClose?: () => Promise<boolean>
}

/** 超过该像素位移才开始拖窗，避免吞掉双击最大化/还原 */
const DRAG_THRESHOLD_PX = 4

function isInteractiveTitlebarTarget(target: Element): boolean {
  // 按钮/输入/菜单等保持正常点击；标题编辑区也不抢拖窗
  return Boolean(
    target.closest(
      [
        'button',
        'a',
        'input',
        'textarea',
        'select',
        '[contenteditable="true"]',
        '[role="menu"]',
        '[role="menuitem"]',
        '[role="menuitemcheckbox"]',
        '[data-no-window-drag]',
        '.window-controls',
      ].join(','),
    ),
  )
}

/** 无边框窗口的原生控制：拖动、双击最大化、最小化、还原和关闭。 */
export function setupCustomWindowControls(dom: WindowChromeDom, deps: WindowChromeDeps = {}) {
  const tauriWindow = isTauri()
  document.body.classList.toggle('tauri-window', tauriWindow)
  if (!tauriWindow) return

  const appWindow = getCurrentWindow()
  let closeInFlight = false

  const requestClose = async () => {
    if (closeInFlight) return
    closeInFlight = true
    try {
      const allowed = deps.beforeClose ? await deps.beforeClose() : true
      if (!allowed) return
      // 已完成应用级保存/确认；destroy 避免再次触发 close-requested 形成重入。
      await appWindow.destroy()
    } finally {
      closeInFlight = false
    }
  }

  // 系统菜单、Alt+F4 与任务栏关闭同样必须走数据保护。
  void appWindow.onCloseRequested((event) => {
    event.preventDefault()
    void requestClose()
  })
  const syncMaximizeState = async () => {
    try {
      const maximized = await appWindow.isMaximized()
      dom.windowMaximizeBtn.dataset.maximized = String(maximized)
      dom.windowMaximizeBtn.setAttribute('aria-label', maximized ? '还原窗口' : '最大化窗口')
      dom.windowMaximizeBtn.title = maximized ? '还原' : '最大化'
    } catch {
      // 权限/平台失败时忽略
    }
  }

  const toggleMaximize = () => {
    void appWindow
      .toggleMaximize()
      .then(syncMaximizeState)
      .catch(() => undefined)
  }

  /**
   * 拖窗策略（Windows 无边框关键）：
   * - 不可在第一次 mousedown 立刻 startDragging，否则会吃掉第二次点击，双击最大化失效
   * - 也不可与 data-tauri-drag-region 并用（原生区同样会抢 mousedown）
   * - 单击空白：不做事；按下后移动超过阈值再拖；detail===2 / dblclick：切换最大化
   */
  let dragListenersActive = false
  let suppressClickUntil = 0

  const clearDragListeners = (onMove: (e: MouseEvent) => void, onUp: (e: MouseEvent) => void) => {
    if (!dragListenersActive) return
    dragListenersActive = false
    window.removeEventListener('mousemove', onMove, true)
    window.removeEventListener('mouseup', onUp, true)
  }

  dom.windowTitlebar.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return
    const target = event.target
    if (!(target instanceof Element)) return
    if (isInteractiveTitlebarTarget(target)) return

    // 双击第二次 mousedown：直接最大化/还原，绝不进入拖动
    if (event.detail >= 2) {
      event.preventDefault()
      event.stopPropagation()
      suppressClickUntil = performance.now() + 400
      toggleMaximize()
      return
    }

    const startX = event.clientX
    const startY = event.clientY
    let startedDrag = false

    const onMove = (moveEvent: MouseEvent) => {
      if (startedDrag) return
      const dx = moveEvent.clientX - startX
      const dy = moveEvent.clientY - startY
      if (dx * dx + dy * dy < DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) return
      startedDrag = true
      clearDragListeners(onMove, onUp)
      // 真正要拖窗时再 preventDefault，避免干扰双击判定
      void appWindow.startDragging().catch(() => undefined)
    }

    const onUp = (_upEvent: MouseEvent) => {
      clearDragListeners(onMove, onUp)
    }

    dragListenersActive = true
    window.addEventListener('mousemove', onMove, true)
    window.addEventListener('mouseup', onUp, true)
  })

  // 兜底：部分环境 detail 计数异常时，仍可用 dblclick 切换
  dom.windowTitlebar.addEventListener('dblclick', (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (isInteractiveTitlebarTarget(target)) return
    event.preventDefault()
    event.stopPropagation()
    // mousedown detail>=2 已处理过则跳过，避免连切两次
    if (performance.now() < suppressClickUntil) return
    toggleMaximize()
  })

  document.querySelectorAll<HTMLButtonElement>('[data-window-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.windowAction
      if (action === 'minimize') void appWindow.minimize().catch(() => undefined)
      else if (action === 'maximize') toggleMaximize()
      else if (action === 'close') void requestClose()
    })
  })

  void syncMaximizeState()
  void appWindow.onResized(() => {
    void syncMaximizeState()
  })
  setupWindowGeometryPersistence()
}
