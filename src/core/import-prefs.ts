/** Word/Office 导入偏好（localStorage） */

import { migrateLocalStorageKey, readLocalStorage, writeLocalStorage } from '../lib/storage'

export const IMPORT_PREFS_KEY = 'markflow:importPrefs'
const LEGACY_KEY = 'exchangemd:importPrefs'

export type ImportPrefs = {
  /**
   * Word → MD 时是否**额外**把原图落到磁盘。
   * 预览默认使用压缩 base64 嵌入 Markdown（不依赖本地路径）。
   * 开启落盘便于归档/再导出高清原图。
   */
  saveWordImages: boolean
}

export const DEFAULT_IMPORT_PREFS: ImportPrefs = {
  // 默认关闭落盘：预览走 base64，避免路径/中文/括号问题
  saveWordImages: false,
}

export function migrateImportPrefsKeys() {
  migrateLocalStorageKey(IMPORT_PREFS_KEY, LEGACY_KEY)
}

export function loadImportPrefs(): ImportPrefs {
  migrateImportPrefsKeys()
  try {
    const raw = readLocalStorage([IMPORT_PREFS_KEY, LEGACY_KEY])
    if (!raw) return { ...DEFAULT_IMPORT_PREFS }
    const parsed = JSON.parse(raw) as Partial<ImportPrefs>
    return {
      saveWordImages:
        typeof parsed.saveWordImages === 'boolean'
          ? parsed.saveWordImages
          : DEFAULT_IMPORT_PREFS.saveWordImages,
    }
  } catch {
    return { ...DEFAULT_IMPORT_PREFS }
  }
}

export function saveImportPrefs(prefs: ImportPrefs) {
  writeLocalStorage(IMPORT_PREFS_KEY, JSON.stringify(prefs))
}

export function setSaveWordImages(enabled: boolean): ImportPrefs {
  const next = { ...loadImportPrefs(), saveWordImages: enabled }
  saveImportPrefs(next)
  return next
}

export function isSaveWordImagesEnabled(): boolean {
  return loadImportPrefs().saveWordImages
}
