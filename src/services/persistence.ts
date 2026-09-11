/** 会话草稿防抖保存 + 已绑定本地文件的磁盘 autosave */

import { isTauri } from '@tauri-apps/api/core'
import {
  buildSessionMeta,
  writeSessionMeta,
  saveSessionMarkdown,
} from '../core/session'
import { fileNameFromPath } from '../lib/path'
import { writeTextFile } from '../lib/io'
import { errMsg } from './fs'

export type PersistenceDeps = {
  getCurrentFile: () => string | null
  getDraftFileName: () => string
  getEditorValue: () => string
  /** Office 原文态时禁止磁盘 autosave */
  isSourceMode: () => boolean
  /** 关闭时仍保存会话草稿，但不自动写回已绑定的 Markdown 文件。 */
  isFileAutoSaveEnabled?: () => boolean
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
}

export type PersistenceService = {
  schedulePersist: () => void
  flushPersist: () => Promise<void>
  scheduleDiskSave: () => void
  flushDiskSave: (options?: { force?: boolean; throwOnError?: boolean }) => Promise<void>
  markDiskSaveBaseline: (path: string | null, content?: string) => void
  /**
   * 相对磁盘 baseline 是否未保存。
   * 无绑定路径时：非空正文视为有未落盘草稿。
   */
  isDirty: () => boolean
  /** 切换文件 / 关闭文档时取消挂起写盘 */
  cancelDiskSave: () => void
  warnPersistFailure: (reason: string) => void
}

export function createPersistenceService(deps: PersistenceDeps): PersistenceService {
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  let persistInFlight: Promise<void> | null = null
  let diskSaveTimer: ReturnType<typeof setTimeout> | null = null
  let diskSaveInFlight: Promise<void> | null = null
  let lastDiskSavedText: string | null = null
  let lastDiskSavedPath: string | null = null
  let lastPersistWarningAt = 0

  function warnPersistFailure(reason: string) {
    const now = Date.now()
    if (now - lastPersistWarningAt < 8000) return
    lastPersistWarningAt = now
    deps.showToast(`会话自动保存失败：${reason}`, 'error')
    deps.setStatus(`会话自动保存失败：${reason}`)
  }

  async function flushPersist(): Promise<void> {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    if (persistInFlight) {
      await persistInFlight
      return flushPersist()
    }
    persistInFlight = (async () => {
      const value = deps.getEditorValue()
      const sourceMode = deps.isSourceMode()
      const meta = buildSessionMeta({
        currentFile: deps.getCurrentFile(),
        draftFileName: deps.getDraftFileName(),
        value,
        // Office/PDF 原文态中的 Markdown 只是显示用中间结果。若把它写入
        // 会话草稿，重启后会丢失只读来源身份并被误判成“未保存的新文件”。
        sourceMode,
      })
      try {
        writeSessionMeta(meta)
      } catch {
        warnPersistFailure('本地元数据写入失败（可能超出容量）')
        return
      }
      try {
        if (meta.contentInDb) await saveSessionMarkdown(value)
        else await saveSessionMarkdown(null)
      } catch {
        warnPersistFailure('正文写入失败')
      }
    })()
    try {
      await persistInFlight
    } finally {
      persistInFlight = null
    }
  }

  function schedulePersist() {
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      void flushPersist()
    }, 400)
    // 已打开本地 .md 时，同时把正文写回磁盘
    scheduleDiskSave()
  }

  function markDiskSaveBaseline(path: string | null, content?: string) {
    lastDiskSavedPath = path
    lastDiskSavedText = path == null ? null : (content ?? deps.getEditorValue())
  }

  function isDirty() {
    if (deps.isSourceMode()) return false
    const path = deps.getCurrentFile()
    const value = deps.getEditorValue()
    if (path) {
      if (lastDiskSavedPath !== path) return true
      if (lastDiskSavedText == null) return true
      return value !== lastDiskSavedText
    }
    return value.trim().length > 0
  }

  function cancelDiskSave() {
    if (diskSaveTimer) {
      clearTimeout(diskSaveTimer)
      diskSaveTimer = null
    }
  }

  function scheduleDiskSave() {
    if (!deps.getCurrentFile() || !isTauri()) return
    if (deps.isFileAutoSaveEnabled && !deps.isFileAutoSaveEnabled()) return
    // Office 原文态不写盘（currentFile 本就应为 null；双保险）
    if (deps.isSourceMode()) return
    if (diskSaveTimer) clearTimeout(diskSaveTimer)
    diskSaveTimer = setTimeout(() => {
      void flushDiskSave()
    }, 600)
  }

  async function flushDiskSave(
    options: { force?: boolean; throwOnError?: boolean } = {},
  ): Promise<void> {
    if (diskSaveTimer) {
      clearTimeout(diskSaveTimer)
      diskSaveTimer = null
    }
    const path = deps.getCurrentFile()
    if (!path || !isTauri()) return
    if (!options.force && deps.isFileAutoSaveEnabled && !deps.isFileAutoSaveEnabled()) return
    if (deps.isSourceMode()) return

    const value = deps.getEditorValue()
    if (
      !options.force
      && lastDiskSavedPath === path
      && lastDiskSavedText === value
    ) {
      return
    }

    if (diskSaveInFlight) {
      try {
        await diskSaveInFlight
      } catch {
        // 下方会以当前最新正文重新尝试，并按本次 options 决定是否抛错。
      }
      return flushDiskSave(options)
    }

    diskSaveInFlight = (async () => {
      try {
        await writeTextFile(path, value)
        // 保存过程中若用户又切了文件，不要把旧路径记成已同步
        if (deps.getCurrentFile() === path) {
          lastDiskSavedPath = path
          lastDiskSavedText = value
          deps.setStatus(`已自动保存 ${fileNameFromPath(path)}`)
        }
      } catch (error) {
        const message = `自动保存失败：${errMsg(error)}`
        deps.setStatus(message)
        deps.showToast(message, 'error')
        if (options.throwOnError) throw error
      }
    })()

    try {
      await diskSaveInFlight
    } finally {
      diskSaveInFlight = null
    }
  }

  return {
    schedulePersist,
    flushPersist,
    scheduleDiskSave,
    flushDiskSave,
    markDiskSaveBaseline,
    isDirty,
    cancelDiskSave,
    warnPersistFailure,
  }
}
