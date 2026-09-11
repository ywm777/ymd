/** 主窗口尺寸 / 位置：按屏幕适配默认值，并记住上次关闭状态 */

export const WINDOW_GEOMETRY_KEY = 'markflow:windowGeometry'

/** 设计默认（大屏）；小屏会按工作区比例缩小 */
export const PREFERRED_WINDOW_WIDTH = 1100
export const PREFERRED_WINDOW_HEIGHT = 720
export const DESIGN_MIN_WIDTH = 800
export const DESIGN_MIN_HEIGHT = 560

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

/**
 * 把保存的尺寸限制在当前工作区内。
 * 与 Rust `window_geometry::clamp_geometry_to_work` 对齐：
 * - 标题栏必须在工作区内
 * - 至少约 40% 宽度可见（且不少于 160px）
 * - 若记忆坐标把窗口甩出屏外 → 居中，并取消 maximized
 */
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

  const rawX = Math.round(geometry.x)
  const rawY = Math.round(geometry.y)

  const fullyOff =
    rawX + width < work.x + 8
    || rawX > work.x + work.width - 8
    || rawY + height < work.y + 8
    || rawY > work.y + work.height - 8

  if (fullyOff) {
    return {
      width,
      height,
      x: Math.round(work.x + (work.width - width) / 2),
      y: Math.round(work.y + (work.height - height) / 2),
      maximized: false,
    }
  }

  // 可见宽度至少 40%（夹在 160–480），顶部必须在工作区内
  const minVisibleW = clamp(width * 0.4, 160, 480)
  const minVisibleH = 72
  const maxX = work.x + work.width - minVisibleW
  const maxY = work.y + work.height - minVisibleH
  // 左缘最多允许略微出屏，但必须保证 minVisibleW 仍在屏内
  const minX = work.x + minVisibleW - width
  const minY = work.y

  return {
    width,
    height,
    x: clamp(rawX, minX, maxX),
    y: clamp(rawY, minY, maxY),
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
