/**
 * 原生文档引擎桥接（Tauri invoke）。
 * 桌面环境失败直接抛错，不做 JS 静默降级；非桌面由调用方走 JS 实现。
 * 业务 controller 应统一经本模块调用原生能力。
 */

import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

export type OfficeConvertResult = {
  html: string
  markdown: string
  warnings?: string[]
}

export type EngineInfo = {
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

/** Word → 源 HTML + Markdown。path 优先；失败直接抛错。 */
export async function nativeDocxToSourceAndMarkdown(options: {
  path?: string | null
  bytes?: Uint8Array | ArrayBuffer | null
}): Promise<OfficeConvertResult> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  const path = options.path?.trim() || undefined
  const bytes = path
    ? undefined
    : toBytesArg(options.bytes, '请选择 Word 文件或提供文件路径')
  return invoke<OfficeConvertResult>('docx_to_source_and_markdown', { path, bytes })
}

/** Markdown → 完整 HTML 文档 */
export async function nativeMarkdownToHtmlDocument(
  markdown: string,
  title: string,
): Promise<string> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  return invoke<string>('markdown_to_html_document', { markdown, title })
}

/** Markdown → DOCX 写盘（path 优先，避免大数组 IPC） */
export async function nativeMarkdownToDocx(
  markdown: string,
  outPath: string,
): Promise<void> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  await invoke('markdown_to_docx', { markdown, outPath })
}

/** Markdown → DOCX bytes（小文档 / 无写盘权限时） */
export async function nativeMarkdownToDocxBytes(
  markdown: string,
): Promise<Uint8Array> {
  if (!canUseNativeEngine()) throw new Error('非桌面环境')
  const raw = await invoke<number[] | Uint8Array>('markdown_to_docx_bytes_cmd', {
    markdown,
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
