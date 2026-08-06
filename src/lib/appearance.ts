export type BackgroundFit = 'cover' | 'contain' | 'fill'

export interface AppearanceSettings {
  backgroundColor: string
  backgroundFit: BackgroundFit
  backgroundOpacity: number
  panelOpacity: number
  codeBlockOpacity: number
  adaptiveContrastEnabled: boolean
  panelBlurEnabled: boolean
  buttonTextColor: string
  editorColor: string
  previewColor: string
}

export interface StoredBackgroundAsset {
  blob: Blob
  name: string
  type: string
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  backgroundColor: '#e8eef5',
  backgroundFit: 'cover',
  backgroundOpacity: 100,
  panelOpacity: 94,
  codeBlockOpacity: 36,
  adaptiveContrastEnabled: true,
  panelBlurEnabled: true,
  buttonTextColor: '#172033',
  editorColor: '#172033',
  previewColor: '#1e293b',
}

const SETTINGS_KEY = 'markflow:appearance'
const LEGACY_SETTINGS_KEY = 'exchangemd:appearance'
const DB_NAME = 'markflow-appearance'
const LEGACY_DB_NAME = 'exchangemd-appearance'
const DB_VERSION = 1
const STORE_NAME = 'assets'
const BACKGROUND_KEY = 'background'

function migrateAppearanceSettingsKey() {
  try {
    if (localStorage.getItem(SETTINGS_KEY) != null) return
    const legacy = localStorage.getItem(LEGACY_SETTINGS_KEY)
    if (legacy != null) localStorage.setItem(SETTINGS_KEY, legacy)
  } catch {
    // 隐私模式等，忽略
  }
}

function openNamedAssetDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, DB_VERSION)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('无法打开外观素材存储'))
  })
}

async function readBackgroundFromDatabase(name: string): Promise<StoredBackgroundAsset | null> {
  const database = await openNamedAssetDatabase(name)
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(BACKGROUND_KEY)
      request.onsuccess = () => {
        const value = request.result as StoredBackgroundAsset | undefined
        resolve(value?.blob instanceof Blob ? value : null)
      }
      request.onerror = () => reject(request.error || new Error('无法读取背景素材'))
    })
  } finally {
    database.close()
  }
}

const isColor = (value: unknown): value is string => (
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
)

const isBackgroundFit = (value: unknown): value is BackgroundFit => (
  value === 'cover' || value === 'contain' || value === 'fill'
)

const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback
}

export function loadAppearanceSettings(): AppearanceSettings {
  migrateAppearanceSettingsKey()
  try {
    const raw = localStorage.getItem(SETTINGS_KEY) || localStorage.getItem(LEGACY_SETTINGS_KEY)
    const saved = JSON.parse(raw || 'null') as Partial<AppearanceSettings> | null
    if (!saved) return { ...DEFAULT_APPEARANCE }
    return {
      backgroundColor: isColor(saved.backgroundColor) ? saved.backgroundColor : DEFAULT_APPEARANCE.backgroundColor,
      backgroundFit: isBackgroundFit(saved.backgroundFit) ? saved.backgroundFit : DEFAULT_APPEARANCE.backgroundFit,
      backgroundOpacity: clamp(saved.backgroundOpacity, 0, 100, DEFAULT_APPEARANCE.backgroundOpacity),
      panelOpacity: clamp(saved.panelOpacity, 5, 100, DEFAULT_APPEARANCE.panelOpacity),
      codeBlockOpacity: clamp(saved.codeBlockOpacity, 0, 100, DEFAULT_APPEARANCE.codeBlockOpacity),
      adaptiveContrastEnabled: typeof saved.adaptiveContrastEnabled === 'boolean'
        ? saved.adaptiveContrastEnabled
        : DEFAULT_APPEARANCE.adaptiveContrastEnabled,
      panelBlurEnabled: typeof saved.panelBlurEnabled === 'boolean'
        ? saved.panelBlurEnabled
        : DEFAULT_APPEARANCE.panelBlurEnabled,
      buttonTextColor: isColor(saved.buttonTextColor) ? saved.buttonTextColor : DEFAULT_APPEARANCE.buttonTextColor,
      editorColor: isColor(saved.editorColor) ? saved.editorColor : DEFAULT_APPEARANCE.editorColor,
      previewColor: isColor(saved.previewColor) ? saved.previewColor : DEFAULT_APPEARANCE.previewColor,
    }
  } catch {
    return { ...DEFAULT_APPEARANCE }
  }
}

export function saveAppearanceSettings(settings: AppearanceSettings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
}

function openAssetDatabase(): Promise<IDBDatabase> {
  return openNamedAssetDatabase(DB_NAME)
}

export async function loadBackgroundAsset(): Promise<StoredBackgroundAsset | null> {
  try {
    const current = await readBackgroundFromDatabase(DB_NAME)
    if (current) return current
  } catch {
    // 继续尝试旧库
  }
  try {
    const legacy = await readBackgroundFromDatabase(LEGACY_DB_NAME)
    if (legacy) {
      // 惰性迁移：读到旧背景后写入新库
      try {
        await saveBackgroundAsset(legacy)
      } catch {
        // 迁移失败不影响本次使用
      }
      return legacy
    }
  } catch {
    // 旧库不存在或损坏
  }
  return null
}

export async function saveBackgroundAsset(asset: StoredBackgroundAsset): Promise<void> {
  const database = await openAssetDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).put(asset, BACKGROUND_KEY)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error || new Error('无法保存背景素材'))
      transaction.onabort = () => reject(transaction.error || new Error('背景素材保存已取消'))
    })
  } finally {
    database.close()
  }
}

export async function clearBackgroundAsset(): Promise<void> {
  const database = await openAssetDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).delete(BACKGROUND_KEY)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error || new Error('无法清除背景素材'))
      transaction.onabort = () => reject(transaction.error || new Error('清除背景素材已取消'))
    })
  } finally {
    database.close()
  }
}
