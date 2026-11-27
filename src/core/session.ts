/** 会话草稿持久化：localStorage 元数据 + IndexedDB 大正文（无 DOM） */

import { migrateLocalStorageKey, readLocalStorage } from '../lib/storage.ts'
import { shouldStoreSessionBody } from './session-policy.ts'

export const STATE_KEY = 'markflow:lastState'
export const LEGACY_STATE_KEY = 'exchangemd:lastState'
/** 超过该长度的草稿正文写入 IndexedDB，避免撑爆 localStorage */
export const SESSION_INLINE_MAX_CHARS = 180_000
const SESSION_DB_NAME = 'markflow-session'
const SESSION_DB_VERSION = 1
const SESSION_STORE = 'draft'
const SESSION_CONTENT_KEY = 'markdown'

export interface SessionMeta {
  version: 2
  currentFile: string | null
  draftFileName: string
  /** 无关联路径时的内联草稿；大文稿时为 null，正文在 IndexedDB */
  markdown: string | null
  contentInDb: boolean
  updatedAt: number
}

export function openSessionDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SESSION_DB_NAME, SESSION_DB_VERSION)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(SESSION_STORE)) {
        request.result.createObjectStore(SESSION_STORE)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('无法打开会话存储'))
  })
}

export async function saveSessionMarkdown(markdown: string | null): Promise<void> {
  const database = await openSessionDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(SESSION_STORE, 'readwrite')
      const store = transaction.objectStore(SESSION_STORE)
      if (markdown == null) store.delete(SESSION_CONTENT_KEY)
      else store.put(markdown, SESSION_CONTENT_KEY)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error || new Error('无法保存会话正文'))
      transaction.onabort = () => reject(transaction.error || new Error('会话正文保存已取消'))
    })
  } finally {
    database.close()
  }
}

export async function loadSessionMarkdown(): Promise<string | null> {
  const database = await openSessionDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(SESSION_STORE, 'readonly').objectStore(SESSION_STORE).get(SESSION_CONTENT_KEY)
      request.onsuccess = () => {
        const value = request.result
        resolve(typeof value === 'string' ? value : null)
      }
      request.onerror = () => reject(request.error || new Error('无法读取会话正文'))
    })
  } finally {
    database.close()
  }
}

export function parseSessionMeta(raw: string | null): Partial<SessionMeta> & { markdown?: string | null } | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as Partial<SessionMeta> & { markdown?: string | null }
  } catch {
    return null
  }
}

export function buildSessionMeta(options: {
  currentFile: string | null
  draftFileName: string
  value: string
  /** Office/PDF 原文态的正文只是浏览缓存，不能恢复为用户草稿 */
  sourceMode?: boolean
}): SessionMeta {
  // 已关联磁盘文件：只存路径，正文以磁盘为准
  // 未关联路径：只存真正的用户草稿；Office/PDF 浏览缓存不得进入会话恢复
  const shouldStoreBody = shouldStoreSessionBody({
    currentFile: options.currentFile,
    sourceMode: options.sourceMode === true,
  })
  const contentInDb = shouldStoreBody && options.value.length > SESSION_INLINE_MAX_CHARS
  return {
    version: 2,
    currentFile: options.currentFile,
    draftFileName: options.draftFileName,
    markdown: shouldStoreBody && !contentInDb ? options.value : null,
    contentInDb,
    updatedAt: Date.now(),
  }
}

export function writeSessionMeta(meta: SessionMeta) {
  localStorage.setItem(STATE_KEY, JSON.stringify(meta))
}

export function readStoredSessionMeta() {
  migrateLocalStorageKey(STATE_KEY, LEGACY_STATE_KEY)
  return parseSessionMeta(readLocalStorage([STATE_KEY, LEGACY_STATE_KEY]))
}

export async function persistSessionSnapshot(options: {
  currentFile: string | null
  draftFileName: string
  value: string
}): Promise<void> {
  const meta = buildSessionMeta(options)
  writeSessionMeta(meta)
  if (meta.contentInDb) await saveSessionMarkdown(options.value)
  else await saveSessionMarkdown(null)
}
