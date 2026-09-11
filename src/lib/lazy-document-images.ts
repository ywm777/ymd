import type { EmbeddedDocumentImage } from '../core/document'

type LazyImageState = {
  observer: IntersectionObserver | null
  generation: number
}

const states = new WeakMap<ParentNode, LazyImageState>()

function revealImage(image: HTMLImageElement, dataUrl: string) {
  if (image.src === dataUrl) return
  image.loading = 'lazy'
  image.decoding = 'async'
  image.alt = image.alt || '文档图片'
  const finish = () => image.classList.remove('is-image-loading')
  image.addEventListener('load', finish, { once: true })
  image.addEventListener('error', finish, { once: true })
  image.src = dataUrl
}

/**
 * anydoc 可能一次返回数百张图。这里只在图片接近可视区时设置 data URL，
 * 避免切换视图时同时解码所有图片卡住 WebView。
 */
export function hydrateDocumentImagesLazily(
  container: ParentNode,
  scrollRoot: Element | null,
  images: EmbeddedDocumentImage[],
) {
  const previous = states.get(container)
  previous?.observer?.disconnect()
  const generation = (previous?.generation ?? 0) + 1
  const state: LazyImageState = { observer: null, generation }
  states.set(container, state)

  const byIndex = new Map(images.map((item) => [item.index, item.dataUrl]))
  const pending = new Map<HTMLImageElement, string>()
  container
    .querySelectorAll<HTMLImageElement>('img[data-mf-rel^="document-image-"]')
    .forEach((image) => {
      const match = (image.dataset.mfRel || '').match(/^document-image-(\d+)$/)
      const dataUrl = match ? byIndex.get(Number(match[1])) : null
      if (image.getAttribute('src')?.startsWith('data:')) {
        image.classList.remove('is-image-loading')
        return
      }
      image.removeAttribute('src')
      image.classList.add('is-image-loading')
      if (dataUrl) pending.set(image, dataUrl)
    })

  if (!pending.size) return

  if (typeof IntersectionObserver === 'function') {
    const observer = new IntersectionObserver(
      (entries) => {
        if (states.get(container)?.generation !== generation) {
          observer.disconnect()
          return
        }
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const image = entry.target as HTMLImageElement
          const dataUrl = pending.get(image)
          observer.unobserve(image)
          pending.delete(image)
          if (dataUrl) revealImage(image, dataUrl)
        }
      },
      { root: scrollRoot, rootMargin: '900px 0px', threshold: 0.01 },
    )
    state.observer = observer
    pending.forEach((_url, image) => observer.observe(image))
    return
  }

  // WebView2 支持 IntersectionObserver；此分支仅作兼容降级，每帧最多解码 2 张。
  const queue = [...pending]
  const flush = () => {
    if (states.get(container)?.generation !== generation) return
    for (let count = 0; count < 2 && queue.length; count += 1) {
      const [image, dataUrl] = queue.shift()!
      revealImage(image, dataUrl)
    }
    if (queue.length) requestAnimationFrame(flush)
  }
  requestAnimationFrame(flush)
}

export function clearLazyDocumentImages(container: ParentNode) {
  states.get(container)?.observer?.disconnect()
  states.delete(container)
}
