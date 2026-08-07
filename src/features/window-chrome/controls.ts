/** 无边框窗口：拖动、最大化、最小化、关闭 + 尺寸记忆 */

import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { setupWindowGeometryPersistence } from './geometry'

export type WindowChromeDom = {
  windowTitlebar: HTMLElement
  windowMaximizeBtn: HTMLButtonElement
}

/** 无边框窗口的原生控制：拖动、双击最大化、最小化、还原和关闭。 */
export function setupCustomWindowControls(dom: WindowChromeDom) {
  const tauriWindow = isTauri()
  document.body.classList.toggle('tauri-window', tauriWindow)
  if (!tauriWindow) return

  const appWindow = getCurrentWindow()
  const syncMaximizeState = async () => {
    const maximized = await appWindow.isMaximized()
    dom.windowMaximizeBtn.dataset.maximized = String(maximized)
    dom.windowMaximizeBtn.setAttribute('aria-label', maximized ? '还原窗口' : '最大化窗口')
    dom.windowMaximizeBtn.title = maximized ? '还原' : '最大化'
  }

  dom.windowTitlebar.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return
    const target = event.target
    if (!(target instanceof Element)) return

    // 合并标题栏后，整行的非交互空白都应能拖动；按钮和菜单仍保持正常点击。
    const interactive = target.closest([
      'button',
      'a',
      'input',
      'textarea',
      'select',
      '[contenteditable="true"]',
      '[role="menu"]',
      '[role="menuitem"]',
      '[data-no-window-drag]',
    ].join(','))
    if (interactive) return

    event.preventDefault()
    if (event.detail === 2) void appWindow.toggleMaximize().then(syncMaximizeState)
    else void appWindow.startDragging()
  })

  document.querySelectorAll<HTMLButtonElement>('[data-window-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.windowAction
      if (action === 'minimize') void appWindow.minimize()
      else if (action === 'maximize') void appWindow.toggleMaximize().then(syncMaximizeState)
      else if (action === 'close') void appWindow.close()
    })
  })

  void syncMaximizeState()
  void appWindow.onResized(() => { void syncMaximizeState() })
  setupWindowGeometryPersistence()
}
