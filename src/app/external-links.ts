/** 外部链接：拦截点击，用系统浏览器打开 */

import { openUrl, errMsg } from '../services/fs'

const EXTERNAL_HREF = /^(https?:|mailto:|tel:|ftp:|file:)/i

export function setupExternalLinks(deps: {
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
}) {
  function handleExternalLink(e: Event, anchor: HTMLAnchorElement) {
    const href = anchor.getAttribute('href') || ''
    if (!EXTERNAL_HREF.test(href)) return false
    e.preventDefault()
    e.stopPropagation()
    openUrl(href)
      .then(() => deps.showToast('已在浏览器打开链接', 'info'))
      .catch((err) => deps.showToast(`无法打开链接：${errMsg(err)}`, 'error'))
    return true
  }

  document.addEventListener('click', (e) => {
    const anchor = (e.target as HTMLElement | null)?.closest?.('a')
    if (anchor) handleExternalLink(e, anchor)
  }, true)

  document.addEventListener('auxclick', (e) => {
    if ((e as MouseEvent).button !== 1) return
    const anchor = (e.target as HTMLElement | null)?.closest?.('a')
    if (anchor) handleExternalLink(e, anchor)
  }, true)
}
