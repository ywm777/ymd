/** 主窗口尺寸 / 位置：按屏幕适配默认值，并记住上次关闭状态 */

export const WINDOW_GEOMETRY_KEY = 'markflow:windowGeometry'

/** 设计默认（大屏）；小屏会按工作区比例缩小 */
export const PREFERRED_WINDOW_WIDTH = 1380
export const PREFERRED_WINDOW_HEIGHT = 860
export const DESIGN_MIN_WIDTH = 960
export const DESIGN_MIN_HEIGHT = 640

export type WindowGeometry = {
  width: number
  height: number
  x: number
  y: number
  maximized: boolean
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

export function loadWindowGeometry(): WindowGeometry | null {
  try {
    const raw = localStorage.getItem(WINDOW_GEOMETRY_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as Partial<WindowGeometry>
    if (
      typeof data.width !== 'number'
      || typeof data.height !== 'number'
      || !Number.isFinite(data.width)
      || !Number.isFinite(data.height)
    ) {
      return null
    }
    return {
      width: data.width,
      height: data.height,
      x: typeof data.x === 'number' && Number.isFinite(data.x) ? data.x : 0,
      y: typeof data.y === 'number' && Number.isFinite(data.y) ? data.y : 0,
      maximized: data.maximized === true,
    }
  } catch {
    return null
  }
}

export function saveWindowGeometry(geometry: WindowGeometry) {
  try {
    localStorage.setItem(WINDOW_GEOMETRY_KEY, JSON.stringify(geometry))
  } catch {
    // 隐私模式等
  }
}

export type WorkArea = {
  width: number
  height: number
  x: number
  y: number
}

/** 根据显示器工作区计算合适的默认窗口大小（逻辑像素） */
export function computeAdaptiveSize(work: WorkArea): {
  width: number
  height: number
  minWidth: number
  minHeight: number
} {
  const margin = 32
  const availW = Math.max(360, work.width - margin)
  const availH = Math.max(280, work.height - margin)

  // 小屏下调最小尺寸，避免窗口比屏幕还大
  const minWidth = Math.min(DESIGN_MIN_WIDTH, availW)
  const minHeight = Math.min(DESIGN_MIN_HEIGHT, availH)

  // 约占可用区域 88%，且不超过设计偏好尺寸
  const width = clamp(
    Math.round(Math.min(PREFERRED_WINDOW_WIDTH, availW * 0.88)),
    minWidth,
    availW,
  )
  const height = clamp(
    Math.round(Math.min(PREFERRED_WINDOW_HEIGHT, availH * 0.88)),
    minHeight,
    availH,
  )

  return { width, height, minWidth, minHeight }
}

/** 把保存的尺寸限制在当前工作区内 */
export function clampGeometryToWorkArea(
  geometry: WindowGeometry,
  work: WorkArea,
  minWidth: number,
  minHeight: number,
): WindowGeometry {
  const margin = 16
  const maxW = Math.max(minWidth, work.width - margin)
  const maxH = Math.max(minHeight, work.height - margin)
  const width = clamp(Math.round(geometry.width), minWidth, maxW)
  const height = clamp(Math.round(geometry.height), minHeight, maxH)

  // 保证标题栏仍有一部分在屏幕内，便于拖回
  const minVisible = 48
  const maxX = work.x + work.width - minVisible
  const maxY = work.y + work.height - minVisible
  const minX = work.x + minVisible - width
  const minY = work.y
  const x = clamp(Math.round(geometry.x), minX, maxX)
  const y = clamp(Math.round(geometry.y), minY, maxY)

  return {
    width,
    height,
    x,
    y,
    maximized: geometry.maximized,
  }
}

/** 默认居中位置 */
export function centerInWorkArea(
  width: number,
  height: number,
  work: WorkArea,
): { x: number; y: number } {
  return {
    x: Math.round(work.x + (work.width - width) / 2),
    y: Math.round(work.y + (work.height - height) / 2),
  }
}
