/** 侧边栏右键 / 更多菜单 */

import type { SidebarTarget, WorkspaceTreeDom, WorkspaceTreeDeps } from './types'

export type SidebarMenuApi = {
  close: () => void
  open: (target: SidebarTarget, clientX: number, clientY: number) => void
  getTarget: () => SidebarTarget | null
}

export function createSidebarMenu(
  dom: WorkspaceTreeDom,
  deps: Pick<WorkspaceTreeDeps, 'closeEditorContextMenu'>,
  state: {
    getTarget: () => SidebarTarget | null
    setTarget: (target: SidebarTarget | null) => void
  },
): SidebarMenuApi {
  function close() {
    dom.sidebarContextMenu.hidden = true
    dom.sidebarContextMenu.replaceChildren()
    state.setTarget(null)
  }

  function position(clientX: number, clientY: number) {
    dom.sidebarContextMenu.hidden = false
    const pad = 8
    const rect = dom.sidebarContextMenu.getBoundingClientRect()
    let left = clientX
    let top = clientY
    if (left + rect.width > window.innerWidth - pad) left = window.innerWidth - rect.width - pad
    if (top + rect.height > window.innerHeight - pad) top = window.innerHeight - rect.height - pad
    dom.sidebarContextMenu.style.left = `${Math.max(pad, left)}px`
    dom.sidebarContextMenu.style.top = `${Math.max(pad, top)}px`
  }

  function addItem(label: string, action: string, options: { danger?: boolean } = {}) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.role = 'menuitem'
    btn.dataset.sidebarAction = action
    btn.textContent = label
    if (options.danger) btn.classList.add('is-danger')
    dom.sidebarContextMenu.append(btn)
  }

  function addSep() {
    const sep = document.createElement('div')
    sep.className = 'menu-sep'
    sep.setAttribute('role', 'separator')
    dom.sidebarContextMenu.append(sep)
  }

  function open(target: SidebarTarget, clientX: number, clientY: number) {
    deps.closeEditorContextMenu()
    state.setTarget(target)
    dom.sidebarContextMenu.replaceChildren()

    if (target.kind === 'project') {
      addItem('打开项目', 'open-project')
      addItem('新建 Markdown', 'new-file')
      addItem('新建文件夹', 'new-folder')
      addItem('在资源管理器中打开', 'reveal')
      addSep()
      addItem('取消关联', 'unlink-project', { danger: true })
    } else if (target.kind === 'directory') {
      addItem('展开 / 折叠', 'toggle-dir')
      addItem('新建 Markdown', 'new-file-here')
      addItem('新建文件夹', 'new-folder-here')
      addItem('重命名', 'rename')
      addItem('在资源管理器中打开', 'reveal')
      addSep()
      addItem('删除', 'delete', { danger: true })
    } else {
      addItem('打开', 'open-file')
      addItem('重命名', 'rename')
      addItem('在资源管理器中显示', 'reveal')
      addSep()
      addItem('删除', 'delete', { danger: true })
    }

    position(clientX, clientY)
  }

  return {
    close,
    open,
    getTarget: () => state.getTarget(),
  }
}
