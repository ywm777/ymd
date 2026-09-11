/** 树内新建 / 重命名 / 删除 / 插图 / 菜单动作 */

import { fileNameFromPath, normalizePathKey, pathsEqual } from '../../lib/path'
import { imageAltFromPath as imageAltFromFileName, markdownImagePath } from '../../core/file-kinds'
import {
  pickFilePath,
  createWorkspaceFile,
  createWorkspaceFolder,
  deletePath,
  renamePath,
  revealInExplorer,
  relativePath,
  errMsg,
} from '../../services/fs'
import { resolveRenameName } from './rename'
import type { SidebarTarget, WorkspaceTreeDeps } from './types'

function imageAltFromPath(path: string) {
  return imageAltFromFileName(fileNameFromPath(path))
}

export type TreeActionsApi = {
  insertImageFromPath: (path: string) => Promise<void>
  insertImage: () => Promise<void>
  newWorkspaceFile: (parentOverride?: string | null) => Promise<void>
  newWorkspaceFolder: (parentOverride?: string | null) => Promise<void>
  renameSidebarEntry: (path: string, currentName: string, options?: { isDirectory?: boolean }) => Promise<void>
  deleteSidebarEntry: (path: string, name: string, isDir: boolean) => Promise<void>
  handleSidebarAction: (action: string, target: SidebarTarget) => Promise<void>
}

export function createTreeActions(options: {
  deps: WorkspaceTreeDeps
  getWorkspaceRoot: () => string | null
  expandedTreeDirectories: Set<string>
  renderWorkspaceTree: () => Promise<void>
  openProjectPath: (path: string, options?: { createIfMissing?: boolean; silent?: boolean }) => Promise<void>
  unlinkProjectByPath: (path: string, name?: string) => Promise<void>
}): TreeActionsApi {
  const {
    deps,
    getWorkspaceRoot,
    expandedTreeDirectories,
    renderWorkspaceTree,
    openProjectPath,
    unlinkProjectByPath,
  } = options

  async function insertImageFromPath(path: string) {
    const currentFile = deps.getCurrentFile()
    if (!currentFile) {
      deps.showToast('请先保存当前 Markdown 文件，再插入相对路径图片', 'info')
      return
    }
    const relative = await relativePath(currentFile, path)
    deps.insertBlock(`![${imageAltFromPath(path)}](${markdownImagePath(relative)})`)
    deps.showToast('已插入相对路径图片', 'success')
  }

  async function insertImage() {
    const path = await pickFilePath([{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'] }])
    if (!path) return
    await insertImageFromPath(path)
  }

  async function newWorkspaceFile(parentOverride?: string | null) {
    const workspaceRoot = getWorkspaceRoot()
    const targetParent = parentOverride || workspaceRoot
    if (!targetParent) {
      deps.showToast('请先通过「新建」关联本地文件夹', 'info')
      return
    }
    const requested = (await deps.appPrompt('请输入文件名（将写入本地项目目录）', '新建文档.md', {
      title: '新建文件',
      confirmText: '创建',
    }))?.trim()
    if (!requested) return
    const name = /\.md$/i.test(requested) ? requested : `${requested}.md`
    try {
      const path = await createWorkspaceFile(targetParent, name)
      if (workspaceRoot) {
        expandedTreeDirectories.add(workspaceRoot)
        expandedTreeDirectories.add(targetParent)
      }
      await renderWorkspaceTree()
      await deps.openMarkdownPath(path)
      deps.showToast(`已在本地创建 ${name}`, 'success')
    } catch (error) {
      deps.showToast(`新建失败：${errMsg(error)}`, 'error')
    }
  }

  async function newWorkspaceFolder(parentOverride?: string | null) {
    const workspaceRoot = getWorkspaceRoot()
    const targetParent = parentOverride || workspaceRoot
    if (!targetParent) {
      deps.showToast('请先通过「新建」关联本地文件夹', 'info')
      return
    }
    const name = (await deps.appPrompt('请输入文件夹名（将写入本地项目目录）', '新建文件夹', {
      title: '新建文件夹',
      confirmText: '创建',
    }))?.trim()
    if (!name) return
    try {
      await createWorkspaceFolder(targetParent, name)
      if (workspaceRoot) {
        expandedTreeDirectories.add(workspaceRoot)
        expandedTreeDirectories.add(targetParent)
      }
      await renderWorkspaceTree()
      deps.showToast('已在本地创建文件夹', 'success')
    } catch (error) {
      deps.showToast(`新建文件夹失败：${errMsg(error)}`, 'error')
    }
  }

  async function renameSidebarEntry(path: string, currentName: string, options: { isDirectory?: boolean } = {}) {
    const isDirectory = Boolean(options.isDirectory)
    const nextRaw = (await deps.appPrompt(
      isDirectory
        ? '请输入新名称'
        : '请输入新名称（可省略扩展名，将自动保留原格式）',
      currentName,
      {
        title: '重命名',
        confirmText: '重命名',
      },
    ))?.trim()
    if (!nextRaw) return

    const next = resolveRenameName(currentName, nextRaw, isDirectory)
    if (!next || next === currentName) return

    try {
      const renamed = await renamePath(path, next)
      const renamedName = fileNameFromPath(renamed)
      if (pathsEqual(deps.getCurrentFile(), path)) {
        deps.setCurrentFile(renamed)
        deps.setStatus(`已打开 ${renamed}`)
      }
      const sourcePath = deps.getSourceDocumentPath()
      if (sourcePath && pathsEqual(sourcePath, path)) {
        deps.updateSourceDocumentPath(renamed, renamedName)
        deps.syncWindowDocumentTitle()
      }
      if (expandedTreeDirectories.has(path)) {
        expandedTreeDirectories.delete(path)
        expandedTreeDirectories.add(renamed)
      }
      await renderWorkspaceTree()
      deps.showToast('已重命名', 'success')
    } catch (error) {
      deps.showToast(`重命名失败：${errMsg(error)}`, 'error')
    }
  }

  async function deleteSidebarEntry(path: string, name: string, isDir: boolean) {
    const currentFile = deps.getCurrentFile()
    const sourcePath = deps.getSourceDocumentPath()
    const deletingCurrentFile = pathsEqual(currentFile, path)
    const deletingCurrentSource = Boolean(sourcePath && pathsEqual(sourcePath, path))
    const deletingOpenDir = Boolean(
      isDir
      && (
        (currentFile && (pathsEqual(currentFile, path) || normalizePathKey(currentFile).startsWith(`${normalizePathKey(path)}/`)))
        || (sourcePath && (pathsEqual(sourcePath, path) || normalizePathKey(sourcePath).startsWith(`${normalizePathKey(path)}/`)))
      ),
    )
    const tip = isDir
      ? `确定把文件夹「${name}」及其全部内容移到系统回收站？`
      : `确定把「${name}」移到系统回收站？`
    const ok = await deps.appConfirm(tip, {
      title: '移到回收站',
      confirmText: '移到回收站',
      cancelText: '取消',
      danger: true,
    })
    if (!ok) return
    if (
      (deletingCurrentFile || deletingCurrentSource || deletingOpenDir)
      && deps.confirmDocumentLeave
      && !(await deps.confirmDocumentLeave('把当前文件移到回收站'))
    ) return
    try {
      await deletePath(path)
      if (deletingCurrentFile || deletingCurrentSource || deletingOpenDir) {
        deps.closeCurrentDocument({ status: `已移到回收站「${name}」` })
      }
      expandedTreeDirectories.delete(path)
      await renderWorkspaceTree()
      deps.showToast(`已移到回收站「${name}」`, 'success')
    } catch (error) {
      deps.showToast(`移到回收站失败：${errMsg(error)}`, 'error')
    }
  }

  async function handleSidebarAction(action: string, target: SidebarTarget) {
    if (action === 'open-project') {
      await openProjectPath(target.path, { createIfMissing: false })
      return
    }
    if (action === 'unlink-project') {
      await unlinkProjectByPath(target.path, target.name)
      return
    }
    if (action === 'new-file') {
      if (!pathsEqual(getWorkspaceRoot(), target.path)) {
        await openProjectPath(target.path, { createIfMissing: false, silent: true })
      }
      await newWorkspaceFile(target.path)
      return
    }
    if (action === 'new-folder') {
      if (!pathsEqual(getWorkspaceRoot(), target.path)) {
        await openProjectPath(target.path, { createIfMissing: false, silent: true })
      }
      await newWorkspaceFolder(target.path)
      return
    }
    if (action === 'new-file-here') {
      await newWorkspaceFile(target.path)
      return
    }
    if (action === 'new-folder-here') {
      await newWorkspaceFolder(target.path)
      return
    }
    if (action === 'toggle-dir') {
      if (expandedTreeDirectories.has(target.path)) expandedTreeDirectories.delete(target.path)
      else expandedTreeDirectories.add(target.path)
      await renderWorkspaceTree()
      return
    }
    if (action === 'open-file') {
      if (target.kind === 'markdown') await deps.openMarkdownPath(target.path)
      else if (target.kind === 'docx' || target.kind === 'xlsx' || target.kind === 'document') await deps.importDroppedPath(target.path)
      else if (target.kind === 'image') await insertImageFromPath(target.path)
      else deps.showToast('暂不支持直接打开此类型', 'info')
      return
    }
    if (action === 'rename') {
      await renameSidebarEntry(target.path, target.name, {
        isDirectory: target.kind === 'directory' || target.kind === 'project',
      })
      return
    }
    if (action === 'delete') {
      await deleteSidebarEntry(target.path, target.name, target.kind === 'directory')
      return
    }
    if (action === 'reveal') {
      await revealInExplorer(target.path)
      return
    }
  }

  return {
    insertImageFromPath,
    insertImage,
    newWorkspaceFile,
    newWorkspaceFolder,
    renameSidebarEntry,
    deleteSidebarEntry,
    handleSidebarAction,
  }
}
