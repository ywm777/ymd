/** 设置值的纯类型与归一化规则；无浏览器依赖，便于契约测试。 */

export type GeneralPrefs = {
  autoSaveFiles: boolean
  restoreLastSession: boolean
}

export type EditorPrefs = {
  contentZoom: number
  fontSize: number
  lineHeight: number
  showLineNumbers: boolean
  highlightActiveLine: boolean
  lineWrapping: boolean
  spellCheck: boolean
}

export type AccessibilityPrefs = {
  reduceTransparency: boolean
  reduceMotion: boolean
  enhancedContrast: boolean
}

export type ExportImageMode = 'base64' | 'folder' | 'original'

export const DEFAULT_GENERAL_PREFS: GeneralPrefs = {
  autoSaveFiles: true,
  restoreLastSession: true,
}

export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
  contentZoom: 100,
  fontSize: 14,
  lineHeight: 1.75,
  showLineNumbers: true,
  highlightActiveLine: true,
  lineWrapping: true,
  spellCheck: false,
}

export const DEFAULT_ACCESSIBILITY_PREFS: AccessibilityPrefs = {
  reduceTransparency: false,
  reduceMotion: false,
  enhancedContrast: false,
}

const booleanOr = (value: unknown, fallback: boolean) => (
  typeof value === 'boolean' ? value : fallback
)

export function normalizeContentZoom(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return DEFAULT_EDITOR_PREFS.contentZoom
  const clamped = Math.min(180, Math.max(70, number))
  return Math.round(clamped / 10) * 10
}

export function normalizeEditorFontSize(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return DEFAULT_EDITOR_PREFS.fontSize
  return Math.round(Math.min(20, Math.max(12, number)))
}

export function normalizeEditorLineHeight(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return DEFAULT_EDITOR_PREFS.lineHeight
  return Math.round(Math.min(2, Math.max(1.4, number)) * 20) / 20
}

export function normalizeGeneralPrefs(value: unknown): GeneralPrefs {
  const candidate = value && typeof value === 'object' ? value as Partial<GeneralPrefs> : {}
  return {
    autoSaveFiles: booleanOr(candidate.autoSaveFiles, DEFAULT_GENERAL_PREFS.autoSaveFiles),
    restoreLastSession: booleanOr(candidate.restoreLastSession, DEFAULT_GENERAL_PREFS.restoreLastSession),
  }
}

export function normalizeEditorPrefs(value: unknown): EditorPrefs {
  const candidate = value && typeof value === 'object' ? value as Partial<EditorPrefs> : {}
  return {
    contentZoom: normalizeContentZoom(candidate.contentZoom),
    fontSize: normalizeEditorFontSize(candidate.fontSize),
    lineHeight: normalizeEditorLineHeight(candidate.lineHeight),
    showLineNumbers: booleanOr(candidate.showLineNumbers, DEFAULT_EDITOR_PREFS.showLineNumbers),
    highlightActiveLine: booleanOr(candidate.highlightActiveLine, DEFAULT_EDITOR_PREFS.highlightActiveLine),
    lineWrapping: booleanOr(candidate.lineWrapping, DEFAULT_EDITOR_PREFS.lineWrapping),
    spellCheck: booleanOr(candidate.spellCheck, DEFAULT_EDITOR_PREFS.spellCheck),
  }
}

export function normalizeAccessibilityPrefs(value: unknown): AccessibilityPrefs {
  const candidate = value && typeof value === 'object' ? value as Partial<AccessibilityPrefs> : {}
  return {
    reduceTransparency: booleanOr(candidate.reduceTransparency, DEFAULT_ACCESSIBILITY_PREFS.reduceTransparency),
    reduceMotion: booleanOr(candidate.reduceMotion, DEFAULT_ACCESSIBILITY_PREFS.reduceMotion),
    enhancedContrast: booleanOr(candidate.enhancedContrast, DEFAULT_ACCESSIBILITY_PREFS.enhancedContrast),
  }
}

export function isExportImageMode(value: unknown): value is ExportImageMode {
  return value === 'base64' || value === 'folder' || value === 'original'
}
