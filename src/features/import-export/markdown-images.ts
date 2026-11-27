/** 图片导出独立流水线：全部准备成功才允许调用方提交 Markdown。 */
import {
  isLocalImageSource,
  isSyntheticImageSource,
  listMarkdownImageSources,
  rewriteMarkdownImageSources,
} from '../../core/markdown-image-policy.ts'

export type ImageExportMode = 'original' | 'base64' | 'folder'
export type ImageExportResult = { markdown: string; imageCount: number; linkedCount: number }
export type ImageExportIo = {
  resolveDataUrl: (source: string) => Promise<string>
  ensureDir: (path: string) => Promise<void>
  writeBytes: (path: string, bytes: Uint8Array) => Promise<void>
  progress?: (completed: number, total: number) => void
}

export class ImageExportError extends Error {
  readonly completed: number
  readonly failures: { source: string; reason: string }[]
  constructor(completed: number, failures: { source: string; reason: string }[]) {
    const detail = failures.slice(0, 2).map(({ source, reason }) =>
      `${source.startsWith('data:') ? '内嵌图片' : source.slice(0, 100)}：${reason}`).join('；')
    super(`图片处理完成 ${completed} 张，失败 ${failures.length} 张；未写入 Markdown。${detail}`)
    this.name = 'ImageExportError'
    this.completed = completed
    this.failures = failures
  }
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return `data:${mime};base64,${btoa(binary)}`
}

function decodeImage(source: string): { bytes: Uint8Array; mime: string; extension: string } {
  const match = /^data:(image\/[\w.+-]+)(?:;charset=[^;,]+)?;base64,([\s\S]+)$/i.exec(source)
  if (!match) throw new Error('图片不是有效的 Base64 图像')
  const extensions: Record<string, string> = {
    png: 'png', jpeg: 'jpg', jpg: 'jpg', gif: 'gif', webp: 'webp', bmp: 'bmp',
    'svg+xml': 'svg', avif: 'avif', 'x-icon': 'ico', tiff: 'tiff',
  }
  const mime = match[1].toLowerCase()
  const extension = extensions[mime.slice(6)]
  if (!extension) throw new Error(`不支持的图片类型：${mime}`)
  const binary = atob(match[2].replace(/\s/g, ''))
  if (!binary.length) throw new Error('图片为空')
  return { bytes: Uint8Array.from(binary, (character) => character.charCodeAt(0)), mime, extension }
}

export async function materializeMarkdownImages(
  markdown: string,
  target: string,
  mode: ImageExportMode,
  io: ImageExportIo,
): Promise<ImageExportResult> {
  const sources = listMarkdownImageSources(markdown)
  if (mode === 'original') {
    const embedded = sources.filter((source) => /^data:image\//i.test(source)).length
    return { markdown, imageCount: embedded, linkedCount: sources.length - embedded }
  }
  // 网络引用保留，不擅自联网下载；blob 和无法识别的本地来源必须报错。
  const managed = sources.filter((source) => !/^https?:/i.test(source))
  const failures: { source: string; reason: string }[] = []
  const prepared = new Map<string, ReturnType<typeof decodeImage>>()
  let cursor = 0
  let completed = 0
  await Promise.all(Array.from({ length: Math.min(6, managed.length) }, async () => {
    while (cursor < managed.length) {
      const source = managed[cursor++]
      try {
        const data = /^data:/i.test(source) ? source
          : isLocalImageSource(source) || isSyntheticImageSource(source)
            ? await io.resolveDataUrl(source)
            : ''
        prepared.set(source, decodeImage(data))
      } catch (error) {
        failures.push({ source, reason: error instanceof Error ? error.message : String(error) })
      } finally {
        io.progress?.(++completed, managed.length)
      }
    }
  }))
  if (failures.length) throw new ImageExportError(prepared.size, failures)

  const replacements = new Map<string, string>()
  if (mode === 'base64') {
    for (const [source, image] of prepared) replacements.set(source, bytesToDataUrl(image.bytes, image.mime))
  } else if (prepared.size) {
    const slash = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'))
    const parent = slash < 0 ? '.' : target.slice(0, slash)
    const name = target.slice(slash + 1).replace(/\.[^.]+$/, '') || 'document'
    const directory = `${name}_images`
    const path = `${parent}/${directory}`
    try {
      await io.ensureDir(path)
    } catch (error) {
      throw new ImageExportError(0, managed.map((source) => ({ source, reason: `无法创建图片目录：${String(error)}` })))
    }
    // 内容寻址文件名：重试可复用，不覆盖旧导出中不同内容的 image0 等图片。
    const written = new Set<string>()
    for (const [source, image] of prepared) {
      try {
        const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(image.bytes))
        const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
        const filename = `${hash}.${image.extension}`
        if (!written.has(filename)) {
          await io.writeBytes(`${path}/${filename}`, image.bytes)
          written.add(filename)
        }
        replacements.set(source, `${encodeURIComponent(directory)}/${filename}`)
      } catch (error) {
        failures.push({ source, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    if (failures.length) throw new ImageExportError(replacements.size, failures)
  }
  return {
    markdown: rewriteMarkdownImageSources(markdown, replacements),
    imageCount: replacements.size,
    linkedCount: sources.length - managed.length,
  }
}
