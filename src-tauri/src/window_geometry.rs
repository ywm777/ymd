//! 主窗口尺寸记忆：冷启动在 show 前恢复，避免默认大窗闪一下。

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

use crate::commands::fs::atomic_write;

const WINDOW_GEOMETRY_FILE: &str = "window-geometry.json";
const PREFERRED_WINDOW_WIDTH: f64 = 1100.0;
const PREFERRED_WINDOW_HEIGHT: f64 = 720.0;
const DESIGN_MIN_WIDTH: f64 = 800.0;
const DESIGN_MIN_HEIGHT: f64 = 560.0;

/// 与前端 markflow:windowGeometry 对齐（逻辑像素）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowGeometry {
    pub width: f64,
    pub height: f64,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub maximized: bool,
}

fn clamp_f64(n: f64, min: f64, max: f64) -> f64 {
    n.max(min).min(max)
}

fn window_geometry_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|dir| dir.join(WINDOW_GEOMETRY_FILE))
}

fn load_window_geometry_file(app: &tauri::AppHandle) -> Option<WindowGeometry> {
    let path = window_geometry_path(app)?;
    let raw = fs::read_to_string(path).ok()?;
    let data: WindowGeometry = serde_json::from_str(&raw).ok()?;
    if !data.width.is_finite()
        || !data.height.is_finite()
        || data.width < 200.0
        || data.height < 160.0
    {
        return None;
    }
    Some(data)
}

fn save_window_geometry_file(
    app: &tauri::AppHandle,
    geometry: &WindowGeometry,
) -> Result<(), String> {
    let path = window_geometry_path(app).ok_or_else(|| "无法解析应用数据目录".to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败：{e}"))?;
    }
    let raw = serde_json::to_string(geometry).map_err(|e| format!("序列化窗口几何失败：{e}"))?;
    atomic_write(&path, raw.as_bytes()).map_err(|e| format!("写入窗口几何失败：{e}"))
}

fn read_work_area_logical(window: &tauri::WebviewWindow) -> (f64, f64, f64, f64) {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let scale = monitor.scale_factor().max(0.5);
        let work = monitor.work_area();
        (
            work.size.width as f64 / scale,
            work.size.height as f64 / scale,
            work.position.x as f64 / scale,
            work.position.y as f64 / scale,
        )
    } else {
        (1440.0, 900.0, 0.0, 0.0)
    }
}

fn compute_adaptive_size(work_w: f64, work_h: f64) -> (f64, f64, f64, f64) {
    let margin = 32.0;
    let avail_w = (work_w - margin).max(360.0);
    let avail_h = (work_h - margin).max(280.0);
    let min_w = DESIGN_MIN_WIDTH.min(avail_w);
    let min_h = DESIGN_MIN_HEIGHT.min(avail_h);
    let width = clamp_f64(
        PREFERRED_WINDOW_WIDTH.min(avail_w * 0.88).round(),
        min_w,
        avail_w,
    );
    let height = clamp_f64(
        PREFERRED_WINDOW_HEIGHT.min(avail_h * 0.88).round(),
        min_h,
        avail_h,
    );
    (width, height, min_w, min_h)
}

fn clamp_geometry_to_work(
    geo: &WindowGeometry,
    work_w: f64,
    work_h: f64,
    work_x: f64,
    work_y: f64,
    min_w: f64,
    min_h: f64,
) -> WindowGeometry {
    let margin = 16.0;
    let max_w = (work_w - margin).max(min_w);
    let max_h = (work_h - margin).max(min_h);
    let width = clamp_f64(geo.width.round(), min_w, max_w);
    let height = clamp_f64(geo.height.round(), min_h, max_h);
    // 至少保证标题栏大部分在工作区内，避免只露出一条边时用户点不到
    let min_visible_w = (width * 0.4).clamp(160.0, 480.0);
    let min_visible_h = 72.0; // 标题栏 + 一点内容
    let max_x = work_x + work_w - min_visible_w;
    let max_y = work_y + work_h - min_visible_h;
    let min_x = work_x + min_visible_w - width;
    // 顶部不允许跑出工作区，否则系统标题栏拖不动
    let min_y = work_y;
    // 若记忆坐标仍会把窗口大部分甩出屏外，回落到工作区居中
    let raw_x = geo.x.round();
    let raw_y = geo.y.round();
    let fully_off = raw_x + width < work_x + 8.0
        || raw_x > work_x + work_w - 8.0
        || raw_y + height < work_y + 8.0
        || raw_y > work_y + work_h - 8.0;
    if fully_off {
        return WindowGeometry {
            width,
            height,
            x: (work_x + (work_w - width) / 2.0).round(),
            y: (work_y + (work_h - height) / 2.0).round(),
            maximized: false,
        };
    }
    WindowGeometry {
        width,
        height,
        x: clamp_f64(raw_x, min_x, max_x),
        y: clamp_f64(raw_y, min_y, max_y),
        maximized: geo.maximized,
    }
}

/// 在 show 之前应用记忆尺寸 / 屏幕自适应。
pub fn apply_window_geometry_before_show(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    use tauri::LogicalPosition;
    use tauri::LogicalSize;

    let (work_w, work_h, work_x, work_y) = read_work_area_logical(window);
    let (adaptive_w, adaptive_h, min_w, min_h) = compute_adaptive_size(work_w, work_h);
    let _ = window.set_min_size(Some(LogicalSize::new(min_w, min_h)));

    if let Some(saved) = load_window_geometry_file(app) {
        let next = clamp_geometry_to_work(&saved, work_w, work_h, work_x, work_y, min_w, min_h);
        let _ = window.set_size(LogicalSize::new(next.width, next.height));
        let _ = window.set_position(LogicalPosition::new(next.x, next.y));
        if next.maximized {
            let _ = window.maximize();
        } else {
            let _ = window.unmaximize();
        }
        return;
    }

    let x = (work_x + (work_w - adaptive_w) / 2.0).round();
    let y = (work_y + (work_h - adaptive_h) / 2.0).round();
    let _ = window.set_size(LogicalSize::new(adaptive_w, adaptive_h));
    let _ = window.set_position(LogicalPosition::new(x, y));
}

#[tauri::command]
pub fn save_window_geometry(app: tauri::AppHandle, geometry: WindowGeometry) -> Result<(), String> {
    if !geometry.width.is_finite()
        || !geometry.height.is_finite()
        || !geometry.x.is_finite()
        || !geometry.y.is_finite()
        || geometry.width < 200.0
        || geometry.height < 160.0
    {
        return Err("无效的窗口尺寸".into());
    }
    // 保存时也按主屏工作区钳制，防止前端/拖拽把屏外坐标持久化
    let sanitized = if let Some(window) = app.get_webview_window("main") {
        let (work_w, work_h, work_x, work_y) = read_work_area_logical(&window);
        let (_aw, _ah, min_w, min_h) = compute_adaptive_size(work_w, work_h);
        clamp_geometry_to_work(&geometry, work_w, work_h, work_x, work_y, min_w, min_h)
    } else {
        geometry
    };
    save_window_geometry_file(&app, &sanitized)
}
