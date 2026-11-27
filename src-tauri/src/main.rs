// 始终使用 GUI 子系统：双击 / 文件关联打开时不要弹出黑色控制台。
// 开发时日志仍可通过 `npm run tauri -- dev` 的终端或调试器查看。
#![cfg_attr(windows, windows_subsystem = "windows")]

use markflow::commands;
use markflow::commands::shell::{file_path_from_args, focus_main_window};
use markflow::jobs;
use markflow::window_geometry::{self, apply_window_geometry_before_show};
use tauri::{Emitter, Manager};

fn main() {
    if let Some(exit_code) = markflow::worker::run_from_process_args() {
        std::process::exit(exit_code);
    }

    let builder = tauri::Builder::default()
        // 必须最先注册：二次启动立刻杀掉新进程，并通知已有实例
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            focus_main_window(app);
            let path = file_path_from_args(argv.into_iter().skip(1));
            let _ = app.emit("single-instance-open", path);
        }))
        .plugin(tauri_plugin_dialog::init());
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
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
            commands::fs::write_text_file_checked,
            commands::fs::write_file_bytes,
            commands::fs::ensure_dir,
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
            commands::shell::open_original_document,
            commands::shell::get_launch_file,
            commands::shell::register_md_handler,
            commands::shell::md_handler_status,
            commands::shell::open_default_apps_settings,
            commands::shell::open_url,
            // about / support
            commands::support::support_info,
            commands::support::open_support_target,
            // window
            window_geometry::save_window_geometry,
            // jobs
            jobs::cancel_task,
            // analyze / engine
            commands::analyze::engine_info,
            commands::analyze::analyze_outline,
            commands::analyze::analyze_search,
            // convert
            commands::anydoc_import::document_to_markdown,
            commands::anydoc_import::document_image_previews,
            commands::convert::xlsx_to_markdown,
            commands::convert::xlsx_preview_image,
            commands::convert::markdown_to_html_document,
            commands::convert::markdown_to_docx,
            commands::convert::markdown_to_docx_bytes_cmd,
            commands::docx_import::docx_to_source_and_markdown,
            commands::docx_import::docx_preview_image,
            commands::docx_import::docx_all_preview_images,
        ])
        .run(tauri::generate_context!())
        .expect("运行 阅然 时出错");
}
