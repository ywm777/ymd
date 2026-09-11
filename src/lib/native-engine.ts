/**
 * 原生文档引擎桥接（Tauri invoke）。
 * 桌面环境失败直接抛错，不做 JS 静默降级；非桌面由调用方走 JS 实现。
 * 业务 controller 应统一经本模块调用原生能力。
 */

import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type { EmbeddedDocumentImage } from '../core/document'

export type OfficeConvertResult = {
  html: string
  markdown: string
  warnings?: string[]
  embeddedImages?: EmbeddedDocumentImage[]
  embeddedImageCount?: number
}

export type EngineInfo = {
  convertAnyDocument: boolean
  convertXlsx: boolean
  convertDocx: boolean
  convertMarkdownHtml: boolean
  convertMarkdownDocx: boolean
  analyzeReady: boolean
  version: string
}

export type TaskProgress = {
  jobId: string
  phase?: string
  percent?: number
  message?: string
}

export type TaskError = {
  jobId: string
  message: string
}

export function canUseNativeEngine(): boolean {
  try {
    return isTauri()
  } catch {
    return false
  }
}

let cachedInfo: EngineInfo | null = null
let infoFailed = false

export async function getEngineInfo(): Promise<EngineInfo | null> {
  if (!canUseNativeEngine() || infoFailed) return cachedInfo
  if (cachedInfo) return cachedInfo
  try {
    cachedInfo = await invoke<EngineInfo>('engine_info')
    return cachedInfo
  } catch {
    infoFailed = true
    return null
  }
}

export async function cancelTask(jobId: string): Promise<boolean> {
  if (!canUseNativeEngine()) return false
  try {
    return await invoke<boolean>('cancel_task', { jobId })
  } catch {
    return false
  }
}

export async function onTaskProgress(
  handler: (p: TaskProgress) => void,
): Promise<UnlistenFn | null> {
  if (!canUseNativeEngine()) return null
  return listen<TaskProgress>('task-progress', (e) => handler(e.payload))
}

export async function onTaskError(
  handler: (e: TaskError) => void,
): Promise<UnlistenFn | null> {
  if (!canUseNativeEngine()) return null
  return listen<TaskError>('task-error', (ev) => handler(ev.payload))
}

/**
 * 在一次原生长任务期间订阅进度，把文案推到 status（通常配合 setBusy）。
 * 返回取消订阅函数；务必在 finally 中调用。
 */
export async function bindTaskProgressToStatus(
  setStatus: (msg: string) => void,
): Promise<UnlistenFn | null> {
  return onTaskProgress((p) => {
    if (p.message) setStatus(p.message)
  })
}

function toBytesArg(
  bytes: Uint8Array | ArrayBuffer | null | undefined,
  emptyMessage: string,
): number[] {
  if (!bytes) throw new Error(emptyMessage)
  const u8 = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes
  if (u8.byteLength === 0) throw new Error(emptyMessage)
  return Array.from(u8)
}

/** Excel → 源 HTML + Markdown。path 优先；无 path 时传 bytes。失败直接抛错。 */
export async function nativeXlsxToMarkdown(options: {
  path?: string | null
  bytes?: Uint8Array | ArrayBuffer | null
}): Promise<OfficeConvertResult> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  const path = options.path?.trim() || undefined
  const bytes = path
    ? undefined
    : toBytesArg(options.bytes, '请选择 Excel 文件或提供文件路径')
  return invoke<OfficeConvertResult>('xlsx_to_markdown', { path, bytes })
}

/**
 * anydoc 通用文档导入。桌面路径优先；无路径的 File 拖放需要同时给出
 * 扩展名作为 format（CSV 等文本容器无法仅凭字节识别）。
 */
export async function nativeDocumentToMarkdown(options: {
  path?: string | null
  bytes?: Uint8Array | ArrayBuffer | null
  format?: string | null
}): Promise<OfficeConvertResult> {
  if (!canUseNativeEngine()) throw new Error('该文档格式仅桌面版支持')
  const path = options.path?.trim() || undefined
  const bytes = path
    ? undefined
    : toBytesArg(options.bytes, '请选择文档或提供文件路径')
  return invoke<OfficeConvertResult>('document_to_markdown', {
    path,
    bytes,
    format: options.format?.trim().replace(/^\./, '') || undefined,
  })
}

/** anydoc 图片预览后台批量加载；与初始文本转换解耦。 */
export async function nativeDocumentImagePreviews(path: string): Promise<EmbeddedDocumentImage[]> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  const normalized = path.trim()
  if (!normalized) throw new Error('缺少文档路径')
  return invoke<EmbeddedDocumentImage[]>('document_image_previews', { path: normalized })
}

/** Word → 源 HTML + Markdown。path 优先；失败直接抛错。
 *  图片默认以压缩 base64 写入 Markdown 便于预览。
 *  `saveImages`：是否额外落盘原图到「文档名_images」（默认 false）。
 */
export async function nativeDocxToSourceAndMarkdown(options: {
  path?: string | null
  bytes?: Uint8Array | ArrayBuffer | null
  saveImages?: boolean
}): Promise<OfficeConvertResult> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  const path = options.path?.trim() || undefined
  const bytes = path
    ? undefined
    : toBytesArg(options.bytes, '请选择 Word 文件或提供文件路径')
  return invoke<OfficeConvertResult>('docx_to_source_and_markdown', {
    path,
    bytes,
    saveImages: options.saveImages ?? false,
  })
}

/** 按序号取 Word 内嵌图的压缩预览 data URL（打开后再按需调用） */
export async function nativeDocxPreviewImage(
  path: string,
  index: number,
): Promise<{ index: number; dataUrl: string }> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  return invoke('docx_preview_image', { path, index })
}

/**
 * 一次性取 Word 内**所有**图片预览（按出现顺序，index 与 word-image-N 编号一一对应）。
 * 只读一次 docx + 并行压缩，比逐张调用 nativeDocxPreviewImage 快得多（后者每次重读 docx）。
 */
export async function nativeDocxAllPreviewImages(
  path: string,
): Promise<Array<{ index: number; dataUrl: string }>> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  return invoke('docx_all_preview_images', { path })
}

/** 按序号取 Excel 内嵌图的压缩预览 data URL */
export async function nativeXlsxPreviewImage(
  path: string,
  index: number,
): Promise<{ index: number; dataUrl: string }> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  return invoke('xlsx_preview_image', { path, index })
}

/** Markdown → 完整 HTML 文档 */
export async function nativeMarkdownToHtmlDocument(
  markdown: string,
  title: string,
): Promise<string> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  return invoke<string>('markdown_to_html_document', { markdown, title })
}

/** Markdown → DOCX 写盘（path 优先，避免大数组 IPC）。
 *  `sourcePath`：当前 md 路径，用于解析相对图片；可空。
 */
export async function nativeMarkdownToDocx(
  markdown: string,
  outPath: string,
  sourcePath?: string | null,
): Promise<void> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  await invoke('markdown_to_docx', {
    markdown,
    outPath,
    sourcePath: sourcePath || null,
  })
}

/** Markdown → DOCX bytes（小文档 / 无写盘权限时） */
export async function nativeMarkdownToDocxBytes(
  markdown: string,
  sourcePath?: string | null,
): Promise<Uint8Array> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  const raw = await invoke<number[] | Uint8Array>('markdown_to_docx_bytes_cmd', {
    markdown,
    sourcePath: sourcePath || null,
  })
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw)
}

// ---------------------------------------------------------------------------
// 分析：大纲 / 搜索（UTF-16 偏移，与编辑器一致）
// ---------------------------------------------------------------------------

export type NativeOutlineHeading = {
  level: number
  text: string
  start: number
  end: number
  line: number
}

export type NativeSearchMatch = {
  start: number
  end: number
}

export type NativeSearchOptions = {
  query: string
  caseSensitive?: boolean
  useRegex?: boolean
}

/** 解析 Markdown 大纲。桌面失败直接抛错。 */
export async function nativeAnalyzeOutline(
  source: string,
): Promise<NativeOutlineHeading[]> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  return invoke<NativeOutlineHeading[]>('analyze_outline', { source })
}

/** 全文搜索匹配。桌面失败直接抛错；非法正则由原生返回空列表。 */
export async function nativeAnalyzeSearch(
  source: string,
  options: NativeSearchOptions,
): Promise<NativeSearchMatch[]> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  return invoke<NativeSearchMatch[]>('analyze_search', {
    source,
    options: {
      query: options.query,
      caseSensitive: options.caseSensitive ?? false,
      useRegex: options.useRegex ?? false,
    },
  })
}
