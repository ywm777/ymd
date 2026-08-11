/**
 * 桌面（Tauri）构建替换 `convert.ts`：业务转换已走 Rust，
 * 避免打包 mammoth / xlsx / docx。若误调到此模块则明确报错。
 */

function desktopOnlyError(api: string): never {
  throw new Error(
    `桌面版不提供前端 ${api}，请使用原生引擎（native-engine）。若看到此错误，请反馈。`,
  )
}

export async function docxToHtml(_arrayBuffer: ArrayBuffer): Promise<string> {
  desktopOnlyError('docxToHtml')
}

export async function docxToMarkdown(_arrayBuffer: ArrayBuffer): Promise<string> {
  desktopOnlyError('docxToMarkdown')
}

export async function docxToSourceAndMarkdown(
  _arrayBuffer: ArrayBuffer,
): Promise<{ html: string; markdown: string }> {
  desktopOnlyError('docxToSourceAndMarkdown')
}

export function xlsxToHtml(_arrayBuffer: ArrayBuffer): string {
  desktopOnlyError('xlsxToHtml')
}

export function xlsxToMarkdown(_arrayBuffer: ArrayBuffer): string {
  desktopOnlyError('xlsxToMarkdown')
}

export function xlsxToSourceAndMarkdown(
  _arrayBuffer: ArrayBuffer,
): { html: string; markdown: string } {
  desktopOnlyError('xlsxToSourceAndMarkdown')
}

export async function markdownToDocxBlob(_markdown: string): Promise<Blob> {
  desktopOnlyError('markdownToDocxBlob')
}
