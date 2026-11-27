/** 状态栏 / 忙碌态 / Toast / 应用内对话框 */

export type AppDialogMode = 'alert' | 'confirm' | 'prompt'
export type AppDialogDecision = 'confirm' | 'secondary' | 'cancel'

export type AppDialogOptions = {
  title?: string
  message?: string
  defaultValue?: string
  placeholder?: string
  confirmText?: string
  cancelText?: string
  secondaryText?: string
  danger?: boolean
  /** prompt 时是否允许空字符串提交 */
  allowEmpty?: boolean
}

export type StatusDom = {
  statusEl: HTMLElement
  toastEl: HTMLElement
  appDialog: HTMLDialogElement
  appDialogForm: HTMLFormElement
  appDialogTitle: HTMLElement
  appDialogMessage: HTMLElement
  appDialogField: HTMLElement
  appDialogFieldLabel: HTMLElement
  appDialogInput: HTMLInputElement
  appDialogSecondary: HTMLButtonElement
  appDialogCancel: HTMLButtonElement
  appDialogConfirm: HTMLButtonElement
}

export type StatusService = {
  setBusy: (value: boolean, msg?: string) => void
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  openAppDialog: (mode: AppDialogMode, options?: AppDialogOptions) => Promise<string | boolean | null>
  appAlert: (
    message: string,
    options?: Omit<AppDialogOptions, 'message' | 'defaultValue' | 'placeholder' | 'allowEmpty'>,
  ) => Promise<void>
  appConfirm: (
    message: string,
    options?: Omit<AppDialogOptions, 'message' | 'defaultValue' | 'placeholder' | 'allowEmpty'>,
  ) => Promise<boolean>
  appDecision: (
    message: string,
    options: Omit<AppDialogOptions, 'message' | 'defaultValue' | 'placeholder' | 'allowEmpty'> & { secondaryText: string },
  ) => Promise<AppDialogDecision>
  appPrompt: (
    message: string,
    defaultValue?: string,
    options?: Omit<AppDialogOptions, 'message' | 'defaultValue'>,
  ) => Promise<string | null>
  /** 当前是否处于忙碌态 */
  isBusy: () => boolean
}

export function createStatusService(dom: StatusDom): StatusService {
  let busy = false
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  let appDialogResolver: ((value: string | boolean | null) => void) | null = null
  let appDialogCleanup: (() => void) | null = null

  function setStatus(msg: string) {
    dom.statusEl.textContent = msg
  }

  function setBusy(value: boolean, msg?: string) {
    busy = value
    document.body.classList.toggle('is-busy', value)
    if (msg !== undefined) setStatus(msg)
    else if (value) setStatus('处理中…')
    // 关闭忙碌时不重置状态，避免覆盖刚设置的成功/失败信息
    ;[...document.querySelectorAll<HTMLButtonElement>('[data-convert]')].forEach((b) => {
      b.disabled = value
    })
  }

  /**
   * 历史 API 名：浮层 toast 已关闭，**统一落到状态栏**，避免调用方误以为用户已看到提示。
   * 新代码优先 `setStatus`；保留本函数以免大面积改调用点。
   */
  function showToast(message: string, _type: 'success' | 'error' | 'info' = 'info') {
    if (toastTimer) {
      clearTimeout(toastTimer)
      toastTimer = null
    }
    dom.toastEl.textContent = ''
    dom.toastEl.className = 'toast'
    dom.toastEl.hidden = true
    if (message && message.trim()) setStatus(message)
  }

  function closeAppDialog(result: string | boolean | null) {
    appDialogCleanup?.()
    appDialogCleanup = null
    const resolve = appDialogResolver
    appDialogResolver = null
    if (dom.appDialog.open) dom.appDialog.close()
    resolve?.(result)
  }

  function openAppDialog(mode: AppDialogMode, options: AppDialogOptions = {}): Promise<string | boolean | null> {
    // 若已有弹窗，先以取消结果关闭，避免悬挂 Promise
    if (appDialogResolver) closeAppDialog(mode === 'prompt' ? null : false)

    return new Promise((resolve) => {
      appDialogResolver = resolve

      const title =
        options.title
        || (mode === 'prompt' ? '请输入' : mode === 'confirm' ? '请确认' : '提示')
      const confirmText = options.confirmText || '确定'
      const cancelText = options.cancelText || '取消'

      dom.appDialogTitle.textContent = title
      dom.appDialogMessage.textContent = options.message || ''
      dom.appDialogMessage.hidden = !options.message

      const isPrompt = mode === 'prompt'
      const isAlert = mode === 'alert'
      dom.appDialogField.hidden = !isPrompt
      dom.appDialogCancel.hidden = isAlert
      dom.appDialogSecondary.hidden = isAlert || !options.secondaryText
      dom.appDialogSecondary.textContent = options.secondaryText || '不保存'
      dom.appDialogConfirm.textContent = confirmText
      dom.appDialogCancel.textContent = cancelText
      dom.appDialog.classList.toggle('is-danger', Boolean(options.danger))
      dom.appDialogConfirm.classList.toggle('app-dialog-btn-danger', Boolean(options.danger))
      dom.appDialogConfirm.classList.toggle('app-dialog-btn-primary', !options.danger)

      if (isPrompt) {
        dom.appDialogFieldLabel.hidden = true
        dom.appDialogInput.value = options.defaultValue ?? ''
        dom.appDialogInput.placeholder = options.placeholder ?? ''
      } else {
        dom.appDialogInput.value = ''
      }

      const onCancelClick = (event: Event) => {
        event.preventDefault()
        cleanup()
        closeAppDialog(isPrompt ? null : false)
      }
      const onSubmit = (event: Event) => {
        event.preventDefault()
        if (isPrompt) {
          const value = dom.appDialogInput.value
          if (!options.allowEmpty && !value.trim()) {
            dom.appDialogInput.focus()
            dom.appDialogInput.select()
            return
          }
          cleanup()
          closeAppDialog(value)
          return
        }
        cleanup()
        closeAppDialog(true)
      }
      const onSecondaryClick = (event: Event) => {
        event.preventDefault()
        cleanup()
        closeAppDialog('secondary')
      }
      const onDialogCancel = (event: Event) => {
        // Esc / 关闭：等同取消
        event.preventDefault()
        cleanup()
        closeAppDialog(isPrompt ? null : false)
      }
      const onBackdropClick = (event: MouseEvent) => {
        if (event.target !== dom.appDialog) return
        cleanup()
        closeAppDialog(isPrompt ? null : false)
      }
      const cleanup = () => {
        dom.appDialogCancel.removeEventListener('click', onCancelClick)
        dom.appDialogSecondary.removeEventListener('click', onSecondaryClick)
        dom.appDialogForm.removeEventListener('submit', onSubmit)
        dom.appDialog.removeEventListener('cancel', onDialogCancel)
        dom.appDialog.removeEventListener('click', onBackdropClick)
      }

      dom.appDialogCancel.addEventListener('click', onCancelClick)
      appDialogCleanup = cleanup
      dom.appDialogSecondary.addEventListener('click', onSecondaryClick)
      dom.appDialogForm.addEventListener('submit', onSubmit)
      dom.appDialog.addEventListener('cancel', onDialogCancel)
      dom.appDialog.addEventListener('click', onBackdropClick)

      if (!dom.appDialog.open) dom.appDialog.showModal()
      if (isPrompt) {
        requestAnimationFrame(() => {
          dom.appDialogInput.focus()
          dom.appDialogInput.select()
        })
      } else {
        requestAnimationFrame(() => dom.appDialogConfirm.focus())
      }
    })
  }

  async function appAlert(
    message: string,
    options: Omit<AppDialogOptions, 'message' | 'defaultValue' | 'placeholder' | 'allowEmpty'> = {},
  ) {
    await openAppDialog('alert', { ...options, message })
  }

  async function appConfirm(
    message: string,
    options: Omit<AppDialogOptions, 'message' | 'defaultValue' | 'placeholder' | 'allowEmpty'> = {},
  ) {
    const result = await openAppDialog('confirm', { ...options, message })
    return result === true
  }

  async function appDecision(
    message: string,
    options: Omit<AppDialogOptions, 'message' | 'defaultValue' | 'placeholder' | 'allowEmpty'> & { secondaryText: string },
  ): Promise<AppDialogDecision> {
    const result = await openAppDialog('confirm', { ...options, message })
    if (result === true) return 'confirm'
    if (result === 'secondary') return 'secondary'
    return 'cancel'
  }

  async function appPrompt(
    message: string,
    defaultValue = '',
    options: Omit<AppDialogOptions, 'message' | 'defaultValue'> = {},
  ) {
    const result = await openAppDialog('prompt', {
      ...options,
      message,
      defaultValue,
    })
    return typeof result === 'string' ? result : null
  }

  return {
    setBusy,
    setStatus,
    showToast,
    openAppDialog,
    appAlert,
    appConfirm,
    appDecision,
    appPrompt,
    isBusy: () => busy,
  }
}
