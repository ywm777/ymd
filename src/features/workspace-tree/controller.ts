/** 项目列表 / 文件树 / 侧边栏上下文菜单 — 编排入口 */

import { fileNameFromPath, pathsEqual } from '../../lib/path'
import { errMsg } from '../../services/fs'
import { createProjectReorder } from './project-reorder'
import { createSidebarMenu } from './sidebar-menu'
import { createTreeRenderer } from './render'
import { createProjectOps } from './project-ops'
import { createTreeActions } from './tree-actions'
import { renderProjectMenuList as renderRecentProjectMenu, positionRecentFilesMenu } from './recent-menu'
import type {
  SidebarTarget,
  WorkspaceTreeController,
  WorkspaceTreeDeps,
  WorkspaceTreeDom,
} from './types'

export type {
  SidebarTarget,
  WorkspaceTreeController,
  WorkspaceTreeDeps,
  WorkspaceTreeDom,
} from './types'

export function createWorkspaceTreeController(
  dom: WorkspaceTreeDom,
  deps: WorkspaceTreeDeps,
): WorkspaceTreeController {
  let workspaceRoot: string | null = null
  const expandedTreeDirectories = new Set<string>()
  let sidebarMenuTarget: SidebarTarget | null = null

  function notifyWorkspaceChanged() {
    deps.onWorkspaceChanged?.()
  }

  function renderProjectMenuList() {
    renderRecentProjectMenu(dom, workspaceRoot)
  }

  // 前向声明：render / ops / actions 互相引用，先用 late-bound 桩
  let renderWorkspaceTree: () => Promise<void> = async () => {}
  let openWorkspaceFolder: () => Promise<void> = async () => {}
  let openProjectPath: (
    path: string,
    options?: { createIfMissing?: boolean; silent?: boolean },
  ) => Promise<void> = async () => {}
  let unlinkProjectByPath: (path: string, name?: string) => Promise<void> = async () => {}
  let insertImageFromPath: (path: string) => Promise<void> = async () => {}
  let handleSidebarAction: (action: string, target: SidebarTarget) => Promise<void> = async () => {}

  const sidebarMenu = createSidebarMenu(dom, deps, {
    getTarget: () => sidebarMenuTarget,
    setTarget: (target) => {
      sidebarMenuTarget = target
    },
  })

  const projectOps = createProjectOps({
    deps,
    getWorkspaceRoot: () => workspaceRoot,
    setWorkspaceRoot: (path) => {
      workspaceRoot = path
    },
    expandedTreeDirectories,
    renderWorkspaceTree: () => renderWorkspaceTree(),
    renderProjectMenuList,
    notifyWorkspaceChanged,
  })
  openWorkspaceFolder = projectOps.openWorkspaceFolder
  openProjectPath = projectOps.openProjectPath
  unlinkProjectByPath = projectOps.unlinkProjectByPath

  const treeActions = createTreeActions({
    deps,
    getWorkspaceRoot: () => workspaceRoot,
    expandedTreeDirectories,
    renderWorkspaceTree: () => renderWorkspaceTree(),
    openProjectPath: (path, options) => openProjectPath(path, options),
    unlinkProjectByPath: (path, name) => unlinkProjectByPath(path, name),
  })
  insertImageFromPath = treeActions.insertImageFromPath
  handleSidebarAction = treeActions.handleSidebarAction

  const projectReorderApi = createProjectReorder({
    fileTree: dom.fileTree,
    persistProjectOrder: projectOps.persistProjectOrder,
    closeSidebarContextMenu: sidebarMenu.close,
  })

  const treeRenderer = createTreeRenderer({
    dom,
    deps,
    getWorkspaceRoot: () => workspaceRoot,
    expandedTreeDirectories,
    openSidebarContextMenu: sidebarMenu.open,
    beginProjectReorder: (path, clientY) => projectReorderApi.beginProjectReorder(path, clientY),
    openWorkspaceFolder: () => openWorkspaceFolder(),
    renderWorkspaceTree: () => renderWorkspaceTree(),
  })

  renderWorkspaceTree = async () => {
    await treeRenderer.renderProjectSidebar()
  }

  async function openRecentFolder(path: string) {
    try {
      await openProjectPath(path, { createIfMissing: false })
    } catch {
      // openProjectPath 已提示并清理失效项目
    }
  }

  function setup() {
    dom.fileTree.addEventListener('click', (event) => {
      if (performance.now() < projectReorderApi.getSuppressProjectClickUntil()) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      const target = event.target as Element | null
      if (target?.closest('.project-row-action, .file-tree-row-action, .project-more-btn, .file-tree-empty-actions, .sidebar-context-menu')) return
      sidebarMenu.close()

      const projectMain = target?.closest<HTMLElement>('.project-row-main')
      if (projectMain?.dataset.projectPath) {
        const path = projectMain.dataset.projectPath
        if (pathsEqual(workspaceRoot, path) && expandedTreeDirectories.has(path)) {
          expandedTreeDirectories.delete(path)
          void renderWorkspaceTree()
          return
        }
        if (pathsEqual(workspaceRoot, path) && !expandedTreeDirectories.has(path)) {
          expandedTreeDirectories.add(path)
          void renderWorkspaceTree()
          return
        }
        void openProjectPath(path, { createIfMissing: false }).catch(() => undefined)
        return
      }

      const rowMain = target?.closest<HTMLButtonElement>('.file-tree-row-main')
      const row = rowMain || target?.closest<HTMLElement>('.file-tree-row')
      if (!row) return
      const path = row.dataset.path
      const kind = row.dataset.kind
      if (!path || !kind) return
      if (kind === 'directory') {
        if (expandedTreeDirectories.has(path)) expandedTreeDirectories.delete(path)
        else expandedTreeDirectories.add(path)
        void renderWorkspaceTree()
      } else if (kind === 'markdown') {
        void deps.openMarkdownPath(path).catch((error) => deps.showToast(`打开失败：${errMsg(error)}`, 'error'))
      } else if (kind === 'docx' || kind === 'xlsx' || kind === 'document') {
        void deps.importDroppedPath(path).catch((error) => deps.showToast(`打开失败：${errMsg(error)}`, 'error'))
      } else if (kind === 'image') {
        void insertImageFromPath(path).catch((error) => deps.showToast(`插入图片失败：${errMsg(error)}`, 'error'))
      }
    })

    dom.fileTree.addEventListener('contextmenu', (event) => {
      const target = event.target as Element | null
      if (!target) return
      const projectMain = target.closest<HTMLElement>('.project-row-main, .project-row')
      if (projectMain) {
        const path = projectMain.dataset.projectPath
          || projectMain.closest<HTMLElement>('.project-group')?.dataset.projectPath
          || projectMain.querySelector<HTMLElement>('[data-project-path]')?.dataset.projectPath
        const name = projectMain.dataset.name
          || projectMain.querySelector('.project-row-name')?.textContent
          || (path ? fileNameFromPath(path) : '')
        if (!path) return
        event.preventDefault()
        sidebarMenu.open({ kind: 'project', path, name: name || path }, event.clientX, event.clientY)
        return
      }

      const fileRow = target.closest<HTMLElement>('.file-tree-row, .file-tree-row-main')
      if (!fileRow) return
      const path = fileRow.dataset.path
      const kind = fileRow.dataset.kind as SidebarTarget['kind'] | undefined
      const name = fileRow.dataset.name || (path ? fileNameFromPath(path) : '')
      if (!path || !kind || kind === 'project') return
      event.preventDefault()
      sidebarMenu.open({ kind, path, name: name || path }, event.clientX, event.clientY)
    })

    dom.sidebarContextMenu.addEventListener('click', (event) => {
      const action = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-sidebar-action]')?.dataset.sidebarAction
      const menuTarget = sidebarMenu.getTarget()
      if (!action || !menuTarget) return
      sidebarMenu.close()
      void handleSidebarAction(action, menuTarget).catch((error) => deps.showToast(`操作失败：${errMsg(error)}`, 'error'))
    })

    document.addEventListener('pointerdown', (event) => {
      if (!dom.sidebarContextMenu.hidden && !dom.sidebarContextMenu.contains(event.target as Node)) {
        sidebarMenu.close()
      }
    })
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !dom.sidebarContextMenu.hidden) sidebarMenu.close()
    })
    window.addEventListener('resize', sidebarMenu.close)
    dom.fileTree.addEventListener('scroll', sidebarMenu.close)

    dom.fileTreeOpenBtn.addEventListener('click', () => {
      void openWorkspaceFolder().catch((error) => deps.showToast(`关联失败：${errMsg(error)}`, 'error'))
    })

    dom.recentFilesBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      const open = dom.recentFilesList.hidden
      renderProjectMenuList()
      dom.recentFilesList.hidden = !open
      dom.recentFilesBtn.setAttribute('aria-expanded', String(open))
      if (open) positionRecentFilesMenu(dom)
    })
    dom.recentFilesList.addEventListener('click', (event) => {
      const path = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-recent-path]')?.dataset.recentPath
      if (path) void openRecentFolder(path)
    })
  }

  return {
    getWorkspaceRoot: () => workspaceRoot,
    isPathInsideWorkspace: projectOps.isPathInsideWorkspace,
    renderWorkspaceTree: () => renderWorkspaceTree(),
    renderProjectMenuList,
    openWorkspaceFolder: () => openWorkspaceFolder(),
    openProjectPath: (path, options) => openProjectPath(path, options),
    unlinkCurrentProject: projectOps.unlinkCurrentProject,
    unlinkProjectByPath: (path, name) => unlinkProjectByPath(path, name),
    restoreActiveProject: projectOps.restoreActiveProject,
    newWorkspaceFile: treeActions.newWorkspaceFile,
    newWorkspaceFolder: treeActions.newWorkspaceFolder,
    insertImageFromPath: (path) => insertImageFromPath(path),
    insertImage: treeActions.insertImage,
    upsertProject: projectOps.upsertProject,
    removeProject: projectOps.removeProject,
    persistProjectOrder: projectOps.persistProjectOrder,
    rememberRecentFolder: projectOps.rememberRecentFolder,
    loadRecentFolders: projectOps.loadRecentFolders,
    closeSidebarContextMenu: sidebarMenu.close,
    setup,
  }
}
