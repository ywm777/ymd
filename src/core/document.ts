/** 文档身份：正文、绑定路径、草稿名、Office 源态（领域状态；撤销由编辑器 history 负责） */

export type SourceDocumentKind = 'docx' | 'xlsx' | 'document'

export interface EmbeddedDocumentImage {
  index: number
  dataUrl: string
}

export interface SourceDocument {
  kind: SourceDocumentKind
  name: string
  path: string | null
  html: string
  embeddedImages?: EmbeddedDocumentImage[]
  embeddedImageCount?: number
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
  if (kind === 'docx') return 'Word'
  if (kind === 'xlsx') return 'Excel'
  return '文档'
}

/**
 * 文档会话模式（身份态，不含 UI 布局）。
 *
 * 状态迁移（最小集）：
 * ```
 * Empty ──输入/打开 md/恢复草稿──► MarkdownEditing
 * Empty ──导入 Office───────────► OfficeSource
 * OfficeSource ──转 MD──────────► MarkdownEditing
 * * ──关闭──────────────────────► Empty
 * MarkdownEditing ──打开其他────► MarkdownEditing | OfficeSource
 * ```
 */
export type DocumentMode = 'empty' | 'markdown-editing' | 'office-source'

/**
 * 文档状态单一所有者。
 * UI 副作用（预览/大纲/写盘）由外部 hooks 注入，避免 core 依赖 DOM。
 *
 * 脏标记语义：
 * - 已绑定路径：相对磁盘 baseline（`diskBaselineText`）是否变化
 * - 未绑定路径：相对空串 / 是否有实质正文（草稿）
 */
export class DocumentModel {
  text = ''
  currentFile: string | null = null
  draftFileName = DEFAULT_DRAFT_FILE_NAME
  sourceDocument: SourceDocument | null = null
  /**
   * 最近一次与磁盘一致的正文；`currentFile != null` 时有效。
   * `null` 表示尚无 baseline（未绑定或已解绑）。
   */
  diskBaselineText: string | null = null
  /** 与 `diskBaselineText` 对应的路径，防止切文件后误判 */
  diskBaselinePath: string | null = null

  get isSourceMode(): boolean {
    return this.sourceDocument != null
  }

  get hasBoundPath(): boolean {
    return this.currentFile != null
  }

  /** 当前文档模式（供 UI / 测试 / 状态栏） */
  get mode(): DocumentMode {
    if (this.sourceDocument) return 'office-source'
    if (this.currentFile || this.text.trim().length > 0) return 'markdown-editing'
    return 'empty'
  }

  /**
   * 相对磁盘是否未保存。
   * - Office 原文态：不写 md 盘，视为不脏（转换前无 md 保存语义）
   * - 已绑定路径：正文 ≠ baseline
   * - 未绑定：有非空正文则视为有未落盘草稿
   */
  isDirty(editorText?: string): boolean {
    if (this.sourceDocument) return false
    const text = editorText ?? this.text
    if (this.currentFile) {
      if (this.diskBaselinePath !== this.currentFile) return true
      if (this.diskBaselineText == null) return true
      return text !== this.diskBaselineText
    }
    return text.trim().length > 0
  }

  markDiskBaseline(path: string | null, content?: string) {
    this.diskBaselinePath = path
    this.diskBaselineText = path == null ? null : (content ?? this.text)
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
      this.markDiskBaseline(null)
    }
  }
}
