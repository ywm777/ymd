/** localStorage 读写与旧键迁移 */

/** 把旧版 localStorage 键迁移到新命名空间（只在新键缺失时复制） */
export function migrateLocalStorageKey(newKey: string, legacyKey: string) {
  try {
    if (localStorage.getItem(newKey) != null) return
    const legacy = localStorage.getItem(legacyKey)
    if (legacy != null) localStorage.setItem(newKey, legacy)
  } catch {
    // 隐私模式等，忽略
  }
}

/** 按优先级读取第一个存在的键 */
export function readLocalStorage(keys: string[]): string | null {
  for (const key of keys) {
    try {
      const value = localStorage.getItem(key)
      if (value != null) return value
    } catch {
      // ignore
    }
  }
  return null
}

export function writeLocalStorage(key: string, value: string) {
  localStorage.setItem(key, value)
}
