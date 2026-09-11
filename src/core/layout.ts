/** 布局偏好持久化（单区主表面、文件树、项目列表折叠） */

import { migrateLocalStorageKey, readLocalStorage } from '../lib/storage'

export const SPLIT_KEY = 'markflow:split'
export const LEGACY_SPLIT_KEY = 'exchangemd:split'
export const FILE_TREE_HIDDEN_KEY = 'markflow:fileTreeHidden'
export const FILE_TREE_WIDTH_KEY = 'markflow:fileTreeWidth'
export const PROJECT_LIST_COLLAPSED_KEY = 'markflow:projectListCollapsed'

/** 单区主表面：源码编辑 | 渲染预览 */
export const MAIN_SURFACE_KEY = 'markflow:mainSurface'
/** 历史：曾支持 split/single，现固定单区；保留 key 仅用于清理/迁移 */
export const WORKSPACE_LAYOUT_KEY = 'markflow:workspaceLayout'

export type MainSurface = 'editor' | 'preview'

const DEFAULT_MAIN_SURFACE: MainSurface = 'preview'

export function migrateLayoutKeys() {
  migrateLocalStorageKey(SPLIT_KEY, LEGACY_SPLIT_KEY)
  // 产品收敛：强制单区，清除历史分屏偏好
  try {
    if (localStorage.getItem(WORKSPACE_LAYOUT_KEY) === 'split') {
      localStorage.setItem(WORKSPACE_LAYOUT_KEY, 'single')
    }
  } catch {
    // ignore
  }
}

export function getSavedSplitPercent(): number | null {
  const saved = parseFloat(readLocalStorage([SPLIT_KEY, LEGACY_SPLIT_KEY]) || '')
  return Number.isNaN(saved) ? null : saved
}

export function setSavedSplitPercent(pct: number) {
  localStorage.setItem(SPLIT_KEY, `${pct}%`)
}

export function getSavedFileTreeWidth(): number | null {
  const saved = parseFloat(localStorage.getItem(FILE_TREE_WIDTH_KEY) || '')
  return Number.isNaN(saved) ? null : saved
}

export function setSavedFileTreeWidth(widthPx: number | string) {
  const value = typeof widthPx === 'number' ? `${widthPx}px` : widthPx
  localStorage.setItem(FILE_TREE_WIDTH_KEY, value)
}

export function isFileTreeHidden() {
  return localStorage.getItem(FILE_TREE_HIDDEN_KEY) === 'true'
}

export function setFileTreeHidden(hidden: boolean) {
  localStorage.setItem(FILE_TREE_HIDDEN_KEY, String(hidden))
}

export function isProjectListCollapsed() {
  return localStorage.getItem(PROJECT_LIST_COLLAPSED_KEY) === 'true'
}

export function setProjectListCollapsed(collapsed: boolean) {
  localStorage.setItem(PROJECT_LIST_COLLAPSED_KEY, String(collapsed))
}

function parseMainSurface(raw: string | null): MainSurface | null {
  if (raw === 'editor' || raw === 'preview') return raw
  return null
}

/**
 * 单区主表面偏好。
 * 无 key 或非法值时默认 `editor`。
 */
export function getMainSurface(): MainSurface {
  return parseMainSurface(localStorage.getItem(MAIN_SURFACE_KEY))
    ?? DEFAULT_MAIN_SURFACE
}

export function setMainSurface(surface: MainSurface) {
  if (surface !== 'editor' && surface !== 'preview') return
  localStorage.setItem(MAIN_SURFACE_KEY, surface)
}
