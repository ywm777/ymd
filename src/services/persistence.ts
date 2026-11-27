/** 会话草稿防抖保存 + 已绑定本地文件的磁盘 autosave */

import { isTauri } from '@tauri-apps/api/core'
import {
  buildSessionMeta,
  writeSessionMeta,
  saveSessionMarkdown,
} from '../core/session.ts'
import { saveRecovery, removeRecovery, type RecoverySnapshot } from '../core/recovery.ts'
import { fileNameFromPath } from '../lib/path.ts'
import { writeTextFileChecked } from '../lib/io.ts'

type PersistenceIo = {
  isDesktop: () => boolean
  writeChecked: typeof writeTextFileChecked
  saveRecovery: (snapshot: RecoverySnapshot) => Promise<void>
  removeRecovery: typeof removeRecovery
  writeSessionMeta: typeof writeSessionMeta
  saveSessionMarkdown: typeof saveSessionMarkdown
}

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
  /** I/O 端口支持真实行为测试，不依赖运行中的桌面窗口。 */
  io?: Partial<PersistenceIo>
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
  discardRecovery: () => Promise<void>
}

export function createPersistenceService(deps: PersistenceDeps): PersistenceService {
  const io: PersistenceIo = {
    isDesktop: isTauri, writeChecked: writeTextFileChecked,
    saveRecovery, removeRecovery, writeSessionMeta, saveSessionMarkdown, ...deps.io,
  }
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  let persistInFlight: Promise<void> | null = null
  let diskSaveTimer: ReturnType<typeof setTimeout> | null = null
  let diskSaveInFlight: Promise<void> | null = null
  let lastDiskSavedText: string | null = null
  let lastDiskSavedPath: string | null = null
  let lastPersistWarningAt = 0
  let blockedSavePath: string | null = null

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
      const path = deps.getCurrentFile()
      const meta = buildSessionMeta({
        currentFile: deps.getCurrentFile(),
        draftFileName: deps.getDraftFileName(),
        value,
        // Office/PDF 原文态中的 Markdown 只是显示用中间结果。若把它写入
        // 会话草稿，重启后会丢失只读来源身份并被误判成“未保存的新文件”。
        sourceMode,
      })
      try {
        if (path && !sourceMode && lastDiskSavedPath === path && lastDiskSavedText !== null
          && lastDiskSavedText !== value) {
          await io.saveRecovery({ path, markdown: value, baseline: lastDiskSavedText, updatedAt: Date.now() })
        }
        if (meta.contentInDb) await io.saveSessionMarkdown(value)
        io.writeSessionMeta(meta)
        if (!meta.contentInDb) await io.saveSessionMarkdown(null)
      } catch (error) {
        warnPersistFailure('恢复内容写入失败，请及时手动保存或导出')
        throw error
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
      void flushPersist().catch(() => undefined)
    }, 400)
    // 已打开本地 .md 时，同时把正文写回磁盘
    scheduleDiskSave()
  }

  function markDiskSaveBaseline(path: string | null, content?: string) {
    blockedSavePath = null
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
    if (!deps.getCurrentFile() || !io.isDesktop() || deps.getCurrentFile() === blockedSavePath) return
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
    if (!path || !io.isDesktop()) return
    if (!options.force && path === blockedSavePath) return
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
        if (lastDiskSavedPath !== path || lastDiskSavedText === null) {
          throw new Error('缺少原文件基线，请另存为保留内容')
        }
        const baseline = lastDiskSavedText
        // 手动保存也先保留恢复副本，磁盘冲突或权限错误时仍能找回正文。
        if (value !== baseline) {
          try { await io.saveRecovery({ path, markdown: value, baseline, updatedAt: Date.now() }) }
          catch { warnPersistFailure('恢复副本不可用，正在尝试直接保存原文件') }
        }
        await io.writeChecked(path, value, baseline)
        // 保存过程中若用户又切了文件，不要把旧路径记成已同步
        if (deps.getCurrentFile() === path) {
          lastDiskSavedPath = path
          lastDiskSavedText = value
          blockedSavePath = null
          deps.setStatus(`已自动保存 ${fileNameFromPath(path)}`)
        }
        try { await io.removeRecovery(path, value) } catch { warnPersistFailure('恢复副本清理失败，原文件已保存') }
      } catch (error) {
        blockedSavePath = path
        const message = `保存已暂停：${error instanceof Error ? error.message : String(error)}`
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

  async function discardRecovery() {
    const path = deps.getCurrentFile()
    if (path) await io.removeRecovery(path, deps.getEditorValue())
    else {
      io.writeSessionMeta(buildSessionMeta({ currentFile: null, draftFileName: '新建文件', value: '' }))
      await io.saveSessionMarkdown(null)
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
    discardRecovery,
  }
}
