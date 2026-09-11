/** 文件系统服务：统一错误归一 + 对 lib/io 的薄封装 */

export {
  pickOpenFile,
  pickFilePath,
  pickOpenFolder,
  pickSavePath,
  writeTextFile,
  writeBytesFile,
  ensureDir,
  readTextFile,
  readFileBytes,
  swapExtension,
  getLaunchFile,
  registerMdHandler,
  mdHandlerStatus,
  openDefaultAppsSettings,
  openUrl,
  readDirectory,
  createWorkspaceFile,
  createWorkspaceFolder,
  deletePath,
  renamePath,
  revealInExplorer,
  relativePath,
  resolveRelativePath,
  newWindow,
  type DirectoryEntry,
} from '../lib/io'

/** 统一错误信息提取 */
export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
