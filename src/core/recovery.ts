/** 每份 Markdown 独立的故障恢复副本；只存真实编辑，不存 Office 浏览缓存。 */
export type RecoverySnapshot = {
  path: string
  markdown: string
  baseline: string
  updatedAt: number
}
const DATABASE = 'markflow-recovery'
const STORE = 'documents'

function key(path: string) {
  const normalized = path.replace(/\\/g, '/')
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith('//')
    ? normalized.toLowerCase() : normalized
}

async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error || new Error('恢复副本写入已取消'))
    })
  } finally {
    database.close()
  }
}

export async function saveRecovery(snapshot: RecoverySnapshot): Promise<void> {
  await transact('readwrite', (store) => store.put(snapshot, key(snapshot.path)))
}

export async function loadRecovery(path: string): Promise<RecoverySnapshot | null> {
  const value = await transact('readonly', (store) => store.get(key(path)))
  if (!value || typeof value.markdown !== 'string' || typeof value.baseline !== 'string'
    || typeof value.path !== 'string' || key(value.path) !== key(path)) return null
  return value as RecoverySnapshot
}

/** 只清除本窗口确认过的版本，不能删除另一窗口后来写入的恢复内容。 */
export async function removeRecovery(path: string, expectedMarkdown: string): Promise<void> {
  await transact('readwrite', (store) => {
    const request = store.get(key(path))
    request.onsuccess = () => {
      if (request.result?.markdown === expectedMarkdown) store.delete(key(path))
    }
    return request
  })
}

export function recoveryNeedsAttention(snapshot: RecoverySnapshot | null, disk: string | null): boolean {
  return snapshot != null && snapshot.markdown !== disk && snapshot.markdown !== snapshot.baseline
}
