/** MarkFlow 偏好备份。只包含设置，不包含文档、项目与自定义背景媒体。 */

import {
  loadAccessibilityPrefs,
  loadEditorPrefs,
  loadGeneralPrefs,
  saveAccessibilityPrefs,
  saveEditorPrefs,
  saveGeneralPrefs,
} from './app-prefs'
import { loadExportPrefs, saveExportPrefs } from './export-prefs'
import { loadImportPrefs, saveImportPrefs } from './import-prefs'
import { loadAppearanceSettings, saveAppearanceSettings } from '../lib/appearance'

const BACKUP_KIND = 'markflow-settings'

export type SettingsBackup = {
  kind: typeof BACKUP_KIND
  version: 1
  exportedAt: string
  preferences: {
    general: ReturnType<typeof loadGeneralPrefs>
    appearance: ReturnType<typeof loadAppearanceSettings>
    editor: ReturnType<typeof loadEditorPrefs>
    accessibility: ReturnType<typeof loadAccessibilityPrefs>
    import: ReturnType<typeof loadImportPrefs>
    export: ReturnType<typeof loadExportPrefs>
  }
}

export function createSettingsBackup(): SettingsBackup {
  return {
    kind: BACKUP_KIND,
    version: 1,
    exportedAt: new Date().toISOString(),
    preferences: {
      general: loadGeneralPrefs(),
      appearance: loadAppearanceSettings(),
      editor: loadEditorPrefs(),
      accessibility: loadAccessibilityPrefs(),
      import: loadImportPrefs(),
      export: loadExportPrefs(),
    },
  }
}

export function serializeSettingsBackup() {
  return `${JSON.stringify(createSettingsBackup(), null, 2)}\n`
}

export function restoreSettingsBackup(value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('备份文件内容无效')
  const backup = value as Partial<SettingsBackup>
  if (backup.kind !== BACKUP_KIND || backup.version !== 1 || !backup.preferences) {
    throw new Error('这不是受支持的 MarkFlow 设置备份')
  }
  const prefs = backup.preferences as Partial<SettingsBackup['preferences']>
  if (!prefs.general || !prefs.appearance || !prefs.editor || !prefs.accessibility || !prefs.import || !prefs.export) {
    throw new Error('备份文件缺少必要的设置数据')
  }
  saveGeneralPrefs(prefs.general)
  saveAppearanceSettings(prefs.appearance)
  saveEditorPrefs(prefs.editor)
  saveAccessibilityPrefs(prefs.accessibility)
  saveImportPrefs(prefs.import)
  saveExportPrefs(prefs.export)
}
