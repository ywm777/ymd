const STORAGE_KEY = 'markflow-reading-positions'
const MAX_DOCUMENTS = 100

type Surface = 'editor' | 'preview' | 'source'
type Position = Partial<Record<Surface, number>>
type Entry = [string, Position]

function readEntries(): Entry[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(value)
      ? value.filter((entry): entry is Entry =>
        Array.isArray(entry) && typeof entry[0] === 'string'
        && entry[1] != null && typeof entry[1] === 'object')
      : []
  } catch {
    return []
  }
}

export function createReadingPosition(elements: Record<Surface, HTMLElement>) {
  const surfaces = Object.keys(elements) as Surface[]
  let active: { key: string; position: Position; pending: Set<Surface>; ready: boolean } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  function flush() {
    if (timer === undefined || !active) return
    clearTimeout(timer)
    timer = undefined
    try {
      const entries: Entry[] = [[active.key, active.position], ...readEntries().filter(([key]) => key !== active?.key)]
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_DOCUMENTS)))
    } catch {
      // Reading position is optional when storage is unavailable.
    }
  }

  function restoreVisible() {
    if (!active?.ready) return
    for (const surface of active.pending) {
      const el = elements[surface]
      if (el.clientHeight === 0) continue
      const offset = active.position[surface]
      el.scrollTop = typeof offset === 'number' && Number.isFinite(offset) ? Math.max(0, offset) : 0
      active.pending.delete(surface)
    }
  }

  const observer = new ResizeObserver(restoreVisible)
  for (const surface of surfaces) {
    const el = elements[surface]
    observer.observe(el)
    el.addEventListener('scroll', () => {
      if (!active?.ready || active.pending.has(surface) || el.clientHeight === 0) return
      const offset = Math.max(0, el.scrollTop)
      if ((active.position[surface] ?? 0) === offset) return
      active.position[surface] = offset
      clearTimeout(timer)
      timer = setTimeout(flush, 250)
    }, { passive: true })
  }
  window.addEventListener('pagehide', flush)

  function pause() {
    flush()
    active = null
  }

  function begin(path: string | null, sourceMode: boolean) {
    pause()
    if (!path) return () => {}
    // Windows paths are case insensitive. Preserve case for Unix paths.
    const key = /^[a-z]:[\\/]|^\\\\/i.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path
    const record = {
      key,
      position: readEntries().find(([existing]) => existing === key)?.[1] ?? {},
      pending: new Set<Surface>([sourceMode ? 'source' : 'editor', 'preview']),
      ready: false,
    }
    active = record
    return () => {
      if (active !== record) return
      record.ready = true
      restoreVisible()
    }
  }

  return { begin, pause, flush }
}
