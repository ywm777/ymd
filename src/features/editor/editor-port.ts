/**
 * 编辑器端口：特性层唯一文本 I/O，屏蔽 textarea / CodeMirror 差异。
 */

export type EditorSelection = {
  start: number
  end: number
}

export type SetValueOptions = {
  /** 默认 preserve */
  scroll?: 'top' | 'preserve'
  /** 默认 preserve（若文档变短会钳制） */
  select?: 'start' | 'end' | 'preserve'
}

export type EditorCoords = {
  top: number
  left: number
  bottom: number
  right: number
}

export type EditorDisplayPreferences = {
  fontSize: number
  lineHeight: number
  showLineNumbers: boolean
  highlightActiveLine: boolean
  lineWrapping: boolean
  spellCheck: boolean
}

export type EditorPort = {
  /** 宿主根节点（可挂 class / id=editor） */
  readonly host: HTMLElement
  /** 实际滚动容器（CM 为 scrollDOM；textarea 为自身） */
  getScrollEl(): HTMLElement

  getValue(): string
  setValue(text: string, opts?: SetValueOptions): void

  getSelection(): EditorSelection
  setSelection(start: number, end: number, opts?: { focus?: boolean; scrollIntoView?: boolean }): void
  getSelectedText(): string

  focus(opts?: { preventScroll?: boolean }): void
  getScrollTop(): number
  setScrollTop(y: number): void
  getScrollLeft(): number
  setScrollLeft(x: number): void
  getClientHeight(): number
  getClientWidth(): number
  getScrollHeight(): number

  /** 文档偏移 → 视口坐标（相对滚动内容，不含 scrollTop 扣除时以实现为准；find 用） */
  coordsAt(offset: number): EditorCoords | null
  /** 把 offset 滚到视口约 30% 处 */
  scrollToOffset(offset: number): void

  /**
   * 当前滚动位置对应的文档偏移（可视区顶部附近）。
   * 用于块级映射同步；无精确实现时可回退 0。
   */
  offsetNearScrollTop(): number
  /**
   * 把文档偏移对齐到滚动容器顶部（可选块内比例 0–1）。
   * 用于预览→编辑映射同步。
   */
  scrollOffsetToTop(offset: number, fraction?: number): void

  /** 整篇替换并设置选区（工具栏 / 查找替换） */
  applyEdit(next: string, start: number, end: number): void

  /** 样式钩子：is-medium-doc / is-find-active */
  readonly classList: DOMTokenList

  onChange(cb: (text: string) => void): () => void
  onSelectionChange(cb: (sel: EditorSelection) => void): () => void
  onScroll(cb: () => void): () => void

  /** 计算样式来源节点（find mirror / lineHeight） */
  getStyleSourceEl(): HTMLElement

  /**
   * 查找高亮（CM Decoration）。matches 为文档偏移区间；
   * activeIndex 为当前匹配；大结果集会由实现侧裁剪可见附近。
   */
  setFindHighlights(
    matches: Array<{ start: number; end: number }>,
    activeIndex: number,
  ): void
  clearFindHighlights(): void

  /**
   * 大文档轻量模式：关闭行号/当前行高亮等装饰，降低滚动合成成本。
   */
  setLightChrome(enabled: boolean): void

  /** 用户可配置的编辑器显示选项；大文档轻量模式仍可临时覆盖装饰。 */
  setDisplayPreferences(preferences: EditorDisplayPreferences): void

  /** 是否可接收原生 DOM 事件代理（contextmenu 等挂在 host） */
  destroy(): void
}

export type EditorKeyHandlers = {
  onEnter?: () => boolean
  onTab?: (shift: boolean) => boolean
  onModI?: () => boolean
}
