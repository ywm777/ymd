/** 在关闭窗口或用另一份文档替换当前内容前，统一保证用户数据已落盘。 */

export type DocumentLeaveGuardDeps = {
  isDirty: () => boolean
  getCurrentFile: () => string | null
  isFileAutoSaveEnabled: () => boolean
  flushPersist: () => Promise<void>
  discardRecovery?: () => Promise<void>
  flushDiskSave: (options: { force: true; throwOnError: true }) => Promise<void>
  saveCurrentDocument: () => Promise<boolean>
  appDecision: (
    message: string,
    options: { title?: string; confirmText?: string; secondaryText: string; cancelText?: string },
  ) => Promise<'confirm' | 'secondary' | 'cancel'>
  setStatus: (message: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
}

export type DocumentLeaveGuard = {
  requestLeave: (actionLabel: string) => Promise<boolean>
}

export function createDocumentLeaveGuard(deps: DocumentLeaveGuardDeps): DocumentLeaveGuard {
  let requestInFlight: Promise<boolean> | null = null

  async function saveBoundFile(): Promise<boolean> {
    try {
      await deps.flushDiskSave({ force: true, throwOnError: true })
      await deps.flushPersist()
      return !deps.isDirty()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const message = `保存失败，已取消本次操作：${detail}`
      deps.setStatus(message)
      deps.showToast(message, 'error')
      return false
    }
  }

  async function run(actionLabel: string): Promise<boolean> {
    // 无论正文是否脏，都先把恢复草稿推进到最新一帧。
    try {
      await deps.flushPersist()
    } catch {
      if (!deps.isDirty()) return true
      deps.showToast('恢复副本保存失败，请先保存或导出当前内容', 'error')
      return false
    }

    // Office / PDF 原文态是只读浏览，不具有“保存当前内容”的语义。
    // 只有用户实际编辑过 Markdown，才需要在离开前确认。
    if (!deps.isDirty()) return true

    const currentFile = deps.getCurrentFile()
    let autoSaveFailed = false
    if (currentFile && deps.isFileAutoSaveEnabled()) {
      if (await saveBoundFile()) return true
      autoSaveFailed = true
    }

    const decision = await deps.appDecision(
      currentFile
        ? `${autoSaveFailed ? '自动保存未成功。' : ''}当前文档有未保存的修改。是否保存后${actionLabel}？如需保留两个版本，请取消并使用「另存为」。`
        : `当前草稿有未保存的修改。为避免丢失，需要先保存后才能${actionLabel}。`,
      {
        title: '保存当前内容',
        confirmText: autoSaveFailed ? '重试保存' : '保存并继续',
        secondaryText: '不保存',
        cancelText: '取消',
      },
    )
    if (decision === 'cancel') return false
    if (decision === 'secondary') {
      try { await deps.discardRecovery?.() } catch {
        deps.showToast('未能清除恢复副本，已取消切换', 'error')
        return false
      }
      return true
    }

    if (currentFile) return saveBoundFile()
    return deps.saveCurrentDocument()
  }

  function requestLeave(actionLabel: string): Promise<boolean> {
    if (requestInFlight) return requestInFlight
    requestInFlight = run(actionLabel).finally(() => {
      requestInFlight = null
    })
    return requestInFlight
  }

  return { requestLeave }
}
