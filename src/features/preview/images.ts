/** 预览区相对路径图片解析辅助（纯函数） */

export function isRelativeImageSource(source: string) {
  return source.length > 0 && !/^(?:[a-z]+:|\/|#)/i.test(source)
}

export function imageMimeType(source: string) {
  const extension = source.split('?')[0].split('.').at(-1)?.toLowerCase()
  return (
    {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      gif: 'image/gif',
      webp: 'image/webp',
      bmp: 'image/bmp',
      svg: 'image/svg+xml',
    } as Record<string, string>
  )[extension || ''] || 'application/octet-stream'
}
