/** 通用与编辑器偏好。设置只保存在当前设备，不写入文档。 */

import { readLocalStorage, writeLocalStorage } from '../lib/storage'
import {
  normalizeEditorPrefs,
  normalizeGeneralPrefs,
  normalizeAccessibilityPrefs,
  type AccessibilityPrefs,
  type EditorPrefs,
  type GeneralPrefs,
} from './preferences-schema'

export {
  DEFAULT_EDITOR_PREFS,
  DEFAULT_GENERAL_PREFS,
  DEFAULT_ACCESSIBILITY_PREFS,
  normalizeContentZoom,
  normalizeEditorFontSize,
  normalizeEditorLineHeight,
  normalizeEditorPrefs,
  normalizeGeneralPrefs,
  normalizeAccessibilityPrefs,
  type AccessibilityPrefs,
  type EditorPrefs,
  type GeneralPrefs,
} from './preferences-schema'

export const GENERAL_PREFS_KEY = 'markflow:generalPrefs'
export const EDITOR_PREFS_KEY = 'markflow:editorPrefs'
export const ACCESSIBILITY_PREFS_KEY = 'markflow:accessibilityPrefs'

function loadJson(key: string): unknown {
  try {
    return JSON.parse(readLocalStorage([key]) || 'null')
  } catch {
    return null
  }
}

export function loadGeneralPrefs(): GeneralPrefs {
  return normalizeGeneralPrefs(loadJson(GENERAL_PREFS_KEY))
}

export function saveGeneralPrefs(prefs: GeneralPrefs) {
  writeLocalStorage(GENERAL_PREFS_KEY, JSON.stringify(normalizeGeneralPrefs(prefs)))
}

export function updateGeneralPrefs(patch: Partial<GeneralPrefs>): GeneralPrefs {
  const next = normalizeGeneralPrefs({ ...loadGeneralPrefs(), ...patch })
  saveGeneralPrefs(next)
  return next
}

export function loadEditorPrefs(): EditorPrefs {
  return normalizeEditorPrefs(loadJson(EDITOR_PREFS_KEY))
}

export function saveEditorPrefs(prefs: EditorPrefs) {
  writeLocalStorage(EDITOR_PREFS_KEY, JSON.stringify(normalizeEditorPrefs(prefs)))
}

export function updateEditorPrefs(patch: Partial<EditorPrefs>): EditorPrefs {
  const next = normalizeEditorPrefs({ ...loadEditorPrefs(), ...patch })
  saveEditorPrefs(next)
  return next
}

export function loadAccessibilityPrefs(): AccessibilityPrefs {
  return normalizeAccessibilityPrefs(loadJson(ACCESSIBILITY_PREFS_KEY))
}

export function saveAccessibilityPrefs(prefs: AccessibilityPrefs) {
  writeLocalStorage(ACCESSIBILITY_PREFS_KEY, JSON.stringify(normalizeAccessibilityPrefs(prefs)))
}

export function updateAccessibilityPrefs(patch: Partial<AccessibilityPrefs>): AccessibilityPrefs {
  const next = normalizeAccessibilityPrefs({ ...loadAccessibilityPrefs(), ...patch })
  saveAccessibilityPrefs(next)
  return next
}

export function applyAccessibilityPrefs(prefs: AccessibilityPrefs) {
  const root = document.documentElement
  root.dataset.reduceTransparency = String(prefs.reduceTransparency)
  root.dataset.reduceMotion = String(prefs.reduceMotion)
  root.dataset.enhancedContrast = String(prefs.enhancedContrast)
}
