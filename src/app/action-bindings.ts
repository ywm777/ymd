/** 顶栏 data-file / data-quick-action 与空状态导入按钮绑定 */

import { errMsg, newWindow } from '../services/fs'

export type ActionBindingsDeps = {
  inputEmptyBrowseBtn: HTMLButtonElement
  setStatus: (msg: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  copyEditorSelection: () => void | Promise<void>
  clearEditor: () => void
  pasteIntoEditor: () => void | Promise<void>
  copyPreviewText: () => void | Promise<void>
  saveMarkdown: () => void | Promise<void>
  saveMarkdownAs: () => void | Promise<void>
  openMarkdown: () => void | Promise<void>
  browseInputFile: () => void | Promise<void>
  convertOfficeToMarkdown: (kind: 'docx' | 'xlsx') => void | Promise<void>
  exportDocx: () => void | Promise<void>
  exportHtml: () => void | Promise<void>
  exportCurrentMarkdown: () => void | Promise<void>
  exportCurrentHtml: () => void | Promise<void>
  exportCurrentDocx: () => void | Promise<void>
  newWorkspaceFile: () => void | Promise<void>
  newWorkspaceFolder: () => void | Promise<void>
  openWorkspaceFolder: () => void | Promise<void>
}

export function setupActionBindings(deps: ActionBindingsDeps) {
  document.querySelectorAll<HTMLButtonElement>('[data-quick-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const type = btn.dataset.quickAction
      const action = type === 'copy-editor' ? deps.copyEditorSelection
        : type === 'clear-editor' ? deps.clearEditor
        : type === 'paste-editor' ? deps.pasteIntoEditor
        : type === 'save-editor' ? deps.saveMarkdown
        : type === 'import-markdown' ? deps.openMarkdown
        : type === 'import-docx' ? () => deps.convertOfficeToMarkdown('docx')
        : type === 'import-xlsx' ? () => deps.convertOfficeToMarkdown('xlsx')
        : type === 'copy-preview' ? deps.copyPreviewText
        : type === 'export-current-md' ? deps.exportCurrentMarkdown
        : type === 'export-current-html' ? deps.exportCurrentHtml
        : type === 'export-current-docx' ? deps.exportCurrentDocx
        : null
      if (action) {
        void Promise.resolve(action()).catch((error: unknown) => {
          deps.showToast(`操作失败：${errMsg(error)}`, 'error')
        })
      }
    })
  })

  deps.inputEmptyBrowseBtn.addEventListener('click', () => {
    void Promise.resolve(deps.browseInputFile()).catch((error) => {
      const message = `导入失败：${errMsg(error)}`
      deps.setStatus(message)
      deps.showToast(message, 'error')
    })
  })

  document.querySelectorAll<HTMLButtonElement>('[data-file]').forEach((btn) => {
    const type = btn.dataset.file!
    btn.addEventListener('click', () => {
      const action = type === 'new-file' ? deps.newWorkspaceFile
        : type === 'new-folder' ? deps.newWorkspaceFolder
        : type === 'new-window' ? newWindow
        : type === 'open-md' ? deps.openMarkdown
        : type === 'open-folder' ? deps.openWorkspaceFolder
        : type === 'save-md' ? deps.saveMarkdown
        : type === 'save-as' ? deps.saveMarkdownAs
        : type === 'import-document' ? deps.browseInputFile
        : type === 'docx-to-md' ? () => deps.convertOfficeToMarkdown('docx')
        : type === 'xlsx-to-md' ? () => deps.convertOfficeToMarkdown('xlsx')
        : type === 'md-to-docx' ? deps.exportDocx
        : type === 'export-html' ? deps.exportHtml
        : null
      if (action) {
        void Promise.resolve(action()).catch((error) => {
          deps.showToast(`操作失败：${errMsg(error)}`, 'error')
        })
      }
    })
  })
}
