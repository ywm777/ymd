/** 导入 / 导出 / 拖放：打开 md、Office、保存与导出 */

import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  canUseNativeEngine,
  cancelTask,
  nativeDocumentToMarkdown,
  nativeDocumentImagePreviews,
  nativeDocxAllPreviewImages,
  nativeDocxToSourceAndMarkdown,
  nativeMarkdownToDocx,
  nativeMarkdownToHtmlDocument,
  nativeXlsxPreviewImage,
  nativeXlsxToMarkdown,
  onTaskProgress,
} from '../../lib/native-engine'
import { isSaveWordImagesEnabled } from '../../core/import-prefs'
import { consumeExportImageMode } from '../../core/export-prefs'
import {
  isLocalImageSource,
  listMarkdownImageSources,
  rewriteMarkdownImageSources,
} from '../../core/markdown-image-policy'
import type { EmbeddedDocumentImage } from '../../core/document'
import { fileNameFromPath } from '../../lib/path'
import { imageMimeType } from '../preview/images'
import {
  documentFormatFromPath,
  documentKindLabel,
  importFileKind,
  SUPPORTED_IMPORT_EXTENSIONS,
  type ImportFileKind,
} from '../../core/file-kinds'
import {
  pickOpenFile,
  pickFilePath,
  pickSavePath,
  writeTextFile,
  writeBytesFile,
  ensureDir,
  readTextFile,
  readFileBytes,
  resolveRelativePath,
  swapExtension,
  errMsg,
} from '../../services/fs'

import type { EditorPort } from '../editor/editor-port'

export type ImportExportDom = {
  editor: EditorPort
  editorPanel: HTMLElement
  contentStageBody: HTMLElement
  inputDropOverlay: HTMLElement
  inputDropTitle: HTMLElement
  inputDropHint: HTMLElement
  taskCancelBtn: HTMLButtonElement
}

export type ImportExportDeps = {
  getCurrentFile: () => string | null
  setCurrentFile: (path: string | null) => void
  setMarkdown: (value: string) => void
  clearSourceDocument: () => void
  setDraftFileName: (value: string) => void
  draftSaveFileName: () => string
  /** Word/Excel 源路径：导出 md 时把 word-image-N / excel-image-N 落成真实图片 */
  getOfficeSourcePath?: () => string | null
  getOfficeSourceKind?: () => 'docx' | 'xlsx' | 'document' | null
  getEmbeddedDocumentImages?: () => EmbeddedDocumentImage[]
  openOfficeSource: (options: {
    kind: 'docx' | 'xlsx' | 'document'
    name: string
    path?: string | null
    html: string
    markdown: string
    embeddedImages?: EmbeddedDocumentImage[]
    embeddedImageCount?: number
    statusMessage?: string
    toastMessage?: string
  }) => void
  markDiskSaveBaseline: (path: string | null, content?: string) => void
  isPathInsideWorkspace: (path: string | null | undefined) => boolean
  renderWorkspaceTree: () => void | Promise<void>
  setBusy: (value: boolean, msg?: string) => void
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  /** 在当前内容将被另一份文档替换前统一保存/确认。 */
  confirmDocumentLeave?: (actionLabel: string) => Promise<boolean>
  /** 同步 editor 内容到外部 markdown 状态（保存时） */
  syncEditorMarkdown: (value: string) => void
}

export type ImportExportController = {
  openMarkdownPath: (path: string) => Promise<void>
  /** 成功替换当前文档时返回 true；取消或已提示的导入失败返回 false。 */
  importDroppedPath: (path: string) => Promise<boolean>
  importDroppedBrowserFile: (file: File) => Promise<void>
  browseInputFile: () => Promise<void>
  openMarkdown: () => Promise<void>
  saveMarkdown: () => Promise<void>
  /** 供文档离开守卫调用；取消或失败返回 false。 */
  saveMarkdownForLeave: () => Promise<boolean>
  saveMarkdownAs: () => Promise<void>
  convertOfficeToMarkdown: (kind: 'docx' | 'xlsx') => Promise<void>
  exportHtml: () => Promise<void>
  exportDocx: () => Promise<void>
  exportCurrentMarkdown: () => Promise<void>
  exportCurrentHtml: () => Promise<void>
  exportCurrentDocx: () => Promise<void>
  setupInputFileDrop: () => void
}

export function createImportExportController(
  dom: ImportExportDom,
  deps: ImportExportDeps,
): ImportExportController {
  let markdownImportInFlight = false

  function nextPaint() {
    return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }

  function parentDirOf(filePath: string): string {
    const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
    return slash >= 0 ? filePath.slice(0, slash) : filePath
  }

  function fileStemOf(filePath: string): string {
    const name = fileNameFromPath(filePath)
    return name.replace(/\.[^.]+$/, '') || 'document'
  }

  function decodeDataUrl(dataUrl: string): { mime: string; bytes: Uint8Array } | null {
    const m = dataUrl.match(/^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,(.+)$/i)
    if (!m) return null
    const mime = m[1] || 'application/octet-stream'
    const b64 = m[2]
    try {
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
      return { mime, bytes }
    } catch {
      return null
    }
  }

  function extFromMime(mime: string): string {
    const m = mime.toLowerCase()
    if (m.includes('png')) return 'png'
    if (m.includes('jpeg') || m.includes('jpg')) return 'jpg'
    if (m.includes('gif')) return 'gif'
    if (m.includes('webp')) return 'webp'
    if (m.includes('bmp')) return 'bmp'
    if (m.includes('svg')) return 'svg'
    if (m.includes('avif')) return 'avif'
    return 'jpg'
  }

  function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
    let binary = ''
    const chunkSize = 0x8000
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
    }
    return `data:${mime};base64,${btoa(binary)}`
  }

  async function forEachConcurrent<T>(
    items: T[],
    limit: number,
    worker: (item: T, index: number) => Promise<void>,
  ) {
    let cursor = 0
    const run = async () => {
      while (cursor < items.length) {
        const index = cursor
        cursor += 1
        await worker(items[index], index)
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()))
  }

  /** 按设置把 Markdown 图片保留、嵌入 Base64，或集中写入同名图片目录。 */
  async function materializeOfficeImagesForMarkdown(
    markdown: string,
    mdPath: string,
  ): Promise<{ markdown: string; imageCount: number }> {
    const mode = consumeExportImageMode()
    if (mode === 'original') return { markdown, imageCount: 0 }

    const officePath = deps.getOfficeSourcePath?.() || null
    const officeKind = deps.getOfficeSourceKind?.() || null
    const hasData = markdown.includes('data:image')
    const hasWord = markdown.includes('word-image')
    const hasExcel = markdown.includes('excel-image')
    const hasDocument = markdown.includes('document-image')
    if (!hasData && !hasWord && !hasExcel && !hasDocument) {
      return { markdown, imageCount: 0 }
    }

    const tokenToData = new Map<string, string>()
    const tokenPattern = /!\[[^\]]*\]\(((?:word|excel|document)-image(?:-(\d+))?)\)/g
    const tokenMatches = [...markdown.matchAll(tokenPattern)]
    const requested = new Map<string, number>()
    tokenMatches.forEach((match) => {
      const index = match[2] == null ? 0 : Number(match[2])
      if (Number.isFinite(index)) requested.set(match[1], index)
    })

    const isDocx = Boolean(officePath && (officeKind === 'docx' || /\.docx$/i.test(officePath)))
    const isXlsx = Boolean(officePath && (officeKind === 'xlsx' || /\.xlsx$/i.test(officePath)))
    const isDocument = officeKind === 'document'

    if (officePath && hasWord && isDocx && canUseNativeEngine()) {
      try {
        deps.setStatus('正在准备 Word 图片…')
        const all = await nativeDocxAllPreviewImages(officePath)
        const byIndex = new Map(all.map((item) => [item.index, item.dataUrl]))
        requested.forEach((index, token) => {
          if (token.startsWith('word-image') && byIndex.has(index)) tokenToData.set(token, byIndex.get(index)!)
        })
      } catch (err) {
        console.warn('[export-md] batch word-image fetch failed', { officePath, err })
      }
    }

    if (officePath && hasExcel && isXlsx && canUseNativeEngine()) {
      for (const [token, index] of requested) {
        if (!token.startsWith('excel-image')) continue
        try {
          tokenToData.set(token, (await nativeXlsxPreviewImage(officePath, index)).dataUrl)
        } catch (err) {
          console.warn('[export-md] excel-image fetch failed', { token, index, err })
        }
      }
    }

    if (hasDocument) {
      let images = deps.getEmbeddedDocumentImages?.() ?? []
      if (!images.length && officePath && isDocument && canUseNativeEngine()) {
        try {
          images = await nativeDocumentImagePreviews(officePath)
        } catch (err) {
          console.warn('[export-md] document-image fetch failed', { officePath, err })
        }
      }
      const byIndex = new Map(images.map((item) => [item.index, item.dataUrl]))
      requested.forEach((index, token) => {
        if (token.startsWith('document-image') && byIndex.has(index)) tokenToData.set(token, byIndex.get(index)!)
      })
    }

    // 普通 Markdown 的本地图片也遵守导出策略。相对路径始终以当前文档为基准，
    // 另存到其他目录时不会因为目标位置改变而失效。
    const localSourceToData = new Map<string, string>()
    const sourceFile = deps.getCurrentFile() || officePath
    if (sourceFile && canUseNativeEngine()) {
      const localSources = listMarkdownImageSources(markdown).filter(isLocalImageSource)
      let completed = 0
      await forEachConcurrent(localSources, 6, async (source) => {
        try {
          let decodedSource = source
          try { decodedSource = decodeURIComponent(source) } catch { /* 保留原始路径 */ }
          const isAbsolute = /^[a-zA-Z]:[\\/]/.test(decodedSource)
            || decodedSource.startsWith('\\\\')
            || decodedSource.startsWith('/')
          const absolute = isAbsolute
            ? decodedSource
            : await resolveRelativePath(sourceFile, decodedSource)
          const bytes = await readFileBytes(absolute)
          localSourceToData.set(source, bytesToDataUrl(bytes, imageMimeType(source)))
        } catch (err) {
          console.warn('[export-md] local image read failed', { source, sourceFile, err })
        } finally {
          completed += 1
          if (localSources.length >= 20 && (completed % 20 === 0 || completed === localSources.length)) {
            deps.setStatus(`正在准备图片 ${completed}/${localSources.length}…`)
          }
        }
      })
    }

    if (mode === 'base64') {
      const replacements = new Map([...tokenToData, ...localSourceToData])
      const next = rewriteMarkdownImageSources(markdown, replacements)
      const embeddedCount = new Set(
        [...next.matchAll(/!\[[^\]]*\]\((data:image\/[^)]+)\)/g)].map((match) => match[1]),
      ).size
      return { markdown: next, imageCount: embeddedCount }
    }

    if (!canUseNativeEngine()) return { markdown, imageCount: 0 }
    const sep = mdPath.includes('\\') ? '\\' : '/'
    const dirName = `${fileStemOf(mdPath)}_images`
    const imagesDir = `${parentDirOf(mdPath)}${sep}${dirName}`
    try {
      await ensureDir(imagesDir)
    } catch (err) {
      console.warn('[export-md] ensureDir failed', { imagesDir, err })
      return { markdown, imageCount: 0 }
    }

    let next = markdown
    let imageCount = 0
    const sourceToRelative = new Map<string, string>()
    const writeImage = async (source: string, preferredName: string) => {
      const cached = sourceToRelative.get(source)
      if (cached) return cached
      const decoded = decodeDataUrl(source.replace(/\s+/g, ''))
      if (!decoded) return null
      const file = `${preferredName}.${extFromMime(decoded.mime)}`
      try {
        await writeBytesFile(`${imagesDir}${sep}${file}`, decoded.bytes)
        const relative = `${dirName}/${file}`.replace(/\\/g, '/')
        sourceToRelative.set(source, relative)
        imageCount += 1
        return relative
      } catch (err) {
        console.warn('[export-md] image write failed', { file, err })
        return null
      }
    }

    const dataSources = listMarkdownImageSources(next).filter((source) => /^data:image/i.test(source))
    const replacements = new Map<string, string>()
    let embeddedIndex = 0
    for (const source of dataSources) {
      const relative = await writeImage(source, `embed_${embeddedIndex}`)
      embeddedIndex += 1
      if (relative) replacements.set(source, relative)
    }

    for (const [token, dataUrl] of tokenToData) {
      const index = requested.get(token) ?? imageCount
      const relative = await writeImage(dataUrl, `image${index}`)
      if (relative) replacements.set(token, relative)
    }

    let localIndex = 0
    for (const [source, dataUrl] of localSourceToData) {
      const relative = await writeImage(dataUrl, `asset_${localIndex}`)
      localIndex += 1
      if (relative) replacements.set(source, relative)
    }

    next = rewriteMarkdownImageSources(next, replacements)

    return { markdown: next, imageCount }
  }

  async function loadMarkdownPath(path: string) {
    if (markdownImportInFlight) {
      deps.showToast('正在打开 Markdown，请稍候', 'info')
      return
    }
    markdownImportInFlight = true
    const name = fileNameFromPath(path)
    deps.setBusy(true, `正在打开 ${name}…`)
    try {
      // 先让拖放遮罩/忙状态完成一次绘制，再进入整篇编辑器替换。
      await nextPaint()
      const text = await readTextFile(path)
      await nextPaint()
      deps.clearSourceDocument()
      deps.setCurrentFile(path)
      deps.setMarkdown(text)
      // 仅刷新高亮：不因打开文件自动关联项目
      if (deps.isPathInsideWorkspace(path)) void deps.renderWorkspaceTree()
      deps.setStatus(`已打开 ${path}`)
    } finally {
      markdownImportInFlight = false
      deps.setBusy(false)
    }
  }

  async function openMarkdownPath(path: string) {
    if (deps.confirmDocumentLeave && !(await deps.confirmDocumentLeave('打开另一份文档'))) return
    await loadMarkdownPath(path)
  }

  /** 桌面原生任务：订阅进度；隔离式导入允许真正终止 worker。 */
  async function withNativeTaskProgress<T>(
    run: () => Promise<T>,
    options: { cancellable?: boolean } = {},
  ): Promise<T> {
    let activeJobId: string | null = null
    let cancelRequested = false
    const resetCancelButton = () => {
      dom.taskCancelBtn.hidden = true
      dom.taskCancelBtn.disabled = false
      dom.taskCancelBtn.textContent = '停止任务'
    }
    const onCancel = async () => {
      if (!activeJobId || cancelRequested) return
      cancelRequested = true
      dom.taskCancelBtn.disabled = true
      dom.taskCancelBtn.textContent = '正在停止…'
      deps.setStatus('正在安全停止转换任务…')
      const accepted = await cancelTask(activeJobId)
      if (!accepted) deps.setStatus('任务已经完成，无需停止')
    }
    const unlisten = await onTaskProgress((progress) => {
      if (activeJobId && progress.jobId !== activeJobId) return
      activeJobId ||= progress.jobId
      if (progress.message) deps.setStatus(progress.message)
      if (options.cancellable && !cancelRequested) dom.taskCancelBtn.hidden = false
    })
    if (options.cancellable) dom.taskCancelBtn.addEventListener('click', onCancel)
    try {
      return await run()
    } finally {
      dom.taskCancelBtn.removeEventListener('click', onCancel)
      resetCancelButton()
      if (unlisten) {
        try {
          unlisten()
        } catch {
          // ignore
        }
      }
    }
  }

  /** 桌面只走原生；非桌面动态加载 JS 转换库。失败直接抛错，不做静默降级。 */
  async function convertXlsx(
    path: string | null,
    buffer: ArrayBuffer | null = null,
  ) {
    if (canUseNativeEngine()) {
      return withNativeTaskProgress(
        () => nativeXlsxToMarkdown({
          path: path || undefined,
          bytes: path ? null : buffer,
        }),
        { cancellable: true },
      )
    }
    let buf = buffer
    if (!buf && path) {
      buf = new Uint8Array(await readFileBytes(path)).buffer
    }
    if (!buf) throw new Error('无法读取 Excel 内容')
    const { xlsxToSourceAndMarkdown } = await import('../../lib/convert')
    return xlsxToSourceAndMarkdown(buf)
  }

  /** anydoc 通用导入；这部分能力只在 Tauri 桌面端提供。 */
  async function convertDocument(
    name: string,
    path: string | null,
    buffer: ArrayBuffer | null = null,
  ) {
    if (!canUseNativeEngine()) {
      throw new Error('DOC、PPT、PDF、ODF、RTF、EPUB、CSV 等格式仅桌面版支持')
    }
    return withNativeTaskProgress(
      () => nativeDocumentToMarkdown({
        path: path || undefined,
        bytes: path ? null : buffer,
        format: documentFormatFromPath(name),
      }),
      { cancellable: true },
    )
  }

  function normalizeOfficeResult(raw: unknown): {
    html: string
    markdown: string
    warnings: string[]
    embeddedImages: EmbeddedDocumentImage[]
    embeddedImageCount: number
  } {
    // 兼容：invoke 偶发字段缺失 / 旧结果无 warnings，避免 .length 崩
    const r = (raw && typeof raw === 'object') ? (raw as Record<string, unknown>) : {}
    const html = typeof r.html === 'string' ? r.html : ''
    const markdown = typeof r.markdown === 'string'
      ? r.markdown
      : typeof r.md === 'string'
        ? r.md
        : ''
    const warnings = Array.isArray(r.warnings)
      ? r.warnings.map((w) => String(w ?? '')).filter(Boolean)
      : []
    const embeddedImages = Array.isArray(r.embeddedImages)
      ? r.embeddedImages.flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const value = item as Record<string, unknown>
          const index = Number(value.index)
          const dataUrl = typeof value.dataUrl === 'string' ? value.dataUrl : ''
          return Number.isFinite(index) && dataUrl.startsWith('data:image/')
            ? [{ index, dataUrl }]
            : []
        })
      : []
    const embeddedImageCount = Number.isFinite(Number(r.embeddedImageCount))
      ? Math.max(0, Number(r.embeddedImageCount))
      : embeddedImages.length
    if (!html && !markdown) {
      throw new Error('文档转换结果为空（未返回 html/markdown）')
    }
    return { html, markdown, warnings, embeddedImages, embeddedImageCount }
  }

  async function convertDocx(
    path: string | null,
    buffer: ArrayBuffer | null = null,
  ): Promise<{
    html: string
    markdown: string
    warnings: string[]
    embeddedImages: EmbeddedDocumentImage[]
    embeddedImageCount: number
  }> {
    const saveImages = isSaveWordImagesEnabled()
    if (canUseNativeEngine()) {
      const raw = await withNativeTaskProgress(
        () => nativeDocxToSourceAndMarkdown({
          path: path || undefined,
          bytes: path ? null : buffer,
          saveImages,
        }),
        { cancellable: true },
      )
      return normalizeOfficeResult(raw)
    }
    let buf = buffer
    if (!buf && path) {
      buf = new Uint8Array(await readFileBytes(path)).buffer
    }
    if (!buf) throw new Error('无法读取 Word 内容')
    const { docxToSourceAndMarkdown } = await import('../../lib/convert')
    // Web 路径无法可靠落盘图片
    const web = await docxToSourceAndMarkdown(buf)
    return normalizeOfficeResult(web)
  }

  async function exportHtmlDocument(markdown: string, title: string) {
    if (canUseNativeEngine()) {
      return withNativeTaskProgress(() =>
        nativeMarkdownToHtmlDocument(markdown, title),
      )
    }
    const { buildHtmlDocument } = await import('../../lib/markdown')
    return buildHtmlDocument(markdown, title)
  }

  async function exportDocxFile(
    markdown: string,
    target: string,
    sourcePath?: string | null,
  ) {
    if (canUseNativeEngine()) {
      await withNativeTaskProgress(() =>
        nativeMarkdownToDocx(markdown, target, sourcePath ?? deps.getCurrentFile()),
      )
      return
    }
    const { markdownToDocxBlob } = await import('../../lib/convert')
    const blob = await markdownToDocxBlob(markdown)
    await writeBytesFile(target, new Uint8Array(await blob.arrayBuffer()))
  }

  async function convertDroppedOfficeFile(
    name: string,
    kind: Exclude<ImportFileKind, 'markdown'>,
    buffer: ArrayBuffer | null,
    path: string | null = null,
  ): Promise<boolean> {
    const label = documentKindLabel(name)
    deps.setBusy(true, `正在导入 ${label} 文件…`)
    try {
      const converted = kind === 'docx'
        ? await convertDocx(path, buffer)
        : kind === 'xlsx'
          ? normalizeOfficeResult(await convertXlsx(path, buffer))
          : normalizeOfficeResult(await convertDocument(name, path, buffer))
      const warn = converted.warnings
      const statusExtra = warn.length ? `（${warn[warn.length - 1]}）` : ''
      deps.openOfficeSource({
        kind,
        name,
        path,
        html: converted.html || '',
        markdown: converted.markdown || '',
        embeddedImages: converted.embeddedImages,
        embeddedImageCount: converted.embeddedImageCount,
        statusMessage: `已导入 ${name}${statusExtra}`,
        toastMessage: `已导入 ${label}`,
      })
      if (path && deps.isPathInsideWorkspace(path)) void deps.renderWorkspaceTree()
      return true
    } catch (err) {
      const detail = errMsg(err)
      if (detail.includes('任务已取消')) {
        deps.setStatus('已取消文档导入')
        return false
      }
      const message = `导入失败：${detail}`
      console.error('[import-export] convertDroppedOfficeFile failed', err)
      deps.setStatus(message)
      deps.showToast(message, 'error')
      // 已向用户报错，不再向上抛，避免拖放等外层二次 toast
      return false
    } finally {
      deps.setBusy(false)
    }
  }

  async function importDroppedPath(path: string): Promise<boolean> {
    const kind = importFileKind(path)
    if (!kind) throw new Error('暂不支持此文档格式')
    if (deps.confirmDocumentLeave && !(await deps.confirmDocumentLeave('导入另一份文档'))) return false
    if (kind === 'markdown') {
      await loadMarkdownPath(path)
      deps.showToast(`已导入 ${fileNameFromPath(path)}`, 'success')
      return true
    }
    // 桌面 Office：只传路径给 Rust，不把整文件读进 JS 堆
    if (canUseNativeEngine()) {
      return convertDroppedOfficeFile(fileNameFromPath(path), kind, null, path)
    }
    const bytes = new Uint8Array(await readFileBytes(path))
    return convertDroppedOfficeFile(fileNameFromPath(path), kind, bytes.buffer, path)
  }

  async function browseInputFile() {
    const path = await pickFilePath([
      { name: '支持的文档', extensions: [...SUPPORTED_IMPORT_EXTENSIONS] },
    ])
    if (!path) return
    try {
      await importDroppedPath(path)
    } catch (err) {
      // Office 导入错误已在 convertDroppedOfficeFile 内提示；此处兜底 md 等
      const message = `导入失败：${errMsg(err)}`
      deps.setStatus(message)
      deps.showToast(message, 'error')
    }
  }

  async function importDroppedBrowserFile(file: File) {
    const kind = importFileKind(file.name)
    if (!kind) throw new Error('暂不支持此文档格式')
    if (deps.confirmDocumentLeave && !(await deps.confirmDocumentLeave('导入另一份文档'))) return
    if (kind === 'markdown') {
      deps.clearSourceDocument()
      deps.setDraftFileName(file.name)
      deps.setCurrentFile(null)
      deps.setMarkdown(await file.text())
      deps.setStatus(`已导入 ${file.name}，当前内容尚未保存`)
      deps.showToast(`已导入 ${file.name}`, 'success')
      return
    }
    await convertDroppedOfficeFile(file.name, kind, await file.arrayBuffer(), null)
  }

  function setInputDropFeedback(active: boolean, valid = true) {
    const nextState = active ? (valid ? 'valid' : 'invalid') : 'idle'
    if (dom.contentStageBody.dataset.fileDropState === nextState) return
    dom.contentStageBody.dataset.fileDropState = nextState
    dom.contentStageBody.classList.toggle('is-file-drag-over', active)
    dom.contentStageBody.classList.toggle('is-file-drag-invalid', active && !valid)
    dom.inputDropOverlay.setAttribute('aria-hidden', String(!active))
    dom.inputDropTitle.textContent = valid ? '松开以导入文件' : '暂不支持此文件'
    dom.inputDropHint.textContent = valid
      ? '支持 Word、PowerPoint、Excel、PDF、OpenDocument、RTF、EPUB、CSV 和 Markdown'
      : '请选择一个受支持的文档文件'
  }

  function pointIsInsideInput(x: number, y: number) {
    const bounds = dom.contentStageBody.getBoundingClientRect()
    return bounds.width > 0 && bounds.height > 0
      && x >= bounds.left && x <= bounds.right
      && y >= bounds.top && y <= bounds.bottom
  }

  function setupInputFileDrop() {
    let browserDragDepth = 0
    const browserFiles = (event: DragEvent) => Array.from(event.dataTransfer?.files ?? [])

    dom.contentStageBody.addEventListener('dragenter', (event) => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      browserDragDepth += 1
      const files = browserFiles(event)
      setInputDropFeedback(true, files.length <= 1 && (!files[0] || importFileKind(files[0].name) !== null))
    })
    dom.contentStageBody.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      const files = browserFiles(event)
      const valid = files.length <= 1 && (!files[0] || importFileKind(files[0].name) !== null)
      event.dataTransfer.dropEffect = valid ? 'copy' : 'none'
      setInputDropFeedback(true, valid)
    })
    dom.contentStageBody.addEventListener('dragleave', () => {
      browserDragDepth = Math.max(0, browserDragDepth - 1)
      if (browserDragDepth === 0) setInputDropFeedback(false)
    })
    dom.contentStageBody.addEventListener('drop', (event) => {
      event.preventDefault()
      browserDragDepth = 0
      setInputDropFeedback(false)
      const files = browserFiles(event)
      if (files.length !== 1) {
        deps.showToast('请每次拖入一个文件', 'error')
        return
      }
      void importDroppedBrowserFile(files[0]).catch((error) => {
        const message = `导入失败：${errMsg(error)}`
        deps.setStatus(message)
        deps.showToast(message, 'error')
      })
    })

    if (!isTauri()) return
    const appWindow = getCurrentWindow()
    let draggedPaths: string[] = []
    let scaleFactor = 1
    let nativeOverRaf: number | null = null
    let pendingNativeOver: { x: number; y: number } | null = null

    const cancelNativeOver = () => {
      pendingNativeOver = null
      if (nativeOverRaf != null) cancelAnimationFrame(nativeOverRaf)
      nativeOverRaf = null
    }

    const scheduleNativeOver = (x: number, y: number) => {
      pendingNativeOver = { x, y }
      if (nativeOverRaf != null) return
      nativeOverRaf = requestAnimationFrame(() => {
        nativeOverRaf = null
        const position = pendingNativeOver
        pendingNativeOver = null
        if (!position) return
        const insideInput = pointIsInsideInput(position.x, position.y)
        const valid = draggedPaths.length === 1 && importFileKind(draggedPaths[0]) !== null
        setInputDropFeedback(insideInput, valid)
      })
    }

    void appWindow.scaleFactor().then((value) => { scaleFactor = value })
    void appWindow.onScaleChanged(({ payload }) => { scaleFactor = payload.scaleFactor })
    void appWindow.onDragDropEvent(({ payload }) => {
      if (payload.type === 'leave') {
        cancelNativeOver()
        draggedPaths = []
        setInputDropFeedback(false)
        return
      }

      const logicalPosition = payload.position.toLogical(scaleFactor)
      if (payload.type === 'enter') draggedPaths = payload.paths

      if (payload.type === 'enter' || payload.type === 'over') {
        scheduleNativeOver(logicalPosition.x, logicalPosition.y)
        return
      }

      cancelNativeOver()
      const insideInput = pointIsInsideInput(logicalPosition.x, logicalPosition.y)
      setInputDropFeedback(false)
      if (!insideInput) return
      if (payload.paths.length !== 1) {
        deps.showToast('请每次拖入一个文件', 'error')
        return
      }
      void importDroppedPath(payload.paths[0]).catch((error) => {
        const message = `导入失败：${errMsg(error)}`
        deps.setStatus(message)
        deps.showToast(message, 'error')
      })
    })
  }

  async function openMarkdown() {
    const picked = await pickOpenFile([{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }], 'text')
    if (!picked) return
    if (deps.confirmDocumentLeave && !(await deps.confirmDocumentLeave('打开另一份文档'))) return
    deps.clearSourceDocument()
    deps.setCurrentFile(picked.filePath)
    deps.setMarkdown(picked.text)
    // 不自动关联项目；若文件已在当前项目内则刷新高亮
    if (deps.isPathInsideWorkspace(picked.filePath)) void deps.renderWorkspaceTree()
    deps.setStatus(`已打开 ${picked.filePath}`)
  }

  async function saveMarkdownInternal(): Promise<boolean> {
    const target = deps.getCurrentFile()
      ?? await pickSavePath(deps.draftSaveFileName(), [{ name: 'Markdown', extensions: ['md'] }])
    if (!target) return false
    try {
      // 以编辑器最新内容为准（markdown 变量可能略滞后）
      const raw = dom.editor.getValue()
      deps.setBusy(true, '正在保存 Markdown…')
      const { markdown: value, imageCount } = await materializeOfficeImagesForMarkdown(raw, target)
      deps.syncEditorMarkdown(value)
      await writeTextFile(target, value)
      // 保存为 .md 后进入普通 Markdown 编辑态
      deps.clearSourceDocument()
      deps.setCurrentFile(target)
      // 编辑器也换成落盘后的相对路径，避免界面仍显示 word-image-N
      deps.setMarkdown(value)
      deps.markDiskSaveBaseline(target, value)
      if (deps.isPathInsideWorkspace(target)) void deps.renderWorkspaceTree()
      deps.setStatus(
        imageCount > 0
          ? `已保存到 ${target}（含 ${imageCount} 张图片）`
          : `已保存到 ${target}`,
      )
      deps.showToast(imageCount > 0 ? `已保存（${imageCount} 张图片）` : '已保存', 'success')
      return true
    } catch (err) {
      deps.setStatus(`保存失败：${errMsg(err)}`)
      deps.showToast(`保存失败：${errMsg(err)}`, 'error')
      return false
    } finally {
      deps.setBusy(false)
    }
  }

  async function saveMarkdown() {
    await saveMarkdownInternal()
  }

  async function saveMarkdownAs() {
    const target = await pickSavePath(
      deps.getCurrentFile() ? fileNameFromPath(deps.getCurrentFile()!) : deps.draftSaveFileName(),
      [{ name: 'Markdown', extensions: ['md'] }],
    )
    if (!target) return
    try {
      const raw = dom.editor.getValue()
      deps.setBusy(true, '正在另存为 Markdown…')
      const { markdown: value, imageCount } = await materializeOfficeImagesForMarkdown(raw, target)
      deps.syncEditorMarkdown(value)
      await writeTextFile(target, value)
      deps.clearSourceDocument()
      deps.setCurrentFile(target)
      deps.setMarkdown(value)
      deps.markDiskSaveBaseline(target, value)
      if (deps.isPathInsideWorkspace(target)) void deps.renderWorkspaceTree()
      deps.setStatus(
        imageCount > 0
          ? `已另存为 ${target}（含 ${imageCount} 张图片）`
          : `已另存为 ${target}`,
      )
      deps.showToast(imageCount > 0 ? `已另存为（${imageCount} 张图片）` : '已另存为', 'success')
    } catch (err) {
      deps.showToast(`另存失败：${errMsg(err)}`, 'error')
    } finally {
      deps.setBusy(false)
    }
  }

  async function convertOfficeToMarkdown(kind: 'docx' | 'xlsx') {
    const label = kind === 'docx' ? 'Word' : 'Excel'
    // 桌面：path 进 Rust；非桌面：读 bytes 走 JS
    if (canUseNativeEngine()) {
      const path = await pickFilePath([{ name: label, extensions: [kind] }])
      if (!path) return
      if (deps.confirmDocumentLeave && !(await deps.confirmDocumentLeave('导入另一份文档'))) return
      deps.setBusy(true, `正在导入 ${label}…`)
      try {
        const converted = kind === 'docx'
          ? await convertDocx(path, null)
          : normalizeOfficeResult(await convertXlsx(path, null))
        deps.openOfficeSource({
          kind,
          name: fileNameFromPath(path),
          path,
          html: converted.html || '',
          markdown: converted.markdown || '',
          statusMessage: `已导入 ${label}（尚未保存）`,
          toastMessage: `已导入 ${label}`,
        })
        if (deps.isPathInsideWorkspace(path)) void deps.renderWorkspaceTree()
      } catch (err) {
        if (errMsg(err).includes('任务已取消')) {
          deps.setStatus(`已取消 ${label} 导入`)
          return
        }
        deps.setStatus(`导入失败：${errMsg(err)}`)
        deps.showToast(`导入失败：${errMsg(err)}`, 'error')
      } finally {
        deps.setBusy(false)
      }
      return
    }

    const picked = await pickOpenFile(
      [{ name: label, extensions: [kind] }],
      'bytes',
    )
    if (!picked) return
    if (deps.confirmDocumentLeave && !(await deps.confirmDocumentLeave('导入另一份文档'))) return
    deps.setBusy(true, `正在导入 ${label}…`)
    try {
      const converted = kind === 'docx'
        ? await convertDocx(picked.filePath, picked.buffer)
        : normalizeOfficeResult(await convertXlsx(picked.filePath, picked.buffer))
      deps.openOfficeSource({
        kind,
        name: fileNameFromPath(picked.filePath),
        path: picked.filePath,
        html: converted.html || '',
        markdown: converted.markdown || '',
        statusMessage: `已导入 ${label}（尚未保存）`,
        toastMessage: `已导入 ${label}`,
      })
      if (deps.isPathInsideWorkspace(picked.filePath)) void deps.renderWorkspaceTree()
    } catch (err) {
      deps.setStatus(`导入失败：${errMsg(err)}`)
      deps.showToast(`导入失败：${errMsg(err)}`, 'error')
    } finally {
      deps.setBusy(false)
    }
  }

  async function exportHtml() {
    // 先选要导出的 .md 文件，再选输出位置
    const picked = await pickOpenFile(
      [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }],
      'text',
    )
    if (!picked) return
    const target = await pickSavePath(swapExtension(picked.filePath, '.html'), [
      { name: 'HTML', extensions: ['html'] },
    ])
    if (!target) return
    deps.setBusy(true, '正在导出 HTML…')
    try {
      const html = await exportHtmlDocument(picked.text, 'MarkFlow 导出文档')
      await writeTextFile(target, html)
      deps.setMarkdown(picked.text)
      deps.setCurrentFile(picked.filePath)
      deps.setStatus(`已导出 HTML 到 ${target}`)
      deps.showToast('已导出 HTML', 'success')
    } catch (err) {
      deps.setStatus(`导出失败：${errMsg(err)}`)
      deps.showToast(`导出失败：${errMsg(err)}`, 'error')
    } finally {
      deps.setBusy(false)
    }
  }

  async function exportDocx() {
    // 先选要导出的 .md 文件，再选输出位置
    const picked = await pickOpenFile(
      [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }],
      'text',
    )
    if (!picked) return
    const target = await pickSavePath(swapExtension(picked.filePath, '.docx'), [
      { name: 'Word', extensions: ['docx'] },
    ])
    if (!target) return
    deps.setBusy(true, '正在导出 Word…')
    try {
      await exportDocxFile(picked.text, target, picked.filePath)
      deps.setMarkdown(picked.text)
      deps.setCurrentFile(picked.filePath)
      deps.setStatus(`已导出 Word 到 ${target}`)
      deps.showToast('已导出 Word', 'success')
    } catch (err) {
      deps.setStatus(`导出失败：${errMsg(err)}`)
      deps.showToast(`导出失败：${errMsg(err)}`, 'error')
    } finally {
      deps.setBusy(false)
    }
  }

  function currentExportPath(extension: '.md' | '.html' | '.docx') {
    return swapExtension(deps.getCurrentFile() ?? deps.draftSaveFileName(), extension)
  }

  async function exportCurrentMarkdown() {
    const target = await pickSavePath(currentExportPath('.md'), [
      { name: 'Markdown', extensions: ['md'] },
    ])
    if (!target) return
    deps.setBusy(true, '正在导出 Markdown…')
    try {
      const raw = dom.editor.getValue()
      const { markdown: value, imageCount } = await materializeOfficeImagesForMarkdown(raw, target)
      await writeTextFile(target, value)
      deps.setStatus(
        imageCount > 0
          ? `已导出 Markdown 到 ${target}（含 ${imageCount} 张图片）`
          : `已导出 Markdown 到 ${target}`,
      )
      deps.showToast(
        imageCount > 0 ? `已导出 Markdown（${imageCount} 张图片）` : '当前内容已导出为 Markdown',
        'success',
      )
    } catch (err) {
      deps.setStatus(`导出失败：${errMsg(err)}`)
      deps.showToast(`导出失败：${errMsg(err)}`, 'error')
    } finally {
      deps.setBusy(false)
    }
  }

  async function exportCurrentHtml() {
    const target = await pickSavePath(currentExportPath('.html'), [
      { name: 'HTML', extensions: ['html'] },
    ])
    if (!target) return
    deps.setBusy(true, '正在导出当前内容…')
    try {
      const currentFile = deps.getCurrentFile()
      const title = currentFile
        ? fileNameFromPath(currentFile).replace(/\.[^.]+$/, '')
        : 'MarkFlow 导出文档'
      const html = await exportHtmlDocument(dom.editor.getValue(), title)
      await writeTextFile(target, html)
      deps.setStatus(`已导出 HTML 到 ${target}`)
      deps.showToast('当前内容已导出为 HTML', 'success')
    } catch (err) {
      deps.setStatus(`导出失败：${errMsg(err)}`)
      deps.showToast(`导出失败：${errMsg(err)}`, 'error')
    } finally {
      deps.setBusy(false)
    }
  }

  async function exportCurrentDocx() {
    const target = await pickSavePath(currentExportPath('.docx'), [
      { name: 'Word', extensions: ['docx'] },
    ])
    if (!target) return
    deps.setBusy(true, '正在导出当前内容…')
    try {
      await exportDocxFile(dom.editor.getValue(), target, deps.getCurrentFile())
      deps.setStatus(`已导出 Word 到 ${target}`)
      deps.showToast('当前内容已导出为 Word', 'success')
    } catch (err) {
      deps.setStatus(`导出失败：${errMsg(err)}`)
      deps.showToast(`导出失败：${errMsg(err)}`, 'error')
    } finally {
      deps.setBusy(false)
    }
  }

  return {
    openMarkdownPath,
    importDroppedPath,
    importDroppedBrowserFile,
    browseInputFile,
    openMarkdown,
    saveMarkdown,
    saveMarkdownForLeave: saveMarkdownInternal,
    saveMarkdownAs,
    convertOfficeToMarkdown,
    exportHtml,
    exportDocx,
    exportCurrentMarkdown,
    exportCurrentHtml,
    exportCurrentDocx,
    setupInputFileDrop,
  }
}
