/**
 * 组装服务与 features，返回启动所需 API。
 *
 * ## 组装顺序（收敛目标）
 * 1. status / events / editorPort
 * 2. session（依赖 ports + 可后绑的 feature 桥；仅限下方「桥」清单）
 * 3. persistence → 回填 session 的 disk baseline / isDirty
 * 4. find / preview / import-export / workspace / editor / menus / layout / viewport / appearance
 * 5. 接线桥函数 → setupAll（只 setup，不再 new 依赖）
 *
 * ## 允许的后绑桥（业务仍走真实实现；此处仅为打破创建环）
 * - session → preview/find/persist/import/layout
 * - import-export ↔ workspaceTree / editorCtl
 * - editor keymap → editorCtl（按键时才调用）
 *
 * 禁止：新增业务逻辑堆进本文件；业务 invoke 绕过 native-engine。
 */

import type { AppDom } from './dom'
import { createAppEvents, type AppEvents } from './events'
import { createDocumentSession, type DocumentSession } from './document-session'
import { createStatusService } from '../services/status'
import { createPersistenceService } from '../services/persistence'
import { createDocumentLeaveGuard } from '../services/document-leave-guard'
import { createPreviewController } from '../features/preview/controller'
import { createAppearanceController, type AppearanceController } from '../features/appearance-ui/controller'
import { createFindController } from '../features/find/controller'
import { createImportExportController, type ImportExportController } from '../features/import-export/controller'
import { createWorkspaceTreeController, type WorkspaceTreeController } from '../features/workspace-tree/controller'
import { createMenusShortcutsController } from '../features/menus-shortcuts/controller'
import { createEditorController, type EditorController } from '../features/editor/controller'
import { createCm6EditorPort } from '../features/editor/cm6-editor-port'
import type { EditorPort } from '../features/editor/editor-port'
import { createLayoutController } from '../features/layout/controller'
import { createViewportSyncController } from '../features/viewport-sync/controller'
import { createSettingsWorkspaceController } from '../features/settings-workspace/controller'
import { loadEditorPrefs, loadGeneralPrefs, type EditorPrefs } from '../core/app-prefs'

export type AppRuntime = {
  session: DocumentSession
  events: AppEvents
  appearanceCtl: AppearanceController
  editorCtl: EditorController
  importExportCtl: ImportExportController
  workspaceTreeCtl: WorkspaceTreeController
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  requestWindowClose: () => Promise<boolean>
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
    appDialogSecondary: dom.appDialogSecondary,
    appDialogCancel: dom.appDialogCancel,
    appDialogConfirm: dom.appDialogConfirm,
  })
  const { setBusy, setStatus, showToast, appConfirm, appDecision, appPrompt } = status

  /**
   * Feature 桥：创建期用可变持有者打破环依赖。
   * setup 完成后应全部指向真实实现；业务路径禁止长期停留在 no-op。
   */
  type FeatureBridge = {
    clearPreviewImageCache: () => void
    schedulePreviewRender: (value: string) => void
    renderPreview: (value: string, options?: { immediate?: boolean }) => void
    schedulePersist: () => void
    markDiskSaveBaseline: (path: string | null, content?: string) => void
    cancelDiskSave: () => void
    isDirty: () => boolean
    confirmDocumentLeave: (actionLabel: string) => Promise<boolean>
    saveCurrentDocument: () => Promise<boolean>
    refreshFindMatches: (options?: { keepIndex?: boolean; preferOffset?: number }) => void
    scheduleFindRefresh: () => void
    closeFindReplace: () => void
    importDroppedPath: (path: string) => Promise<boolean>
    enhancePreviewTable: (table: HTMLTableElement, tableIndex: number) => void
    applyExternalFileOpenLayout: () => void
    ensureEditorSurface: () => void
    invalidateScrollMetrics: () => void
    editorCtl: EditorController | null
  }

  const bridge: FeatureBridge = {
    clearPreviewImageCache: () => {},
    schedulePreviewRender: () => {},
    renderPreview: () => {},
    schedulePersist: () => {},
    markDiskSaveBaseline: () => {},
    cancelDiskSave: () => {},
    isDirty: () => false,
    confirmDocumentLeave: async () => true,
    saveCurrentDocument: async () => false,
    refreshFindMatches: () => {},
    scheduleFindRefresh: () => {},
    closeFindReplace: () => {},
    importDroppedPath: async () => false,
    enhancePreviewTable: () => {},
    applyExternalFileOpenLayout: () => {},
    ensureEditorSurface: () => {},
    invalidateScrollMetrics: () => {},
    editorCtl: null,
  }

  const editorPort: EditorPort = createCm6EditorPort({
    parent: dom.editor,
    keyHandlers: {
      onEnter: () => {
        bridge.editorCtl?.continueMarkdownStructure()
        return true
      },
      onTab: (shift) => {
        const ctl = bridge.editorCtl
        if (!ctl) return false
        if (shift) ctl.outdentSelection()
        else ctl.indentOrInsert()
        return true
      },
      onModI: () => {
        if (!bridge.editorCtl) return false
        bridge.editorCtl.wrapSelection('*')
        return true
      },
    },
  })
  const applyEditorPreferences = (prefs: EditorPrefs) => {
    editorPort.setDisplayPreferences({
      fontSize: prefs.fontSize,
      lineHeight: prefs.lineHeight,
      showLineNumbers: prefs.showLineNumbers,
      highlightActiveLine: prefs.highlightActiveLine,
      lineWrapping: prefs.lineWrapping,
      spellCheck: prefs.spellCheck,
    })
  }
  applyEditorPreferences(loadEditorPrefs())

  // --- 2. session（依赖 bridge，真实实现在后续阶段回填）---
  const session = createDocumentSession(
    {
      editor: editorPort,
      editorPanel: dom.editorPanel,
      inputEmptyState: dom.inputEmptyState,
      wordCountEl: dom.wordCountEl,
      windowDocumentTitle: dom.windowDocumentTitle,
      windowDocumentTitleInput: dom.windowDocumentTitleInput,
      sourceTypeBadge: dom.sourceTypeBadge,
      openOriginalBtn: dom.openOriginalBtn,
      sourceView: dom.sourceView,
      sourceViewContent: dom.sourceViewContent,
      preview: dom.preview,
      rawOutput: dom.rawOutput,
      findReplaceBar: dom.findReplaceBar,
    },
    {
      renderPreview: (value, options) => bridge.renderPreview(value, options),
      schedulePreviewRender: (value) => bridge.schedulePreviewRender(value),
      clearPreviewImageCache: () => bridge.clearPreviewImageCache(),
      schedulePersist: () => bridge.schedulePersist(),
      markDiskSaveBaseline: (path, content) => bridge.markDiskSaveBaseline(path, content),
      cancelDiskSave: () => bridge.cancelDiskSave(),
      isDirty: () => bridge.isDirty(),
      refreshFindMatches: (options) => bridge.refreshFindMatches(options),
      scheduleFindRefresh: () => bridge.scheduleFindRefresh(),
      closeFindReplace: () => bridge.closeFindReplace(),
      setStatus,
      showToast,
      importDroppedPath: (path) => bridge.importDroppedPath(path),
      confirmDocumentLeave: (actionLabel) => bridge.confirmDocumentLeave(actionLabel),
      applyExternalFileOpenLayout: () => bridge.applyExternalFileOpenLayout(),
      ensureEditorSurface: () => bridge.ensureEditorSurface(),
      emitDocumentChanged: (payload) => events.emit('document:changed', payload),
      emitDocumentClosed: () => events.emit('document:closed'),
      emitSourceModeChanged: (payload) => {
        dom.surfaceEditorBtn.textContent = payload.active ? '内容' : '源码'
        events.emit('source-mode:changed', payload)
      },
      chooseRecovery: async (path, diskChanged) => {
        const decision = await appDecision(
          `${path}\n发现未保存的编辑内容。${diskChanged ? '磁盘文件也已变化；恢复后请另存为，避免覆盖外部修改。' : '恢复只载入编辑器，不立即写回原文件。'}\n使用磁盘版本会丢弃这份恢复副本。`,
          { title: '发现未保存的修改', confirmText: '恢复修改', secondaryText: '使用磁盘版本', cancelText: '取消打开' },
        )
        return decision === 'confirm' ? 'restore' : decision === 'secondary' ? 'disk' : 'cancel'
      },
    },
  )

  // --- 3. persistence ---
  const persistence = createPersistenceService({
    getCurrentFile: () => session.getCurrentFile(),
    getDraftFileName: () => session.getDraftFileName(),
    getEditorValue: () => editorPort.getValue(),
    isSourceMode: () => session.isSourceModeActive(),
    isFileAutoSaveEnabled: () => loadGeneralPrefs().autoSaveFiles,
    setStatus,
    showToast,
  })
  bridge.schedulePersist = persistence.schedulePersist
  bridge.markDiskSaveBaseline = (path, content) => {
    persistence.markDiskSaveBaseline(path, content)
    session.doc.markDiskBaseline(path, content ?? editorPort.getValue())
  }
  bridge.cancelDiskSave = persistence.cancelDiskSave
  bridge.isDirty = () => persistence.isDirty()

  const documentLeaveGuard = createDocumentLeaveGuard({
    isDirty: () => persistence.isDirty(),
    getCurrentFile: () => session.getCurrentFile(),
    isFileAutoSaveEnabled: () => loadGeneralPrefs().autoSaveFiles,
    flushPersist: () => persistence.flushPersist(),
    discardRecovery: () => persistence.discardRecovery(),
    flushDiskSave: (options) => persistence.flushDiskSave(options),
    saveCurrentDocument: () => bridge.saveCurrentDocument(),
    appDecision,
    setStatus,
    showToast,
  })
  bridge.confirmDocumentLeave = (actionLabel) => documentLeaveGuard.requestLeave(actionLabel)

  // --- 4. features ---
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
      applyEdit: (next, start, end) => {
        const ctl = bridge.editorCtl
        if (!ctl) return
        ctl.applyEdit(next, start, end)
      },
      ensureEditorSurfaceForFind: () => {
        // 单区预览时查找条在隐藏的 editor-panel 内：先露源码
        if (layoutCtl?.isReadingChrome?.()) {
          layoutCtl.setMainSurface('editor')
        }
      },
    },
  )
  bridge.refreshFindMatches = findCtl.refreshFindMatches
  bridge.scheduleFindRefresh = findCtl.scheduleFindRefresh
  bridge.closeFindReplace = findCtl.closeFindReplace

  const previewCtl = createPreviewController(
    { preview: dom.preview, rawOutput: dom.rawOutput },
    {
      getCurrentFile: () => session.getCurrentFile(),
      getImageBaseFile: () =>
        session.getCurrentFile() || session.getSourceDocument()?.path || null,
      getOfficeSourcePath: () => session.getSourceDocument()?.path || null,
      getEmbeddedDocumentImages: () => session.getSourceDocument()?.embeddedImages ?? [],
      enhancePreviewTable: (table, index) => bridge.enhancePreviewTable(table, index),
      onPreviewMetricsChanged: () => bridge.invalidateScrollMetrics(),
      // ≥8KB 关行号/当前行高亮，大文档滚动更轻
      onDocModeChanged: ({ medium, virtual }) => {
        editorPort.setLightChrome(medium || virtual)
      },
      // 源码表面时预览面板隐藏：只维护 block map，不刷 DOM
      isPreviewDomVisible: () => {
        if (!dom.rawOutput.hidden) return false
        if (dom.preview.hidden) return false
        if (layoutCtl && !layoutCtl.isPreviewPaneVisible()) return false
        if (dom.workspace.classList.contains('main-editor')) return false
        return true
      },
    },
  )
  bridge.clearPreviewImageCache = previewCtl.clearPreviewImageCache
  bridge.schedulePreviewRender = previewCtl.schedulePreviewRender
  bridge.renderPreview = previewCtl.renderPreview

  // import-export 依赖 workspaceTree；先建 import 用桥，再建 tree
  let workspaceTreeCtl!: WorkspaceTreeController

  const importExportCtl = createImportExportController(
    {
      editor: editorPort,
      editorPanel: dom.editorPanel,
      contentStageBody: dom.contentStageBody,
      inputDropOverlay: dom.inputDropOverlay,
      inputDropTitle: dom.inputDropTitle,
      inputDropHint: dom.inputDropHint,
      taskCancelBtn: dom.taskCancelBtn,
    },
    {
      getCurrentFile: () => session.getCurrentFile(),
      setCurrentFile: (path) => session.setCurrentFile(path),
      setMarkdown: (value) => session.setMarkdown(value),
      clearSourceDocument: () => session.clearSourceDocument(),
      setDraftFileName: (value) => session.setDraftFileName(value),
      draftSaveFileName: () => session.draftSaveFileName(),
      getOfficeSourcePath: () => session.getSourceDocument()?.path ?? null,
      openMarkdownContent: (path, text) => session.openMarkdownContent(path, text),
      getOfficeSourceKind: () => session.getSourceDocument()?.kind ?? null,
      getEmbeddedDocumentImages: () => session.getSourceDocument()?.embeddedImages ?? [],
      openOfficeSource: (options) => session.openOfficeSource(options),
      markDiskSaveBaseline: (path, content) => bridge.markDiskSaveBaseline(path, content),
      isPathInsideWorkspace: (path) => workspaceTreeCtl.isPathInsideWorkspace(path),
      renderWorkspaceTree: () => workspaceTreeCtl.renderWorkspaceTree(),
      setBusy,
      setStatus,
      showToast,
      confirmDocumentLeave: (actionLabel) => bridge.confirmDocumentLeave(actionLabel),
      syncEditorMarkdown: (value) => session.setMarkdownState(value),
      confirmImageRetry: (message) => appConfirm(`${message}\n\n修复图片路径或目录权限后，可以重试。`, {
        title: '图片尚未完整导出', confirmText: '重试', cancelText: '取消导出',
      }),
      saveBoundMarkdown: () => persistence.flushDiskSave({ force: true, throwOnError: true }),
    },
  )
  bridge.importDroppedPath = importExportCtl.importDroppedPath
  bridge.saveCurrentDocument = importExportCtl.saveMarkdownForLeave

  // menus/layout 稍后；tree 需要 menus toggle
  let menusCtl: ReturnType<typeof createMenusShortcutsController>
  let layoutCtl: ReturnType<typeof createLayoutController>
  let editorCtl!: EditorController

  workspaceTreeCtl = createWorkspaceTreeController(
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
      confirmDocumentLeave: (actionLabel) => bridge.confirmDocumentLeave(actionLabel),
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
      renderPreview: (value, options) => bridge.renderPreview(value, options),
      updateCount: () => session.updateCount(),
      schedulePersist: () => bridge.schedulePersist(),
      scheduleFindRefresh: () => bridge.scheduleFindRefresh(),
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
  bridge.editorCtl = editorCtl
  bridge.enhancePreviewTable = editorCtl.enhancePreviewTable

  menusCtl = createMenusShortcutsController(
    {
      fileBtn: dom.fileBtn,
      fileMenu: dom.fileMenu,
      recentFilesBtn: dom.recentFilesBtn,
      recentFilesList: dom.recentFilesList,
      conversionBtn: dom.conversionBtn,
      conversionMenu: dom.conversionMenu,
      quickExportBtn: dom.quickExportBtn,
      quickExportMenu: dom.quickExportMenu,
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
  bridge.invalidateScrollMetrics = () => {
    previewCtl.invalidateGeometry()
    viewportSyncCtl.invalidateMetrics()
  }

  layoutCtl = createLayoutController(
    {
      editor: editorPort,
      preview: dom.preview,
      fileTreeToggleBtn: dom.fileTreeToggleBtn,
      workspace: dom.workspace,
      fileTreeSplitter: dom.fileTreeSplitter,
      surfaceEditorBtn: dom.surfaceEditorBtn,
      surfacePreviewBtn: dom.surfacePreviewBtn,
    },
    {
      onLayoutMetricsChanged: () => bridge.invalidateScrollMetrics(),
      onRevealPreview: () => {
        // Office/anydoc 预览直接复用结构化 HTML，确保图片仍在正文原位置。
        const source = session.getSourceDocument()
        if (source?.html) {
          previewCtl.renderSourceHtml(source.html)
        } else {
          bridge.renderPreview(session.getMarkdown(), { immediate: true })
        }
      },
    },
  )
  bridge.applyExternalFileOpenLayout = layoutCtl.applyExternalFileOpenLayout
  bridge.ensureEditorSurface = () => layoutCtl.setMainSurface('editor')

  const appearanceCtl = createAppearanceController(
    {
      customBackground: dom.customBackground,
      backgroundImage: dom.backgroundImage,
      backgroundVideo: dom.backgroundVideo,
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

  const settingsWorkspaceCtl = createSettingsWorkspaceController(
    {
      settingsBtn: dom.settingsBtn,
      settingsWorkspace: dom.settingsWorkspace,
      settingsCloseBtn: dom.settingsCloseBtn,
      settingsSearchInput: dom.settingsSearchInput,
      settingsSearchEmpty: dom.settingsSearchEmpty,
      settingsSaveStatus: dom.settingsSaveStatus,
    },
    {
      setBusy,
      setStatus,
      showToast,
      setContentZoom: (value) => menusCtl.setContentZoom(value),
      applyEditorPreferences,
      flushDiskSave: (options) => persistence.flushDiskSave(options),
      resetAppearance: () => appearanceCtl.resetAppearance({ offerUndo: false }),
      reloadAppearance: () => appearanceCtl.reloadAppearance(),
      getMarkdown: () => session.getMarkdown(),
      prepareUpdate: async () => {
        const allowed = await documentLeaveGuard.requestLeave('安装更新')
        if (allowed) session.flushReadingPosition()
        return allowed
      },
      appConfirm,
    },
  )

  function setupEventBus() {
    events.on('document:closed', () => {
      void workspaceTreeCtl.renderWorkspaceTree()
    })
    events.on('workspace:changed', () => {
      workspaceTreeCtl.renderProjectMenuList()
    })
  }

  function setupAll() {
    setupEventBus()
    findCtl.setup()
    importExportCtl.setupInputFileDrop()
    workspaceTreeCtl.setup()
    editorCtl.setup()
    menusCtl.setup()
    layoutCtl.setup()
    viewportSyncCtl.setup()
    appearanceCtl.setup()
    settingsWorkspaceCtl.setup()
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
    requestWindowClose: async () => {
      setStatus('正在安全保存并关闭…')
      const allowed = await documentLeaveGuard.requestLeave('关闭窗口')
      if (allowed) session.flushReadingPosition()
      else setStatus('已取消关闭')
      return allowed
    },
    setupAll,
  }
}
