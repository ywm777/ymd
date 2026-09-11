/** 项目树公共类型 */

import type { LocalProject } from '../../core/workspace'
import type { TreeEntryKind } from './kinds'

export type SidebarTarget =
  | { kind: 'project'; path: string; name: string }
  | { kind: TreeEntryKind; path: string; name: string }

export type WorkspaceTreeDom = {
  fileTree: HTMLElement
  workspaceLabel: HTMLElement
  workspacePathEl: HTMLElement
  fileTreeOpenBtn: HTMLButtonElement
  sidebarContextMenu: HTMLElement
  recentFilesList: HTMLElement
  recentFilesBtn: HTMLButtonElement
}

export type WorkspaceTreeDeps = {
  getCurrentFile: () => string | null
  setCurrentFile: (path: string | null) => void
  getSourceDocumentPath: () => string | null
  updateSourceDocumentPath: (path: string, name: string) => void
  closeCurrentDocument: (options?: { status?: string }) => void
  openMarkdownPath: (path: string) => Promise<void>
  importDroppedPath: (path: string) => Promise<boolean>
  confirmDocumentLeave?: (actionLabel: string) => Promise<boolean>
  insertBlock: (block: string) => void
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  appConfirm: (
    message: string,
    options?: { title?: string; confirmText?: string; cancelText?: string; danger?: boolean },
  ) => Promise<boolean>
  appPrompt: (
    message: string,
    defaultValue?: string,
    options?: { title?: string; confirmText?: string },
  ) => Promise<string | null>
  closeEditorContextMenu: () => void
  toggleFileMenu: (open: boolean) => void
  syncWindowDocumentTitle: () => void
  /** 可选：工作区变更时通知总线 */
  onWorkspaceChanged?: () => void
}

export type WorkspaceTreeController = {
  getWorkspaceRoot: () => string | null
  isPathInsideWorkspace: (path: string | null | undefined) => boolean
  renderWorkspaceTree: () => Promise<void>
  renderProjectMenuList: () => void
  openWorkspaceFolder: () => Promise<void>
  openProjectPath: (path: string, options?: { createIfMissing?: boolean; silent?: boolean }) => Promise<void>
  unlinkCurrentProject: () => Promise<void>
  unlinkProjectByPath: (path: string, name?: string) => Promise<void>
  restoreActiveProject: () => Promise<void>
  newWorkspaceFile: (parentOverride?: string | null) => Promise<void>
  newWorkspaceFolder: (parentOverride?: string | null) => Promise<void>
  insertImageFromPath: (path: string) => Promise<void>
  insertImage: () => Promise<void>
  upsertProject: (path: string, options?: { activate?: boolean }) => LocalProject
  removeProject: (path: string) => LocalProject[]
  persistProjectOrder: (orderedPaths: string[]) => boolean
  rememberRecentFolder: (path: string) => void
  loadRecentFolders: () => string[]
  closeSidebarContextMenu: () => void
  setup: () => void
}

/** 控制器内部共享状态与协作函数 */
export type WorkspaceTreeContext = {
  dom: WorkspaceTreeDom
  deps: WorkspaceTreeDeps
  getWorkspaceRoot: () => string | null
  setWorkspaceRoot: (path: string | null) => void
  expandedTreeDirectories: Set<string>
  getSidebarMenuTarget: () => SidebarTarget | null
  setSidebarMenuTarget: (target: SidebarTarget | null) => void
  notifyWorkspaceChanged: () => void
}
