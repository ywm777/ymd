import { getAllWindows } from '@tauri-apps/api/window'
import { check, type Update } from '@tauri-apps/plugin-updater'

export type UpdateDeps = {
  prepareUpdate: () => Promise<boolean>
  confirmUpdate: (version: string) => Promise<boolean>
}

export function setupUpdateCard(root: HTMLElement, deps: UpdateDeps) {
  const section = root.querySelector<HTMLElement>('#about-update-section')
  const button = root.querySelector<HTMLButtonElement>('#about-update-btn')
  const message = root.querySelector<HTMLElement>('#about-update-status')
  const progress = root.querySelector<HTMLProgressElement>('#about-update-progress')
  if (!section || !button || !message || !progress) return

  let available: Update | null = null

  const otherWindowsClosed = async () => {
    if ((await getAllWindows()).length === 1) return true
    message.textContent = '请先关闭其他阅然窗口，再安装更新。'
    return false
  }

  button.addEventListener('click', async () => {
    const update = available
    let attemptedDownload = false
    button.disabled = true
    try {
      if (!update) {
        message.textContent = '正在检查 GitHub 上的最新版本…'
        available = await check({ timeout: 15_000 })
        message.textContent = available ? `发现新版 ${available.version}` : '当前已是最新版本。'
        return
      }

      if (!(await otherWindowsClosed()) || !(await deps.confirmUpdate(update.version))) {
        return
      }
      let total = 0
      let downloaded = 0
      attemptedDownload = true
      message.textContent = `正在下载 ${update.version}…`
      progress.removeAttribute('value')
      progress.hidden = false
      await update.download((event) => {
        if (event.event === 'Started') total = event.data.contentLength ?? 0
        if (event.event === 'Progress' && total > 0) {
          downloaded += event.data.chunkLength
          progress.value = Math.min(100, Math.round(downloaded / total * 100))
        }
        if (event.event === 'Finished') message.textContent = '正在验证安装包签名…'
      }, { timeout: 120_000 })

      if (!(await otherWindowsClosed())) return
      if (!(await deps.prepareUpdate())) {
        message.textContent = '已取消安装。'
        return
      }
      if (!(await otherWindowsClosed())) return
      message.textContent = '正在安装，阅然会自动重新启动。'
      await update.install()
    } catch (error) {
      console.warn('[update]', error)
      message.textContent = update
        ? '本次更新未完成。请重试，或从 GitHub Releases 下载完整安装包。'
        : '暂时无法检查更新。请检查网络，或打开 GitHub Releases 查看。'
    } finally {
      if (update && attemptedDownload) {
        available = null
        await update.close().catch(() => undefined)
      }
      progress.hidden = true
      button.disabled = false
      button.textContent = available ? '下载并安装' : '检查更新'
    }
  })

  return (enabled: boolean) => { section.hidden = !enabled }
}
