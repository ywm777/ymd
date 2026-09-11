/** Markdown 图片目标提取与定向改写（不触碰普通链接或图片标题）。 */

const IMAGE_SOURCE_PATTERN = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|((?:\\.|[^\s()\\]+|\([^()]*\))+))(?=\s*(?:["'][^"']*["'])?\s*\))/g

export function listMarkdownImageSources(markdown: string): string[] {
  const sources = new Set<string>()
  for (const match of markdown.matchAll(IMAGE_SOURCE_PATTERN)) {
    const source = match[1] || match[2]
    if (source) sources.add(source)
  }
  return [...sources]
}

export function rewriteMarkdownImageSources(
  markdown: string,
  replacements: ReadonlyMap<string, string>,
): string {
  return markdown.replace(IMAGE_SOURCE_PATTERN, (prefix, angled: string | undefined, bare: string | undefined) => {
    const source = angled || bare
    if (!source) return prefix
    const replacement = replacements.get(source)
    return replacement ? prefix.replace(source, replacement) : prefix
  })
}

export function isSyntheticImageSource(source: string): boolean {
  return /^(?:word|excel|document)-image(?:-\d+)?$/i.test(source.trim())
}

export function isLocalImageSource(source: string): boolean {
  const value = source.trim()
  if (!value || isSyntheticImageSource(value)) return false
  return !/^(?:https?:|data:|blob:|file:|mailto:|#)/i.test(value)
}
