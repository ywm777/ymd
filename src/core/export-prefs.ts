/** Markdown 导出偏好（localStorage） */

import { readLocalStorage, writeLocalStorage } from '../lib/storage'
import { isExportImageMode, type ExportImageMode } from './preferences-schema'

export { isExportImageMode, type ExportImageMode } from './preferences-schema'

export const EXPORT_PREFS_KEY = 'markflow:exportPrefs'
export const NEXT_EXPORT_IMAGE_MODE_KEY = 'markflow:nextExportImageMode'

export type ExportPrefs = {
  imageMode: ExportImageMode
}

export const DEFAULT_EXPORT_PREFS: ExportPrefs = {
  imageMode: 'base64',
}

export function loadExportPrefs(): ExportPrefs {
  try {
    const raw = readLocalStorage([EXPORT_PREFS_KEY])
    if (!raw) return { ...DEFAULT_EXPORT_PREFS }
    const parsed = JSON.parse(raw) as Partial<ExportPrefs>
    return {
      imageMode: isExportImageMode(parsed.imageMode) ? parsed.imageMode : DEFAULT_EXPORT_PREFS.imageMode,
    }
  } catch {
    return { ...DEFAULT_EXPORT_PREFS }
  }
}

export function saveExportPrefs(prefs: ExportPrefs) {
  writeLocalStorage(EXPORT_PREFS_KEY, JSON.stringify(prefs))
}

export function setExportImageMode(imageMode: ExportImageMode): ExportPrefs {
  const next = { ...loadExportPrefs(), imageMode }
  saveExportPrefs(next)
  return next
}

export function loadNextExportImageMode(): ExportImageMode | null {
  try {
    const value = sessionStorage.getItem(NEXT_EXPORT_IMAGE_MODE_KEY)
    return isExportImageMode(value) ? value : null
  } catch {
    return null
  }
}

export function setNextExportImageMode(imageMode: ExportImageMode | null) {
  try {
    if (imageMode) sessionStorage.setItem(NEXT_EXPORT_IMAGE_MODE_KEY, imageMode)
    else sessionStorage.removeItem(NEXT_EXPORT_IMAGE_MODE_KEY)
  } catch {
    // 当前会话不可写时仍保留默认导出策略。
  }
}

/** 仅在真正开始一次 Markdown 导出时消费临时策略。 */
export function consumeExportImageMode(): ExportImageMode {
  const next = loadNextExportImageMode()
  if (next) setNextExportImageMode(null)
  return next ?? loadExportPrefs().imageMode
}
