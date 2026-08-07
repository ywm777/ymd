/** 文档身份：正文、绑定路径、草稿名、Office 源态（领域状态；撤销由编辑器 history 负责） */

export type SourceDocumentKind = 'docx' | 'xlsx'

export interface SourceDocument {
  kind: SourceDocumentKind
  name: string
  path: string | null
  html: string
}

export const DEFAULT_DRAFT_FILE_NAME = '新建文件'

export function normalizeDraftFileName(value: string): string {
  const normalized = value
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/[. ]+$/g, '')
    .slice(0, 120)
  return normalized || DEFAULT_DRAFT_FILE_NAME
}

export function draftSaveFileName(draftFileName: string): string {
  return /\.md$/i.test(draftFileName) ? draftFileName : `${draftFileName}.md`
}

export function sourceKindLabel(kind: SourceDocumentKind): string {
  return kind === 'docx' ? 'Word' : 'Excel'
}

/**
 * 文档状态单一所有者。
 * UI 副作用（预览/大纲/写盘）由外部 hooks 注入，避免 core 依赖 DOM。
 */
export class DocumentModel {
  text = ''
  currentFile: string | null = null
  draftFileName = DEFAULT_DRAFT_FILE_NAME
  sourceDocument: SourceDocument | null = null

  get isSourceMode(): boolean {
    return this.sourceDocument != null
  }

  get hasBoundPath(): boolean {
    return this.currentFile != null
  }

  normalizeAndSetDraftName(value: string): string {
    this.draftFileName = normalizeDraftFileName(value) || DEFAULT_DRAFT_FILE_NAME
    return this.draftFileName
  }

  resetDraftName() {
    this.draftFileName = DEFAULT_DRAFT_FILE_NAME
  }

  setSourceDocument(doc: SourceDocument | null) {
    this.sourceDocument = doc
  }

  clearSourceDocument() {
    this.sourceDocument = null
  }

  /**
   * 绑定/解绑本地 md 路径（不负责写盘 timer / 预览缓存，由调用方处理）。
   */
  bindFile(path: string | null) {
    this.currentFile = path
    if (!path) {
      this.draftFileName = DEFAULT_DRAFT_FILE_NAME
    }
  }
}
