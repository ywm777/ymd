/** 布局偏好持久化（分栏、文件树、大纲、项目列表折叠） */

import { migrateLocalStorageKey, readLocalStorage } from '../lib/storage'

export const SPLIT_KEY = 'markflow:split'
export const LEGACY_SPLIT_KEY = 'exchangemd:split'
export const FILE_TREE_HIDDEN_KEY = 'markflow:fileTreeHidden'
export const FILE_TREE_WIDTH_KEY = 'markflow:fileTreeWidth'
export const OUTLINE_HIDDEN_KEY = 'markflow:outlineHidden'
export const PROJECT_LIST_COLLAPSED_KEY = 'markflow:projectListCollapsed'

export function migrateLayoutKeys() {
  migrateLocalStorageKey(SPLIT_KEY, LEGACY_SPLIT_KEY)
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

/** 历史约定：outlineHidden=false 表示显示大纲 */
export function isOutlineVisiblePref() {
  return localStorage.getItem(OUTLINE_HIDDEN_KEY) === 'false'
}

export function setOutlineVisiblePref(visible: boolean) {
  localStorage.setItem(OUTLINE_HIDDEN_KEY, String(!visible))
}

export function isProjectListCollapsed() {
  return localStorage.getItem(PROJECT_LIST_COLLAPSED_KEY) === 'true'
}

export function setProjectListCollapsed(collapsed: boolean) {
  localStorage.setItem(PROJECT_LIST_COLLAPSED_KEY, String(collapsed))
}
