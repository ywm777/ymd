/** 设置工作区：分类导航、可搜索偏好、即时应用与持久化。 */

import { isTauri } from '@tauri-apps/api/core'
import {
  DEFAULT_EDITOR_PREFS,
  DEFAULT_GENERAL_PREFS,
  DEFAULT_ACCESSIBILITY_PREFS,
  applyAccessibilityPrefs,
  loadAccessibilityPrefs,
  loadEditorPrefs,
  loadGeneralPrefs,
  saveEditorPrefs,
  saveGeneralPrefs,
  saveAccessibilityPrefs,
  updateEditorPrefs,
  updateGeneralPrefs,
  updateAccessibilityPrefs,
  type AccessibilityPrefs,
  type EditorPrefs,
} from '../../core/app-prefs'
import {
  loadExportPrefs,
  loadNextExportImageMode,
  setExportImageMode,
  setNextExportImageMode,
  type ExportImageMode,
} from '../../core/export-prefs'
import { isSaveWordImagesEnabled, setSaveWordImages } from '../../core/import-prefs'
import { restoreSettingsBackup, serializeSettingsBackup } from '../../core/settings-backup'
import { listMarkdownImageSources } from '../../core/markdown-image-policy'
import { errMsg, mdHandlerStatus, openDefaultAppsSettings, registerMdHandler } from '../../services/fs'
import { setupAboutPage } from './about'

export type SettingsWorkspaceDom = {
  settingsBtn: HTMLElement
  settingsWorkspace: HTMLElement
  settingsCloseBtn: HTMLButtonElement
  settingsSearchInput: HTMLInputElement
  settingsSearchEmpty: HTMLElement
  settingsSaveStatus: HTMLElement
}

export type SettingsWorkspaceDeps = {
  setBusy: (value: boolean, msg?: string) => void
  setStatus: (message: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  setContentZoom: (value: number) => void
  applyEditorPreferences: (prefs: EditorPrefs) => void
  flushDiskSave: (options?: { force?: boolean }) => Promise<void>
  resetAppearance: () => Promise<void>
  reloadAppearance: () => Promise<void>
  getMarkdown: () => string
  prepareUpdate: () => Promise<boolean>
  appConfirm: (message: string, options?: {
    title?: string
    confirmText?: string
    cancelText?: string
    danger?: boolean
  }) => Promise<boolean>
}

export type SettingsWorkspaceController = {
  open: (page?: string) => void
  close: () => void
  isOpen: () => boolean
  setup: () => void
}

export function createSettingsWorkspaceController(
  dom: SettingsWorkspaceDom,
  deps: SettingsWorkspaceDeps,
): SettingsWorkspaceController {
  const navButtons = [...dom.settingsWorkspace.querySelectorAll<HTMLButtonElement>('[data-settings-page]')]
  const panels = [...dom.settingsWorkspace.querySelectorAll<HTMLElement>('[data-settings-panel]')]
  let activePage = 'appearance'
  let saveStatusTimer = 0
  let selectedExportMode: ExportImageMode = loadNextExportImageMode() ?? loadExportPrefs().imageMode
  const scrollPositions = new Map<string, number>()

  const query = <T extends Element>(selector: string) => dom.settingsWorkspace.querySelector<T>(selector)
  const scrollContainer = query<HTMLElement>('.settings-scroll')

  function isOpen() {
    return !dom.settingsWorkspace.hidden
  }

  function setPage(page: string, focusHeading = false) {
    if (!panels.some((panel) => panel.dataset.settingsPanel === page)) return
    const previousPage = activePage
    if (scrollContainer && previousPage !== page) scrollPositions.set(previousPage, scrollContainer.scrollTop)
    activePage = page
    navButtons.forEach((button) => {
      const active = button.dataset.settingsPage === page
      button.classList.toggle('is-active', active)
      if (active) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    })
    panels.forEach((panel) => {
      const active = panel.dataset.settingsPanel === page
      panel.hidden = !active
      panel.classList.toggle('is-active', active)
      if (active && focusHeading) {
        const heading = panel.querySelector<HTMLElement>('h2')
        if (heading) {
          heading.tabIndex = -1
          heading.focus({ preventScroll: true })
        }
      }
    })
    dom.settingsWorkspace.classList.toggle('is-appearance-page', page === 'appearance')
    if (scrollContainer && previousPage !== page) scrollContainer.scrollTop = scrollPositions.get(page) ?? 0
    setDefaultStatusForPage()
  }

  function defaultStatusForPage() {
    if (activePage === 'associations') return ['Windows 系统集成', 'ph-windows-logo'] as const
    if (activePage === 'advanced') return ['维护与恢复', 'ph-wrench'] as const
    if (activePage === 'about') return ['产品与本机支持', 'ph-info'] as const
    return ['更改已自动保存', 'ph-check-circle'] as const
  }

  function setDefaultStatusForPage() {
    window.clearTimeout(saveStatusTimer)
    const [message, icon] = defaultStatusForPage()
    setSaveMessage(message, icon)
  }

  function setSaveMessage(message: string, icon: string, saving = false) {
    dom.settingsSaveStatus.replaceChildren()
    const iconEl = document.createElement('i')
    iconEl.className = `ph ${icon}`
    iconEl.setAttribute('aria-hidden', 'true')
    dom.settingsSaveStatus.append(iconEl, document.createTextNode(message))
    dom.settingsSaveStatus.classList.toggle('is-saving', saving)
  }

  function announceSaved() {
    window.clearTimeout(saveStatusTimer)
    setSaveMessage('正在保存…', 'ph-circle-notch', true)
    saveStatusTimer = window.setTimeout(setDefaultStatusForPage, 320)
  }

  function announceOperation(message: string, success = true) {
    window.clearTimeout(saveStatusTimer)
    setSaveMessage(message, success ? 'ph-check-circle' : 'ph-warning-circle')
    saveStatusTimer = window.setTimeout(setDefaultStatusForPage, 3200)
  }

  function syncSwitch(button: HTMLButtonElement | null, valueEl: HTMLElement | null, enabled: boolean) {
    if (!button) return
    button.setAttribute('aria-checked', String(enabled))
    button.classList.toggle('is-on', enabled)
    if (valueEl) valueEl.textContent = enabled ? '开启' : '关闭'
  }

  function syncGeneralPreferences() {
    const prefs = loadGeneralPrefs()
    syncSwitch(query('#auto-save-files-toggle'), query('#auto-save-files-value'), prefs.autoSaveFiles)
    syncSwitch(query('#restore-session-toggle'), query('#restore-session-value'), prefs.restoreLastSession)
  }

  function syncEditorPreferences(apply = false) {
    const prefs = loadEditorPrefs()
    const zoom = query<HTMLInputElement>('#editor-zoom-input')
    const output = query<HTMLOutputElement>('#editor-zoom-value')
    if (zoom) zoom.value = String(prefs.contentZoom)
    if (output) output.value = `${prefs.contentZoom}%`
    const fontSize = query<HTMLInputElement>('#editor-font-size-input')
    const fontSizeOutput = query<HTMLOutputElement>('#editor-font-size-value')
    if (fontSize) fontSize.value = String(prefs.fontSize)
    if (fontSizeOutput) fontSizeOutput.value = `${prefs.fontSize} px`
    const lineHeight = query<HTMLInputElement>('#editor-line-height-input')
    const lineHeightOutput = query<HTMLOutputElement>('#editor-line-height-value')
    if (lineHeight) lineHeight.value = String(prefs.lineHeight)
    if (lineHeightOutput) lineHeightOutput.value = prefs.lineHeight.toFixed(2)
    syncSwitch(query('#line-numbers-toggle'), query('#line-numbers-value'), prefs.showLineNumbers)
    syncSwitch(query('#active-line-toggle'), query('#active-line-value'), prefs.highlightActiveLine)
    syncSwitch(query('#line-wrapping-toggle'), query('#line-wrapping-value'), prefs.lineWrapping)
    syncSwitch(query('#spell-check-toggle'), query('#spell-check-value'), prefs.spellCheck)
    if (apply) deps.applyEditorPreferences(prefs)
  }

  function syncAccessibilityPreferences(apply = false) {
    const prefs = loadAccessibilityPrefs()
    syncSwitch(query('#reduce-transparency-toggle'), query('#reduce-transparency-value'), prefs.reduceTransparency)
    syncSwitch(query('#reduce-motion-toggle'), query('#reduce-motion-value'), prefs.reduceMotion)
    syncSwitch(query('#enhanced-contrast-toggle'), query('#enhanced-contrast-value'), prefs.enhancedContrast)
    if (apply) applyAccessibilityPrefs(prefs)
  }

  function syncImportPreference() {
    syncSwitch(query('#save-word-images-toggle'), query('#save-word-images-value'), isSaveWordImagesEnabled())
  }

  function syncExportPreference() {
    const defaultMode = loadExportPrefs().imageMode
    selectedExportMode = loadNextExportImageMode() ?? selectedExportMode ?? defaultMode
    dom.settingsWorkspace.querySelectorAll<HTMLButtonElement>('[data-export-image-mode]').forEach((button) => {
      const selected = button.dataset.exportImageMode === selectedExportMode
      button.setAttribute('aria-checked', String(selected))
      button.classList.toggle('is-selected', selected)
    })
    const labels: Record<ExportImageMode, string> = { base64: 'Base64', folder: '图片文件夹', original: '原始引用' }
    const badge = query<HTMLElement>('#export-default-badge')
    if (badge) badge.textContent = `默认：${labels[defaultMode]}`
    const markdown = deps.getMarkdown()
    const bytes = new TextEncoder().encode(markdown).byteLength
    const base64Bytes = [...markdown.matchAll(/data:image\/[^;]+;base64,([A-Za-z0-9+/=]+)/g)]
      .reduce((sum, match) => sum + Math.floor((match[1]?.length ?? 0) * 0.75), 0)
    const sources = listMarkdownImageSources(markdown)
    const embeddedCount = sources.filter((source) => source.startsWith('data:image')).length
    const syntheticCount = sources.filter((source) => /^(?:word|excel|document)-image/.test(source)).length
    const size = query<HTMLElement>('#export-text-size')
    const count = query<HTMLElement>('#export-image-count')
    const title = query<HTMLElement>('#export-impact-title')
    const detail = query<HTMLElement>('#export-impact-detail')
    const formatBytes = (value: number) => value < 1024
      ? `${value} B`
      : value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`
    if (size) size.textContent = formatBytes(bytes)
    if (count) count.textContent = syntheticCount ? `${sources.length}（${syntheticCount} 待读取）` : String(sources.length)
    if (selectedExportMode === 'base64') {
      if (title) title.textContent = '单文件，便于分享'
      if (detail) detail.textContent = embeddedCount ? `当前已嵌入图片约 ${formatBytes(base64Bytes)}；Office 图片会在导出时继续计入。` : '图片会写入同一个 Markdown 文件，最终体积通常最大。'
    } else if (selectedExportMode === 'folder') {
      if (title) title.textContent = '正文轻量，素材独立'
      if (detail) detail.textContent = '导出时自动创建同名图片目录，适合版本管理和长期维护。'
    } else {
      if (title) title.textContent = '不复制图片，保持原引用'
      if (detail) detail.textContent = '导出最快、体积最小，但移动文件后图片路径可能失效。'
    }
  }

  async function syncAssociationStatus() {
    const status = query<HTMLElement>('#md-handler-status')
    const actions = [...dom.settingsWorkspace.querySelectorAll<HTMLButtonElement>('[data-setting]')]
    if (!status) return
    if (!isTauri()) {
      status.textContent = '仅桌面版可用'
      status.classList.remove('is-enabled')
      actions.forEach((button) => { button.disabled = true })
      return
    }
    status.textContent = '正在检查…'
    try {
      const enabled = await mdHandlerStatus()
      status.textContent = enabled ? '已启用' : '尚未启用'
      status.classList.toggle('is-enabled', enabled)
      const enableButton = query<HTMLButtonElement>('[data-setting="open-with"]')
      if (enableButton) enableButton.textContent = enabled ? '重新注册' : '启用'
    } catch {
      status.textContent = '状态未知'
      status.classList.remove('is-enabled')
    }
  }

  function syncAllPreferences() {
    syncGeneralPreferences()
    syncEditorPreferences()
    syncAccessibilityPreferences(true)
    syncImportPreference()
    syncExportPreference()
  }

  function open(page = activePage) {
    selectedExportMode = loadNextExportImageMode() ?? loadExportPrefs().imageMode
    syncAllPreferences()
    void syncAssociationStatus()
    dom.settingsWorkspace.hidden = false
    document.body.classList.add('settings-open')
    dom.settingsBtn.setAttribute('aria-expanded', 'true')
    setPage(page)
    requestAnimationFrame(() => dom.settingsSearchInput.focus({ preventScroll: true }))
  }

  function close() {
    dom.settingsWorkspace.hidden = true
    document.body.classList.remove('settings-open')
    dom.settingsBtn.setAttribute('aria-expanded', 'false')
    dom.settingsBtn.focus()
  }

  function setupSearch() {
    const results = query<HTMLElement>('#settings-search-results')
    if (!results) return
    const labels = new Map(navButtons.map((button) => [button.dataset.settingsPage ?? '', button.textContent?.trim() ?? '设置']))
    const candidates = panels.flatMap((panel) => {
      const page = panel.dataset.settingsPanel ?? 'appearance'
      const elements = [...panel.querySelectorAll<HTMLElement>([
        '.settings-control-row',
        '.settings-static-row',
        '.settings-action-card',
        '.settings-radio-list > button',
        '.settings-choice-card',
        '.background-preset-card',
        '.material-choice',
        '.about-support-action',
        '.settings-details > summary',
        '.export-impact-card',
      ].join(','))]
      return elements
        .filter((element) => !element.closest('.appearance-preview-panel'))
        .map((element) => ({
          page,
          category: labels.get(page) ?? '设置',
          element,
          title: element.querySelector('strong')?.textContent?.trim()
            || element.querySelector(':scope > span:not(.settings-radio-dot)')?.textContent?.trim()
            || element.textContent?.trim()
            || '设置项',
          haystack: `${labels.get(page) ?? ''} ${element.textContent ?? ''}`.toLocaleLowerCase('zh-CN'),
        }))
    })

    const closeResults = (clear = false) => {
      if (clear) dom.settingsSearchInput.value = ''
      results.hidden = true
      results.replaceChildren()
      dom.settingsSearchEmpty.hidden = true
      dom.settingsSearchInput.setAttribute('aria-expanded', 'false')
    }

    const activate = (page: string, element: HTMLElement) => {
      closeResults(true)
      setPage(page, true)
      requestAnimationFrame(() => {
        element.scrollIntoView({ block: 'center', behavior: 'smooth' })
        element.classList.add('settings-search-highlight')
        window.setTimeout(() => element.classList.remove('settings-search-highlight'), 1800)
      })
    }

    dom.settingsSearchInput.addEventListener('input', () => {
      const term = dom.settingsSearchInput.value.trim().toLocaleLowerCase('zh-CN')
      results.replaceChildren()
      if (!term) {
        closeResults()
        return
      }
      const matches = candidates.filter((candidate) => candidate.haystack.includes(term)).slice(0, 12)
      dom.settingsSearchEmpty.hidden = matches.length > 0
      results.hidden = matches.length === 0
      dom.settingsSearchInput.setAttribute('aria-expanded', String(matches.length > 0))
      matches.forEach((match) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'settings-search-result'
        button.setAttribute('role', 'option')
        const category = document.createElement('span')
        category.textContent = match.category
        const title = document.createElement('strong')
        title.textContent = match.title.replace(/\s+/g, ' ')
        button.append(category, title)
        button.addEventListener('click', () => activate(match.page, match.element))
        results.append(button)
      })
    })
    dom.settingsSearchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && dom.settingsSearchInput.value) {
        event.preventDefault()
        closeResults(true)
        return
      }
      if (event.key !== 'Enter' && event.key !== 'ArrowDown') return
      const first = results.querySelector<HTMLButtonElement>('.settings-search-result')
      if (!first) return
      event.preventDefault()
      first.focus()
    })
    results.addEventListener('keydown', (event) => {
      const items = [...results.querySelectorAll<HTMLButtonElement>('.settings-search-result')]
      const current = items.indexOf(document.activeElement as HTMLButtonElement)
      const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
      if (!direction || current < 0) return
      event.preventDefault()
      items[(current + direction + items.length) % items.length]?.focus()
    })
  }

  function setupRadioKeyboard(selector: string) {
    dom.settingsWorkspace.querySelectorAll<HTMLButtonElement>(selector).forEach((button) => {
      button.addEventListener('keydown', (event) => {
        const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown'
          ? 1
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
        if (!direction) return
        const group = button.closest('[role="radiogroup"]')
        const items = group ? [...group.querySelectorAll<HTMLButtonElement>(selector)] : []
        const current = items.indexOf(button)
        if (current < 0 || items.length < 2) return
        event.preventDefault()
        const next = items[(current + direction + items.length) % items.length]
        next.focus()
        next.click()
      })
    })
  }

  function setupGeneralControls() {
    query<HTMLButtonElement>('#auto-save-files-toggle')?.addEventListener('click', () => {
      const prefs = updateGeneralPrefs({ autoSaveFiles: !loadGeneralPrefs().autoSaveFiles })
      syncGeneralPreferences()
      announceSaved()
      deps.showToast(prefs.autoSaveFiles ? 'Markdown 自动保存已开启' : 'Markdown 自动保存已关闭', 'info')
      if (prefs.autoSaveFiles) void deps.flushDiskSave({ force: true })
    })
    query<HTMLButtonElement>('#restore-session-toggle')?.addEventListener('click', () => {
      const prefs = updateGeneralPrefs({ restoreLastSession: !loadGeneralPrefs().restoreLastSession })
      syncGeneralPreferences()
      announceSaved()
      deps.showToast(prefs.restoreLastSession ? '下次启动会恢复上次会话' : '下次启动会打开空白文档', 'info')
    })
  }

  function setupEditorControls() {
    const zoom = query<HTMLInputElement>('#editor-zoom-input')
    zoom?.addEventListener('input', () => {
      deps.setContentZoom(Number(zoom.value))
      syncEditorPreferences()
      announceSaved()
    })
    window.addEventListener('markflow:content-zoom-changed', (event) => {
      const value = (event as CustomEvent<{ value?: number }>).detail?.value
      if (typeof value !== 'number') return
      if (zoom) zoom.value = String(value)
      const output = query<HTMLOutputElement>('#editor-zoom-value')
      if (output) output.value = `${value}%`
    })

    const setupEditorRange = (selector: string, key: 'fontSize' | 'lineHeight') => {
      query<HTMLInputElement>(selector)?.addEventListener('input', (event) => {
        const next = updateEditorPrefs({ [key]: Number((event.currentTarget as HTMLInputElement).value) })
        deps.applyEditorPreferences(next)
        syncEditorPreferences()
        announceSaved()
      })
    }
    setupEditorRange('#editor-font-size-input', 'fontSize')
    setupEditorRange('#editor-line-height-input', 'lineHeight')

    const toggles: Array<[string, keyof Pick<EditorPrefs, 'showLineNumbers' | 'highlightActiveLine' | 'lineWrapping' | 'spellCheck'>]> = [
      ['#line-numbers-toggle', 'showLineNumbers'],
      ['#active-line-toggle', 'highlightActiveLine'],
      ['#line-wrapping-toggle', 'lineWrapping'],
      ['#spell-check-toggle', 'spellCheck'],
    ]
    toggles.forEach(([selector, key]) => {
      query<HTMLButtonElement>(selector)?.addEventListener('click', () => {
        const next = updateEditorPrefs({ [key]: !loadEditorPrefs()[key] })
        deps.applyEditorPreferences(next)
        syncEditorPreferences()
        announceSaved()
      })
    })
  }

  function setupAccessibilityControls() {
    const toggles: Array<[string, keyof AccessibilityPrefs]> = [
      ['#reduce-transparency-toggle', 'reduceTransparency'],
      ['#reduce-motion-toggle', 'reduceMotion'],
      ['#enhanced-contrast-toggle', 'enhancedContrast'],
    ]
    toggles.forEach(([selector, key]) => {
      query<HTMLButtonElement>(selector)?.addEventListener('click', () => {
        const current = loadAccessibilityPrefs()
        const next = updateAccessibilityPrefs({ [key]: !current[key] })
        applyAccessibilityPrefs(next)
        syncAccessibilityPreferences()
        announceSaved()
      })
    })
  }

  function setupImportExportControls() {
    query<HTMLButtonElement>('#save-word-images-toggle')?.addEventListener('click', () => {
      const enabled = !isSaveWordImagesEnabled()
      setSaveWordImages(enabled)
      syncImportPreference()
      announceSaved()
      deps.showToast(enabled ? '导入时会额外保存高清原图' : '导入图片仅用于文档预览，不额外落盘', 'info')
    })
    dom.settingsWorkspace.querySelectorAll<HTMLButtonElement>('[data-export-image-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        selectedExportMode = button.dataset.exportImageMode as ExportImageMode
        syncExportPreference()
      })
    })
    query<HTMLButtonElement>('#use-next-export-btn')?.addEventListener('click', () => {
      setNextExportImageMode(selectedExportMode)
      syncExportPreference()
      announceOperation('已应用到下一次 Markdown 导出')
      deps.showToast('该策略只会使用一次，导出后自动恢复默认值', 'info')
    })
    query<HTMLButtonElement>('#save-export-default-btn')?.addEventListener('click', () => {
      setExportImageMode(selectedExportMode)
      setNextExportImageMode(null)
      syncExportPreference()
      announceSaved()
      deps.showToast('已保存为今后的默认导出策略', 'success')
    })
  }

  function setupMaintenanceActions() {
    query<HTMLButtonElement>('#export-settings-backup-btn')?.addEventListener('click', () => {
      try {
        const blob = new Blob([serializeSettingsBackup()], { type: 'application/json;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `阅然-设置备份-${new Date().toISOString().slice(0, 10)}.json`
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        announceOperation('设置备份已导出')
      } catch (error) {
        deps.showToast(`导出备份失败：${errMsg(error)}`, 'error')
        announceOperation('备份导出失败', false)
      }
    })
    const input = query<HTMLInputElement>('#settings-backup-input')
    query<HTMLButtonElement>('#import-settings-backup-btn')?.addEventListener('click', () => input?.click())
    input?.addEventListener('change', async () => {
      const file = input.files?.[0]
      input.value = ''
      if (!file) return
      try {
        const parsed = JSON.parse(await file.text()) as unknown
        restoreSettingsBackup(parsed)
        await deps.reloadAppearance()
        syncAllPreferences()
        deps.applyEditorPreferences(loadEditorPrefs())
        deps.setContentZoom(loadEditorPrefs().contentZoom)
        announceOperation('设置备份已恢复')
        deps.showToast('全部偏好已恢复并立即应用', 'success')
      } catch (error) {
        deps.showToast(`恢复失败：${errMsg(error)}`, 'error')
        announceOperation('备份恢复失败', false)
      }
    })
    dom.settingsWorkspace.querySelectorAll<HTMLButtonElement>('[data-open-settings-page]').forEach((button) => {
      button.addEventListener('click', () => setPage(button.dataset.openSettingsPage ?? 'about', true))
    })
  }

  function setupAssociationActions() {
    dom.settingsWorkspace.querySelectorAll<HTMLButtonElement>('[data-setting]').forEach((button) => {
      button.addEventListener('click', async () => {
        button.disabled = true
        button.classList.add('is-loading')
        button.setAttribute('aria-busy', 'true')
        deps.setBusy(true)
        try {
          if (button.dataset.setting === 'open-with') {
            await registerMdHandler()
            await syncAssociationStatus()
            deps.setStatus('已注册 .md 打开方式和“新建”菜单')
            announceOperation('文件关联已启用')
          } else if (button.dataset.setting === 'default-app') {
            await registerMdHandler()
            await openDefaultAppsSettings()
            deps.setStatus('请在系统“默认应用”里把 .md 设为 阅然')
            announceOperation('已打开系统设置')
          }
        } catch (error) {
          deps.showToast(`操作失败：${errMsg(error)}`, 'error')
          announceOperation('文件关联操作失败', false)
        } finally {
          button.disabled = false
          button.classList.remove('is-loading')
          button.removeAttribute('aria-busy')
          deps.setBusy(false)
        }
      })
    })
  }

  function setupResetAll() {
    query<HTMLButtonElement>('#reset-all-settings-btn')?.addEventListener('click', async () => {
      const confirmed = await deps.appConfirm(
        '常规、外观、编辑器、辅助功能、导入和导出偏好将恢复默认。你的文档、草稿和项目不会被删除。',
        { title: '恢复全部默认设置？', confirmText: '全部重置', cancelText: '取消', danger: true },
      )
      if (!confirmed) return
      try {
        saveGeneralPrefs(DEFAULT_GENERAL_PREFS)
        saveEditorPrefs(DEFAULT_EDITOR_PREFS)
        saveAccessibilityPrefs(DEFAULT_ACCESSIBILITY_PREFS)
        setSaveWordImages(false)
        setExportImageMode('base64')
        setNextExportImageMode(null)
        selectedExportMode = 'base64'
        deps.applyEditorPreferences(DEFAULT_EDITOR_PREFS)
        applyAccessibilityPrefs(DEFAULT_ACCESSIBILITY_PREFS)
        deps.setContentZoom(DEFAULT_EDITOR_PREFS.contentZoom)
        await deps.resetAppearance()
        syncAllPreferences()
        announceOperation('全部设置已恢复默认')
        deps.setStatus('全部设置已恢复默认；文档与项目未受影响')
      } catch (error) {
        deps.showToast(`重置失败：${errMsg(error)}`, 'error')
        announceOperation('重置失败', false)
      }
    })
  }

  function setup() {
    dom.settingsBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      if (isOpen()) close()
      else open()
    })
    dom.settingsCloseBtn.addEventListener('click', close)
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === ',') {
        event.preventDefault()
        if (isOpen()) close()
        else open()
        return
      }
      if (event.key === 'Escape' && isOpen()) {
        event.preventDefault()
        close()
      }
    })

    navButtons.forEach((button) => button.addEventListener('click', () => setPage(button.dataset.settingsPage ?? 'appearance')))
    setupSearch()
    setupGeneralControls()
    setupEditorControls()
    setupAccessibilityControls()
    setupImportExportControls()
    setupMaintenanceActions()
    setupAssociationActions()
    setupResetAll()
    setupAboutPage(dom.settingsWorkspace, {
      setStatus: deps.setStatus,
      showToast: deps.showToast,
      prepareUpdate: deps.prepareUpdate,
      confirmUpdate: (version) => deps.appConfirm(
        `下载并安装阅然 ${version}？开始安装前会处理未保存的修改，安装完成后阅然会重新启动。`,
        { title: '安装新版阅然', confirmText: '下载并安装', cancelText: '稍后' },
      ),
    })
    setupRadioKeyboard('[data-appearance-theme]')
    setupRadioKeyboard('[data-background-material]')
    setupRadioKeyboard('[data-interface-density]')
    setupRadioKeyboard('[data-export-image-mode]')

    dom.settingsWorkspace.addEventListener('input', (event) => {
      if (event.target !== dom.settingsSearchInput) announceSaved()
    })
    dom.settingsWorkspace.addEventListener('click', (event) => {
      if ((event.target as Element | null)?.closest('[data-appearance-theme], [data-background-preset], [data-background-material], [data-interface-density], [data-reset-appearance], #appearance-undo-btn')) announceSaved()
    })

    syncAllPreferences()
    setPage(activePage)
  }

  return { open, close, isOpen, setup }
}
