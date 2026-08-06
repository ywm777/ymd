/** 轻量事件总线：解耦 feature 间环依赖 */

export type AppEventMap = {
  'document:changed': { text: string; immediate?: boolean }
  'document:closed': undefined
  'source-mode:changed': { active: boolean }
  'workspace:changed': undefined
}

type Handler<T> = (payload: T) => void

export type AppEvents = {
  on: <K extends keyof AppEventMap>(
    type: K,
    handler: Handler<AppEventMap[K]>,
  ) => () => void
  emit: <K extends keyof AppEventMap>(
    type: K,
    ...args: AppEventMap[K] extends undefined ? [] : [AppEventMap[K]]
  ) => void
}

export function createAppEvents(): AppEvents {
  const listeners = new Map<string, Set<Handler<unknown>>>()

  function on<K extends keyof AppEventMap>(type: K, handler: Handler<AppEventMap[K]>) {
    let set = listeners.get(type)
    if (!set) {
      set = new Set()
      listeners.set(type, set)
    }
    set.add(handler as Handler<unknown>)
    return () => {
      set!.delete(handler as Handler<unknown>)
    }
  }

  function emit<K extends keyof AppEventMap>(
    type: K,
    ...args: AppEventMap[K] extends undefined ? [] : [AppEventMap[K]]
  ) {
    const set = listeners.get(type)
    if (!set) return
    const payload = (args[0] ?? undefined) as AppEventMap[K]
    for (const handler of set) {
      handler(payload)
    }
  }

  return { on, emit }
}
