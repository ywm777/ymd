/** 外观对话框：颜色 / 透明度 / 背景素材 */

import {
  clearBackgroundAsset,
  DEFAULT_APPEARANCE,
  loadAppearanceSettings,
  loadBackgroundAsset,
  saveAppearanceSettings,
  saveBackgroundAsset,
  type AppearanceSettings,
  type StoredBackgroundAsset,
} from '../../lib/appearance'
import { errMsg } from '../../services/fs'
import { adaptiveTextColor } from './adaptive'

const MAX_BACKGROUND_BYTES = 100 * 1024 * 1024

export type AppearanceDom = {
  customBackground: HTMLElement
  backgroundImage: HTMLImageElement
  backgroundVideo: HTMLVideoElement
  appearanceDialog: HTMLDialogElement
  appearanceSettingsBtn: HTMLElement
  chooseBackgroundBtn: HTMLButtonElement
  clearBackgroundBtn: HTMLButtonElement
  backgroundFileInput: HTMLInputElement
  backgroundFileName: HTMLElement
  backgroundColorInput: HTMLInputElement
  backgroundFitSelect: HTMLSelectElement
  backgroundOpacityInput: HTMLInputElement
  backgroundOpacityValue: HTMLOutputElement
  panelOpacityInput: HTMLInputElement
  panelOpacityValue: HTMLOutputElement
  codeBlockOpacityInput: HTMLInputElement
  codeBlockOpacityValue: HTMLOutputElement
  adaptiveContrastToggle: HTMLButtonElement
  adaptiveContrastValue: HTMLElement
  panelBlurToggle: HTMLButtonElement
  panelBlurValue: HTMLElement
  buttonTextColorInput: HTMLInputElement
  editorColorInput: HTMLInputElement
  previewColorInput: HTMLInputElement
  resetAppearanceBtn: HTMLButtonElement
}

export type AppearanceDeps = {
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
}

export type AppearanceController = {
  getSettings: () => AppearanceSettings
  applyAppearance: (settings: AppearanceSettings) => void
  updateAppearance: (patch: Partial<AppearanceSettings>) => void
  enableAdaptiveButtonLabels: () => void
  restoreBackground: () => Promise<void>
  setup: () => void
}

function backgroundKind(asset: Pick<StoredBackgroundAsset, 'name' | 'type'>): 'image' | 'video' | null {
  const name = asset.name.toLowerCase()
  if (asset.type.startsWith('video/') || /\.(mp4|webm)$/.test(name)) return 'video'
  if (asset.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/.test(name)) return 'image'
  return null
}

export function createAppearanceController(
  dom: AppearanceDom,
  deps: AppearanceDeps,
): AppearanceController {
  let appearanceSettings = loadAppearanceSettings()
  let backgroundObjectUrl: string | null = null

  function applyAppearance(settings: AppearanceSettings) {
    const root = document.documentElement
    const panelOpacity = settings.panelOpacity / 100
    const codeBlockOpacity = settings.codeBlockOpacity / 100
    const contrastText = adaptiveTextColor(settings.backgroundColor)
    root.style.setProperty('--bg', settings.backgroundColor)
    root.style.setProperty('--background-fit', settings.backgroundFit)
    root.style.setProperty('--background-opacity', String(settings.backgroundOpacity / 100))
    root.style.setProperty('--panel-opacity', String(panelOpacity))
    root.style.setProperty('--panel-highlight-opacity', String(panelOpacity * 0.28))
    root.style.setProperty('--panel-sheen-opacity', String(panelOpacity * 0.36))
    root.style.setProperty('--panel-reflection-opacity', String(panelOpacity * 0.19))
    root.style.setProperty('--panel-soft-opacity', String(panelOpacity * 0.06))
    root.style.setProperty('--panel-header-opacity', String(panelOpacity * 0.4))
    root.style.setProperty('--code-block-opacity', String(codeBlockOpacity))
    root.style.setProperty('--code-gutter-opacity', String(Math.max(0.08, codeBlockOpacity * 0.72)))
    root.style.setProperty('--code-shadow-opacity', String(0.12 + codeBlockOpacity * 0.24))
    root.style.setProperty('--code-border-opacity', String(0.14 + codeBlockOpacity * 0.28))
    root.style.setProperty('--code-block-blur', '0px')
    root.classList.toggle('adaptive-contrast-enabled', settings.adaptiveContrastEnabled)
    root.style.setProperty('--content-highlight-opacity', String(panelOpacity * 0.21))
    root.style.setProperty('--content-reflection-opacity', String(panelOpacity * 0.13))
    root.style.setProperty('--content-soft-opacity', String(panelOpacity * 0.04))
    root.style.setProperty('--content-surface-opacity', String(panelOpacity * 0.17))
    root.style.setProperty('--content-accent-opacity', String(panelOpacity * 0.87))
    root.style.setProperty('--glass-button-opacity', String(0.08 + panelOpacity * 0.3))
    root.style.setProperty('--glass-button-hover-opacity', String(0.18 + panelOpacity * 0.34))
    root.style.setProperty('--glass-highlight-opacity', String(0.08 + panelOpacity * 0.2))
    root.style.setProperty('--glass-primary-opacity', String(0.18 + panelOpacity * 0.4))
    root.style.setProperty('--glass-primary-hover-opacity', String(0.24 + panelOpacity * 0.46))
    root.style.setProperty('--panel-blur', settings.panelBlurEnabled ? '28px' : '0px')
    root.style.setProperty('--panel-header-blur', settings.panelBlurEnabled ? '16px' : '0px')
    root.style.setProperty('--content-blur', '0px')
    root.style.setProperty('--glass-blur', settings.panelBlurEnabled ? '8px' : '0px')
    root.style.setProperty('--adaptive-text', contrastText)
    root.style.setProperty('--button-text', settings.adaptiveContrastEnabled ? contrastText : settings.buttonTextColor)
    root.style.setProperty('--editor-text', settings.editorColor)
    root.style.setProperty('--preview-text', settings.previewColor)

    dom.backgroundColorInput.value = settings.backgroundColor
    dom.backgroundFitSelect.value = settings.backgroundFit
    dom.backgroundOpacityInput.value = String(settings.backgroundOpacity)
    dom.backgroundOpacityValue.value = `${settings.backgroundOpacity}%`
    dom.panelOpacityInput.value = String(settings.panelOpacity)
    dom.panelOpacityValue.value = `${settings.panelOpacity}%`
    dom.codeBlockOpacityInput.value = String(settings.codeBlockOpacity)
    dom.codeBlockOpacityValue.value = `${settings.codeBlockOpacity}%`
    dom.adaptiveContrastToggle.setAttribute('aria-checked', String(settings.adaptiveContrastEnabled))
    dom.adaptiveContrastValue.textContent = settings.adaptiveContrastEnabled ? '开启' : '关闭'
    dom.panelBlurToggle.setAttribute('aria-checked', String(settings.panelBlurEnabled))
    dom.panelBlurValue.textContent = settings.panelBlurEnabled ? '开启' : '关闭'
    dom.buttonTextColorInput.value = settings.buttonTextColor
    dom.editorColorInput.value = settings.editorColor
    dom.previewColorInput.value = settings.previewColor

    if (settings.backgroundOpacity === 0) dom.backgroundVideo.pause()
    else if (dom.customBackground.classList.contains('has-video') && !document.hidden) {
      void dom.backgroundVideo.play().catch(() => undefined)
    }
  }

  function updateAppearance(patch: Partial<AppearanceSettings>) {
    appearanceSettings = { ...appearanceSettings, ...patch }
    applyAppearance(appearanceSettings)
    try {
      saveAppearanceSettings(appearanceSettings)
    } catch {
      // 设置体积很小；存储不可用时仍保留当前会话效果。
    }
  }

  function enableAdaptiveButtonLabels() {
    document.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
      for (const child of [...button.childNodes]) {
        if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue
        const label = document.createElement('span')
        label.className = 'adaptive-contrast'
        label.textContent = child.textContent
        button.replaceChild(label, child)
      }
    })
  }

  function showBackgroundAsset(asset: StoredBackgroundAsset | null) {
    if (backgroundObjectUrl) URL.revokeObjectURL(backgroundObjectUrl)
    backgroundObjectUrl = null
    dom.backgroundImage.removeAttribute('src')
    dom.backgroundVideo.pause()
    dom.backgroundVideo.removeAttribute('src')
    dom.backgroundVideo.load()
    dom.customBackground.classList.remove('has-image', 'has-video')

    if (!asset) {
      dom.backgroundFileName.textContent = '未选择'
      dom.backgroundFileName.title = '未选择背景素材'
      dom.clearBackgroundBtn.disabled = true
      return
    }

    const kind = backgroundKind(asset)
    if (!kind) return
    backgroundObjectUrl = URL.createObjectURL(asset.blob)
    if (kind === 'video') {
      dom.backgroundVideo.src = backgroundObjectUrl
      dom.customBackground.classList.add('has-video')
      if (appearanceSettings.backgroundOpacity > 0 && !document.hidden) {
        void dom.backgroundVideo.play().catch(() => undefined)
      }
    } else {
      dom.backgroundImage.src = backgroundObjectUrl
      dom.customBackground.classList.add('has-image')
    }
    dom.backgroundFileName.textContent = asset.name
    dom.backgroundFileName.title = asset.name
    dom.clearBackgroundBtn.disabled = false
  }

  async function restoreBackground() {
    try {
      showBackgroundAsset(await loadBackgroundAsset())
    } catch (err) {
      deps.showToast(`恢复背景失败：${errMsg(err)}`, 'error')
    }
  }

  function setup() {
    dom.appearanceDialog.addEventListener('click', (e) => {
      if (e.target === dom.appearanceDialog) dom.appearanceDialog.close()
    })
    dom.appearanceDialog.addEventListener('close', () => {
      ;(dom.appearanceSettingsBtn as HTMLElement).focus()
    })

    dom.backgroundColorInput.addEventListener('input', () => {
      updateAppearance({ backgroundColor: dom.backgroundColorInput.value })
    })
    dom.backgroundFitSelect.addEventListener('change', () => {
      updateAppearance({ backgroundFit: dom.backgroundFitSelect.value as AppearanceSettings['backgroundFit'] })
    })
    dom.backgroundOpacityInput.addEventListener('input', () => {
      updateAppearance({ backgroundOpacity: Number(dom.backgroundOpacityInput.value) })
    })
    dom.panelOpacityInput.addEventListener('input', () => {
      updateAppearance({ panelOpacity: Number(dom.panelOpacityInput.value) })
    })
    dom.codeBlockOpacityInput.addEventListener('input', () => {
      updateAppearance({ codeBlockOpacity: Number(dom.codeBlockOpacityInput.value) })
    })
    dom.adaptiveContrastToggle.addEventListener('click', () => {
      updateAppearance({ adaptiveContrastEnabled: !appearanceSettings.adaptiveContrastEnabled })
    })
    dom.panelBlurToggle.addEventListener('click', () => {
      updateAppearance({ panelBlurEnabled: !appearanceSettings.panelBlurEnabled })
    })
    dom.buttonTextColorInput.addEventListener('input', () => {
      updateAppearance({ buttonTextColor: dom.buttonTextColorInput.value })
    })
    dom.editorColorInput.addEventListener('input', () => {
      updateAppearance({ editorColor: dom.editorColorInput.value })
    })
    dom.previewColorInput.addEventListener('input', () => {
      updateAppearance({ previewColor: dom.previewColorInput.value })
    })

    dom.chooseBackgroundBtn.addEventListener('click', () => dom.backgroundFileInput.click())
    dom.backgroundFileInput.addEventListener('change', async () => {
      const file = dom.backgroundFileInput.files?.[0]
      dom.backgroundFileInput.value = ''
      if (!file) return
      const kind = backgroundKind(file)
      if (!kind) {
        deps.showToast('请选择 PNG、JPG、WebP、GIF、MP4 或 WebM 文件', 'error')
        return
      }
      if (file.size > MAX_BACKGROUND_BYTES) {
        deps.showToast('背景文件不能超过 100 MB', 'error')
        return
      }

      const asset: StoredBackgroundAsset = { blob: file, name: file.name, type: file.type }
      showBackgroundAsset(asset)
      if (appearanceSettings.backgroundOpacity === 0) updateAppearance({ backgroundOpacity: 100 })
      try {
        await saveBackgroundAsset(asset)
        deps.showToast(kind === 'video' || /\.gif$/i.test(file.name) ? '动态背景已应用' : '背景已应用', 'success')
      } catch (err) {
        deps.showToast(`背景已应用，但保存失败：${errMsg(err)}`, 'error')
      }
    })

    dom.clearBackgroundBtn.addEventListener('click', async () => {
      try {
        await clearBackgroundAsset()
        showBackgroundAsset(null)
        deps.showToast('背景素材已清除', 'success')
      } catch (err) {
        deps.showToast(`清除背景失败：${errMsg(err)}`, 'error')
      }
    })

    dom.resetAppearanceBtn.addEventListener('click', async () => {
      appearanceSettings = { ...DEFAULT_APPEARANCE }
      applyAppearance(appearanceSettings)
      try { saveAppearanceSettings(appearanceSettings) } catch { /* 保留当前会话效果 */ }
      showBackgroundAsset(null)
      try {
        await clearBackgroundAsset()
        deps.showToast('外观已恢复默认', 'success')
      } catch (err) {
        deps.showToast(`外观已恢复，背景存储清理失败：${errMsg(err)}`, 'error')
      }
    })

    document.addEventListener('visibilitychange', () => {
      if (!dom.customBackground.classList.contains('has-video')) return
      if (document.hidden || appearanceSettings.backgroundOpacity === 0) dom.backgroundVideo.pause()
      else void dom.backgroundVideo.play().catch(() => undefined)
    })
  }

  return {
    getSettings: () => appearanceSettings,
    applyAppearance,
    updateAppearance,
    enableAdaptiveButtonLabels,
    restoreBackground,
    setup,
  }
}
