// 文件读写：用 Tauri 的对话框选文件，再调用 Rust 命令读写
import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'

export type FileFilter = { name: string; extensions: string[] }
export type DirectoryEntry = { name: string; path: string; is_dir: boolean }

/** 让用户选一个文件；可选拿到文本内容或二进制（用于 docx/xlsx） */
export async function pickOpenFile(
  filters: FileFilter[],
  mode: 'text',
): Promise<{ filePath: string; text: string } | null>
export async function pickOpenFile(
  filters: FileFilter[],
  mode: 'bytes',
): Promise<{ filePath: string; buffer: ArrayBuffer } | null>
export async function pickOpenFile(filters: FileFilter[], mode: 'text' | 'bytes') {
  const path = await open({ filters, multiple: false, directory: false })
  if (!path) return null
  const filePath = typeof path === 'string' ? path : path[0]
  if (!filePath) return null
  if (mode === 'text') {
    const text = await invoke<string>('read_text_file', { path: filePath })
    return { filePath, text }
  }
  const bytes = await readFileBytes(filePath)
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  return { filePath, buffer }
}

/** 仅选择文件路径，不读取文件内容。 */
export async function pickFilePath(filters: FileFilter[]): Promise<string | null> {
  const path = await open({ filters, multiple: false, directory: false })
  if (!path) return null
  return typeof path === 'string' ? path : path[0]
}

/** 让用户选一个保存位置，返回完整路径或 null */
export async function pickSavePath(defaultName: string, filters: FileFilter[]): Promise<string | null> {
  return await save({ defaultPath: defaultName, filters })
}

/** 选择一个工作区文件夹 */
export async function pickOpenFolder(): Promise<string | null> {
  const path = await open({ multiple: false, directory: true })
  if (!path) return null
  return typeof path === 'string' ? path : path[0]
}

/** 把文本写入指定路径 */
export async function writeTextFile(path: string, content: string): Promise<void> {
  await invoke('write_text_file', { path, content })
}

export async function writeTextFileChecked(path: string, content: string, expected: string): Promise<void> {
  await invoke('write_text_file_checked', { path, content, expected })
}

/** 按路径读取文本（用于启动时打开传入的文件） */
export function readTextFile(path: string): Promise<string> {
  return invoke<string>('read_text_file', { path })
}

/**
 * 按路径读取二进制文件（本地图片预览 / Office 导入）。
 * Rust 返回 tauri::ipc::Response 原始字节，前端可能是 ArrayBuffer / Uint8Array / number[]。
 */
export async function readFileBytes(path: string): Promise<Uint8Array> {
  const raw = await invoke<ArrayBuffer | Uint8Array | number[] | { data?: number[] }>('read_file_bytes', {
    path,
  })
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  if (raw instanceof Uint8Array) return raw
  if (Array.isArray(raw)) return new Uint8Array(raw)
  if (raw && typeof raw === 'object' && Array.isArray((raw as { data?: number[] }).data)) {
    return new Uint8Array((raw as { data: number[] }).data)
  }
  throw new Error(`读取二进制失败：未知返回类型（${typeof raw}）`)
}

/** 把二进制写入指定路径（用于导出 docx） */
export async function writeBytesFile(path: string, bytes: Uint8Array): Promise<void> {
  await invoke('write_file_bytes', { path, bytes: Array.from(bytes) })
}

/** 递归创建目录（含父级）。保存 .md 时建 images 子目录用。 */
export async function ensureDir(path: string): Promise<void> {
  await invoke('ensure_dir', { path })
}

/** 取文件所在目录，用于 docx 图片资源等 */
export function parentDir(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return slash >= 0 ? filePath.slice(0, slash) : filePath
}

/** 替换扩展名 */
export function swapExtension(filePath: string, ext: string): string {
  return filePath.replace(/\.[^./\\]+$/, '') + ext
}

// ---------- 系统集成：文件关联 / 启动参数 ----------

/** 启动时 Windows 传入的文件路径（双击 / 右键打开时） */
export function getLaunchFile(): Promise<string | null> {
  return invoke<string | null>('get_launch_file')
}

/** 注册到 .md 的「打开方式」列表（HKCU，无需管理员） */
export function registerMdHandler(): Promise<string> {
  return invoke<string>('register_md_handler')
}

/** 当前程序是否已注册为 Markdown 打开方式。 */
export function mdHandlerStatus(): Promise<boolean> {
  return invoke<boolean>('md_handler_status')
}

/** 打开系统「默认应用」设置页 */
export function openDefaultAppsSettings(): Promise<void> {
  return invoke<void>('open_default_apps_settings')
}

/** 用系统默认浏览器打开外部链接（不在应用窗口内跳转） */
export function openUrl(url: string): Promise<void> {
  return invoke<void>('open_url', { url })
}

export function readDirectory(path: string): Promise<DirectoryEntry[]> {
  return invoke<DirectoryEntry[]>('read_directory', { path })
}

export function createWorkspaceFile(parent: string, name: string): Promise<string> {
  return invoke<string>('create_workspace_file', { parent, name })
}

export function createWorkspaceFolder(parent: string, name: string): Promise<string> {
  return invoke<string>('create_workspace_folder', { parent, name })
}

export function deletePath(path: string): Promise<void> {
  return invoke<void>('delete_path', { path })
}

export function renamePath(path: string, newName: string): Promise<string> {
  return invoke<string>('rename_path', { path, newName })
}

export function revealInExplorer(path: string): Promise<void> {
  return invoke<void>('reveal_in_explorer', { path })
}

export function openOriginalDocument(path: string): Promise<void> {
  return invoke<void>('open_original_document', { path })
}

export function relativePath(fromFile: string, target: string): Promise<string> {
  return invoke<string>('relative_path', { fromFile, target })
}

export function resolveRelativePath(fromFile: string, relative: string): Promise<string> {
  return invoke<string>('resolve_relative_path', { fromFile, relative })
}

export function newWindow(): Promise<void> {
  return invoke<void>('new_window')
}
