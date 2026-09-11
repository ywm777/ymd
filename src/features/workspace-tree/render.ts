/** 项目列表与文件树渲染 */

import {
  type LocalProject,
  loadProjects,
  findProjectByPath,
} from '../../core/workspace'
import {
  isProjectListCollapsed,
  setProjectListCollapsed,
} from '../../core/layout'
import { pathsEqual } from '../../lib/path'
import { isImagePath } from '../../core/file-kinds'
import { readDirectory, errMsg } from '../../services/fs'
import { entryKindOf } from './kinds'
import { PROJECT_FOLDER_ICON, PROJECT_MORE_ICON, PROJECT_LIST_PREVIEW_COUNT } from './constants'
import type { SidebarTarget, WorkspaceTreeDeps, WorkspaceTreeDom } from './types'

export type TreeRenderApi = {
  createProjectRow: (project: LocalProject) => HTMLElement
  appendTreeEntries: (
    container: DocumentFragment | HTMLElement,
    folder: string,
    depth: number,
  ) => Promise<void>
  renderProjectSidebar: () => Promise<void>
  syncProjectHeaderUi: () => void
}

export function createTreeRenderer(options: {
  dom: WorkspaceTreeDom
  deps: Pick<WorkspaceTreeDeps, 'getCurrentFile' | 'getSourceDocumentPath' | 'showToast'>
  getWorkspaceRoot: () => string | null
  expandedTreeDirectories: Set<string>
  openSidebarContextMenu: (target: SidebarTarget, clientX: number, clientY: number) => void
  beginProjectReorder: (path: string, clientY: number) => void
  openWorkspaceFolder: () => Promise<void>
  renderWorkspaceTree: () => Promise<void>
}): TreeRenderApi {
  const {
    dom,
    deps,
    getWorkspaceRoot,
    expandedTreeDirectories,
    openSidebarContextMenu,
    beginProjectReorder,
    openWorkspaceFolder,
    renderWorkspaceTree,
  } = options

  function activeWorkspaceFilePath() {
    return deps.getSourceDocumentPath() || deps.getCurrentFile()
  }

  function syncProjectHeaderUi() {
    const workspaceRoot = getWorkspaceRoot()
    const hasProject = Boolean(workspaceRoot)
    dom.workspaceLabel.textContent = '项目'
    dom.workspaceLabel.title = hasProject
      ? (findProjectByPath(workspaceRoot!)?.path || workspaceRoot || '本地关联项目')
      : '本地关联项目'
    if (!workspaceRoot) {
      dom.workspacePathEl.hidden = true
      dom.workspacePathEl.textContent = ''
      return
    }
    dom.workspacePathEl.hidden = true
    dom.workspacePathEl.textContent = workspaceRoot
    dom.workspacePathEl.title = workspaceRoot
  }

  function createProjectRow(project: LocalProject) {
    const workspaceRoot = getWorkspaceRoot()
    const group = document.createElement('div')
    group.className = 'project-group'
    group.dataset.projectPath = project.path

    const row = document.createElement('div')
    row.className = 'project-row'
    row.title = `${project.path}\n拖动可调整项目顺序`
    if (pathsEqual(project.path, workspaceRoot)) row.classList.add('is-active')

    const main = document.createElement('div')
    main.className = 'project-row-main'
    main.setAttribute('role', 'button')
    main.tabIndex = 0
    main.title = project.path
    main.dataset.projectPath = project.path
    main.dataset.kind = 'project'
    main.dataset.name = project.name

    const icon = document.createElement('span')
    icon.className = 'project-row-icon'
    icon.innerHTML = PROJECT_FOLDER_ICON
    const name = document.createElement('span')
    name.className = 'project-row-name'
    name.textContent = project.name
    main.append(icon, name)

    const actions = document.createElement('div')
    actions.className = 'project-row-actions'

    const moreBtn = document.createElement('button')
    moreBtn.type = 'button'
    moreBtn.className = 'project-row-action'
    moreBtn.title = '更多操作'
    moreBtn.innerHTML = PROJECT_MORE_ICON
    moreBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      const rect = moreBtn.getBoundingClientRect()
      openSidebarContextMenu(
        { kind: 'project', path: project.path, name: project.name },
        rect.left,
        rect.bottom + 4,
      )
    })
    moreBtn.addEventListener('pointerdown', (event) => event.stopPropagation())

    actions.append(moreBtn)
    row.append(main, actions)
    group.append(row)

    row.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return
      const target = event.target as HTMLElement | null
      if (target?.closest('.project-row-action, .project-row-actions')) return
      beginProjectReorder(project.path, event.clientY)
    })

    if (pathsEqual(project.path, workspaceRoot) && expandedTreeDirectories.has(project.path)) {
      const children = document.createElement('div')
      children.className = 'project-children'
      children.dataset.projectChildren = project.path
      group.append(children)
    }

    return group
  }

  async function appendTreeEntries(
    container: DocumentFragment | HTMLElement,
    folder: string,
    depth: number,
  ): Promise<void> {
    const entries = await readDirectory(folder)
    const activePath = activeWorkspaceFilePath()
    for (const entry of entries) {
      const kind = entryKindOf(entry.path, entry.is_dir)
      const row = document.createElement('div')
      row.className = 'file-tree-row'
      row.style.setProperty('--tree-indent', `${depth * 16}px`)
      row.dataset.path = entry.path
      row.dataset.kind = kind
      row.dataset.name = entry.name
      row.title = entry.path
      if (!entry.is_dir && pathsEqual(entry.path, activePath)) {
        row.classList.add('is-active')
      }

      const main = document.createElement('button')
      main.type = 'button'
      main.className = 'file-tree-row-main'
      main.dataset.path = entry.path
      main.dataset.kind = kind
      main.dataset.name = entry.name
      main.title = entry.path

      const icon = document.createElement('span')
      icon.className = 'file-tree-icon'
      icon.textContent = entry.is_dir
        ? (expandedTreeDirectories.has(entry.path) ? '▾' : '▸')
        : isImagePath(entry.path)
          ? '▧'
          : kind === 'docx' || kind === 'xlsx' || kind === 'document'
            ? '▦'
            : '·'
      const label = document.createElement('span')
      label.className = 'file-tree-name'
      label.textContent = entry.name
      main.append(icon, label)

      const actions = document.createElement('div')
      actions.className = 'file-tree-row-actions'
      const moreBtn = document.createElement('button')
      moreBtn.type = 'button'
      moreBtn.className = 'file-tree-row-action'
      moreBtn.title = '更多操作'
      moreBtn.innerHTML = PROJECT_MORE_ICON
      moreBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        const rect = moreBtn.getBoundingClientRect()
        openSidebarContextMenu(
          { kind, path: entry.path, name: entry.name },
          rect.left,
          rect.bottom + 4,
        )
      })
      actions.append(moreBtn)

      row.append(main, actions)
      container.append(row)

      if (entry.is_dir && expandedTreeDirectories.has(entry.path)) {
        await appendTreeEntries(container, entry.path, depth + 1)
      }
    }
  }

  async function renderProjectSidebar() {
    const workspaceRoot = getWorkspaceRoot()
    syncProjectHeaderUi()
    const projects = loadProjects()

    if (!projects.length) {
      const empty = document.createElement('div')
      empty.className = 'file-tree-empty is-minimal'
      const openBtn = document.createElement('button')
      openBtn.type = 'button'
      openBtn.className = 'file-tree-empty-primary'
      openBtn.textContent = '关联文件夹'
      openBtn.addEventListener('click', () => {
        void openWorkspaceFolder().catch((error) => deps.showToast(`关联失败：${errMsg(error)}`, 'error'))
      })
      empty.append(openBtn)
      dom.fileTree.replaceChildren(empty)
      return
    }

    const list = document.createElement('div')
    list.className = 'project-list'

    const collapsed = isProjectListCollapsed()
    const visible = collapsed ? projects.slice(0, PROJECT_LIST_PREVIEW_COUNT) : projects
    for (const project of visible) {
      list.append(createProjectRow(project))
    }

    if (projects.length > PROJECT_LIST_PREVIEW_COUNT) {
      const more = document.createElement('button')
      more.type = 'button'
      more.className = 'project-more-btn'
      more.textContent = collapsed ? '展开显示' : '收起'
      more.addEventListener('click', () => {
        setProjectListCollapsed(!collapsed)
        void renderWorkspaceTree()
      })
      list.append(more)
    }

    dom.fileTree.replaceChildren(list)

    if (workspaceRoot) {
      const children = [...dom.fileTree.querySelectorAll<HTMLElement>('[data-project-children]')]
        .find((el) => pathsEqual(el.dataset.projectChildren, workspaceRoot))
      if (children) {
        try {
          const fragment = document.createDocumentFragment()
          await appendTreeEntries(fragment, workspaceRoot, 0)
          if (!fragment.childNodes.length) {
            const tip = document.createElement('div')
            tip.className = 'file-tree-empty'
            tip.style.margin = '4px 0 8px 20px'
            tip.innerHTML = '<p>文件夹为空，可点击 + 新建 Markdown</p>'
            children.append(tip)
          } else {
            children.append(fragment)
          }
        } catch (error) {
          const tip = document.createElement('div')
          tip.className = 'file-tree-empty'
          tip.style.margin = '4px 0 8px 12px'
          tip.innerHTML = `<p>无法读取：${errMsg(error)}</p>`
          children.append(tip)
        }
      }
    }
  }

  return {
    createProjectRow,
    appendTreeEntries,
    renderProjectSidebar,
    syncProjectHeaderUi,
  }
}
