// 始终使用 GUI 子系统：双击 / 文件关联打开时不要弹出黑色控制台。
// 开发时日志仍可通过 `npm run tauri -- dev` 的终端或调试器查看。
#![cfg_attr(windows, windows_subsystem = "windows")]

mod commands;
mod jobs;
mod platform;
mod window_geometry;

use commands::shell::{file_path_from_args, focus_main_window};
use tauri::{Emitter, Manager};
use window_geometry::apply_window_geometry_before_show;

fn main() {
    tauri::Builder::default()
        // 必须最先注册：二次启动立刻杀掉新进程，并通知已有实例
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            focus_main_window(app);
            let path = file_path_from_args(argv.into_iter().skip(1));
            let _ = app.emit("single-instance-open", path);
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 先按磁盘记忆尺寸/屏幕自适应摆好，再 show，避免默认大窗闪一下。
            if let Some(window) = app.get_webview_window("main") {
                apply_window_geometry_before_show(app.handle(), &window);
                let _ = window.show();
                let fallback = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2500));
                    let _ = fallback.show();
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // fs
            commands::fs::read_text_file,
            commands::fs::read_file_bytes,
            commands::fs::write_text_file,
            commands::fs::write_file_bytes,
            commands::fs::read_directory,
            commands::fs::create_workspace_file,
            commands::fs::create_workspace_folder,
            commands::fs::delete_path,
            commands::fs::rename_path,
            commands::fs::relative_path,
            commands::fs::resolve_relative_path,
            commands::fs::new_window,
            // shell
            commands::shell::reveal_in_explorer,
            commands::shell::get_launch_file,
            commands::shell::register_md_handler,
            commands::shell::open_default_apps_settings,
            commands::shell::open_url,
            // window
            window_geometry::save_window_geometry,
            // jobs
            jobs::cancel_task,
            // analyze / engine
            commands::analyze::engine_info,
            commands::analyze::analyze_outline,
            commands::analyze::analyze_search,
            // convert
            commands::convert::xlsx_to_markdown,
            commands::convert::markdown_to_html_document,
            commands::convert::markdown_to_docx,
            commands::convert::markdown_to_docx_bytes_cmd,
            commands::docx_import::docx_to_source_and_markdown,
        ])
        .run(tauri::generate_context!())
        .expect("运行 MarkFlow 时出错");
}
