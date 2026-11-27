/**
 * 文档身份、源模式、会话恢复与标题栏。
 *
 * ## 状态迁移（与 `DocumentModel.mode` 对齐）
 *
 * | 从 | 事件 | 到 | 副作用要点 |
 * |----|------|----|------------|
 * | empty | 输入 / 打开 md / 恢复草稿 | markdown-editing | 预览/查找按可见性刷新；有路径则 mark baseline |
 * | empty / markdown-editing | 导入 Office | office-source | 清 currentFile；关查找；展示原文 HTML |
 * | office-source | 转 MD | markdown-editing | 清 source；保留 markdown 正文；可编辑 |
 * | * | 关闭 | empty | 清源/路径/baseline；正文空；emit closed |
 *
 * 脏标记：`isDirty()` 委托 persistence（磁盘 baseline）；无路径时非空草稿为脏。
 */

import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { sanitizeHtml } from '../lib/markdown'
import { hydrateDocumentImagesLazily } from '../lib/lazy-document-images'
import { fileNameFromPath } from '../lib/path'
import { readTextFile, getLaunchFile, errMsg } from '../services/fs'
import { openOriginalDocument, resolveRelativePath, readFileBytes } from '../lib/io'
import { isRelativeImageSource, imageMimeType } from '../features/preview/images'
import {
  canUseNativeEngine,
  nativeDocumentImagePreviews,
  nativeDocxAllPreviewImages,
  nativeXlsxPreviewImage,
} from '../lib/native-engine'
import {
  loadSessionMarkdown,
  readStoredSessionMeta,
} from '../core/session'
import {
  DocumentModel,
  normalizeDraftFileName,
  draftSaveFileName as buildDraftSaveFileName,
  sourceKindLabel,
  type DocumentMode,
  type EmbeddedDocumentImage,
  type SourceDocument,
  type SourceDocumentKind,
} from '../core/document'
import { documentKindLabel, importFileKind } from '../core/file-kinds'
import type { EditorPort } from '../features/editor/editor-port'
import { loadRecovery, recoveryNeedsAttention, removeRecovery } from '../core/recovery'
import { createReadingPosition } from './reading-position'

export type DocumentSessionDom = {
  editor: EditorPort
  editorPanel: HTMLElement
  inputEmptyState: HTMLElement
  wordCountEl: HTMLElement
  windowDocumentTitle: HTMLElement
  windowDocumentTitleInput: HTMLInputElement
  sourceTypeBadge: HTMLElement
  openOriginalBtn: HTMLButtonElement
  sourceView: HTMLElement
  sourceViewContent: HTMLElement
  preview: HTMLElement
  rawOutput: HTMLElement
  findReplaceBar: HTMLElement
}

export type DocumentSessionDeps = {
  renderPreview: (value: string, options?: { immediate?: boolean }) => void
  schedulePreviewRender: (value: string) => void
  clearPreviewImageCache: () => void
  schedulePersist: () => void
  markDiskSaveBaseline: (path: string | null, content?: string) => void
  cancelDiskSave: () => void
  /** 磁盘/草稿脏标记；由 persistence 实现 */
  isDirty?: () => boolean
  refreshFindMatches: (options?: { keepIndex?: boolean; preferOffset?: number }) => void
  scheduleFindRefresh: () => void
  closeFindReplace: () => void
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  importDroppedPath: (path: string) => Promise<boolean>
  /** 单实例再次打开文件前复用统一文档离开守卫。 */
  confirmDocumentLeave?: (actionLabel: string) => Promise<boolean>
  chooseRecovery?: (path: string, diskChanged: boolean) => Promise<'restore' | 'disk' | 'cancel'>
  /**
   * 系统「打开方式 / 双击文件」进入时应用文档优先布局
   * （收起文件树、退出阅读模式等；由 layout 实现）
   */
  applyExternalFileOpenLayout?: () => void
  /** 导入 Office / 需要编辑时，强制主表面=源码 */
  ensureEditorSurface?: () => void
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
  openMarkdownContent: (path: string, disk: string | null) => Promise<boolean>
  renderOnly: (options?: { immediate?: boolean }) => void
  updateCount: () => void
  isSourceModeActive: () => boolean
  /** empty | markdown-editing | office-source */
  getMode: () => DocumentMode
  /**
   * 是否有未保存变更。优先 persistence 磁盘 baseline；
   * 否则回退 DocumentModel（测试/无 persistence 场景）。
   */
  isDirty: () => boolean
  syncSourceModeUi: () => void
  clearSourceDocument: () => void
  openOfficeSource: (options: {
    kind: SourceDocumentKind
    name: string
    path?: string | null
    html: string
    markdown: string
    embeddedImages?: EmbeddedDocumentImage[]
    embeddedImageCount?: number
    statusMessage?: string
    toastMessage?: string
  }) => void
  restoreSession: () => Promise<string | null>
  initLaunchOrSession: (options?: { restoreSession?: boolean }) => Promise<void>
  /** 外部再次请求打开文件（单实例二次启动） */
  openExternalFile: (path: string) => Promise<void>
  updateSourceDocumentPath: (path: string, name: string) => void
  setupTitleEditing: () => void
  flushReadingPosition: () => void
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
  const readingPosition = createReadingPosition({
    editor: dom.editor.getScrollEl(),
    preview: dom.preview,
    source: dom.sourceView,
  })
  let scrollResetVersion = 0

  dom.openOriginalBtn.addEventListener('click', async () => {
    const path = sourceDocument?.path
    if (!path || !isTauri()) return
    dom.openOriginalBtn.disabled = true
    try {
      await openOriginalDocument(path)
    } catch (error) {
      deps.showToast(`打开原件失败：${errMsg(error)}`, 'error')
    } finally {
      dom.openOriginalBtn.disabled = false
    }
  })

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
    document.title = display || '阅然'
    if (isTauri()) void getCurrentWindow().setTitle(display || '阅然').catch(() => undefined)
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
      doc.markDiskBaseline(null)
      syncWindowDocumentTitle()
    }
  }

  function getMode(): DocumentMode {
    // 与 DocumentModel.mode 同一规则，但 text 以编辑器为准（编辑中可能尚未写回 doc.text）
    if (sourceDocument) return 'office-source'
    const text = (dom.editor?.getValue?.() ?? markdown ?? '').trim()
    if (currentFile || text.length > 0) return 'markdown-editing'
    return 'empty'
  }

  function isDirty(): boolean {
    if (deps.isDirty) return deps.isDirty()
    return doc.isDirty(dom.editor?.getValue?.() ?? markdown)
  }

  function closeCurrentDocument(options: { status?: string } = {}) {
    readingPosition.pause()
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
    doc.markDiskBaseline(null)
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

  function resetScrollThenRestore(restore: () => void) {
    const version = ++scrollResetVersion
    dom.editor.setSelection(0, 0, { focus: false })
    const reset = () => {
      dom.editor.setScrollTop(0)
      dom.preview.scrollTop = 0
      dom.sourceView.scrollTop = 0
    }
    reset()
    requestAnimationFrame(() => {
      if (version !== scrollResetVersion) return
      reset()
      requestAnimationFrame(() => {
        if (version !== scrollResetVersion) return
        reset()
        restore()
      })
    })
  }

  function setMarkdown(value: string) {
    const restore = readingPosition.begin(sourceDocument?.path ?? currentFile, sourceDocument !== null)
    // 防御：原生转换偶发缺字段时不要对 undefined 取 .length
    const text = typeof value === 'string' ? value : String(value ?? '')
    markdown = text
    doc.text = text
    // 不进 history：打开/导入不是用户编辑
    try {
      dom.editor.setValue(text, { scroll: 'top', select: 'start' })
    } catch (err) {
      console.error('[session] editor.setValue failed', err)
    }
    // 导入 Office 时预览面板常隐藏；预览失败不能阻断打开
    try {
      deps.renderPreview(text, { immediate: true })
    } catch (err) {
      console.error('[session] renderPreview failed', err)
    }
    try {
      resetScrollThenRestore(restore)
      updateCount({ immediate: text.length < 20_000 })
    } catch (err) {
      console.error('[session] updateCount failed', err)
    }
    if (currentFile) {
      try {
        deps.markDiskSaveBaseline(currentFile, text)
        doc.markDiskBaseline(currentFile, text)
      } catch {
        // ignore baseline errors on import
      }
    }
    try {
      deps.schedulePersist()
    } catch {
      // ignore
    }
    // 打开/导入：查找仅在面板打开时刷新
    try {
      if (!dom.findReplaceBar.hidden) deps.refreshFindMatches({ keepIndex: false })
    } catch {
      // ignore find refresh
    }
    try {
      deps.emitDocumentChanged?.({ text, immediate: true })
    } catch {
      // ignore
    }
  }

  function renderOnly(options: { immediate?: boolean } = {}) {
    markdown = dom.editor.getValue()
    doc.text = markdown
    updateCount({ immediate: options.immediate })
    if (!currentFile && !sourceDocument?.path) syncWindowDocumentTitle()
    deps.schedulePersist()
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
    dom.openOriginalBtn.hidden = !sourceDocument?.path || !isTauri()
    dom.sourceView.hidden = !inSource

    if (sourceDocument) {
      const sourceLabel = sourceDocument.kind === 'document'
        ? documentKindLabel(sourceDocument.name)
        : sourceKindLabel(sourceDocument.kind)
      const sourceViewKind = sourceDocument.kind === 'document' && sourceLabel === 'Excel'
        ? 'xlsx'
        : sourceDocument.kind
      dom.sourceTypeBadge.textContent = sourceLabel
      dom.sourceView.dataset.sourceKind = sourceViewKind
      dom.sourceView.setAttribute('aria-label', `${sourceLabel} 内容预览`)
    } else {
      dom.sourceTypeBadge.textContent = ''
      delete dom.sourceView.dataset.sourceKind
      dom.sourceView.setAttribute('aria-label', '原始文档预览')
      dom.sourceViewContent.innerHTML = ''
    }
    deps.emitSourceModeChanged?.({ active: inSource })

    if (inSource) {
      if (!dom.findReplaceBar.hidden) deps.closeFindReplace()
    }

    updateCount()
  }

  function clearSourceDocument() {
    if (sourceDocument) {
      readingPosition.pause()
      ++scrollResetVersion
    }
    sourceDocument = null
    doc.sourceDocument = null
    syncSourceModeUi()
    syncWindowDocumentTitle()
  }

  function openOfficeSource(options: {
    kind: SourceDocumentKind
    name: string
    path?: string | null
    html: string
    markdown: string
    embeddedImages?: EmbeddedDocumentImage[]
    embeddedImageCount?: number
    statusMessage?: string
    toastMessage?: string
  }) {
    readingPosition.pause()
    ++scrollResetVersion
    sourceDocument = {
      kind: options.kind,
      name: options.name,
      path: options.path ?? null,
      html: options.html,
      embeddedImages: options.embeddedImages ?? [],
      embeddedImageCount: options.embeddedImageCount ?? options.embeddedImages?.length ?? 0,
    }
    const openedSource = sourceDocument
    doc.sourceDocument = sourceDocument
    const baseName = options.name.replace(/\.[^.]+$/i, '') || '新建文件'
    setDraftFileName(baseName)
    if (currentFile !== null) deps.clearPreviewImageCache()
    currentFile = null
    doc.currentFile = null
    syncWindowDocumentTitle()
    const mdText = typeof options.markdown === 'string' ? options.markdown : ''
    const sourceHtml = typeof options.html === 'string' ? options.html : ''
    const sourcePath = options.path ?? null
    // 大文档：先切源码态，正文/预览延后一帧，避免和转换结果一起堵死 UI
    requestAnimationFrame(() => {
      if (sourceDocument !== openedSource) return
      setMarkdown(mdText)
      try {
        // 源预览 HTML 过大时只挂摘要，避免 innerHTML 卡死
        if (sourceHtml.length > 1_500_000) {
          const imgCount = (sourceHtml.match(/<img\b/gi) || []).length
          dom.sourceViewContent.innerHTML = sanitizeHtml(
            `<p class="source-empty">原文较大（约 ${Math.round(sourceHtml.length / 1024)} KB，含 ${imgCount} 张图）。请用「预览」查看，或关闭后按需再开。</p>${sourceHtml.slice(0, 400_000)}`,
          )
        } else {
          dom.sourceViewContent.innerHTML = sourceHtml
            ? sanitizeHtml(sourceHtml)
            : '<p class="source-empty">（无原文 HTML）</p>'
        }
      } catch {
        dom.sourceViewContent.innerHTML =
          '<p class="source-empty">原文预览渲染失败（文档过大或含不支持内容）。可切换到 Markdown 预览。</p>'
      }
      void resolveSourceViewImages(sourcePath)
      if (
        openedSource.kind === 'document'
        && openedSource.path
        && (openedSource.embeddedImageCount ?? 0) > (openedSource.embeddedImages?.length ?? 0)
      ) {
        void loadAnydocImagesInBackground(openedSource)
      }
    })
    // 原文视图滚动容器是 .source-view，导入后也应回到顶部
    dom.sourceView.scrollTop = 0
    syncSourceModeUi()
    // 导入 Office 后强制源码表面，显示 Word/Excel 原文 HTML（可滚动）
    deps.ensureEditorSurface?.()
    if (options.statusMessage) deps.setStatus(options.statusMessage)
    if (options.toastMessage) deps.showToast(options.toastMessage, 'success')
  }

  function hydrateAnydocImages(root: ParentNode, images: EmbeddedDocumentImage[]) {
    const scrollRoot = root === dom.sourceViewContent ? dom.sourceView : dom.preview
    hydrateDocumentImagesLazily(root, scrollRoot, images)
  }

  async function loadAnydocImagesInBackground(openedSource: SourceDocument) {
    if (!openedSource.path) return
    try {
      const images = await nativeDocumentImagePreviews(openedSource.path)
      if (sourceDocument !== openedSource) return
      openedSource.embeddedImages = images
      doc.sourceDocument = openedSource
      hydrateAnydocImages(dom.sourceViewContent, images)
      hydrateAnydocImages(dom.preview, images)
      deps.setStatus(`已加载 ${images.length} 张图片`)
    } catch (error) {
      if (sourceDocument !== openedSource) return
      console.warn('[source-view] anydoc background image load failed', error)
      deps.setStatus(`正文已打开，图片后台加载失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Word 原文预览：相对路径 img → 本地 blob（分批，避免一次读几百张图卡死） */
  async function resolveSourceViewImages(baseFile: string | null) {
    if (!isTauri()) return
    const imgs = [
      ...dom.sourceViewContent.querySelectorAll<HTMLImageElement>('img[src], img[data-mf-rel]'),
    ]
    if (!imgs.length) return

    // 先按类型分流：word-image 走批量取图（一次读盘+并行压缩，比逐张快一个数量级），
    // excel-image / 相对路径仍逐张处理。
    const wordPlaceholders: { image: HTMLImageElement; index: number }[] = []
    const others: HTMLImageElement[] = []
    hydrateDocumentImagesLazily(
      dom.sourceViewContent,
      dom.sourceView,
      sourceDocument?.embeddedImages ?? [],
    )
    for (const image of imgs) {
      const source = (image.getAttribute('src') || image.dataset.mfRel || '').trim()
      if (!source || source.startsWith('data:') || source.startsWith('blob:')) continue
      if (source.startsWith('http:') || source.startsWith('https:')) continue
      const anydocMatch = source.match(/^document-image-(\d+)$/)
      if (anydocMatch) {
        // anydoc 图片由可视区观察器按需解码，避免数百张图同时卡住 UI。
        continue
      }
      const wordMatch = source.match(/^word-image(?:-(\d+))?$/)
      if (wordMatch) {
        const index = wordMatch[1] != null ? Number(wordMatch[1]) : 0
        if (Number.isFinite(index)) wordPlaceholders.push({ image, index })
        continue
      }
      others.push(image)
    }

    let officeOk = 0
    let officeFirstErr = ''
    const officeTotal = wordPlaceholders.length

    // Word 批量取图：一次调用拿全部，按下标分配 src
    if (wordPlaceholders.length && canUseNativeEngine() && baseFile) {
      try {
        const all = await nativeDocxAllPreviewImages(baseFile)
        const byIndex = new Map(all.map((p) => [p.index, p.dataUrl]))
        for (const { image, index } of wordPlaceholders) {
          const url = byIndex.get(index)
          if (url) {
            image.loading = 'lazy'
            image.decoding = 'async'
            image.src = url
            officeOk += 1
          }
        }
      } catch (err) {
        officeFirstErr = err instanceof Error ? err.message : String(err)
        console.warn('[source-view] batch word-image resolve failed', { baseFile, err })
      }
    }

    // Excel（量通常小）+ 相对路径图：逐张
    const yieldToUi = () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve())
      })
    let i = 0
    for (const image of others) {
      const source = (image.getAttribute('src') || image.dataset.mfRel || '').trim()
      const excelMatch = source.match(/^excel-image(?:-(\d+))?$/)
      if (excelMatch) {
        const index = excelMatch[1] != null ? Number(excelMatch[1]) : 0
        if (!baseFile || !canUseNativeEngine() || !Number.isFinite(index)) continue
        try {
          const preview = await nativeXlsxPreviewImage(baseFile, index)
          image.loading = 'lazy'
          image.decoding = 'async'
          image.src = preview.dataUrl
        } catch (err) {
          officeFirstErr ||= `${source} → ${err instanceof Error ? err.message : String(err)}`
          console.warn('[source-view] excel-image resolve failed', { baseFile, source, err })
        }
        i += 1
        if (i % 3 === 0) await yieldToUi()
        continue
      }
      if (!baseFile) continue
      if (!isRelativeImageSource(source)) continue
      try {
        let rel = source
        try {
          rel = decodeURIComponent(source)
        } catch {
          rel = source
        }
        const abs = await resolveRelativePath(baseFile, rel)
        const bytes = await readFileBytes(abs)
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayLike<number>)
        const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer
        const url = URL.createObjectURL(
          new Blob([ab], { type: imageMimeType(rel) }),
        )
        image.loading = 'lazy'
        image.decoding = 'async'
        image.src = url
      } catch (err) {
        console.warn('[source-view] resolve image failed', { baseFile, source, err })
      }
      i += 1
      if (i % 6 === 0) await yieldToUi()
    }

    // 诊断上报
    if (officeTotal > 0) {
      if (officeOk > 0 && !officeFirstErr) {
        deps.setStatus(`已加载 ${officeOk} 张图片`)
      } else if (officeOk === 0) {
        deps.setStatus(`图片加载失败（0/${officeTotal}）：${officeFirstErr || '未知原因'}`)
      } else {
        deps.setStatus(`图片部分加载（${officeOk}/${officeTotal}）：${officeFirstErr}`)
      }
    }
  }

  async function openMarkdownContent(path: string, disk: string | null): Promise<boolean> {
    let recovery = null
    try { recovery = await loadRecovery(path) } catch {
      deps.showToast('恢复副本暂时无法读取，原文件不受影响', 'info')
    }
    let value = disk
    let baseline = disk
    if (recoveryNeedsAttention(recovery, disk) && recovery) {
      const decision = await deps.chooseRecovery?.(path, disk !== recovery.baseline) ?? 'cancel'
      if (decision === 'cancel') return false
      if (decision === 'restore') {
        value = recovery.markdown
        baseline = recovery.baseline
      } else {
        await removeRecovery(path, recovery.markdown)
      }
    } else if (recovery && recovery.markdown === disk) {
      await removeRecovery(path, recovery.markdown)
    }
    if (value === null) return false
    clearSourceDocument()
    setCurrentFile(path)
    setMarkdown(value)
    deps.markDiskSaveBaseline(path, baseline ?? '')
    doc.markDiskBaseline(path, baseline ?? '')
    // 恢复只回到编辑器，不因为加载动作自动覆盖原文件。
    deps.cancelDiskSave()
    if (value !== disk) deps.showToast('已恢复未保存修改，原文件尚未改动', 'info')
    return true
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
      let text: string | null = null
      try {
        text = await readTextFile(savedFile)
      } catch {
        // 原文件消失时，仍尝试独立恢复副本。
      }
      if (await openMarkdownContent(savedFile, text)) return `已恢复上次文档：${savedFile}`
      return null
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
      setCurrentFile(savedFile)
      setMarkdown(body)
      if (savedFile) return `原文件不可用，已恢复上次编辑内容：${savedFile}`
      return '已恢复未保存草稿'
    }

    setMarkdown('')
    return null
  }

  /** 带文件启动后应用文档布局；滚动位置由载入流程恢复。 */
  function finishExternalFileOpen() {
    deps.applyExternalFileOpenLayout?.()
    deps.closeFindReplace()
    if (!currentFile || sourceDocument) return
    const openedPath = currentFile
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (currentFile !== openedPath || sourceDocument) return
        dom.editor.focus({ preventScroll: true })
      })
    })
  }

  /** 打开外部传入路径（启动参数 / 单实例二次打开） */
  async function openExternalFile(path: string) {
    const kind = importFileKind(path)
    if (kind && kind !== 'markdown') {
      const imported = await deps.importDroppedPath(path)
      if (!imported) return
      finishExternalFileOpen()
      return
    }
    if (!kind) throw new Error('暂不支持此文档格式')
    if (deps.confirmDocumentLeave && !(await deps.confirmDocumentLeave('打开另一份文档'))) return
    const text = await readTextFile(path)
    if (!(await openMarkdownContent(path, text))) return
    finishExternalFileOpen()
    deps.setStatus(`已打开 ${currentFile}`)
  }

  async function initLaunchOrSession(options: { restoreSession?: boolean } = {}) {
    try {
      const launchFile = await getLaunchFile()
      if (launchFile) {
        await openExternalFile(launchFile)
        return
      }
    } catch (err) {
      deps.setStatus(`打开传入文件失败：${errMsg(err)}`)
    }
    if (options.restoreSession === false) {
      clearSourceDocument()
      setCurrentFile(null)
      setMarkdown('')
      deps.setStatus('已新建空白文档')
      return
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
    openMarkdownContent,
    renderOnly,
    updateCount,
    isSourceModeActive,
    getMode,
    isDirty,
    syncSourceModeUi,
    clearSourceDocument,
    openOfficeSource,
    restoreSession,
    initLaunchOrSession,
    openExternalFile,
    updateSourceDocumentPath,
    setupTitleEditing,
    flushReadingPosition: readingPosition.flush,
  }
}
