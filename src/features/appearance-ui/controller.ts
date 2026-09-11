/** 外观对话框：颜色 / 透明度 / 背景素材 */

import {
  backgroundPresetPatch,
  clearBackgroundAsset,
  DEFAULT_APPEARANCE,
  loadAppearanceSettings,
  loadBackgroundAsset,
  saveAppearanceSettings,
  saveBackgroundAsset,
  type AppearanceSettings,
  type BackgroundPreset,
  type StoredBackgroundAsset,
} from '../../lib/appearance'
import { errMsg } from '../../services/fs'
import { adaptiveTextColor } from './adaptive'

const MAX_BACKGROUND_BYTES = 100 * 1024 * 1024

export type AppearanceDom = {
  customBackground: HTMLElement
  backgroundImage: HTMLImageElement
  backgroundVideo: HTMLVideoElement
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
  updateAppearance: (patch: Partial<AppearanceSettings>, message?: string, offerUndo?: boolean) => void
  enableAdaptiveButtonLabels: () => void
  restoreBackground: () => Promise<void>
  reloadAppearance: () => Promise<void>
  resetAppearance: (options?: { offerUndo?: boolean }) => Promise<void>
  setup: () => void
}

type AppearanceUndoSnapshot = {
  settings: AppearanceSettings
  restoresBackgroundAsset: boolean
  backgroundAsset?: StoredBackgroundAsset | null
}

const THEME_LABELS: Record<AppearanceSettings['themeMode'], string> = {
  light: '浅色',
  dark: '深色',
  system: '跟随系统',
}

const BACKGROUND_LABELS: Record<BackgroundPreset, string> = {
  none: '自定义底色',
  mist: '云雾蓝',
  sand: '暖杏',
  mint: '薄荷绿',
  blush: '樱花粉',
  lavender: '薰衣草',
  mountains: '远山雾',
  sunrise: '晨曦',
  custom: '自定义素材',
}

const MATERIAL_LABELS: Record<AppearanceSettings['backgroundMaterial'], string> = {
  solid: '纯色',
  paper: '纸张',
  parchment: '羊皮纸',
  grid: '网格',
  custom: '图片',
}

const DENSITY_LABELS: Record<AppearanceSettings['interfaceDensity'], string> = {
  compact: '紧凑',
  comfortable: '舒适',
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
  let undoSnapshot: AppearanceUndoSnapshot | null = null
  let undoTimer = 0
  const undoBar = document.querySelector<HTMLElement>('#appearance-undo-bar')
  const undoMessage = document.querySelector<HTMLElement>('#appearance-undo-message')
  const undoButton = document.querySelector<HTMLButtonElement>('#appearance-undo-btn')
  const previewImage = document.querySelector<HTMLImageElement>('#appearance-preview-custom-image')
  const previewVideo = document.querySelector<HTMLVideoElement>('#appearance-preview-custom-video')

  function syncPreviewSummary(settings: AppearanceSettings) {
    const values: Array<[string, string]> = [
      ['#appearance-preview-theme', THEME_LABELS[settings.themeMode]],
      ['#appearance-preview-background', BACKGROUND_LABELS[settings.backgroundPreset]],
      ['#appearance-preview-material', MATERIAL_LABELS[settings.backgroundMaterial]],
      ['#appearance-preview-density', DENSITY_LABELS[settings.interfaceDensity]],
    ]
    values.forEach(([selector, value]) => {
      const element = document.querySelector<HTMLElement>(selector)
      if (element) element.textContent = value
    })
  }

  function syncPreviewAssetVisibility(settings = appearanceSettings) {
    const customActive = settings.backgroundPreset === 'custom'
    if (previewImage) previewImage.hidden = !(customActive && previewImage.hasAttribute('src'))
    if (previewVideo) {
      previewVideo.hidden = !(customActive && previewVideo.hasAttribute('src'))
      if (previewVideo.hidden || settings.backgroundOpacity === 0 || document.hidden) previewVideo.pause()
      else void previewVideo.play().catch(() => undefined)
    }
  }

  function clearUndo() {
    window.clearTimeout(undoTimer)
    undoSnapshot = null
    if (undoBar) undoBar.hidden = true
  }

  function presentUndo(
    snapshot: AppearanceUndoSnapshot,
    message: string,
    replaceSnapshot = false,
  ) {
    if (!undoSnapshot || replaceSnapshot) undoSnapshot = snapshot
    if (undoMessage) undoMessage.textContent = message
    if (undoBar) undoBar.hidden = false
    window.clearTimeout(undoTimer)
    undoTimer = window.setTimeout(clearUndo, 12000)
  }

  async function undoAppearance() {
    const snapshot = undoSnapshot
    if (!snapshot) return
    clearUndo()
    appearanceSettings = { ...snapshot.settings }
    applyAppearance(appearanceSettings)
    try { saveAppearanceSettings(appearanceSettings) } catch { /* 保留当前会话效果 */ }
    if (snapshot.restoresBackgroundAsset) {
      try {
        if (snapshot.backgroundAsset) await saveBackgroundAsset(snapshot.backgroundAsset)
        else await clearBackgroundAsset()
        showBackgroundAsset(snapshot.backgroundAsset ?? null)
      } catch (err) {
        deps.showToast(`外观已撤销，但背景素材恢复失败：${errMsg(err)}`, 'error')
        return
      }
    }
    deps.showToast('已撤销外观更改', 'success')
  }

  function applyAppearance(settings: AppearanceSettings) {
    const root = document.documentElement
    const effectiveTheme = settings.themeMode === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : settings.themeMode
    const panelOpacity = settings.panelOpacity / 100
    const codeBlockOpacity = settings.codeBlockOpacity / 100
    // Dark mode needs a light foreground even when the saved background color
    // is a light custom color. Keep the explicit color controls authoritative
    // when adaptive contrast is disabled.
    const contrastText = effectiveTheme === 'dark' ? '#f4f4f5' : adaptiveTextColor(settings.backgroundColor)
    const editorText = settings.adaptiveContrastEnabled && effectiveTheme === 'dark'
      ? '#f4f4f5'
      : settings.editorColor
    const previewText = settings.adaptiveContrastEnabled && effectiveTheme === 'dark'
      ? '#f4f4f5'
      : settings.previewColor
    root.style.setProperty('--bg', settings.backgroundColor)
    root.style.setProperty('--background-fit', settings.backgroundFit)
    root.style.setProperty('--background-size', settings.backgroundFit === 'fill' ? '100% 100%' : settings.backgroundFit)
    root.style.setProperty('--background-opacity', String(settings.backgroundOpacity / 100))
    root.style.setProperty('--app-overlay-opacity', String(0.12 + panelOpacity * 0.55))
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
    root.style.setProperty('--editor-text', editorText)
    root.style.setProperty('--preview-text', previewText)
    root.dataset.themeMode = settings.themeMode
    root.dataset.effectiveTheme = effectiveTheme
    root.dataset.backgroundMaterial = settings.backgroundMaterial
    root.dataset.backgroundPreset = settings.backgroundPreset
    root.dataset.interfaceDensity = settings.interfaceDensity

    document.querySelectorAll<HTMLButtonElement>('button[data-appearance-theme]').forEach((button) => {
      const selected = button.dataset.appearanceTheme === settings.themeMode
      button.setAttribute('aria-checked', String(selected))
      button.classList.toggle('is-selected', selected)
    })
    document.querySelectorAll<HTMLButtonElement>('button[data-background-material]').forEach((button) => {
      const selected = button.dataset.backgroundMaterial === settings.backgroundMaterial
      button.setAttribute('aria-checked', String(selected))
      button.classList.toggle('is-selected', selected)
    })
    document.querySelectorAll<HTMLButtonElement>('button[data-background-preset]').forEach((button) => {
      const selected = button.dataset.backgroundPreset === settings.backgroundPreset
      button.setAttribute('aria-checked', String(selected))
      button.classList.toggle('is-selected', selected)
    })
    document.querySelectorAll<HTMLButtonElement>('button[data-interface-density]').forEach((button) => {
      const selected = button.dataset.interfaceDensity === settings.interfaceDensity
      button.setAttribute('aria-checked', String(selected))
      button.classList.toggle('is-selected', selected)
    })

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
    syncPreviewSummary(settings)
    syncPreviewAssetVisibility(settings)

    if (settings.backgroundOpacity === 0 || settings.backgroundPreset !== 'custom') dom.backgroundVideo.pause()
    else if (dom.customBackground.classList.contains('has-video') && !document.hidden) {
      void dom.backgroundVideo.play().catch(() => undefined)
    }
  }

  function updateAppearance(
    patch: Partial<AppearanceSettings>,
    message = '外观已更新',
    offerUndo = true,
  ) {
    const changed = (Object.keys(patch) as Array<keyof AppearanceSettings>)
      .some((key) => patch[key] !== appearanceSettings[key])
    if (!changed) return
    const previous = { ...appearanceSettings }
    appearanceSettings = { ...appearanceSettings, ...patch }
    applyAppearance(appearanceSettings)
    try {
      saveAppearanceSettings(appearanceSettings)
    } catch {
      // 设置体积很小；存储不可用时仍保留当前会话效果。
    }
    if (offerUndo) {
      presentUndo({ settings: previous, restoresBackgroundAsset: false }, message)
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
    if (previewImage) previewImage.removeAttribute('src')
    if (previewVideo) {
      previewVideo.pause()
      previewVideo.removeAttribute('src')
      previewVideo.load()
    }

    if (!asset) {
      dom.backgroundFileName.textContent = '未选择'
      dom.backgroundFileName.title = '未选择背景素材'
      dom.clearBackgroundBtn.disabled = true
      syncPreviewAssetVisibility()
      return
    }

    const kind = backgroundKind(asset)
    if (!kind) return
    backgroundObjectUrl = URL.createObjectURL(asset.blob)
    if (kind === 'video') {
      dom.backgroundVideo.src = backgroundObjectUrl
      dom.customBackground.classList.add('has-video')
      if (previewVideo) previewVideo.src = backgroundObjectUrl
      if (
        appearanceSettings.backgroundPreset === 'custom'
        && appearanceSettings.backgroundOpacity > 0
        && !document.hidden
      ) {
        void dom.backgroundVideo.play().catch(() => undefined)
      }
    } else {
      dom.backgroundImage.src = backgroundObjectUrl
      dom.customBackground.classList.add('has-image')
      if (previewImage) previewImage.src = backgroundObjectUrl
    }
    dom.backgroundFileName.textContent = asset.name
    dom.backgroundFileName.title = asset.name
    dom.clearBackgroundBtn.disabled = false
    syncPreviewAssetVisibility()
  }

  async function restoreBackground() {
    try {
      showBackgroundAsset(await loadBackgroundAsset())
    } catch (err) {
      deps.showToast(`恢复背景失败：${errMsg(err)}`, 'error')
    }
  }

  async function reloadAppearance() {
    appearanceSettings = loadAppearanceSettings()
    applyAppearance(appearanceSettings)
    await restoreBackground()
  }

  async function resetAppearance(options: { offerUndo?: boolean } = {}) {
    const shouldOfferUndo = options.offerUndo !== false
    const previousSettings = { ...appearanceSettings }
    const previousAsset = shouldOfferUndo
      ? await loadBackgroundAsset().catch(() => null)
      : null
    appearanceSettings = { ...DEFAULT_APPEARANCE }
    applyAppearance(appearanceSettings)
    try { saveAppearanceSettings(appearanceSettings) } catch { /* 保留当前会话效果 */ }
    showBackgroundAsset(null)
    try {
      await clearBackgroundAsset()
      deps.showToast('外观已恢复默认', 'success')
      if (shouldOfferUndo) {
        presentUndo({
          settings: previousSettings,
          restoresBackgroundAsset: true,
          backgroundAsset: previousAsset,
        }, '外观已恢复默认', true)
      } else {
        clearUndo()
      }
    } catch (err) {
      deps.showToast(`外观已恢复，背景存储清理失败：${errMsg(err)}`, 'error')
    }
  }

  function setup() {
    const preferredTheme = window.matchMedia('(prefers-color-scheme: dark)')
    preferredTheme.addEventListener('change', () => {
      if (appearanceSettings.themeMode === 'system') applyAppearance(appearanceSettings)
    })

    document.querySelectorAll<HTMLButtonElement>('button[data-appearance-theme]').forEach((button) => {
      button.addEventListener('click', () => {
        const themeMode = button.dataset.appearanceTheme as AppearanceSettings['themeMode']
        updateAppearance({ themeMode }, `已应用${THEME_LABELS[themeMode]}主题`)
      })
    })
    document.querySelectorAll<HTMLButtonElement>('button[data-background-material]').forEach((button) => {
      button.addEventListener('click', () => {
        const backgroundMaterial = button.dataset.backgroundMaterial as AppearanceSettings['backgroundMaterial']
        updateAppearance({
          backgroundMaterial,
          backgroundPreset: backgroundMaterial === 'custom' ? 'custom' : 'none',
        }, `背景材质已切换为${MATERIAL_LABELS[backgroundMaterial]}`)
      })
    })
    document.querySelectorAll<HTMLButtonElement>('button[data-background-preset]').forEach((button) => {
      button.addEventListener('click', () => {
        const preset = button.dataset.backgroundPreset as BackgroundPreset
        if (preset === 'custom' && !dom.customBackground.matches('.has-image, .has-video')) {
          dom.backgroundFileInput.click()
          return
        }
        const patch = backgroundPresetPatch(preset)
        if (!patch) return
        updateAppearance({
          ...patch,
          ...(appearanceSettings.backgroundOpacity === 0 ? { backgroundOpacity: 85 } : {}),
        }, `${BACKGROUND_LABELS[preset]}已应用`)
      })
    })
    document.querySelectorAll<HTMLButtonElement>('button[data-interface-density]').forEach((button) => {
      button.addEventListener('click', () => {
        const interfaceDensity = button.dataset.interfaceDensity as AppearanceSettings['interfaceDensity']
        updateAppearance({ interfaceDensity }, `界面密度已切换为${DENSITY_LABELS[interfaceDensity]}`)
      })
    })

    dom.backgroundColorInput.addEventListener('input', () => {
      updateAppearance({
        backgroundColor: dom.backgroundColorInput.value,
        ...(appearanceSettings.backgroundMaterial === 'solid' ? { backgroundPreset: 'none' as const } : {}),
      }, '背景底色已更新')
    })
    dom.backgroundFitSelect.addEventListener('change', () => {
      updateAppearance({ backgroundFit: dom.backgroundFitSelect.value as AppearanceSettings['backgroundFit'] }, '背景填充方式已更新')
    })
    dom.backgroundOpacityInput.addEventListener('input', () => {
      updateAppearance({ backgroundOpacity: Number(dom.backgroundOpacityInput.value) }, '背景显示强度已更新')
    })
    dom.panelOpacityInput.addEventListener('input', () => {
      updateAppearance({ panelOpacity: Number(dom.panelOpacityInput.value) }, '面板透明度已更新')
    })
    dom.codeBlockOpacityInput.addEventListener('input', () => {
      updateAppearance({ codeBlockOpacity: Number(dom.codeBlockOpacityInput.value) }, '代码块透明度已更新')
    })
    dom.adaptiveContrastToggle.addEventListener('click', () => {
      updateAppearance({ adaptiveContrastEnabled: !appearanceSettings.adaptiveContrastEnabled }, '自动文字对比度已更新')
    })
    dom.panelBlurToggle.addEventListener('click', () => {
      updateAppearance({ panelBlurEnabled: !appearanceSettings.panelBlurEnabled }, '面板模糊效果已更新')
    })
    dom.buttonTextColorInput.addEventListener('input', () => {
      updateAppearance({ buttonTextColor: dom.buttonTextColorInput.value }, '按钮文字颜色已更新')
    })
    dom.editorColorInput.addEventListener('input', () => {
      updateAppearance({ editorColor: dom.editorColorInput.value }, '编辑器文字颜色已更新')
    })
    dom.previewColorInput.addEventListener('input', () => {
      updateAppearance({ previewColor: dom.previewColorInput.value }, '预览文字颜色已更新')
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

      const previousSettings = { ...appearanceSettings }
      const previousAsset = await loadBackgroundAsset().catch(() => null)
      const asset: StoredBackgroundAsset = { blob: file, name: file.name, type: file.type }
      showBackgroundAsset(asset)
      updateAppearance({
        backgroundMaterial: 'custom',
        backgroundPreset: 'custom',
        ...(appearanceSettings.backgroundOpacity === 0 ? { backgroundOpacity: 100 } : {}),
      }, '自定义背景已应用', false)
      try {
        await saveBackgroundAsset(asset)
        presentUndo({
          settings: previousSettings,
          restoresBackgroundAsset: true,
          backgroundAsset: previousAsset,
        }, '自定义背景已应用', true)
        deps.showToast(kind === 'video' || /\.gif$/i.test(file.name) ? '动态背景已应用' : '背景已应用', 'success')
      } catch (err) {
        deps.showToast(`背景已应用，但保存失败：${errMsg(err)}`, 'error')
      }
    })

    dom.clearBackgroundBtn.addEventListener('click', async () => {
      try {
        const previousSettings = { ...appearanceSettings }
        const previousAsset = await loadBackgroundAsset().catch(() => null)
        await clearBackgroundAsset()
        showBackgroundAsset(null)
        updateAppearance({
          backgroundMaterial: DEFAULT_APPEARANCE.backgroundMaterial,
          backgroundPreset: DEFAULT_APPEARANCE.backgroundPreset,
          backgroundColor: DEFAULT_APPEARANCE.backgroundColor,
        }, '背景素材已清除', false)
        presentUndo({
          settings: previousSettings,
          restoresBackgroundAsset: true,
          backgroundAsset: previousAsset,
        }, '背景素材已清除', true)
        deps.showToast('背景素材已清除', 'success')
      } catch (err) {
        deps.showToast(`清除背景失败：${errMsg(err)}`, 'error')
      }
    })

    const resetButtons = new Set<HTMLButtonElement>([
      dom.resetAppearanceBtn,
      ...document.querySelectorAll<HTMLButtonElement>('[data-reset-appearance]'),
    ])
    resetButtons.forEach((button) => button.addEventListener('click', () => { void resetAppearance() }))
    undoButton?.addEventListener('click', () => {
      undoButton.disabled = true
      void undoAppearance().finally(() => { undoButton.disabled = false })
    })

    document.addEventListener('visibilitychange', () => {
      if (!dom.customBackground.classList.contains('has-video')) return
      if (
        document.hidden
        || appearanceSettings.backgroundOpacity === 0
        || appearanceSettings.backgroundPreset !== 'custom'
      ) dom.backgroundVideo.pause()
      else void dom.backgroundVideo.play().catch(() => undefined)
    })
  }

  return {
    getSettings: () => appearanceSettings,
    applyAppearance,
    updateAppearance,
    enableAdaptiveButtonLabels,
    restoreBackground,
    reloadAppearance,
    resetAppearance,
    setup,
  }
}
