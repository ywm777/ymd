/** 主窗口：屏幕自适应默认尺寸 + 记忆上次关闭时的大小/位置
 *
 * 启动时尺寸由 Rust setup 在 show 前从磁盘恢复，避免「先默认再跳变」。
 * 前端负责：把尺寸变更落盘（invoke + localStorage 备份），以及旧版 localStorage 迁移。
 */

import { invoke, isTauri } from '@tauri-apps/api/core'
import {
  LogicalPosition,
  LogicalSize,
  currentMonitor,
  getCurrentWindow,
  primaryMonitor,
} from '@tauri-apps/api/window'
import {
  type WindowGeometry,
  type WorkArea,
  clampGeometryToWorkArea,
  computeAdaptiveSize,
  loadWindowGeometry,
  saveWindowGeometry,
} from '../../core/window-geometry'

function debounce<T extends (...args: never[]) => void>(fn: T, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null
  return (...args: Parameters<T>) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      fn(...args)
    }, ms)
  }
}

async function readWorkArea(): Promise<WorkArea> {
  const monitor = (await currentMonitor()) ?? (await primaryMonitor())
  if (!monitor) {
    return { width: 1440, height: 900, x: 0, y: 0 }
  }
  const scale = monitor.scaleFactor || 1
  const work = monitor.workArea
  return {
    width: work.size.width / scale,
    height: work.size.height / scale,
    x: work.position.x / scale,
    y: work.position.y / scale,
  }
}

async function applyMinSize(
  appWindow: ReturnType<typeof getCurrentWindow>,
  minWidth: number,
  minHeight: number,
) {
  try {
    await appWindow.setMinSize(new LogicalSize(minWidth, minHeight))
  } catch {
    // 权限或平台不支持时忽略
  }
}

/**
 * 落盘前始终按当前工作区 clamp，避免把屏外坐标（如 x=-912）写回
 * localStorage / 磁盘，导致下次冷启动再次跑飞。
 */
async function persistGeometryToDisk(geometry: WindowGeometry) {
  let next = geometry
  try {
    const work = await readWorkArea()
    const adaptive = computeAdaptiveSize(work)
    next = clampGeometryToWorkArea(geometry, work, adaptive.minWidth, adaptive.minHeight)
  } catch {
    // 读屏失败时仍保存原始值，总比丢记忆强
  }
  saveWindowGeometry(next)
  if (!isTauri()) return
  try {
    await invoke('save_window_geometry', { geometry: next })
  } catch (err) {
    console.warn('[MarkFlow] save_window_geometry failed', err)
  }
}

/**
 * 前端侧几何处理（Rust 已在 show 前应用磁盘记忆）：
 * - 有 localStorage 且与当前窗口差异大：补一次应用（旧版迁移场景）
 * - 始终把 localStorage 同步到磁盘，供下次冷启动无闪恢复
 */
export async function restoreWindowGeometry(): Promise<void> {
  if (!isTauri()) return
  try {
    const appWindow = getCurrentWindow()
    const work = await readWorkArea()
    const adaptive = computeAdaptiveSize(work)
    await applyMinSize(appWindow, adaptive.minWidth, adaptive.minHeight)

    const saved = loadWindowGeometry()
    if (!saved) {
      // 无记忆：Rust 已按屏幕自适应；把当前几何写盘供下次一致
      const size = await appWindow.innerSize()
      const pos = await appWindow.outerPosition()
      const factor = await appWindow.scaleFactor()
      const maximized = await appWindow.isMaximized()
      await persistGeometryToDisk({
        width: size.width / factor,
        height: size.height / factor,
        x: pos.x / factor,
        y: pos.y / factor,
        maximized,
      })
      return
    }

    const next = clampGeometryToWorkArea(saved, work, adaptive.minWidth, adaptive.minHeight)
    // 同步到磁盘（覆盖/迁移），Rust 下次启动直接用
    await persistGeometryToDisk(next)

    // 若 Rust 已从磁盘恢复到相同尺寸，再 set 一次通常无可见跳变；
    // 旧版仅 localStorage 时这里会补齐，仅升级后首次可能调整一次。
    const size = await appWindow.innerSize()
    const pos = await appWindow.outerPosition()
    const factor = await appWindow.scaleFactor()
    const curW = size.width / factor
    const curH = size.height / factor
    const curX = pos.x / factor
    const curY = pos.y / factor
    const sizeMismatch =
      Math.abs(curW - next.width) > 4 || Math.abs(curH - next.height) > 4
    const posMismatch =
      Math.abs(curX - next.x) > 4 || Math.abs(curY - next.y) > 4

    if (sizeMismatch || posMismatch) {
      await appWindow.setSize(new LogicalSize(next.width, next.height))
      await appWindow.setPosition(new LogicalPosition(next.x, next.y))
    }
    if (next.maximized) {
      await appWindow.maximize().catch(() => undefined)
    }
  } catch (err) {
    console.warn('[MarkFlow] restoreWindowGeometry failed', err)
  }
}

/** 监听缩放/移动，防抖写入磁盘；关闭前再保存一次。 */
export function setupWindowGeometryPersistence(): void {
  if (!isTauri()) return
  const appWindow = getCurrentWindow()

  /** 最大化时保留「还原」尺寸，避免下次以最大化尺寸恢复成普通窗口 */
  let normalSize: { width: number; height: number } | null = null
  let normalPos: { x: number; y: number } | null = null

  const persist = async () => {
    try {
      const maximized = await appWindow.isMaximized()
      const size = await appWindow.innerSize()
      const pos = await appWindow.outerPosition()
      const factor = await appWindow.scaleFactor()
      const logicalW = size.width / factor
      const logicalH = size.height / factor
      const logicalX = pos.x / factor
      const logicalY = pos.y / factor

      if (!maximized) {
        normalSize = { width: logicalW, height: logicalH }
        normalPos = { x: logicalX, y: logicalY }
      }

      const geometry: WindowGeometry = {
        width: normalSize?.width ?? logicalW,
        height: normalSize?.height ?? logicalH,
        x: normalPos?.x ?? logicalX,
        y: normalPos?.y ?? logicalY,
        maximized,
      }
      await persistGeometryToDisk(geometry)
    } catch {
      // ignore
    }
  }

  const debouncedPersist = debounce(() => {
    void persist()
  }, 250)

  void appWindow.onResized(() => {
    debouncedPersist()
  })
  void appWindow.onMoved(() => {
    debouncedPersist()
  })

  window.addEventListener('beforeunload', () => {
    void persist()
  })

  void persist()
}
