// MarkFlow bootstrap：装载 DOM → 组装运行时 → 启动
import './style.css'
import { queryAppDom } from './app/dom'
import { createAppRuntime } from './app/bootstrap'
import { setupExternalLinks } from './app/external-links'
import { setupActionBindings } from './app/action-bindings'
import { setupCustomWindowControls as mountWindowChrome } from './features/window-chrome/controls'
import { ensureHighlightLanguages } from './lib/code-highlight'

ensureHighlightLanguages()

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
  setupAll,
} = app

appearanceCtl.applyAppearance(appearanceCtl.getSettings())
mountWindowChrome({ windowTitlebar: dom.windowTitlebar, windowMaximizeBtn: dom.windowMaximizeBtn })
session.setupTitleEditing()
session.setupOutputView()
session.setupConvertButton()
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
void workspaceTreeCtl.restoreActiveProject().then(() => session.initLaunchOrSession())
