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

export type DocumentSessionDom = {
  editor: HTMLTextAreaElement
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
  getUndoStack: () => Array<{ value: string; start: number; end: number }>
  getMaxUndoSteps: () => number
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
  updateSourceDocumentPath: (path: string, name: string) => void
  setupTitleEditing: () => void
  setupOutputView: () => void
  setupConvertButton: () => void
}

const MAX_UNDO_STEPS = 100

export function createDocumentSession(
  dom: DocumentSessionDom,
  deps: DocumentSessionDeps,
): DocumentSession {
  const doc = new DocumentModel()
  let markdown = doc.text
  let currentFile: string | null = doc.currentFile
  let draftFileName = doc.draftFileName
  let sourceDocument: SourceDocument | null = doc.sourceDocument
  const undoStack = doc.undoStack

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
    const hasDraftContent = Boolean((dom.editor?.value ?? markdown ?? '').trim())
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
    const raw = dom.editor.value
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

    if (options.immediate || text.length < 20_000) {
      if (wordCountTimer) {
        clearTimeout(wordCountTimer)
        wordCountTimer = null
      }
      apply()
      return
    }

    if (wordCountTimer) clearTimeout(wordCountTimer)
    wordCountTimer = setTimeout(() => {
      wordCountTimer = null
      const latest = dom.editor.value.trim()
      lastWordCountText = latest
      if (!latest) {
        dom.wordCountEl.textContent = '0 字'
        return
      }
      dom.wordCountEl.textContent = `${computeWordCount(latest)} 字`
    }, 180)
  }

  function setMarkdown(value: string) {
    undoStack.length = 0
    markdown = value
    doc.text = value
    dom.editor.value = value
    // 大文档：预览走虚拟窗口（controller 内处理）；大纲延后，避免打开时双倍全量扫描
    deps.renderPreview(value, { immediate: true })
    updateCount({ immediate: value.length < 20_000 })
    if (currentFile) deps.markDiskSaveBaseline(currentFile, value)
    deps.schedulePersist()
    if (value.length >= 16_000) deps.scheduleOutlineRefresh()
    else deps.refreshOutline()
    if (!dom.findReplaceBar.hidden) deps.refreshFindMatches({ keepIndex: false })
    deps.emitDocumentChanged?.({ text: value, immediate: true })
  }

  function renderOnly(options: { immediate?: boolean } = {}) {
    markdown = dom.editor.value
    doc.text = markdown
    // 原文视图隐藏时不必写大字符串到 rawOutput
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
    dom.editor.focus()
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
    syncSourceModeUi()
    if (options.statusMessage) deps.setStatus(options.statusMessage)
    if (options.toastMessage) deps.showToast(options.toastMessage, 'success')
  }

  function setOutputView(view: 'preview' | 'source') {
    const showPreview = view === 'preview'
    dom.preview.hidden = !showPreview
    dom.rawOutput.hidden = showPreview
    // 切到原文时再同步内容，避免预览模式下双份大文本
    if (!showPreview) dom.rawOutput.textContent = dom.editor.value
    else if (dom.rawOutput.textContent && dom.rawOutput.textContent.length > 20_000) {
      // 回到预览后释放大文本节点，降低内存与滚动压力
      dom.rawOutput.textContent = ''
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

  async function initLaunchOrSession() {
    try {
      const launchFile = await getLaunchFile()
      if (launchFile) {
        const kind = importFileKind(launchFile)
        if (kind === 'docx' || kind === 'xlsx') {
          await deps.importDroppedPath(launchFile)
          return
        }
        const text = await readTextFile(launchFile)
        clearSourceDocument()
        setCurrentFile(launchFile)
        setMarkdown(text)
        deps.setStatus(`已打开 ${currentFile}`)
        return
      }
    } catch (err) {
      deps.setStatus(`打开传入文件失败：${errMsg(err)}`)
    }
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
    getUndoStack: () => undoStack,
    getMaxUndoSteps: () => MAX_UNDO_STEPS,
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
    updateSourceDocumentPath,
    setupTitleEditing,
    setupOutputView,
    setupConvertButton,
  }
}
