/** 顶栏下拉菜单、文件关联设置、全局快捷键与内容缩放 */

import {
  registerMdHandler,
  openDefaultAppsSettings,
  errMsg,
} from '../../services/fs'

export const CONTENT_ZOOM_MIN = 70
export const CONTENT_ZOOM_MAX = 180
export const CONTENT_ZOOM_STEP = 10

export type MenusShortcutsDom = {
  fileBtn: HTMLElement
  fileMenu: HTMLElement
  recentFilesBtn: HTMLElement
  recentFilesList: HTMLElement
  settingsBtn: HTMLElement
  settingsMenu: HTMLElement
  conversionBtn: HTMLButtonElement
  conversionMenu: HTMLElement
  quickExportBtn: HTMLButtonElement
  quickExportMenu: HTMLElement
  appearanceSettingsBtn: HTMLElement
  appearanceDialog: HTMLDialogElement
  editor: HTMLTextAreaElement
  preview: HTMLElement
  zoomLevelEl: HTMLElement
  findReplaceBar: HTMLElement
}

export type MenusShortcutsDeps = {
  setBusy: (value: boolean, msg?: string) => void
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  saveMarkdown: () => void | Promise<void>
  openFindReplace: (options?: { replace?: boolean }) => void
  closeFindReplace: () => void
  toggleOutline: () => void
  undoMarkdown: () => boolean
  toggleFileTree: () => void
  continueMarkdownStructure: () => boolean
  outdentSelection: () => void
  indentOrInsert: () => void
  wrapSelection: (wrapper: string) => void
}

export type MenusShortcutsController = {
  toggleFileMenu: (open: boolean) => void
  isFileMenuOpen: () => boolean
  toggleSettingsMenu: (open: boolean) => void
  toggleConversionMenu: (open: boolean) => void
  toggleQuickExportMenu: (open: boolean) => void
  setContentZoom: (nextZoom: number) => void
  getContentZoom: () => number
  isRestoringZoomScroll: () => boolean
  setup: () => void
}

export function createMenusShortcutsController(
  dom: MenusShortcutsDom,
  deps: MenusShortcutsDeps,
): MenusShortcutsController {
  let contentZoom = 100
  let restoringZoomScroll = false
  let lastWheelZoomAt = 0

  function isConversionMenuOpen() {
    return dom.conversionMenu.classList.contains('open')
  }

  function toggleConversionMenu(open: boolean) {
    dom.conversionMenu.classList.toggle('open', open)
    dom.conversionBtn.setAttribute('aria-expanded', String(open))
  }

  function isQuickExportMenuOpen() {
    return dom.quickExportMenu.classList.contains('open')
  }

  function toggleQuickExportMenu(open: boolean) {
    dom.quickExportMenu.classList.toggle('open', open)
    dom.quickExportBtn.setAttribute('aria-expanded', String(open))
  }

  function isFileMenuOpen() {
    return dom.fileMenu.classList.contains('open')
  }

  function toggleFileMenu(open: boolean) {
    dom.fileMenu.classList.toggle('open', open)
    dom.fileBtn.setAttribute('aria-expanded', String(open))
    if (!open) {
      dom.recentFilesList.hidden = true
      dom.recentFilesBtn.setAttribute('aria-expanded', 'false')
    }
  }

  function isSettingsMenuOpen() {
    return dom.settingsMenu.classList.contains('open')
  }

  function toggleSettingsMenu(open: boolean) {
    dom.settingsMenu.classList.toggle('open', open)
    dom.settingsBtn.setAttribute('aria-expanded', String(open))
  }

  function scrollProgress(element: HTMLElement) {
    const range = element.scrollHeight - element.clientHeight
    return range > 0 ? element.scrollTop / range : 0
  }

  function setContentZoom(nextZoom: number) {
    const clamped = Math.min(CONTENT_ZOOM_MAX, Math.max(CONTENT_ZOOM_MIN, nextZoom))
    if (clamped === contentZoom) {
      const atLimit = clamped === CONTENT_ZOOM_MIN || clamped === CONTENT_ZOOM_MAX
      deps.showToast(atLimit ? `显示比例已达 ${clamped}%` : `内容显示 ${clamped}%`, 'info')
      return
    }

    const editorProgress = scrollProgress(dom.editor)
    const previewProgress = scrollProgress(dom.preview)
    contentZoom = clamped
    restoringZoomScroll = true
    document.documentElement.style.setProperty('--content-scale', String(contentZoom / 100))
    dom.zoomLevelEl.textContent = `${contentZoom}%`
    dom.zoomLevelEl.setAttribute('aria-label', `内容显示比例 ${contentZoom}%`)

    requestAnimationFrame(() => {
      dom.editor.scrollTop = editorProgress * Math.max(0, dom.editor.scrollHeight - dom.editor.clientHeight)
      dom.preview.scrollTop = previewProgress * Math.max(0, dom.preview.scrollHeight - dom.preview.clientHeight)
      requestAnimationFrame(() => { restoringZoomScroll = false })
    })
    deps.showToast(`内容显示 ${contentZoom}%`, 'info')
  }

  function setup() {
    dom.conversionBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      const open = !isConversionMenuOpen()
      toggleFileMenu(false)
      toggleSettingsMenu(false)
      toggleQuickExportMenu(false)
      toggleConversionMenu(open)
    })
    dom.conversionMenu.addEventListener('click', () => toggleConversionMenu(false))

    dom.quickExportBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      const open = !isQuickExportMenuOpen()
      toggleFileMenu(false)
      toggleConversionMenu(false)
      toggleSettingsMenu(false)
      toggleQuickExportMenu(open)
    })
    dom.quickExportMenu.addEventListener('click', () => toggleQuickExportMenu(false))

    dom.fileBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      toggleConversionMenu(false)
      toggleSettingsMenu(false)
      toggleQuickExportMenu(false)
      toggleFileMenu(!isFileMenuOpen())
    })
    dom.fileMenu.addEventListener('click', (event) => {
      if ((event.target as Element | null)?.closest('[data-file]')) toggleFileMenu(false)
    })

    dom.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const open = !isSettingsMenuOpen()
      toggleFileMenu(false)
      toggleConversionMenu(false)
      toggleQuickExportMenu(false)
      toggleSettingsMenu(open)
    })

    dom.appearanceSettingsBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      toggleSettingsMenu(false)
      if (!dom.appearanceDialog.open) dom.appearanceDialog.showModal()
    })

    // 点击菜单外部收起
    document.addEventListener('click', () => {
      toggleSettingsMenu(false)
      toggleConversionMenu(false)
      toggleFileMenu(false)
      toggleQuickExportMenu(false)
    })

    // ESC 收起菜单
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isSettingsMenuOpen()) {
        toggleSettingsMenu(false)
        dom.settingsBtn.focus()
      }
      if (e.key === 'Escape' && isConversionMenuOpen()) {
        toggleConversionMenu(false)
        dom.conversionBtn.focus()
      }
      if (e.key === 'Escape' && isFileMenuOpen()) {
        toggleFileMenu(false)
        dom.fileBtn.focus()
      }
      if (e.key === 'Escape' && isQuickExportMenuOpen()) {
        toggleQuickExportMenu(false)
        dom.quickExportBtn.focus()
      }
    })

    document.querySelectorAll<HTMLButtonElement>('[data-setting]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        toggleSettingsMenu(false)
        const action = btn.dataset.setting
        deps.setBusy(true)
        try {
          if (action === 'open-with') {
            await registerMdHandler()
            deps.showToast('已启用 Markdown 打开方式与新建菜单', 'success')
            deps.setStatus('已注册 .md 打开方式和「新建」菜单')
          } else if (action === 'default-app') {
            await registerMdHandler()
            await openDefaultAppsSettings()
            deps.showToast('已打开系统设置，请在 .md 中选择 MarkFlow', 'info')
            deps.setStatus('请在系统「默认应用」里把 .md 设为 MarkFlow')
          }
        } catch (err) {
          deps.showToast(`操作失败：${errMsg(err)}`, 'error')
          deps.setStatus(`操作失败：${errMsg(err)}`)
        } finally {
          deps.setBusy(false)
        }
      })
    })

    dom.editor.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && deps.continueMarkdownStructure()) {
        e.preventDefault()
        return
      }
      // Tab 不带 Ctrl/Meta，必须单独、优先处理，否则会被默认行为（跳走焦点）吃掉
      if (e.key === 'Tab') {
        e.preventDefault()
        if (e.shiftKey) deps.outdentSelection()
        else deps.indentOrInsert()
        return
      }
      if (!(e.ctrlKey || e.metaKey)) return
      const key = e.key.toLowerCase()
      if (key === 'i') {
        e.preventDefault()
        deps.wrapSelection('*')
      }
    })

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!dom.findReplaceBar.hidden) {
          e.preventDefault()
          deps.closeFindReplace()
          return
        }
      }

      const mod = e.ctrlKey || e.metaKey
      if (mod && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void deps.saveMarkdown()
        return
      }
      if (mod && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        deps.openFindReplace({ replace: false })
        return
      }
      if (mod && !e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        deps.openFindReplace({ replace: true })
        return
      }
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        deps.toggleOutline()
        return
      }

      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && deps.undoMarkdown()) {
        e.preventDefault()
        return
      }
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        deps.toggleFileTree()
        return
      }
      if (!mod || e.altKey) return
      const zoomIn = e.key === '+' || e.key === '=' || e.code === 'NumpadAdd'
      const zoomOut = e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract'
      const zoomReset = e.key === '0' || e.code === 'Numpad0'
      if (!zoomIn && !zoomOut && !zoomReset) return
      e.preventDefault()
      if (zoomReset) setContentZoom(100)
      else setContentZoom(contentZoom + (zoomIn ? CONTENT_ZOOM_STEP : -CONTENT_ZOOM_STEP))
    }, true)

    window.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      if (e.deltaY === 0) return
      const now = performance.now()
      if (now - lastWheelZoomAt < 80) return
      lastWheelZoomAt = now
      setContentZoom(contentZoom + (e.deltaY < 0 ? CONTENT_ZOOM_STEP : -CONTENT_ZOOM_STEP))
    }, { passive: false })
  }

  return {
    toggleFileMenu,
    isFileMenuOpen,
    toggleSettingsMenu,
    toggleConversionMenu,
    toggleQuickExportMenu,
    setContentZoom,
    getContentZoom: () => contentZoom,
    isRestoringZoomScroll: () => restoringZoomScroll,
    setup,
  }
}
