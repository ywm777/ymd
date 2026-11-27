/** “关于”页：读取可信运行信息，并提供本机支持入口。 */

import { getIdentifier, getTauriVersion, getVersion } from '@tauri-apps/api/app'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { version as packageVersion } from '../../../package.json'
import { setupUpdateCard, type UpdateDeps } from './update'

type SupportInfo = {
  appVersion: string
  platform: string
  architecture: string
  buildProfile: string
  configDir: string
  dataDir: string
  logDir: string
}

export type AboutPageDeps = UpdateDeps & {
  setStatus: (message: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
}

function setText(root: HTMLElement, selector: string, value: string) {
  const element = root.querySelector<HTMLElement>(selector)
  if (element) element.textContent = value
}

function fallbackPlatform() {
  const navigatorWithHints = navigator as Navigator & { userAgentData?: { platform?: string } }
  const platform = navigatorWithHints.userAgentData?.platform || navigator.platform || 'Web'
  return { platform, architecture: '浏览器预览', buildProfile: 'Preview' }
}

async function copyToClipboard(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value)
    return
  }
  const area = document.createElement('textarea')
  area.value = value
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  const copied = document.execCommand('copy')
  area.remove()
  if (!copied) throw new Error('系统未允许复制到剪贴板')
}

async function withPendingButton(button: HTMLButtonElement, task: () => Promise<void>) {
  button.disabled = true
  button.classList.add('is-loading')
  button.setAttribute('aria-busy', 'true')
  try {
    await task()
  } finally {
    button.disabled = false
    button.classList.remove('is-loading')
    button.removeAttribute('aria-busy')
  }
}

export function setupAboutPage(root: HTMLElement, deps: AboutPageDeps) {
  let support: SupportInfo | null = null
  let version = packageVersion
  let tauriVersion = '桌面版'
  let identifier = 'com.exchangemd.app'
  const showUpdateCard = setupUpdateCard(root, deps)

  async function refresh() {
    if (isTauri()) {
      const [nextVersion, nextTauriVersion, nextIdentifier, nextSupport] = await Promise.all([
        getVersion(),
        getTauriVersion(),
        getIdentifier(),
        invoke<SupportInfo>('support_info'),
      ])
      version = nextVersion
      tauriVersion = nextTauriVersion
      identifier = nextIdentifier
      support = nextSupport
    }
    const environment = support ?? { ...fallbackPlatform(), appVersion: version, configDir: '', dataDir: '', logDir: '' }
    showUpdateCard?.(isTauri() && support?.platform === 'Windows' && getCurrentWindow().label === 'main')
    setText(root, '#about-version', version)
    setText(root, '#about-version-badge', `版本 ${version}`)
    setText(root, '#about-platform', `${environment.platform} · ${environment.architecture}`)
    setText(root, '#about-runtime', `Tauri ${tauriVersion} · Rust`)
    setText(root, '#about-identifier', identifier)
  }

  async function diagnosticsText() {
    if (!support && isTauri()) await refresh()
    const environment = support ?? { ...fallbackPlatform(), appVersion: version, configDir: '', dataDir: '', logDir: '' }
    return [
      '阅然 诊断信息',
      `应用版本：${version}`,
      `应用标识：${identifier}`,
      `桌面内核：Tauri ${tauriVersion} / Rust`,
      `运行平台：${environment.platform} / ${environment.architecture}`,
      `构建类型：${environment.buildProfile}`,
      `配置目录：${environment.configDir || '浏览器预览不可用'}`,
      `数据目录：${environment.dataDir || '浏览器预览不可用'}`,
      `日志目录：${environment.logDir || '浏览器预览不可用'}`,
      `生成时间：${new Date().toLocaleString('zh-CN')}`,
      '隐私说明：以上信息不包含文档正文、文件名或图片内容。',
    ].join('\n')
  }

  root.querySelector<HTMLButtonElement>('#copy-diagnostics-btn')?.addEventListener('click', async (event) => {
    const button = event.currentTarget as HTMLButtonElement
    await withPendingButton(button, async () => {
      try {
        await copyToClipboard(await diagnosticsText())
        deps.showToast('诊断信息已复制，不包含文档内容', 'success')
        deps.setStatus('诊断信息已复制')
      } catch (error) {
        deps.showToast(`复制失败：${String(error)}`, 'error')
      }
    })
  })

  const targets: Array<[string, string, string]> = [
    ['#open-config-dir-btn', 'config', '已打开配置目录'],
    ['#open-log-dir-btn', 'logs', '已打开日志目录'],
    ['#open-license-btn', 'license', '已打开 MIT License'],
    ['#open-third-party-btn', 'third-party', '已打开第三方组件声明'],
  ]
  targets.forEach(([selector, target, successMessage]) => {
    root.querySelector<HTMLButtonElement>(selector)?.addEventListener('click', async (event) => {
      const button = event.currentTarget as HTMLButtonElement
      await withPendingButton(button, async () => {
        if (!isTauri()) {
          deps.showToast('此入口仅在桌面版中可用', 'info')
          return
        }
        try {
          await invoke('open_support_target', { target })
          deps.setStatus(successMessage)
        } catch (error) {
          deps.showToast(`打开失败：${String(error)}`, 'error')
        }
      })
    })
  })

  void refresh().catch((error) => {
    const fallback = fallbackPlatform()
    setText(root, '#about-platform', `${fallback.platform} · ${fallback.architecture}`)
    deps.showToast(`读取程序信息失败：${String(error)}`, 'error')
  })
}
