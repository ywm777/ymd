/** 组装服务与 features，返回启动所需 API */

import type { AppDom } from './dom'
import { createAppEvents, type AppEvents } from './events'
import { createDocumentSession, type DocumentSession } from './document-session'
import { createStatusService } from '../services/status'
import { createPersistenceService } from '../services/persistence'
import { createPreviewController } from '../features/preview/controller'
import { createAppearanceController, type AppearanceController } from '../features/appearance-ui/controller'
import { createOutlineController } from '../features/outline/controller'
import { createFindController } from '../features/find/controller'
import { createImportExportController, type ImportExportController } from '../features/import-export/controller'
import { createWorkspaceTreeController, type WorkspaceTreeController } from '../features/workspace-tree/controller'
import { createMenusShortcutsController } from '../features/menus-shortcuts/controller'
import { createEditorController, type EditorController } from '../features/editor/controller'
import { createCm6EditorPort } from '../features/editor/cm6-editor-port'
import type { EditorPort } from '../features/editor/editor-port'
import { createLayoutController } from '../features/layout/controller'
import { createViewportSyncController } from '../features/viewport-sync/controller'
import { offsetToBlockProgress } from '../lib/markdown-blocks'

export type AppRuntime = {
  session: DocumentSession
  events: AppEvents
  appearanceCtl: AppearanceController
  editorCtl: EditorController
  importExportCtl: ImportExportController
  workspaceTreeCtl: WorkspaceTreeController
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  setupAll: () => void
}

export function createAppRuntime(dom: AppDom): AppRuntime {
  const events = createAppEvents()
  const status = createStatusService({
    statusEl: dom.statusEl,
    toastEl: dom.toastEl,
    appDialog: dom.appDialog,
    appDialogForm: dom.appDialogForm,
    appDialogTitle: dom.appDialogTitle,
    appDialogMessage: dom.appDialogMessage,
    appDialogField: dom.appDialogField,
    appDialogFieldLabel: dom.appDialogFieldLabel,
    appDialogInput: dom.appDialogInput,
    appDialogCancel: dom.appDialogCancel,
    appDialogConfirm: dom.appDialogConfirm,
  })
  const { setBusy, setStatus, showToast, appConfirm, appPrompt } = status

  let clearPreviewImageCache: () => void = () => {}
  let schedulePreviewRender: (value: string) => void = () => {}
  let renderPreview: (value: string, options?: { immediate?: boolean }) => void = () => {}
  let schedulePersist: () => void = () => {}
  let markDiskSaveBaseline: (path: string | null, content?: string) => void = () => {}
  let cancelDiskSave: () => void = () => {}
  let refreshOutline: () => void = () => {}
  let scheduleOutlineRefresh: () => void = () => {}
  let refreshFindMatches: (options?: { keepIndex?: boolean; preferOffset?: number }) => void = () => {}
  let scheduleFindRefresh: () => void = () => {}
  let closeFindReplace: () => void = () => {}
  let isOutlineVisible: () => boolean = () => false
  let setOutlineVisible: (visible: boolean) => void = () => {}
  let importDroppedPath: (path: string) => Promise<void> = async () => {}
  let enhancePreviewTable: (table: HTMLTableElement, tableIndex: number) => void = () => {}
  let renderWorkspaceTree: () => void | Promise<void> = () => {}
  // editorCtl 稍后赋值；keymap 通过闭包在按键时调用
  let editorCtl!: EditorController

  const editorPort: EditorPort = createCm6EditorPort({
    parent: dom.editor,
    keyHandlers: {
      onEnter: () => editorCtl.continueMarkdownStructure(),
      onTab: (shift) => {
        if (shift) editorCtl.outdentSelection()
        else editorCtl.indentOrInsert()
        return true
      },
      onModI: () => {
        editorCtl.wrapSelection('*')
        return true
      },
    },
  })

  const session = createDocumentSession(
    {
      editor: editorPort,
      editorPanel: dom.editorPanel,
      inputEmptyState: dom.inputEmptyState,
      wordCountEl: dom.wordCountEl,
      windowDocumentTitle: dom.windowDocumentTitle,
      windowDocumentTitleInput: dom.windowDocumentTitleInput,
      sourceTypeBadge: dom.sourceTypeBadge,
      sourceView: dom.sourceView,
      sourceViewContent: dom.sourceViewContent,
      convertToMdBtn: dom.convertToMdBtn,
      preview: dom.preview,
      rawOutput: dom.rawOutput,
      outputViewToggle: dom.outputViewToggle,
      findReplaceBar: dom.findReplaceBar,
    },
    {
      renderPreview: (value, options) => renderPreview(value, options),
      schedulePreviewRender: (value) => schedulePreviewRender(value),
      clearPreviewImageCache: () => clearPreviewImageCache(),
      schedulePersist: () => schedulePersist(),
      markDiskSaveBaseline: (path, content) => markDiskSaveBaseline(path, content),
      cancelDiskSave: () => cancelDiskSave(),
      refreshOutline: () => refreshOutline(),
      scheduleOutlineRefresh: () => scheduleOutlineRefresh(),
      refreshFindMatches: (options) => refreshFindMatches(options),
      scheduleFindRefresh: () => scheduleFindRefresh(),
      closeFindReplace: () => closeFindReplace(),
      isOutlineVisible: () => isOutlineVisible(),
      setOutlineVisible: (visible) => setOutlineVisible(visible),
      setStatus,
      showToast,
      importDroppedPath: (path) => importDroppedPath(path),
      // layoutCtl 稍后创建；闭包读取最新实现
      applyExternalFileOpenLayout: () => applyExternalFileOpenLayout(),
      emitDocumentChanged: (payload) => events.emit('document:changed', payload),
      emitDocumentClosed: () => events.emit('document:closed'),
      emitSourceModeChanged: (payload) => events.emit('source-mode:changed', payload),
    },
  )

  let applyExternalFileOpenLayout: () => void = () => {}

  const persistence = createPersistenceService({
    getCurrentFile: () => session.getCurrentFile(),
    getDraftFileName: () => session.getDraftFileName(),
    getEditorValue: () => editorPort.getValue(),
    isSourceMode: () => session.isSourceModeActive(),
    setStatus,
    showToast,
  })
  schedulePersist = persistence.schedulePersist
  markDiskSaveBaseline = persistence.markDiskSaveBaseline
  cancelDiskSave = persistence.cancelDiskSave

  // previewCtl 稍后创建；大纲跳转闭包读取最新 bridge
  let scrollPreviewToOffset: (offset: number) => boolean = () => false

  const outlineCtl = createOutlineController(
    {
      outlineToggleBtn: dom.outlineToggleBtn,
      outlinePanel: dom.outlinePanel,
      outlineList: dom.outlineList,
      outlineEmpty: dom.outlineEmpty,
    },
    {
      editor: editorPort,
      isSourceModeActive: () => session.isSourceModeActive(),
      showToast,
      isReadingMode: () => dom.workspace.classList.contains('editor-hidden'),
      scrollPreviewToOffset: (offset) => scrollPreviewToOffset(offset),
    },
  )

  const findCtl = createFindController(
    {
      findReplaceBar: dom.findReplaceBar,
      findInput: dom.findInput,
      replaceInput: dom.replaceInput,
      replaceRow: dom.replaceRow,
      findCountEl: dom.findCountEl,
      findPrevBtn: dom.findPrevBtn,
      findNextBtn: dom.findNextBtn,
      findCaseBtn: dom.findCaseBtn,
      findRegexBtn: dom.findRegexBtn,
      findReplaceToggleBtn: dom.findReplaceToggleBtn,
      findCloseBtn: dom.findCloseBtn,
      findOpenBtn: dom.findOpenBtn,
      findHighlightLayer: dom.findHighlightLayer,
      replaceOneBtn: dom.replaceOneBtn,
      replaceAllBtn: dom.replaceAllBtn,
    },
    {
      editor: editorPort,
      isSourceModeActive: () => session.isSourceModeActive(),
      showToast,
      applyEdit: (next, start, end) => editorCtl.applyEdit(next, start, end),
    },
  )
  refreshOutline = outlineCtl.refreshOutline
  scheduleOutlineRefresh = outlineCtl.scheduleOutlineRefresh
  setOutlineVisible = outlineCtl.setOutlineVisible
  isOutlineVisible = () => outlineCtl.isOutlineVisible()
  refreshFindMatches = findCtl.refreshFindMatches
  scheduleFindRefresh = findCtl.scheduleFindRefresh
  closeFindReplace = findCtl.closeFindReplace

  // 先占位；ViewportSync / preview 几何就绪后接上
  let invalidateScrollMetrics: () => void = () => {}

  const previewCtl = createPreviewController(
    { preview: dom.preview, rawOutput: dom.rawOutput },
    {
      getCurrentFile: () => session.getCurrentFile(),
      enhancePreviewTable: (table, index) => enhancePreviewTable(table, index),
      onPreviewMetricsChanged: () => invalidateScrollMetrics(),
      // ≥8KB 关行号/当前行高亮，大文档滚动更轻
      onDocModeChanged: ({ medium, virtual }) => {
        editorPort.setLightChrome(medium || virtual)
      },
      // 源码视图时预览 DOM 不在屏上：只维护 block map，避免整页渲染
      isPreviewDomVisible: () => {
        if (!dom.rawOutput.hidden) return false
        if (dom.preview.hidden) return false
        return true
      },
    },
  )
  clearPreviewImageCache = previewCtl.clearPreviewImageCache
  schedulePreviewRender = previewCtl.schedulePreviewRender
  renderPreview = previewCtl.renderPreview

  const importExportCtl = createImportExportController(
    {
      editor: editorPort,
      editorPanel: dom.editorPanel,
      inputDropOverlay: dom.inputDropOverlay,
      inputDropTitle: dom.inputDropTitle,
      inputDropHint: dom.inputDropHint,
    },
    {
      getCurrentFile: () => session.getCurrentFile(),
      setCurrentFile: (path) => session.setCurrentFile(path),
      setMarkdown: (value) => session.setMarkdown(value),
      clearSourceDocument: () => session.clearSourceDocument(),
      setDraftFileName: (value) => session.setDraftFileName(value),
      draftSaveFileName: () => session.draftSaveFileName(),
      openOfficeSource: (options) => session.openOfficeSource(options),
      markDiskSaveBaseline: (path, content) => markDiskSaveBaseline(path, content),
      isPathInsideWorkspace: (path) => workspaceTreeCtl.isPathInsideWorkspace(path),
      renderWorkspaceTree: () => workspaceTreeCtl.renderWorkspaceTree(),
      setBusy,
      setStatus,
      showToast,
      syncEditorMarkdown: (value) => session.setMarkdownState(value),
    },
  )
  importDroppedPath = importExportCtl.importDroppedPath

  const workspaceTreeCtl = createWorkspaceTreeController(
    {
      fileTree: dom.fileTree,
      workspaceLabel: dom.workspaceLabel,
      workspacePathEl: dom.workspacePathEl,
      fileTreeOpenBtn: dom.fileTreeOpenBtn,
      sidebarContextMenu: dom.sidebarContextMenu,
      recentFilesList: dom.recentFilesList,
      recentFilesBtn: dom.recentFilesBtn,
    },
    {
      getCurrentFile: () => session.getCurrentFile(),
      setCurrentFile: (path) => session.setCurrentFile(path),
      getSourceDocumentPath: () => session.getSourceDocument()?.path ?? null,
      updateSourceDocumentPath: (path, name) => session.updateSourceDocumentPath(path, name),
      closeCurrentDocument: (options) => session.closeCurrentDocument(options),
      openMarkdownPath: (path) => importExportCtl.openMarkdownPath(path),
      importDroppedPath: (path) => importExportCtl.importDroppedPath(path),
      insertBlock: (block) => editorCtl.insertBlock(block),
      setStatus,
      showToast,
      appConfirm,
      appPrompt,
      closeEditorContextMenu: () => editorCtl.closeEditorContextMenu(),
      toggleFileMenu: (open) => menusCtl.toggleFileMenu(open),
      syncWindowDocumentTitle: () => session.syncWindowDocumentTitle(),
      onWorkspaceChanged: () => events.emit('workspace:changed'),
    },
  )
  renderWorkspaceTree = () => workspaceTreeCtl.renderWorkspaceTree()

  editorCtl = createEditorController(
    {
      editor: editorPort,
      preview: dom.preview,
      rawOutput: dom.rawOutput,
      editorContextMenu: dom.editorContextMenu,
      contextSubmenuTriggers: dom.contextSubmenuTriggers,
    },
    {
      isSourceModeActive: () => session.isSourceModeActive(),
      getMarkdown: () => session.getMarkdown(),
      setMarkdownState: (value) => session.setMarkdownState(value),
      renderOnly: (options) => session.renderOnly(options),
      renderPreview: (value, options) => renderPreview(value, options),
      updateCount: () => session.updateCount(),
      schedulePersist: () => schedulePersist(),
      scheduleOutlineRefresh: () => scheduleOutlineRefresh(),
      scheduleFindRefresh: () => scheduleFindRefresh(),
      isFindOpen: () => !dom.findReplaceBar.hidden,
      showToast,
      appPrompt,
      closeSidebarContextMenu: () => workspaceTreeCtl.closeSidebarContextMenu(),
      closeCurrentDocument: (options) => session.closeCurrentDocument(options),
      renderWorkspaceTree: () => workspaceTreeCtl.renderWorkspaceTree(),
      insertImage: () => workspaceTreeCtl.insertImage(),
      syncWindowDocumentTitle: () => session.syncWindowDocumentTitle(),
      hasSourceDocument: () => session.getSourceDocument() != null,
      getCurrentFile: () => session.getCurrentFile(),
    },
  )
  enhancePreviewTable = editorCtl.enhancePreviewTable

  const menusCtl = createMenusShortcutsController(
    {
      fileBtn: dom.fileBtn,
      fileMenu: dom.fileMenu,
      recentFilesBtn: dom.recentFilesBtn,
      recentFilesList: dom.recentFilesList,
      settingsBtn: dom.settingsBtn,
      settingsMenu: dom.settingsMenu,
      conversionBtn: dom.conversionBtn,
      conversionMenu: dom.conversionMenu,
      quickExportBtn: dom.quickExportBtn,
      quickExportMenu: dom.quickExportMenu,
      appearanceSettingsBtn: dom.appearanceSettingsBtn,
      appearanceDialog: dom.appearanceDialog,
      editor: editorPort,
      preview: dom.preview,
      zoomLevelEl: dom.zoomLevelEl,
      findReplaceBar: dom.findReplaceBar,
    },
    {
      setBusy,
      setStatus,
      showToast,
      saveMarkdown: () => importExportCtl.saveMarkdown(),
      openFindReplace: (options) => findCtl.openFindReplace(options),
      closeFindReplace: () => findCtl.closeFindReplace(),
      toggleOutline: () => outlineCtl.toggleOutline(),
      toggleFileTree: () => layoutCtl.toggleFileTree(),
    },
  )

  const viewportSyncCtl = createViewportSyncController(
    {
      editor: editorPort,
      preview: dom.preview,
      workspace: dom.workspace,
    },
    {
      isRestoringZoomScroll: () => menusCtl.isRestoringZoomScroll(),
      previewBridge: {
        getBlockMap: () => previewCtl.getBlockMap(),
        viewportAtPreviewScroll: (scrollTop) => previewCtl.viewportAtPreviewScroll(scrollTop),
        previewScrollForViewport: (viewport) => previewCtl.previewScrollForViewport(viewport),
      },
    },
  )
  invalidateScrollMetrics = () => {
    previewCtl.invalidateGeometry()
    viewportSyncCtl.invalidateMetrics()
  }

  const layoutCtl = createLayoutController(
    {
      editor: editorPort,
      preview: dom.preview,
      fileTreeToggleBtn: dom.fileTreeToggleBtn,
      workspace: dom.workspace,
      splitter: dom.splitter,
      fileTreeSplitter: dom.fileTreeSplitter,
      editorToggleBtn: dom.editorToggleBtn,
      editorToggleLabel: dom.editorToggleLabel,
    },
    {
      onLayoutMetricsChanged: () => invalidateScrollMetrics(),
    },
  )
  applyExternalFileOpenLayout = layoutCtl.applyExternalFileOpenLayout

  // 大纲 / 外部跳转：源码偏移 → DocumentViewport → 预览
  scrollPreviewToOffset = (offset: number) => {
    const map = previewCtl.getBlockMap()
    if (!map || !map.blocks.length) return false
    const prog = offsetToBlockProgress(map, offset)
    if (!prog) return false
    const target = previewCtl.previewScrollForViewport(prog)
    if (!target.mapped) return false
    dom.preview.scrollTop = Math.max(0, target.scrollTop - 12)
    return true
  }

  // 仅在预览真正完成渲染后由 onPreviewMetricsChanged 失效几何；
  // 调度阶段不要 invalidate，否则每键触发滚动度量重测。
  renderPreview = previewCtl.renderPreview
  schedulePreviewRender = previewCtl.schedulePreviewRender

  const appearanceCtl = createAppearanceController(
    {
      customBackground: dom.customBackground,
      backgroundImage: dom.backgroundImage,
      backgroundVideo: dom.backgroundVideo,
      appearanceDialog: dom.appearanceDialog,
      appearanceSettingsBtn: dom.appearanceSettingsBtn,
      chooseBackgroundBtn: dom.chooseBackgroundBtn,
      clearBackgroundBtn: dom.clearBackgroundBtn,
      backgroundFileInput: dom.backgroundFileInput,
      backgroundFileName: dom.backgroundFileName,
      backgroundColorInput: dom.backgroundColorInput,
      backgroundFitSelect: dom.backgroundFitSelect,
      backgroundOpacityInput: dom.backgroundOpacityInput,
      backgroundOpacityValue: dom.backgroundOpacityValue,
      panelOpacityInput: dom.panelOpacityInput,
      panelOpacityValue: dom.panelOpacityValue,
      codeBlockOpacityInput: dom.codeBlockOpacityInput,
      codeBlockOpacityValue: dom.codeBlockOpacityValue,
      adaptiveContrastToggle: dom.adaptiveContrastToggle,
      adaptiveContrastValue: dom.adaptiveContrastValue,
      panelBlurToggle: dom.panelBlurToggle,
      panelBlurValue: dom.panelBlurValue,
      buttonTextColorInput: dom.buttonTextColorInput,
      editorColorInput: dom.editorColorInput,
      previewColorInput: dom.previewColorInput,
      resetAppearanceBtn: dom.resetAppearanceBtn,
    },
    { showToast },
  )

  function setupEventBus() {
    // 文档打开/保存后若路径落在工作区内，刷新树高亮（import-export 仍会直接调；总线作补充）
    events.on('document:closed', () => {
      void renderWorkspaceTree()
    })
    // 工作区变更时同步顶栏最近项目列表
    events.on('workspace:changed', () => {
      workspaceTreeCtl.renderProjectMenuList()
    })
  }

  function setupAll() {
    setupEventBus()
    outlineCtl.setup()
    findCtl.setup()
    importExportCtl.setupInputFileDrop()
    workspaceTreeCtl.setup()
    editorCtl.setup()
    menusCtl.setup()
    layoutCtl.setup()
    viewportSyncCtl.setup()
    appearanceCtl.setup()
  }

  return {
    session,
    events,
    appearanceCtl,
    editorCtl,
    importExportCtl,
    workspaceTreeCtl,
    setStatus,
    showToast,
    setupAll,
  }
}
