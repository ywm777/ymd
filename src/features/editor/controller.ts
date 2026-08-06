/** 编辑器：工具栏、右键菜单、表格编辑、剪贴板与预览辅助交互 */

import {
  wrapSelectionText,
  prefixLinesText,
  insertBlockText,
  insertCodeBlockText,
  indentOrInsertText,
  outdentSelectionText,
  continueMarkdownStructureText,
  describeJsonParseError as describeJsonParseErrorText,
} from './markdown-edit'
import {
  codeBlockText,
  isJsonLanguage,
  setCodeCopyButtonState,
} from '../../lib/code-highlight'
import {
  findMarkdownTables,
  tableCellMarkdown,
} from '../../lib/markdown-tables'
import { errMsg } from '../../services/fs'

export type EditorDom = {
  editor: HTMLTextAreaElement
  preview: HTMLElement
  rawOutput: HTMLElement
  editorContextMenu: HTMLElement
  contextSubmenuTriggers: HTMLButtonElement[]
}

export type EditorDeps = {
  isSourceModeActive: () => boolean
  getMarkdown: () => string
  setMarkdownState: (value: string) => void
  renderOnly: (options?: { immediate?: boolean }) => void
  renderPreview: (value: string, options?: { immediate?: boolean }) => void
  updateCount: () => void
  schedulePersist: () => void
  scheduleOutlineRefresh: () => void
  scheduleFindRefresh: () => void
  isFindOpen: () => boolean
  getUndoStack: () => Array<{ value: string; start: number; end: number }>
  getMaxUndoSteps: () => number
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  appPrompt: (
    message: string,
    defaultValue?: string,
    options?: { title?: string; confirmText?: string },
  ) => Promise<string | null>
  closeSidebarContextMenu: () => void
  closeCurrentDocument: (options?: { status?: string }) => void
  renderWorkspaceTree: () => void | Promise<void>
  insertImage: () => Promise<void>
  syncWindowDocumentTitle: () => void
  hasSourceDocument: () => boolean
  getCurrentFile: () => string | null
}

export type EditorController = {
  getSelection: () => { text: string; start: number; end: number }
  applyEdit: (next: string, start: number, end: number) => void
  wrapSelection: (wrapper: string) => void
  prefixLines: (prefix: string) => void
  insertBlock: (block: string) => void
  insertCodeBlock: (language: string) => void
  indentOrInsert: () => void
  outdentSelection: () => void
  continueMarkdownStructure: () => boolean
  recordUndoState: () => void
  undoMarkdown: () => boolean
  handleToolbar: (action: string) => void
  enhancePreviewTable: (table: HTMLTableElement, tableIndex: number) => void
  closeEditorContextMenu: () => void
  copyEditorSelection: () => Promise<void>
  pasteIntoEditor: () => Promise<void>
  clearEditor: () => void
  copyPreviewText: () => Promise<void>
  setup: () => void
}

export function createEditorController(
  dom: EditorDom,
  deps: EditorDeps,
): EditorController {
  let contextSelection: { start: number; end: number } | null = null
  let pendingContextSelection: { start: number; end: number } | null = null
  let lastNonEmptySelection: { start: number; end: number } | null = null
  let writingPreviewTable = false

  function getSelection() {
    return {
      text: dom.editor.value,
      start: dom.editor.selectionStart ?? 0,
      end: dom.editor.selectionEnd ?? 0,
    }
  }

  function recordUndoState() {
    const undoStack = deps.getUndoStack()
    const value = dom.editor.value
    if (undoStack.at(-1)?.value === value) return
    undoStack.push({
      value,
      start: dom.editor.selectionStart ?? value.length,
      end: dom.editor.selectionEnd ?? value.length,
    })
    if (undoStack.length > deps.getMaxUndoSteps()) undoStack.shift()
  }

  function applyEdit(next: string, start: number, end: number) {
    if (next === dom.editor.value) return
    recordUndoState()
    dom.editor.value = next
    deps.setMarkdownState(next)
    dom.editor.focus()
    dom.editor.setSelectionRange(start, end)
    // 大文档工具栏编辑也走防抖预览，避免每次插入都同步重切整篇
    deps.renderOnly({ immediate: next.length < 16_000 })
  }

  function wrapSelection(wrapper: string) {
    const sel = getSelection()
    const result = wrapSelectionText(sel, wrapper)
    applyEdit(result.next, result.start, result.end)
  }

  function prefixLines(prefix: string) {
    const sel = getSelection()
    const result = prefixLinesText(sel, prefix)
    applyEdit(result.next, result.start, result.end)
  }

  function insertBlock(block: string) {
    const sel = getSelection()
    const result = insertBlockText(sel, block)
    applyEdit(result.next, result.start, result.end)
  }

  function insertCodeBlock(language: string) {
    const sel = getSelection()
    const result = insertCodeBlockText(sel, language)
    applyEdit(result.next, result.start, result.end)
  }

  function indentOrInsert() {
    const sel = getSelection()
    const result = indentOrInsertText(sel)
    applyEdit(result.next, result.start, result.end)
  }

  function outdentSelection() {
    const sel = getSelection()
    const result = outdentSelectionText(sel)
    applyEdit(result.next, result.start, result.end)
  }

  function continueMarkdownStructure(): boolean {
    const result = continueMarkdownStructureText(getSelection())
    if (!result) return false
    applyEdit(result.next, result.start, result.end)
    return true
  }

  function undoMarkdown() {
    const previous = deps.getUndoStack().pop()
    if (!previous) return false
    dom.editor.value = previous.value
    deps.setMarkdownState(previous.value)
    dom.editor.setSelectionRange(previous.start, previous.end)
    deps.renderOnly({ immediate: true })
    deps.showToast('已撤回', 'info')
    return true
  }

  function handleToolbar(action: string) {
    if (deps.isSourceModeActive()) {
      deps.showToast('当前为 Word/Excel 原文展示，不可直接编辑', 'info')
      return
    }
    switch (action) {
      case 'h1': return prefixLines('# ')
      case 'h2': return prefixLines('## ')
      case 'bold': return wrapSelection('**')
      case 'italic': return wrapSelection('*')
      case 'list': return prefixLines('- ')
      case 'quote': return prefixLines('> ')
      case 'code':
        return insertCodeBlock('text')
      case 'table':
        return insertBlock('\n| 列名 | 数值 |\n| --- | --- |\n| 示例 | 内容 |\n')
      case 'link': {
        void (async () => {
          const url = await deps.appPrompt('请输入链接地址', 'https://', {
            title: '插入链接',
            confirmText: '插入',
          })
          if (url == null) return
          const trimmed = url.trim()
          if (!trimmed) return
          const { text, start, end } = getSelection()
          const label = text.slice(start, end) || '链接文字'
          insertBlock(`[${label}](${trimmed})`)
        })()
        return
      }
    }
  }

  function writeMarkdownTable(tableIndex: number, mutate: (rows: string[][], divider: string[]) => void) {
    if (writingPreviewTable) return
    writingPreviewTable = true
    const lines = dom.editor.value.split('\n')
    const table = findMarkdownTables(dom.editor.value)[tableIndex]
    if (!table) {
      writingPreviewTable = false
      return
    }
    try {
      const rows = table.rows.map((row) => [...row])
      const divider = [...table.divider]
      mutate(rows, divider)
      const width = Math.max(...rows.map((row) => row.length), divider.length)
      rows.forEach((row) => { while (row.length < width) row.push('') })
      while (divider.length < width) divider.push('---')
      const format = (row: string[]) => `| ${row.map(tableCellMarkdown).join(' | ')} |`
      const nextTable = [format(rows[0]), format(divider), ...rows.slice(1).map(format)]
      lines.splice(table.start, table.end - table.start + 1, ...nextTable)
      const next = lines.join('\n')
      if (next === dom.editor.value) return
      recordUndoState()
      dom.editor.value = next
      deps.setMarkdownState(next)
      deps.renderPreview(next, { immediate: true })
      deps.updateCount()
      deps.schedulePersist()
      deps.scheduleOutlineRefresh()
      if (deps.isFindOpen()) deps.scheduleFindRefresh()
    } finally {
      writingPreviewTable = false
    }
  }

  function createTableControlButton(label: string, iconPath: string) {
    const button = document.createElement('button')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    button.type = 'button'
    button.className = 'table-edge-btn'
    button.title = label
    button.setAttribute('aria-label', label)
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    path.setAttribute('d', iconPath)
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke', 'currentColor')
    path.setAttribute('stroke-width', '2')
    path.setAttribute('stroke-linecap', 'round')
    svg.append(path)
    button.append(svg)
    return button
  }

  function enhancePreviewTable(table: HTMLTableElement, tableIndex: number) {
    const wrapper = document.createElement('div')
    wrapper.className = 'preview-table-editor'
    table.before(wrapper)
    wrapper.append(table)

    const cells = table.querySelectorAll<HTMLTableCellElement>('th, td')
    // 大表格不挂逐格编辑监听，避免滚到密集表格时主线程卡死；仍保留只读预览
    const largeTable = cells.length > 120 || table.rows.length > 40
    if (largeTable) {
      wrapper.classList.add('is-readonly-table')
      return
    }

    cells.forEach((cell) => {
      const row = (cell.closest('tr') as HTMLTableRowElement | null)?.rowIndex ?? 0
      const column = cell.cellIndex
      cell.contentEditable = 'plaintext-only'
      cell.spellcheck = false
      cell.addEventListener('focus', () => { cell.dataset.beforeEdit = cell.textContent || '' })
      cell.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          cell.blur()
        }
        if (event.key === 'Escape') {
          cell.textContent = cell.dataset.beforeEdit || ''
          cell.blur()
        }
      })
      cell.addEventListener('blur', () => {
        const beforeEdit = cell.dataset.beforeEdit
        delete cell.dataset.beforeEdit
        if (beforeEdit === undefined) return
        const value = (cell.textContent || '').replace(/\s+/g, ' ').trim()
        if (value !== beforeEdit) {
          writeMarkdownTable(tableIndex, (rows) => { rows[row][column] = value })
        }
      })
    })

    const rowEdge = document.createElement('div')
    const columnEdge = document.createElement('div')
    const addRow = createTableControlButton('在表格末尾新增一行', 'M12 5v14M5 12h14')
    const removeRow = createTableControlButton('删除表格最后一行', 'M5 12h14')
    const addColumn = createTableControlButton('在表格右侧新增一列', 'M12 5v14M5 12h14')
    const removeColumn = createTableControlButton('删除表格最后一列', 'M5 12h14')
    rowEdge.className = 'table-edge table-row-edge'
    columnEdge.className = 'table-edge table-column-edge'
    removeRow.disabled = (table.tBodies[0]?.rows.length ?? 0) === 0
    removeColumn.disabled = (table.rows[0]?.cells.length ?? 0) <= 2
    rowEdge.append(addRow, removeRow)
    columnEdge.append(addColumn, removeColumn)
    wrapper.append(rowEdge, columnEdge)

    addRow.addEventListener('click', () => {
      writeMarkdownTable(tableIndex, (rows) => rows.push(Array(rows[0].length).fill('')))
    })
    removeRow.addEventListener('click', () => {
      writeMarkdownTable(tableIndex, (rows) => { rows.pop() })
    })
    addColumn.addEventListener('click', () => {
      writeMarkdownTable(tableIndex, (rows, divider) => {
        rows.forEach((row, index) => row.push(index === 0 ? '列名' : ''))
        divider.push('---')
      })
    })
    removeColumn.addEventListener('click', () => {
      writeMarkdownTable(tableIndex, (rows, divider) => {
        rows.forEach((row) => row.pop())
        divider.pop()
      })
    })
  }

  function restoreContextSelection() {
    if (!contextSelection) return
    const start = Math.min(contextSelection.start, dom.editor.value.length)
    const end = Math.min(contextSelection.end, dom.editor.value.length)
    dom.editor.focus()
    dom.editor.setSelectionRange(start, end)
  }

  function closeEditorContextMenu() {
    dom.editorContextMenu.hidden = true
    dom.editorContextMenu.classList.remove('opens-left')
    dom.contextSubmenuTriggers.forEach((trigger) => {
      trigger.parentElement?.classList.remove('open')
      trigger.setAttribute('aria-expanded', 'false')
    })
    contextSelection = null
  }

  function openContextSubmenu(trigger: HTMLButtonElement) {
    dom.contextSubmenuTriggers.forEach((item) => {
      const open = item === trigger
      item.parentElement?.classList.toggle('open', open)
      item.setAttribute('aria-expanded', String(open))
    })

    const submenu = trigger.parentElement?.querySelector<HTMLElement>('.editor-context-submenu')
    if (!submenu) return
    submenu.style.top = '-6px'
    const inset = 8
    let top = -6
    let bounds = submenu.getBoundingClientRect()
    if (bounds.bottom > window.innerHeight - inset) {
      top -= bounds.bottom - (window.innerHeight - inset)
      submenu.style.top = `${top}px`
      bounds = submenu.getBoundingClientRect()
    }
    if (bounds.top < inset) submenu.style.top = `${top + inset - bounds.top}px`
  }

  function openEditorContextMenu(event: MouseEvent) {
    deps.closeSidebarContextMenu()
    const currentSelection = {
      start: dom.editor.selectionStart ?? 0,
      end: dom.editor.selectionEnd ?? 0,
    }
    contextSelection = pendingContextSelection
      ?? (currentSelection.start !== currentSelection.end ? currentSelection : lastNonEmptySelection)
      ?? currentSelection
    pendingContextSelection = null
    lastNonEmptySelection = null
    dom.editorContextMenu.hidden = false
    const width = dom.editorContextMenu.offsetWidth
    const height = dom.editorContextMenu.offsetHeight
    const left = Math.min(event.clientX, window.innerWidth - width - 8)
    const top = Math.min(event.clientY, window.innerHeight - height - 8)
    dom.editorContextMenu.style.left = `${Math.max(8, left)}px`
    dom.editorContextMenu.style.top = `${Math.max(8, top)}px`
    dom.editorContextMenu.classList.toggle('opens-left', left + width * 2 + 12 > window.innerWidth)
    dom.editorContextMenu.querySelector<HTMLButtonElement>('[data-context-action="copy"]')?.focus({ preventScroll: true })
  }

  async function copyEditorSelection() {
    const { text, start, end } = getSelection()
    const value = text.slice(start, end) || text
    if (!value) {
      deps.showToast('没有可复制的内容', 'info')
      return
    }
    await navigator.clipboard.writeText(value)
    deps.showToast('已复制', 'success')
  }

  async function pasteIntoEditor() {
    if (deps.isSourceModeActive()) {
      deps.showToast('当前为 Word/Excel 原文展示，不可粘贴编辑', 'info')
      return
    }
    const value = await navigator.clipboard.readText()
    if (!value) return
    insertBlock(value)
    deps.showToast('已粘贴', 'success')
  }

  function clearEditor() {
    const hadContent = Boolean(dom.editor.value) || deps.hasSourceDocument() || Boolean(deps.getCurrentFile())
    if (!hadContent) {
      deps.syncWindowDocumentTitle()
      deps.showToast('内容已经是空的', 'info')
      return
    }
    deps.closeCurrentDocument({ status: '已清空' })
    void deps.renderWorkspaceTree()
    deps.showToast('已清空', 'info')
  }

  async function copyPreviewText() {
    const value = dom.rawOutput.hidden ? dom.preview.innerText.trim() : dom.rawOutput.textContent || ''
    if (!value) {
      deps.showToast('没有可复制的输出内容', 'info')
      return
    }
    await navigator.clipboard.writeText(value)
    deps.showToast('已复制输出内容', 'success')
  }

  function describeJsonParseError(error: unknown, source: string) {
    return describeJsonParseErrorText(error, source, errMsg)
  }

  function formatJsonCodeBlock() {
    const { text, start, end } = getSelection()
    const openingFence = text.lastIndexOf('```', start)
    const openingLineEnd = openingFence === -1 ? -1 : text.indexOf('\n', openingFence)
    if (openingLineEnd === -1 || !isJsonLanguage(text.slice(openingFence + 3, openingLineEnd).trim().toLowerCase())) {
      deps.showToast('请将光标放在 JSON 代码块内', 'info')
      return
    }

    const contentStart = openingLineEnd + 1
    const closingFence = text.indexOf('\n```', contentStart)
    if (closingFence === -1 || start < contentStart || end > closingFence) {
      deps.showToast('请将光标放在 JSON 代码块内', 'info')
      return
    }

    try {
      const formatted = JSON.stringify(JSON.parse(text.slice(contentStart, closingFence)), null, 2)
      const next = text.slice(0, contentStart) + formatted + text.slice(closingFence)
      applyEdit(next, contentStart, contentStart + formatted.length)
      deps.showToast('JSON 已格式化', 'success')
    } catch (error) {
      deps.showToast(describeJsonParseError(error, text.slice(contentStart, closingFence)), 'error')
    }
  }

  function setup() {
    document.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => handleToolbar(btn.dataset.action!))
    })

    dom.editor.addEventListener('beforeinput', (event) => {
      if (!event.inputType.startsWith('history')) recordUndoState()
    })
    dom.editor.addEventListener('input', () => {
      lastNonEmptySelection = null
      deps.renderOnly()
    })
    dom.editor.addEventListener('select', () => {
      const start = dom.editor.selectionStart ?? 0
      const end = dom.editor.selectionEnd ?? 0
      if (start !== end) lastNonEmptySelection = { start, end }
    })
    dom.editor.addEventListener('pointerdown', (event) => {
      if (event.button !== 2) {
        lastNonEmptySelection = null
        return
      }
      pendingContextSelection = {
        start: dom.editor.selectionStart ?? 0,
        end: dom.editor.selectionEnd ?? 0,
      }
    })
    dom.editor.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      openEditorContextMenu(event)
    })

    dom.contextSubmenuTriggers.forEach((trigger) => {
      const wrapper = trigger.parentElement!
      wrapper.addEventListener('pointerenter', () => openContextSubmenu(trigger))
      wrapper.addEventListener('pointerleave', () => {
        wrapper.classList.remove('open')
        trigger.setAttribute('aria-expanded', 'false')
      })
      trigger.addEventListener('click', () => openContextSubmenu(trigger))
      trigger.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowRight') return
        event.preventDefault()
        openContextSubmenu(trigger)
        wrapper.querySelector<HTMLButtonElement>('.editor-context-submenu button')?.focus()
      })
    })

    dom.editorContextMenu.addEventListener('click', async (event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('[data-context-submenu]')) return

      const language = target.closest<HTMLButtonElement>('[data-context-code]')?.dataset.contextCode
      const action = target.closest<HTMLButtonElement>('[data-context-action]')?.dataset.contextAction
      if (!language && !action) return

      restoreContextSelection()
      try {
        if (language) insertCodeBlock(language)
        else if (action === 'copy') await copyEditorSelection()
        else if (action === 'paste') await pasteIntoEditor()
        else if (action === 'format-json') formatJsonCodeBlock()
        else if (action === 'image') await deps.insertImage()
        else if (action === 'table' || action === 'quote') handleToolbar(action)
      } catch (err) {
        deps.showToast(`操作失败：${errMsg(err)}`, 'error')
      }
      closeEditorContextMenu()
    })

    document.addEventListener('pointerdown', (event) => {
      if (!dom.editorContextMenu.hidden && !dom.editorContextMenu.contains(event.target as Node)) {
        closeEditorContextMenu()
      }
    })
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !dom.editorContextMenu.hidden) closeEditorContextMenu()
    })
    window.addEventListener('resize', closeEditorContextMenu)
    dom.editor.addEventListener('scroll', closeEditorContextMenu)

    dom.preview.addEventListener('click', async (e) => {
      const target = e.target
      if (!(target instanceof Element)) return
      const button = target.closest<HTMLButtonElement>('.code-copy-btn')
      if (!button || !dom.preview.contains(button)) return
      const code = button.closest('.code-block')?.querySelector('code')
      if (!code) return
      try {
        await navigator.clipboard.writeText(codeBlockText(code))
        setCodeCopyButtonState(button, true)
        deps.showToast('已复制代码', 'success')
        setTimeout(() => { setCodeCopyButtonState(button) }, 1600)
      } catch (err) {
        deps.showToast(`复制失败：${errMsg(err)}`, 'error')
      }
    })

    dom.preview.addEventListener('dblclick', (e) => {
      const target = e.target
      if (!(target instanceof Element)) return
      const cell = target.closest<HTMLTableCellElement>('th, td')
      if (!cell || !dom.preview.contains(cell)) return
      const selection = window.getSelection()
      if (!selection) return
      const range = document.createRange()
      range.selectNodeContents(cell)
      selection.removeAllRanges()
      selection.addRange(range)
    })
  }

  return {
    getSelection,
    applyEdit,
    wrapSelection,
    prefixLines,
    insertBlock,
    insertCodeBlock,
    indentOrInsert,
    outdentSelection,
    continueMarkdownStructure,
    recordUndoState,
    undoMarkdown,
    handleToolbar,
    enhancePreviewTable,
    closeEditorContextMenu,
    copyEditorSelection,
    pasteIntoEditor,
    clearEditor,
    copyPreviewText,
    setup,
  }
}
