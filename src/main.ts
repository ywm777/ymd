// MarkFlow bootstrap：装载 DOM → 组装运行时 → 启动
import './style.css'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { queryAppDom } from './app/dom'
import { createAppRuntime } from './app/bootstrap'
import { setupExternalLinks } from './app/external-links'
import { setupActionBindings } from './app/action-bindings'
import { setupCustomWindowControls as mountWindowChrome } from './features/window-chrome/controls'
import { restoreWindowGeometry } from './features/window-chrome/geometry'
import { ensureHighlightLanguages } from './lib/code-highlight'
import { loadGeneralPrefs } from './core/app-prefs'

/** 窗口默认 visible:false；Rust setup 已在 show 前恢复尺寸。前端再 show/focus 兜底。 */
async function revealWindow() {
  if (!isTauri()) return
  try {
    const win = getCurrentWindow()
    await win.show()
    await win.setFocus().catch(() => undefined)
  } catch {
    // 非 Tauri / 权限失败时忽略
  }
}

/** 把 localStorage 记忆同步到磁盘（旧版迁移）；不在此处负责首次布局 */
let geometryReady: Promise<void> | null = null
function ensureGeometryRestored() {
  if (!geometryReady) {
    geometryReady = restoreWindowGeometry().catch((err) => {
      console.warn('[MarkFlow] window geometry restore failed', err)
    })
  }
  return geometryReady
}

function markAppReady() {
  document.documentElement.classList.remove('boot-failed')
  document.documentElement.classList.add('app-ready')
  void revealWindow()
}

function markBootFailed(err: unknown) {
  console.error('[MarkFlow] boot failed', err)
  document.documentElement.classList.add('boot-failed')
  document.documentElement.classList.remove('app-ready')
  void revealWindow()
}

try {
  ensureHighlightLanguages()
  // 与 DOM 组装并行：同步几何到磁盘 / 旧版迁移
  void ensureGeometryRestored()

  const dom = queryAppDom()
  const app = createAppRuntime(dom)
  const {
    session,
    appearanceCtl,
    editorCtl,
    importExportCtl,
    workspaceTreeCtl,
    setStatus,
    showToast,
    requestWindowClose,
    setupAll,
  } = app

  appearanceCtl.applyAppearance(appearanceCtl.getSettings())
  mountWindowChrome(
    { windowTitlebar: dom.windowTitlebar, windowMaximizeBtn: dom.windowMaximizeBtn },
    { beforeClose: requestWindowClose },
  )
  session.setupTitleEditing()
  setupExternalLinks({ showToast })
  setupActionBindings({
    inputEmptyBrowseBtn: dom.inputEmptyBrowseBtn,
    setStatus,
    showToast,
    copyEditorSelection: () => editorCtl.copyEditorSelection(),
    clearEditor: () => editorCtl.clearEditor(),
    pasteIntoEditor: () => editorCtl.pasteIntoEditor(),
    copyPreviewText: () => editorCtl.copyPreviewText(),
    saveMarkdown: () => importExportCtl.saveMarkdown(),
    saveMarkdownAs: () => importExportCtl.saveMarkdownAs(),
    openMarkdown: () => importExportCtl.openMarkdown(),
    browseInputFile: () => importExportCtl.browseInputFile(),
    convertOfficeToMarkdown: (kind) => importExportCtl.convertOfficeToMarkdown(kind),
    exportDocx: () => importExportCtl.exportDocx(),
    exportHtml: () => importExportCtl.exportHtml(),
    exportCurrentMarkdown: () => importExportCtl.exportCurrentMarkdown(),
    exportCurrentHtml: () => importExportCtl.exportCurrentHtml(),
    exportCurrentDocx: () => importExportCtl.exportCurrentDocx(),
    newWorkspaceFile: () => workspaceTreeCtl.newWorkspaceFile(),
    newWorkspaceFolder: () => workspaceTreeCtl.newWorkspaceFolder(),
    openWorkspaceFolder: () => workspaceTreeCtl.openWorkspaceFolder(),
  })
  setupAll()
  appearanceCtl.enableAdaptiveButtonLabels()
  void appearanceCtl.restoreBackground()
  session.setCurrentFile(null)
  session.syncSourceModeUi()
  workspaceTreeCtl.renderProjectMenuList()

  // 单实例：二次双击文件时复用当前窗口，不再新开进程
  if (isTauri()) {
    void listen<string | null>('single-instance-open', (event) => {
      const path = event.payload
      if (path && typeof path === 'string' && path.trim()) {
        void session.openExternalFile(path).catch((err) => {
          setStatus(`打开文件失败：${err instanceof Error ? err.message : String(err)}`)
        })
      }
      void revealWindow()
    })
  }

  // 尺寸已在 Rust show 前恢复；这里只做 UI ready + 兜底 show
  void revealWindow()
  requestAnimationFrame(() => {
    markAppReady()
  })
  void workspaceTreeCtl.restoreActiveProject().then(() => session.initLaunchOrSession({
    restoreSession: loadGeneralPrefs().restoreLastSession,
  }))
} catch (err) {
  markBootFailed(err)
}

window.addEventListener('error', (event) => {
  if (!document.documentElement.classList.contains('app-ready')) {
    markBootFailed(event.error ?? event.message)
  }
})
window.addEventListener('unhandledrejection', (event) => {
  if (!document.documentElement.classList.contains('app-ready')) {
    markBootFailed(event.reason)
  }
})
