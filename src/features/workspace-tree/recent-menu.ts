/** 顶栏「最近项目」子菜单 */

import { loadProjects } from '../../core/workspace'
import { pathsEqual } from '../../lib/path'
import type { WorkspaceTreeDom } from './types'

export function renderProjectMenuList(
  dom: WorkspaceTreeDom,
  workspaceRoot: string | null,
) {
  const projects = loadProjects()
  dom.recentFilesList.replaceChildren()
  if (!projects.length) {
    const empty = document.createElement('span')
    empty.className = 'recent-files-empty'
    empty.textContent = '暂无关联项目'
    dom.recentFilesList.append(empty)
    return
  }
  for (const project of projects) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.recentPath = project.path
    button.title = project.path
    button.textContent = project.name
    if (pathsEqual(project.path, workspaceRoot)) button.classList.add('is-active')
    dom.recentFilesList.append(button)
  }
}

export function positionRecentFilesMenu(dom: WorkspaceTreeDom) {
  dom.recentFilesList.classList.remove('opens-left')
  dom.recentFilesList.style.top = '-4px'
  const inset = 8
  let bounds = dom.recentFilesList.getBoundingClientRect()
  if (bounds.right > window.innerWidth - inset) {
    dom.recentFilesList.classList.add('opens-left')
    bounds = dom.recentFilesList.getBoundingClientRect()
  }
  if (bounds.bottom > window.innerHeight - inset) {
    dom.recentFilesList.style.top = `${-4 - (bounds.bottom - (window.innerHeight - inset))}px`
  }
}
