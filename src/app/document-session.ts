/** 文档身份、源模式、会话恢复与标题栏 */

import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { sanitizeHtml } from '../lib/markdown'
import { fileNameFromPath } from '../lib/path'
import { readTextFile, getLaunchFile, errMsg } from '../services/fs'
import {
  loadSessionMarkdown,
  readStoredSessionMeta,
} from '../core/session'
import {
  DocumentModel,
  normalizeDraftFileName,
  draftSaveFileName as buildDraftSaveFileName,
  sourceKindLabel,
  type SourceDocument,
  type SourceDocumentKind,
} from '../core/document'
import { importFileKind } from '../core/file-kinds'
import type { EditorPort } from '../features/editor/editor-port'

export type DocumentSessionDom = {
  editor: EditorPort
  editorPanel: HTMLElement
  inputEmptyState: HTMLElement
  wordCountEl: HTMLElement
  windowDocumentTitle: HTMLElement
  windowDocumentTitleInput: HTMLInputElement
  sourceTypeBadge: HTMLElement
  sourceView: HTMLElement
  sourceViewContent: HTMLElement
  convertToMdBtn: HTMLButtonElement
  preview: HTMLElement
  rawOutput: HTMLElement
  outputViewToggle: HTMLButtonElement
  findReplaceBar: HTMLElement
}

export type DocumentSessionDeps = {
  renderPreview: (value: string, options?: { immediate?: boolean }) => void
  schedulePreviewRender: (value: string) => void
  clearPreviewImageCache: () => void
  schedulePersist: () => void
  markDiskSaveBaseline: (path: string | null, content?: string) => void
  cancelDiskSave: () => void
  refreshOutline: () => void
  scheduleOutlineRefresh: () => void
  refreshFindMatches: (options?: { keepIndex?: boolean; preferOffset?: number }) => void
  scheduleFindRefresh: () => void
  closeFindReplace: () => void
  isOutlineVisible: () => boolean
  setOutlineVisible: (visible: boolean) => void
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  importDroppedPath: (path: string) => Promise<void>
  /**
   * 系统「打开方式 / 双击文件」进入时应用文档优先布局
   * （收起文件树、退出阅读模式等；由 layout 实现）
   */
  applyExternalFileOpenLayout?: () => void
  /** 文档正文变更（全量替换 / 编辑） */
  emitDocumentChanged?: (payload: { text: string; immediate?: boolean }) => void
  /** 关闭当前文档 */
  emitDocumentClosed?: () => void
  /** Office 源模式开关 */
  emitSourceModeChanged?: (payload: { active: boolean }) => void
}

export type DocumentSession = {
  doc: DocumentModel
  getMarkdown: () => string
  setMarkdownState: (value: string) => void
  getCurrentFile: () => string | null
  getDraftFileName: () => string
  getSourceDocument: () => SourceDocument | null
  draftSaveFileName: () => string
  setDraftFileName: (value: string) => void
  syncWindowDocumentTitle: () => void
  setCurrentFile: (path: string | null) => void
  closeCurrentDocument: (options?: { status?: string }) => void
  setMarkdown: (value: string) => void
  renderOnly: (options?: { immediate?: boolean }) => void
  updateCount: () => void
  isSourceModeActive: () => boolean
  syncSourceModeUi: () => void
  clearSourceDocument: () => void
  convertSourceToMarkdownEdit: () => void
  openOfficeSource: (options: {
    kind: SourceDocumentKind
    name: string
    path?: string | null
    html: string
    markdown: string
    statusMessage?: string
    toastMessage?: string
  }) => void
  setOutputView: (view: 'preview' | 'source') => void
  restoreSession: () => Promise<string | null>
  initLaunchOrSession: () => Promise<void>
  /** 外部再次请求打开文件（单实例二次启动） */
  openExternalFile: (path: string) => Promise<void>
  updateSourceDocumentPath: (path: string, name: string) => void
  setupTitleEditing: () => void
  setupOutputView: () => void
  setupConvertButton: () => void
}

export function createDocumentSession(
  dom: DocumentSessionDom,
  deps: DocumentSessionDeps,
): DocumentSession {
  const doc = new DocumentModel()
  let markdown = doc.text
  let currentFile: string | null = doc.currentFile
  let draftFileName = doc.draftFileName
  let sourceDocument: SourceDocument | null = doc.sourceDocument

  function draftSaveFileName() {
    return buildDraftSaveFileName(draftFileName)
  }

  function setDraftFileName(value: string) {
    draftFileName = normalizeDraftFileName(value)
    doc.draftFileName = draftFileName
    syncWindowDocumentTitle()
  }

  function getDisplayDocumentTitle() {
    if (currentFile) return fileNameFromPath(currentFile)
    if (sourceDocument) {
      if (sourceDocument.path) return fileNameFromPath(sourceDocument.path)
      if (sourceDocument.name) return sourceDocument.name
    }
    const hasDraftContent = Boolean((dom.editor?.getValue() ?? markdown ?? '').trim())
    if (hasDraftContent) return draftFileName || '新建文件'
    return ''
  }

  function canEditDocumentTitle() {
    return !currentFile && !sourceDocument?.path
  }

  function syncWindowDocumentTitle() {
    const title = getDisplayDocumentTitle()
    const editable = canEditDocumentTitle()
    const fullPath = currentFile || sourceDocument?.path || null
    const display = title
    dom.windowDocumentTitle.textContent = display
    dom.windowDocumentTitle.title = fullPath ?? (editable ? '点击命名当前草稿' : '')
    dom.windowDocumentTitle.classList.toggle('is-editable', editable)
    dom.windowDocumentTitle.classList.toggle('is-empty', !display)
    dom.windowDocumentTitle.tabIndex = editable ? 0 : -1
    if (editable) {
      dom.windowDocumentTitle.setAttribute('role', 'button')
      dom.windowDocumentTitle.setAttribute(
        'aria-label',
        display ? `编辑文档名称，当前为${display}` : '命名当前草稿',
      )
    } else {
      dom.windowDocumentTitle.removeAttribute('role')
      dom.windowDocumentTitle.removeAttribute('aria-label')
    }
    dom.windowDocumentTitle.hidden = false
    dom.windowDocumentTitleInput.hidden = true
    document.title = display || 'MarkFlow'
    if (isTauri()) void getCurrentWindow().setTitle(display || 'MarkFlow').catch(() => undefined)
  }

  function setCurrentFile(path: string | null) {
    if (currentFile !== path) {
      deps.clearPreviewImageCache()
      deps.cancelDiskSave()
    }
    currentFile = path
    doc.currentFile = path
    if (path) setDraftFileName(fileNameFromPath(path))
    else {
      draftFileName = '新建文件'
      doc.draftFileName = draftFileName
      deps.markDiskSaveBaseline(null)
      syncWindowDocumentTitle()
    }
  }

  function closeCurrentDocument(options: { status?: string } = {}) {
    deps.cancelDiskSave()
    if (sourceDocument) {
      sourceDocument = null
      doc.sourceDocument = null
      syncSourceModeUi()
    }
    if (currentFile) {
      deps.clearPreviewImageCache()
      currentFile = null
      doc.currentFile = null
    }
    draftFileName = '新建文件'
    doc.draftFileName = draftFileName
    deps.markDiskSaveBaseline(null)
    setMarkdown('')
    syncWindowDocumentTitle()
    deps.setStatus(options.status ?? '就绪')
    deps.emitDocumentClosed?.()
  }

  let wordCountTimer: ReturnType<typeof setTimeout> | null = null
  let lastWordCountText: string | null = null

  function computeWordCount(text: string) {
    if (!text) return 0
    // 大文件避免两次全量正则扫描：单次遍历统计 CJK 与拉丁词
    if (text.length >= 20_000) {
      let cjk = 0
      let words = 0
      let inWord = false
      for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i)
        const isCjk =
          (code >= 0x4e00 && code <= 0x9fff)
          || (code >= 0x3040 && code <= 0x30ff)
          || (code >= 0xac00 && code <= 0xd7af)
        if (isCjk) {
          cjk += 1
          inWord = false
          continue
        }
        const isWordChar =
          (code >= 48 && code <= 57)
          || (code >= 65 && code <= 90)
          || (code >= 97 && code <= 122)
        if (isWordChar) {
          if (!inWord) {
            words += 1
            inWord = true
          }
        } else {
          inWord = false
        }
      }
      return cjk + words
    }
    const cjk = (text.match(/[一-鿿ぁ-ヿ가-힯]/g) || []).length
    const words = (text.replace(/[一-鿿ぁ-ヿ가-힯]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length
    return cjk + words
  }

  function updateCount(options: { immediate?: boolean } = {}) {
    const raw = dom.editor.getValue()
    const text = raw.trim()
    const empty = text.length === 0 && !sourceDocument
    dom.editorPanel.classList.toggle('is-editor-empty', empty)
    dom.inputEmptyState.setAttribute('aria-hidden', String(!empty))
    if (!text) {
      if (wordCountTimer) {
        clearTimeout(wordCountTimer)
        wordCountTimer = null
      }
      lastWordCountText = ''
      dom.wordCountEl.textContent = '0 字'
      return
    }
    if (text === lastWordCountText) return

    const apply = () => {
      lastWordCountText = text
      dom.wordCountEl.textContent = `${computeWordCount(text)} 字`
    }

    // 字数统计始终防抖：避免每个按键全量正则扫正文与预览抢帧
    if (options.immediate && text.length < 4_000) {
      if (wordCountTimer) {
        clearTimeout(wordCountTimer)
        wordCountTimer = null
      }
      apply()
      return
    }

    if (wordCountTimer) clearTimeout(wordCountTimer)
    const delay = text.length >= 40_000 ? 280 : text.length >= 8_000 ? 160 : 80
    wordCountTimer = setTimeout(() => {
      wordCountTimer = null
      const latest = dom.editor.getValue().trim()
      lastWordCountText = latest
      if (!latest) {
        dom.wordCountEl.textContent = '0 字'
        return
      }
      dom.wordCountEl.textContent = `${computeWordCount(latest)} 字`
    }, delay)
  }

  /** 载入/转换后强制回到文首 */
  function resetEditorPreviewToTop() {
    dom.editor.setSelection(0, 0, { focus: false })
    dom.editor.setScrollTop(0)
    dom.preview.scrollTop = 0
    requestAnimationFrame(() => {
      dom.editor.setScrollTop(0)
      dom.preview.scrollTop = 0
      requestAnimationFrame(() => {
        dom.editor.setScrollTop(0)
        dom.preview.scrollTop = 0
      })
    })
  }

  function setMarkdown(value: string) {
    markdown = value
    doc.text = value
    // 不进 history：打开/导入不是用户编辑
    dom.editor.setValue(value, { scroll: 'top', select: 'start' })
    deps.renderPreview(value, { immediate: true })
    resetEditorPreviewToTop()
    updateCount({ immediate: value.length < 20_000 })
    if (currentFile) deps.markDiskSaveBaseline(currentFile, value)
    deps.schedulePersist()
    // 打开/导入：大纲仅在可见时刷新；查找仅在面板打开时刷新
    deps.scheduleOutlineRefresh()
    if (!dom.findReplaceBar.hidden) deps.refreshFindMatches({ keepIndex: false })
    deps.emitDocumentChanged?.({ text: value, immediate: true })
  }

  function renderOnly(options: { immediate?: boolean } = {}) {
    markdown = dom.editor.getValue()
    doc.text = markdown
    if (!dom.rawOutput.hidden) dom.rawOutput.textContent = markdown
    updateCount({ immediate: options.immediate })
    if (!currentFile && !sourceDocument?.path) syncWindowDocumentTitle()
    deps.schedulePersist()
    deps.scheduleOutlineRefresh()
    if (!dom.findReplaceBar.hidden) deps.scheduleFindRefresh()
    if (options.immediate) deps.renderPreview(markdown, { immediate: true })
    else deps.schedulePreviewRender(markdown)
    deps.emitDocumentChanged?.({ text: markdown, immediate: options.immediate })
  }

  function isSourceModeActive() {
    return sourceDocument != null
  }

  function syncSourceModeUi() {
    const inSource = isSourceModeActive()
    dom.editorPanel.classList.toggle('is-source-mode', inSource)
    dom.sourceTypeBadge.hidden = !inSource
    dom.sourceView.hidden = !inSource
    dom.convertToMdBtn.hidden = !inSource

    if (sourceDocument) {
      dom.sourceTypeBadge.textContent = sourceKindLabel(sourceDocument.kind)
    } else {
      dom.sourceTypeBadge.textContent = ''
      dom.sourceViewContent.innerHTML = ''
    }
    deps.emitSourceModeChanged?.({ active: inSource })

    if (inSource) {
      if (!dom.findReplaceBar.hidden) deps.closeFindReplace()
      if (deps.isOutlineVisible()) deps.setOutlineVisible(false)
    }

    updateCount()
  }

  function clearSourceDocument() {
    sourceDocument = null
    doc.sourceDocument = null
    syncSourceModeUi()
    syncWindowDocumentTitle()
  }

  function convertSourceToMarkdownEdit() {
    if (!sourceDocument) {
      deps.showToast('当前没有可转换的文档', 'info')
      return
    }
    const label = sourceKindLabel(sourceDocument.kind)
    clearSourceDocument()
    resetEditorPreviewToTop()
    dom.editor.focus({ preventScroll: true })
    resetEditorPreviewToTop()
    deps.setStatus('已转为 Markdown，可继续编辑')
    deps.showToast(`已从 ${label} 转为 Markdown`, 'success')
  }

  function openOfficeSource(options: {
    kind: SourceDocumentKind
    name: string
    path?: string | null
    html: string
    markdown: string
    statusMessage?: string
    toastMessage?: string
  }) {
    sourceDocument = {
      kind: options.kind,
      name: options.name,
      path: options.path ?? null,
      html: options.html,
    }
    doc.sourceDocument = sourceDocument
    const baseName = options.name.replace(/\.(docx|xlsx)$/i, '') || '新建文件'
    setDraftFileName(baseName)
    if (currentFile !== null) deps.clearPreviewImageCache()
    currentFile = null
    doc.currentFile = null
    syncWindowDocumentTitle()
    setMarkdown(options.markdown)
    dom.sourceViewContent.innerHTML = sanitizeHtml(options.html)
    // 原文视图滚动容器是 .source-view，导入后也应回到顶部
    dom.sourceView.scrollTop = 0
    syncSourceModeUi()
    resetEditorPreviewToTop()
    if (options.statusMessage) deps.setStatus(options.statusMessage)
    if (options.toastMessage) deps.showToast(options.toastMessage, 'success')
  }

  function setOutputView(view: 'preview' | 'source') {
    const showPreview = view === 'preview'
    dom.preview.hidden = !showPreview
    dom.rawOutput.hidden = showPreview
    // 切到原文时再同步内容，避免预览模式下双份大文本
    if (!showPreview) {
      dom.rawOutput.textContent = dom.editor.getValue()
    } else {
      if (dom.rawOutput.textContent && dom.rawOutput.textContent.length > 20_000) {
        // 回到预览后释放大文本节点，降低内存与滚动压力
        dom.rawOutput.textContent = ''
      }
      // 源码视图期间可能只更新了 block map；切回预览时强制补 DOM
      // （previewDomStale 时 renderPreview 会整页/虚拟重建）
      deps.renderPreview(dom.editor.getValue(), { immediate: true })
    }
    dom.outputViewToggle.dataset.view = view
    dom.outputViewToggle.setAttribute('aria-pressed', String(!showPreview))
    dom.outputViewToggle.setAttribute(
      'aria-label',
      showPreview
        ? '输出视图切换器：当前为预览，点击切换至原文'
        : '输出视图切换器：当前为原文，点击切换至预览',
    )
    dom.outputViewToggle.title = showPreview ? '切换至原文' : '切换至预览'
    const copyButton = document.querySelector<HTMLButtonElement>('[data-quick-action="copy-preview"]')
    if (copyButton) copyButton.title = showPreview ? '复制当前预览的纯文本内容' : '复制转换后的 Markdown 原文'
  }

  async function restoreSession(): Promise<string | null> {
    const saved = readStoredSessionMeta()
    if (!saved) {
      setMarkdown('')
      return null
    }

    if (typeof saved.draftFileName === 'string') setDraftFileName(saved.draftFileName)
    const savedFile = typeof saved.currentFile === 'string' ? saved.currentFile : null

    if (savedFile && isTauri()) {
      try {
        const text = await readTextFile(savedFile)
        setCurrentFile(savedFile)
        setMarkdown(text)
        return `已恢复上次文件：${savedFile}`
      } catch {
        // 文件可能已移动/删除，继续尝试草稿正文
      }
    }

    let body: string | null = null
    if (saved.contentInDb) {
      try {
        body = await loadSessionMarkdown()
      } catch {
        body = null
      }
    }
    if (body == null && typeof saved.markdown === 'string') body = saved.markdown

    if (body != null && body.trim()) {
      setMarkdown(body)
      setCurrentFile(savedFile)
      if (savedFile) return `原文件不可用，已恢复上次编辑内容：${savedFile}`
      return '已恢复未保存草稿'
    }

    setMarkdown('')
    return null
  }

  /** 带文件启动后的统一收尾：文档布局 + 文首 + 焦点编辑区 */
  function finishExternalFileOpen() {
    deps.applyExternalFileOpenLayout?.()
    deps.closeFindReplace()
    if (deps.isOutlineVisible()) {
      // 大纲偏好保留；不因关联打开强行关掉
    }
    resetEditorPreviewToTop()
    // 双 rAF 后再 focus，避免与 setValue scroll top 抢滚动
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        resetEditorPreviewToTop()
        dom.editor.setSelection(0, 0, { focus: true, scrollIntoView: false })
        dom.editor.focus({ preventScroll: true })
      })
    })
  }

  /** 打开外部传入路径（启动参数 / 单实例二次打开） */
  async function openExternalFile(path: string) {
    const kind = importFileKind(path)
    if (kind === 'docx' || kind === 'xlsx') {
      await deps.importDroppedPath(path)
      finishExternalFileOpen()
      return
    }
    const text = await readTextFile(path)
    clearSourceDocument()
    setCurrentFile(path)
    setMarkdown(text)
    finishExternalFileOpen()
    deps.setStatus(`已打开 ${currentFile}`)
  }

  async function initLaunchOrSession() {
    try {
      const launchFile = await getLaunchFile()
      if (launchFile) {
        await openExternalFile(launchFile)
        return
      }
    } catch (err) {
      deps.setStatus(`打开传入文件失败：${errMsg(err)}`)
    }
    // 冷启动（点图标）：恢复会话/草稿，保留文件树与工程偏好
    const restored = await restoreSession()
    clearSourceDocument()
    deps.setStatus(restored || '就绪')
  }

  function updateSourceDocumentPath(path: string, name: string) {
    if (!sourceDocument) return
    sourceDocument = { ...sourceDocument, path, name }
    doc.sourceDocument = sourceDocument
  }

  function beginDraftFileNameEdit() {
    if (!canEditDocumentTitle()) return
    dom.windowDocumentTitleInput.value = draftFileName
    dom.windowDocumentTitle.hidden = true
    dom.windowDocumentTitleInput.hidden = false
    dom.windowDocumentTitleInput.focus()
    dom.windowDocumentTitleInput.select()
  }

  function finishDraftFileNameEdit(commit: boolean) {
    if (dom.windowDocumentTitleInput.hidden) return
    if (commit) {
      setDraftFileName(dom.windowDocumentTitleInput.value)
      deps.schedulePersist()
    } else {
      syncWindowDocumentTitle()
    }
  }

  function setupTitleEditing() {
    dom.windowDocumentTitle.addEventListener('click', beginDraftFileNameEdit)
    dom.windowDocumentTitle.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== 'F2') return
      event.preventDefault()
      beginDraftFileNameEdit()
    })
    dom.windowDocumentTitleInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        finishDraftFileNameEdit(true)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        finishDraftFileNameEdit(false)
      }
    })
    dom.windowDocumentTitleInput.addEventListener('blur', () => finishDraftFileNameEdit(true))
  }

  function setupOutputView() {
    dom.outputViewToggle.addEventListener('click', () => setOutputView(dom.rawOutput.hidden ? 'source' : 'preview'))
    setOutputView('preview')
  }

  function setupConvertButton() {
    dom.convertToMdBtn.addEventListener('click', () => convertSourceToMarkdownEdit())
  }

  return {
    doc,
    getMarkdown: () => markdown,
    setMarkdownState: (value) => {
      markdown = value
      doc.text = value
    },
    getCurrentFile: () => currentFile,
    getDraftFileName: () => draftFileName,
    getSourceDocument: () => sourceDocument,
    draftSaveFileName,
    setDraftFileName,
    syncWindowDocumentTitle,
    setCurrentFile,
    closeCurrentDocument,
    setMarkdown,
    renderOnly,
    updateCount,
    isSourceModeActive,
    syncSourceModeUi,
    clearSourceDocument,
    convertSourceToMarkdownEdit,
    openOfficeSource,
    setOutputView,
    restoreSession,
    initLaunchOrSession,
    openExternalFile,
    updateSourceDocumentPath,
    setupTitleEditing,
    setupOutputView,
    setupConvertButton,
  }
}
