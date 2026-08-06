/** 项目列表 pointer 拖拽排序（无 HTML5 drag） */

import { pathsEqual } from '../../lib/path'

export type ProjectReorderDeps = {
  fileTree: HTMLElement
  persistProjectOrder: (orderedPaths: string[]) => boolean
  closeSidebarContextMenu: () => void
}

export type ProjectReorderApi = {
  beginProjectReorder: (fromPath: string, startY: number) => void
  /** 拖拽结束后短暂吞 click 的截止时间 */
  getSuppressProjectClickUntil: () => number
}

type ProjectReorderState = {
  fromPath: string
  startY: number
  active: boolean
  suppressClick: boolean
  /** 插入到该项目之前；null 表示插到列表末尾 */
  insertBeforePath: string | null
  /** 是否已算出有效投放点（含末尾） */
  hasDropTarget: boolean
}

export function createProjectReorder(deps: ProjectReorderDeps): ProjectReorderApi {
  let projectReorder: ProjectReorderState | null = null
  /** 拖拽结束后短暂吞掉 click，避免误切换项目 */
  let suppressProjectClickUntil = 0

  function clearProjectDropIndicators() {
    deps.fileTree.querySelectorAll(
      '.project-group.is-dragging, .project-row.is-drop-before, .project-row.is-drop-after, .project-list.is-drop-end',
    ).forEach((el) => {
      el.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after', 'is-drop-end')
    })
    document.body.classList.remove('is-reordering-projects')
  }

  /** 读取侧边栏当前项目 DOM 顺序 */
  function readProjectOrderFromDom(): string[] {
    const list = deps.fileTree.querySelector<HTMLElement>('.project-list')
    if (!list) return []
    return [...list.querySelectorAll<HTMLElement>(':scope > .project-group')]
      .map((el) => el.dataset.projectPath || '')
      .filter(Boolean)
  }

  /** 仅按标题行中点判断插入线位置（列表本身不动） */
  function updateProjectDropLine(fromPath: string, clientY: number) {
    const list = deps.fileTree.querySelector<HTMLElement>('.project-list')
    if (!list) {
      return { insertBeforePath: null as string | null, hasDropTarget: false }
    }

    const groups = [...list.querySelectorAll<HTMLElement>(':scope > .project-group')]
    const others = groups.filter((el) => !pathsEqual(el.dataset.projectPath, fromPath))

    // 先清线
    list.classList.remove('is-drop-end')
    list.querySelectorAll('.project-row.is-drop-before, .project-row.is-drop-after')
      .forEach((el) => el.classList.remove('is-drop-before', 'is-drop-after'))

    let insertBefore: HTMLElement | null = null
    for (const group of others) {
      const row = group.querySelector<HTMLElement>(':scope > .project-row')
      if (!row) continue
      const rect = row.getBoundingClientRect()
      const mid = rect.top + rect.height / 2
      if (clientY < mid) {
        insertBefore = group
        break
      }
    }

    if (insertBefore) {
      const path = insertBefore.dataset.projectPath || null
      // 若插入点就在被拖项当前位置（前后相邻），不算有效移动
      const source = groups.find((el) => pathsEqual(el.dataset.projectPath, fromPath))
      if (source && (source.nextElementSibling === insertBefore || source === insertBefore)) {
        return { insertBeforePath: null, hasDropTarget: false }
      }
      insertBefore.querySelector<HTMLElement>(':scope > .project-row')
        ?.classList.add('is-drop-before')
      return { insertBeforePath: path, hasDropTarget: Boolean(path) }
    }

    // 插到末尾
    const source = groups.find((el) => pathsEqual(el.dataset.projectPath, fromPath))
    if (source && list.lastElementChild === source) {
      // 已经在末尾，或后面只有「展开」按钮且它是最后一项
      const moreBtn = list.querySelector(':scope > .project-more-btn')
      if (!moreBtn || source.nextElementSibling === moreBtn) {
        return { insertBeforePath: null, hasDropTarget: false }
      }
    }
    // 在最后一个「其他项目」标题行下方画线；若没有则画在列表底部
    const lastOther = others[others.length - 1]
    if (lastOther) {
      lastOther.querySelector<HTMLElement>(':scope > .project-row')
        ?.classList.add('is-drop-after')
    } else {
      list.classList.add('is-drop-end')
    }
    return { insertBeforePath: null, hasDropTarget: true }
  }

  /** 松手时按插入线位置挪 DOM（不整树重绘） */
  function applyProjectDropInDom(fromPath: string, insertBeforePath: string | null) {
    const list = deps.fileTree.querySelector<HTMLElement>('.project-list')
    if (!list) return false
    const source = [...list.querySelectorAll<HTMLElement>(':scope > .project-group')]
      .find((el) => pathsEqual(el.dataset.projectPath, fromPath))
    if (!source) return false

    if (insertBeforePath) {
      const target = [...list.querySelectorAll<HTMLElement>(':scope > .project-group')]
        .find((el) => pathsEqual(el.dataset.projectPath, insertBeforePath))
      if (!target || target === source) return false
      if (source.nextElementSibling === target) return false
      list.insertBefore(source, target)
      return true
    }

    const moreBtn = list.querySelector<HTMLElement>(':scope > .project-more-btn')
    if (moreBtn) {
      if (source.nextElementSibling === moreBtn) return false
      list.insertBefore(source, moreBtn)
      return true
    }
    if (list.lastElementChild === source) return false
    list.append(source)
    return true
  }

  function onProjectReorderPointerMove(event: PointerEvent) {
    if (!projectReorder) return
    const dy = Math.abs(event.clientY - projectReorder.startY)
    if (!projectReorder.active) {
      // 稍大阈值，点击更稳，不容易误触排序
      if (dy < 6) return
      projectReorder.active = true
      projectReorder.suppressClick = true
      document.body.classList.add('is-reordering-projects')
      const source = deps.fileTree.querySelector<HTMLElement>(
        `.project-group[data-project-path="${CSS.escape(projectReorder.fromPath)}"]`,
      )
      source?.classList.add('is-dragging')
      deps.closeSidebarContextMenu()
    }

    event.preventDefault()
    const drop = updateProjectDropLine(projectReorder.fromPath, event.clientY)
    projectReorder.insertBeforePath = drop.insertBeforePath
    projectReorder.hasDropTarget = drop.hasDropTarget
  }

  function onProjectReorderPointerUp() {
    if (!projectReorder) return
    const state = projectReorder
    projectReorder = null
    window.removeEventListener('pointermove', onProjectReorderPointerMove)
    window.removeEventListener('pointerup', onProjectReorderPointerUp)
    window.removeEventListener('pointercancel', onProjectReorderPointerUp)

    const didDrag = state.active
    const fromPath = state.fromPath
    const insertBeforePath = state.insertBeforePath
    const hasDropTarget = state.hasDropTarget
    clearProjectDropIndicators()

    if (didDrag) suppressProjectClickUntil = performance.now() + 250
    if (!didDrag || !hasDropTarget) return

    // 松手再挪 DOM + 落盘；全程不 renderWorkspaceTree
    if (!applyProjectDropInDom(fromPath, insertBeforePath)) return
    const order = readProjectOrderFromDom()
    if (order.length) deps.persistProjectOrder(order)
  }

  function beginProjectReorder(fromPath: string, startY: number) {
    projectReorder = {
      fromPath,
      startY,
      active: false,
      suppressClick: false,
      insertBeforePath: null,
      hasDropTarget: false,
    }
    window.addEventListener('pointermove', onProjectReorderPointerMove, { passive: false })
    window.addEventListener('pointerup', onProjectReorderPointerUp)
    window.addEventListener('pointercancel', onProjectReorderPointerUp)
  }

  return {
    beginProjectReorder,
    getSuppressProjectClickUntil: () => suppressProjectClickUntil,
  }
}
