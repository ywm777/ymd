/** 项目关联 / 打开 / 取消关联 / 恢复 */

import {
  loadProjects,
  getActiveProjectPath,
  setActiveProjectPath,
  findProjectByPath,
  upsertProjectData,
  reorderProjects,
  removeProjectData,
  type LocalProject,
} from '../../core/workspace'
import { fileNameFromPath, normalizePathKey, pathsEqual } from '../../lib/path'
import { pickOpenFolder, readDirectory, errMsg } from '../../services/fs'
import type { WorkspaceTreeDeps } from './types'

export type ProjectOpsApi = {
  upsertProject: (path: string, options?: { activate?: boolean }) => LocalProject
  persistProjectOrder: (orderedPaths: string[]) => boolean
  removeProject: (path: string) => LocalProject[]
  rememberRecentFolder: (path: string) => void
  loadRecentFolders: () => string[]
  isPathInsideWorkspace: (path: string | null | undefined) => boolean
  openWorkspaceFolder: () => Promise<void>
  openProjectPath: (path: string, options?: { createIfMissing?: boolean; silent?: boolean }) => Promise<void>
  unlinkCurrentProject: () => Promise<void>
  unlinkProjectByPath: (path: string, name?: string) => Promise<void>
  restoreActiveProject: () => Promise<void>
}

export function createProjectOps(options: {
  deps: Pick<
    WorkspaceTreeDeps,
    'setStatus' | 'showToast' | 'appConfirm' | 'toggleFileMenu'
  >
  getWorkspaceRoot: () => string | null
  setWorkspaceRoot: (path: string | null) => void
  expandedTreeDirectories: Set<string>
  renderWorkspaceTree: () => Promise<void>
  renderProjectMenuList: () => void
  notifyWorkspaceChanged: () => void
}): ProjectOpsApi {
  const {
    deps,
    getWorkspaceRoot,
    setWorkspaceRoot,
    expandedTreeDirectories,
    renderWorkspaceTree,
    renderProjectMenuList,
    notifyWorkspaceChanged,
  } = options

  function upsertProject(path: string, options: { activate?: boolean } = {}) {
    const next = upsertProjectData(path, options)
    renderProjectMenuList()
    notifyWorkspaceChanged()
    return next
  }

  function persistProjectOrder(orderedPaths: string[]) {
    const next = reorderProjects(orderedPaths)
    if (!next) return false
    renderProjectMenuList()
    notifyWorkspaceChanged()
    return true
  }

  function removeProject(path: string) {
    const projects = removeProjectData(path)
    renderProjectMenuList()
    notifyWorkspaceChanged()
    return projects
  }

  function rememberRecentFolder(path: string) {
    upsertProject(path, { activate: true })
  }

  function loadRecentFolders(): string[] {
    return loadProjects().map((item) => item.path)
  }

  function isPathInsideWorkspace(path: string | null | undefined) {
    const workspaceRoot = getWorkspaceRoot()
    if (!path || !workspaceRoot) return false
    const rootKey = normalizePathKey(workspaceRoot)
    const pathKey = normalizePathKey(path)
    return pathKey === rootKey || pathKey.startsWith(`${rootKey}/`)
  }

  async function openWorkspaceFolder() {
    const folder = await pickOpenFolder()
    if (!folder) return
    await openProjectPath(folder, { createIfMissing: true })
  }

  async function openProjectPath(path: string, options: { createIfMissing?: boolean; silent?: boolean } = {}) {
    try {
      await readDirectory(path)
    } catch (error) {
      removeProject(path)
      if (pathsEqual(getWorkspaceRoot(), path)) {
        setWorkspaceRoot(null)
        expandedTreeDirectories.clear()
        await renderWorkspaceTree()
      }
      if (!options.silent) deps.showToast(`无法打开项目：${errMsg(error)}`, 'error')
      throw error
    }

    if (options.createIfMissing) {
      upsertProject(path, { activate: true })
    } else if (findProjectByPath(path)) {
      upsertProject(path, { activate: true })
    } else {
      if (!options.silent) deps.showToast('请先通过「新建」关联本地文件夹', 'info')
      return
    }

    setWorkspaceRoot(path)
    expandedTreeDirectories.clear()
    expandedTreeDirectories.add(path)
    await renderWorkspaceTree()
    notifyWorkspaceChanged()
    if (!options.silent) {
      deps.setStatus(`已打开项目 ${fileNameFromPath(path) || path}`)
      deps.showToast(`已打开项目「${fileNameFromPath(path) || path}」`, 'success')
    }
    deps.toggleFileMenu(false)
  }

  async function unlinkCurrentProject() {
    const workspaceRoot = getWorkspaceRoot()
    if (!workspaceRoot) {
      deps.showToast('当前没有打开的项目', 'info')
      return
    }
    await unlinkProjectByPath(workspaceRoot)
  }

  async function unlinkProjectByPath(path: string, name?: string) {
    const label = name || fileNameFromPath(path) || path
    const ok = await deps.appConfirm(
      `取消关联项目「${label}」？\n\n仅从 MarkFlow 移除，不会删除本地文件夹。`,
      { title: '取消关联项目', confirmText: '取消关联', cancelText: '返回' },
    )
    if (!ok) return
    const wasCurrent = pathsEqual(getWorkspaceRoot(), path)
    removeProject(path)
    if (wasCurrent) {
      setWorkspaceRoot(null)
      expandedTreeDirectories.clear()
      const next = getActiveProjectPath() || loadProjects()[0]?.path || null
      if (next) {
        try {
          await openProjectPath(next, { createIfMissing: false, silent: true })
          deps.showToast(`已取消关联「${label}」`, 'success')
          return
        } catch {
          setActiveProjectPath(null)
        }
      } else {
        setActiveProjectPath(null)
      }
    }
    await renderWorkspaceTree()
    notifyWorkspaceChanged()
    deps.showToast(`已取消关联「${label}」`, 'success')
  }

  async function restoreActiveProject() {
    const projects = loadProjects()
    if (!projects.length) {
      // 首次启动：不自动关联桌面或任何用户目录，等用户手动点「关联」
      await renderWorkspaceTree()
      return
    }
    const preferred = getActiveProjectPath()
    const ordered = preferred
      ? [preferred, ...projects.map((p) => p.path).filter((p) => !pathsEqual(p, preferred))]
      : projects.map((p) => p.path)

    for (const path of ordered) {
      try {
        await openProjectPath(path, { createIfMissing: false, silent: true })
        return
      } catch {
        // 尝试下一个可访问项目
      }
    }
    setActiveProjectPath(null)
    await renderWorkspaceTree()
  }

  return {
    upsertProject,
    persistProjectOrder,
    removeProject,
    rememberRecentFolder,
    loadRecentFolders,
    isPathInsideWorkspace,
    openWorkspaceFolder,
    openProjectPath,
    unlinkCurrentProject,
    unlinkProjectByPath,
    restoreActiveProject,
  }
}
