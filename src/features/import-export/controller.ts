/** 导入 / 导出 / 拖放：打开 md、Office、保存与导出 */

import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  bindTaskProgressToStatus,
  canUseNativeEngine,
  nativeDocxToSourceAndMarkdown,
  nativeMarkdownToDocx,
  nativeMarkdownToHtmlDocument,
  nativeXlsxToMarkdown,
} from '../../lib/native-engine'
import { fileNameFromPath } from '../../lib/path'
import { importFileKind } from '../../core/file-kinds'
import {
  pickOpenFile,
  pickFilePath,
  pickSavePath,
  writeTextFile,
  writeBytesFile,
  readTextFile,
  readFileBytes,
  swapExtension,
  errMsg,
} from '../../services/fs'

import type { EditorPort } from '../editor/editor-port'

export type ImportExportDom = {
  editor: EditorPort
  editorPanel: HTMLElement
  inputDropOverlay: HTMLElement
  inputDropTitle: HTMLElement
  inputDropHint: HTMLElement
}

export type ImportExportDeps = {
  getCurrentFile: () => string | null
  setCurrentFile: (path: string | null) => void
  setMarkdown: (value: string) => void
  clearSourceDocument: () => void
  setDraftFileName: (value: string) => void
  draftSaveFileName: () => string
  openOfficeSource: (options: {
    kind: 'docx' | 'xlsx'
    name: string
    path?: string | null
    html: string
    markdown: string
    statusMessage?: string
    toastMessage?: string
  }) => void
  markDiskSaveBaseline: (path: string | null, content?: string) => void
  isPathInsideWorkspace: (path: string | null | undefined) => boolean
  renderWorkspaceTree: () => void | Promise<void>
  setBusy: (value: boolean, msg?: string) => void
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  /** 同步 editor 内容到外部 markdown 状态（保存时） */
  syncEditorMarkdown: (value: string) => void
}

export type ImportExportController = {
  openMarkdownPath: (path: string) => Promise<void>
  importDroppedPath: (path: string) => Promise<void>
  importDroppedBrowserFile: (file: File) => Promise<void>
  browseInputFile: () => Promise<void>
  openMarkdown: () => Promise<void>
  saveMarkdown: () => Promise<void>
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
  async function openMarkdownPath(path: string) {
    const text = await readTextFile(path)
    deps.clearSourceDocument()
    deps.setCurrentFile(path)
    deps.setMarkdown(text)
    // 仅刷新高亮：不因打开文件自动关联项目
    if (deps.isPathInsideWorkspace(path)) void deps.renderWorkspaceTree()
    deps.setStatus(`已打开 ${path}`)
  }

  /** 桌面原生任务：订阅 progress → 状态栏；finally 取消订阅。 */
  async function withNativeTaskProgress<T>(run: () => Promise<T>): Promise<T> {
    const unlisten = await bindTaskProgressToStatus(deps.setStatus)
    try {
      return await run()
    } finally {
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
      return withNativeTaskProgress(() =>
        nativeXlsxToMarkdown({
          path: path || undefined,
          bytes: path ? null : buffer,
        }),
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

  async function convertDocx(
    path: string | null,
    buffer: ArrayBuffer | null = null,
  ) {
    if (canUseNativeEngine()) {
      return withNativeTaskProgress(() =>
        nativeDocxToSourceAndMarkdown({
          path: path || undefined,
          bytes: path ? null : buffer,
        }),
      )
    }
    let buf = buffer
    if (!buf && path) {
      buf = new Uint8Array(await readFileBytes(path)).buffer
    }
    if (!buf) throw new Error('无法读取 Word 内容')
    const { docxToSourceAndMarkdown } = await import('../../lib/convert')
    return docxToSourceAndMarkdown(buf)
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

  async function exportDocxFile(markdown: string, target: string) {
    if (canUseNativeEngine()) {
      await withNativeTaskProgress(() =>
        nativeMarkdownToDocx(markdown, target),
      )
      return
    }
    const { markdownToDocxBlob } = await import('../../lib/convert')
    const blob = await markdownToDocxBlob(markdown)
    await writeBytesFile(target, new Uint8Array(await blob.arrayBuffer()))
  }

  async function convertDroppedOfficeFile(
    name: string,
    kind: 'docx' | 'xlsx',
    buffer: ArrayBuffer | null,
    path: string | null = null,
  ) {
    const label = kind === 'docx' ? 'Word' : 'Excel'
    deps.setBusy(true, `正在导入 ${label} 文件…`)
    try {
      const converted = kind === 'docx'
        ? await convertDocx(path, buffer)
        : await convertXlsx(path, buffer)
      deps.openOfficeSource({
        kind,
        name,
        path,
        html: converted.html,
        markdown: converted.markdown,
        statusMessage: `已导入 ${name}`,
        toastMessage: `已导入 ${label}`,
      })
      if (path && deps.isPathInsideWorkspace(path)) void deps.renderWorkspaceTree()
    } catch (err) {
      const message = `导入失败：${errMsg(err)}`
      deps.setStatus(message)
      deps.showToast(message, 'error')
      // 已向用户报错，不再向上抛，避免拖放等外层二次 toast
    } finally {
      deps.setBusy(false)
    }
  }

  async function importDroppedPath(path: string) {
    const kind = importFileKind(path)
    if (!kind) throw new Error('仅支持 Markdown、Word（.docx）和 Excel（.xlsx）文件')
    if (kind === 'markdown') {
      await openMarkdownPath(path)
      deps.showToast(`已导入 ${fileNameFromPath(path)}`, 'success')
      return
    }
    // 桌面 Office：只传路径给 Rust，不把整文件读进 JS 堆
    if (canUseNativeEngine() && (kind === 'xlsx' || kind === 'docx')) {
      await convertDroppedOfficeFile(fileNameFromPath(path), kind, null, path)
      return
    }
    const bytes = new Uint8Array(await readFileBytes(path))
    await convertDroppedOfficeFile(fileNameFromPath(path), kind, bytes.buffer, path)
  }

  async function browseInputFile() {
    const path = await pickFilePath([
      { name: '支持的文档', extensions: ['md', 'markdown', 'txt', 'docx', 'xlsx'] },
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
    if (!kind) throw new Error('仅支持 Markdown、Word（.docx）和 Excel（.xlsx）文件')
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
    dom.editorPanel.classList.toggle('is-file-drag-over', active)
    dom.editorPanel.classList.toggle('is-file-drag-invalid', active && !valid)
    dom.inputDropOverlay.setAttribute('aria-hidden', String(!active))
    dom.inputDropTitle.textContent = valid ? '松开以导入文件' : '暂不支持此文件'
    dom.inputDropHint.textContent = valid
      ? '支持 Markdown、Word（.docx）和 Excel（.xlsx）'
      : '请选择一个 Markdown、.docx 或 .xlsx 文件'
  }

  function pointIsInsideInput(x: number, y: number) {
    const bounds = dom.editorPanel.getBoundingClientRect()
    return bounds.width > 0 && bounds.height > 0
      && x >= bounds.left && x <= bounds.right
      && y >= bounds.top && y <= bounds.bottom
  }

  function setupInputFileDrop() {
    let browserDragDepth = 0
    const browserFiles = (event: DragEvent) => Array.from(event.dataTransfer?.files ?? [])

    dom.editorPanel.addEventListener('dragenter', (event) => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      browserDragDepth += 1
      const files = browserFiles(event)
      setInputDropFeedback(true, files.length <= 1 && (!files[0] || importFileKind(files[0].name) !== null))
    })
    dom.editorPanel.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      const files = browserFiles(event)
      const valid = files.length <= 1 && (!files[0] || importFileKind(files[0].name) !== null)
      event.dataTransfer.dropEffect = valid ? 'copy' : 'none'
      setInputDropFeedback(true, valid)
    })
    dom.editorPanel.addEventListener('dragleave', () => {
      browserDragDepth = Math.max(0, browserDragDepth - 1)
      if (browserDragDepth === 0) setInputDropFeedback(false)
    })
    dom.editorPanel.addEventListener('drop', (event) => {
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

    void appWindow.scaleFactor().then((value) => { scaleFactor = value })
    void appWindow.onScaleChanged(({ payload }) => { scaleFactor = payload.scaleFactor })
    void appWindow.onDragDropEvent(({ payload }) => {
      if (payload.type === 'leave') {
        draggedPaths = []
        setInputDropFeedback(false)
        return
      }

      const logicalPosition = payload.position.toLogical(scaleFactor)
      const insideInput = pointIsInsideInput(logicalPosition.x, logicalPosition.y)
      if (payload.type === 'enter') draggedPaths = payload.paths
      const valid = draggedPaths.length === 1 && importFileKind(draggedPaths[0]) !== null

      if (payload.type === 'enter' || payload.type === 'over') {
        setInputDropFeedback(insideInput, valid)
        return
      }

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
    deps.clearSourceDocument()
    deps.setCurrentFile(picked.filePath)
    deps.setMarkdown(picked.text)
    // 不自动关联项目；若文件已在当前项目内则刷新高亮
    if (deps.isPathInsideWorkspace(picked.filePath)) void deps.renderWorkspaceTree()
    deps.setStatus(`已打开 ${picked.filePath}`)
  }

  async function saveMarkdown() {
    const target = deps.getCurrentFile()
      ?? await pickSavePath(deps.draftSaveFileName(), [{ name: 'Markdown', extensions: ['md'] }])
    if (!target) return
    try {
      // 以编辑器最新内容为准（markdown 变量可能略滞后）
      const value = dom.editor.getValue()
      deps.syncEditorMarkdown(value)
      await writeTextFile(target, value)
      // 保存为 .md 后进入普通 Markdown 编辑态
      deps.clearSourceDocument()
      deps.setCurrentFile(target)
      deps.markDiskSaveBaseline(target, value)
      if (deps.isPathInsideWorkspace(target)) void deps.renderWorkspaceTree()
      deps.setStatus(`已保存到 ${target}`)
      deps.showToast('已保存', 'success')
    } catch (err) {
      deps.setStatus(`保存失败：${errMsg(err)}`)
      deps.showToast(`保存失败：${errMsg(err)}`, 'error')
    }
  }

  async function saveMarkdownAs() {
    const target = await pickSavePath(
      deps.getCurrentFile() ? fileNameFromPath(deps.getCurrentFile()!) : deps.draftSaveFileName(),
      [{ name: 'Markdown', extensions: ['md'] }],
    )
    if (!target) return
    try {
      const value = dom.editor.getValue()
      deps.syncEditorMarkdown(value)
      await writeTextFile(target, value)
      deps.clearSourceDocument()
      deps.setCurrentFile(target)
      deps.markDiskSaveBaseline(target, value)
      if (deps.isPathInsideWorkspace(target)) void deps.renderWorkspaceTree()
      deps.setStatus(`已另存为 ${target}`)
      deps.showToast('已另存为', 'success')
    } catch (err) {
      deps.showToast(`另存失败：${errMsg(err)}`, 'error')
    }
  }

  async function convertOfficeToMarkdown(kind: 'docx' | 'xlsx') {
    const label = kind === 'docx' ? 'Word' : 'Excel'
    // 桌面：path 进 Rust；非桌面：读 bytes 走 JS
    if (canUseNativeEngine()) {
      const path = await pickFilePath([{ name: label, extensions: [kind] }])
      if (!path) return
      deps.setBusy(true, `正在导入 ${label}…`)
      try {
        const converted = kind === 'docx'
          ? await convertDocx(path, null)
          : await convertXlsx(path, null)
        deps.openOfficeSource({
          kind,
          name: fileNameFromPath(path),
          path,
          html: converted.html,
          markdown: converted.markdown,
          statusMessage: `已导入 ${label}（尚未保存）`,
          toastMessage: `已导入 ${label}`,
        })
        if (deps.isPathInsideWorkspace(path)) void deps.renderWorkspaceTree()
      } catch (err) {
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
    deps.setBusy(true, `正在导入 ${label}…`)
    try {
      const converted = kind === 'docx'
        ? await convertDocx(picked.filePath, picked.buffer)
        : await convertXlsx(picked.filePath, picked.buffer)
      deps.openOfficeSource({
        kind,
        name: fileNameFromPath(picked.filePath),
        path: picked.filePath,
        html: converted.html,
        markdown: converted.markdown,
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
      await exportDocxFile(picked.text, target)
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
    deps.setBusy(true, '正在导出当前内容…')
    try {
      await writeTextFile(target, dom.editor.getValue())
      deps.setStatus(`已导出 Markdown 到 ${target}`)
      deps.showToast('当前内容已导出为 Markdown', 'success')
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
      await exportDocxFile(dom.editor.getValue(), target)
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
