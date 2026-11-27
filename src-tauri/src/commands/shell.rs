//! 系统壳：打开 URL、资源管理器、默认应用、Markdown 关联。

use crate::platform::{notify_association_changed, shell_open};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const PROG_ID: &str = "ExchangeMD.md";
const APP_NAME: &str = "MarkFlow.exe";
const MD_EXTS: &[&str] = &[".md", ".markdown", ".mdown"];

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// 从命令行参数里挑出要打开的文档路径（Markdown / anydoc 支持格式）
pub fn file_path_from_args(args: impl IntoIterator<Item = String>) -> Option<String> {
    args.into_iter().find(|a| {
        let lower = a.to_lowercase();
        MD_EXTS.iter().any(|ext| lower.ends_with(ext))
            || lower.ends_with(".docx")
            || lower.ends_with(".xlsx")
            || lower.ends_with(".doc")
            || lower.ends_with(".docm")
            || lower.ends_with(".xls")
            || lower.ends_with(".xlsm")
            || lower.ends_with(".xlsb")
            || lower.ends_with(".ppt")
            || lower.ends_with(".pps")
            || lower.ends_with(".pot")
            || lower.ends_with(".pptx")
            || lower.ends_with(".pptm")
            || lower.ends_with(".ppsx")
            || lower.ends_with(".ppsm")
            || lower.ends_with(".odt")
            || lower.ends_with(".ods")
            || lower.ends_with(".odp")
            || lower.ends_with(".rtf")
            || lower.ends_with(".epub")
            || lower.ends_with(".csv")
            || lower.ends_with(".pdf")
    })
}

/// 启动时传入的文件路径（通过双击 / 右键打开时由系统传入 argv）
#[tauri::command]
pub fn get_launch_file() -> Option<String> {
    file_path_from_args(std::env::args().skip(1))
}

/// 把已有主窗口拉到前台（二次启动 / 单实例复用）
pub fn focus_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 用系统默认浏览器打开外部链接
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    shell_open(&url)
}

/// 用系统关联应用打开已导入的 Office、PDF 等本地原文件。
#[tauri::command]
pub fn open_original_document(path: String) -> Result<(), String> {
    let file = Path::new(&path);
    if !file.is_absolute()
        || path.contains('\0')
        || file_path_from_args(std::iter::once(path.clone())).is_none()
        || MD_EXTS.iter().any(|ext| path.to_lowercase().ends_with(ext))
    {
        return Err("原文件路径或格式无效".into());
    }
    if !file.is_file() {
        return Err("原文件已移动、删除或暂时无法访问".into());
    }
    shell_open(&path)
}

/// 打开系统「默认应用」设置页
#[tauri::command]
pub fn open_default_apps_settings() -> Result<(), String> {
    if cfg!(windows) {
        shell_open("ms-settings:defaultapps")
    } else if cfg!(target_os = "macos") {
        shell_open("x-apple.systempreferences:")
    } else {
        Err("Linux 请在系统设置中手动配置默认应用".into())
    }
}

/// 在系统资源管理器中显示路径。
#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let target = Path::new(&path);
        let mut cmd = Command::new("explorer");
        if target.is_dir() {
            cmd.arg(&path);
        } else {
            cmd.arg(format!("/select,{path}"));
        }
        cmd.creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开资源管理器失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let target = Path::new(&path);
        let open_path = if target.is_file() {
            target
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or(path.clone())
        } else {
            path.clone()
        };
        shell_open(&open_path)
    }
}

/// 把 MarkFlow 注册进 .md 的「打开方式」列表（仅 Windows；HKCU，无需管理员）
#[cfg(windows)]
#[tauri::command]
pub fn register_md_handler() -> Result<String, String> {
    register_md_handler_windows()
}

#[cfg(not(windows))]
#[tauri::command]
pub fn register_md_handler() -> Result<String, String> {
    Err("文件关联注册目前仅在 Windows 上支持".into())
}

/// 当前可执行文件是否已经注册为 Markdown 打开方式。
#[cfg(windows)]
#[tauri::command]
pub fn md_handler_status() -> bool {
    use std::os::windows::process::CommandExt;
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let key = format!("HKCU\\Software\\Classes\\{}\\shell\\open\\command", PROG_ID);
    let Ok(output) = Command::new("reg")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["query", &key, "/ve"])
        .output()
    else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let registered = String::from_utf8_lossy(&output.stdout).to_lowercase();
    registered.contains(&exe.to_string_lossy().to_lowercase())
}

#[cfg(not(windows))]
#[tauri::command]
pub fn md_handler_status() -> bool {
    false
}

#[cfg(windows)]
fn resolve_md_file_icon_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法获取程序路径：{e}"))?;
    let exe_dir = exe
        .parent()
        .ok_or_else(|| "无法解析程序目录".to_string())?
        .to_path_buf();

    let candidates = [
        exe_dir.join("md-file.ico"),
        exe_dir.join("icons").join("md-file.ico"),
        exe_dir.join("resources").join("md-file.ico"),
        exe_dir
            .join("..")
            .join("..")
            .join("icons")
            .join("md-file.ico"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("icons")
            .join("md-file.ico"),
    ];

    let source = candidates
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "未找到 md-file.ico，请先生成文档图标".to_string())?;

    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| exe_dir.clone());
    let stable_dir = local.join("MarkFlow");
    fs::create_dir_all(&stable_dir).map_err(|e| format!("创建图标目录失败：{e}"))?;
    let stable = stable_dir.join("md-file.ico");
    let need_copy = match (fs::metadata(&source), fs::metadata(&stable)) {
        (Ok(src), Ok(dst)) => {
            src.len() != dst.len()
                || src
                    .modified()
                    .ok()
                    .zip(dst.modified().ok())
                    .map(|(a, b)| a > b)
                    .unwrap_or(true)
        }
        (Ok(_), Err(_)) => true,
        _ => true,
    };
    if need_copy {
        fs::copy(&source, &stable).map_err(|e| format!("复制文档图标失败：{e}"))?;
    }
    Ok(stable)
}

#[cfg(windows)]
fn register_md_handler_windows() -> Result<String, String> {
    use std::os::windows::process::CommandExt;

    let exe = std::env::current_exe()
        .map_err(|e| format!("无法获取程序路径：{e}"))?
        .to_string_lossy()
        .to_string();
    let open_cmd = format!("\"{}\" \"%1\"", exe);
    let icon_path = resolve_md_file_icon_path()?;
    let icon = format!("\"{}\",0", icon_path.to_string_lossy());
    let base = format!("HKCU\\Software\\Classes\\{}", PROG_ID);

    reg_add(&["add", &base, "/ve", "/d", "阅然 Markdown 文档", "/f"])?;
    reg_add(&[
        "add",
        &base,
        "/v",
        "FriendlyTypeName",
        "/d",
        "阅然 Markdown 文档",
        "/f",
    ])?;
    let application = format!("HKCU\\Software\\Classes\\Applications\\{}", APP_NAME);
    reg_add(&[
        "add",
        &application,
        "/v",
        "FriendlyAppName",
        "/d",
        "阅然",
        "/f",
    ])?;
    reg_add(&[
        "add",
        &format!("{}\\DefaultIcon", base),
        "/ve",
        "/d",
        &icon,
        "/f",
    ])?;
    reg_add(&[
        "add",
        &format!("{}\\shell\\open\\command", base),
        "/ve",
        "/d",
        &open_cmd,
        "/f",
    ])?;

    for ext in MD_EXTS {
        let dot = format!("HKCU\\Software\\Classes\\{}", ext);
        reg_add(&[
            "add",
            &format!("{}\\OpenWithProgids", dot),
            "/v",
            PROG_ID,
            "/t",
            "REG_SZ",
            "/d",
            "",
            "/f",
        ])?;
        reg_add(&[
            "add",
            &format!("{}\\OpenWithList", dot),
            "/v",
            APP_NAME,
            "/t",
            "REG_SZ",
            "/d",
            "",
            "/f",
        ])?;
    }

    let markdown_extension = "HKCU\\Software\\Classes\\.md";
    reg_add(&["add", markdown_extension, "/ve", "/d", PROG_ID, "/f"])?;
    let shell_new = "HKCU\\Software\\Classes\\.md\\ShellNew";
    reg_add(&[
        "add", shell_new, "/v", "NullFile", "/t", "REG_SZ", "/d", "", "/f",
    ])?;
    reg_add(&[
        "add",
        shell_new,
        "/v",
        "ItemName",
        "/t",
        "REG_SZ",
        "/d",
        "Markdown 文档",
        "/f",
    ])?;

    for key in [
        "HKCU\\Software\\Classes\\Directory\\Background\\shell\\MarkFlowNewMarkdown",
        "HKCU\\Software\\Classes\\Directory\\shell\\MarkFlowNewMarkdown",
    ] {
        let _ = Command::new("reg")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["delete", key, "/f"])
            .output();
    }
    notify_association_changed();

    Ok(format!(
        "已注册 Markdown 打开方式和「新建」菜单（程序：{}）",
        exe
    ))
}

#[cfg(windows)]
fn reg_add(args: &[&str]) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let status = Command::new("reg")
        .creation_flags(CREATE_NO_WINDOW)
        .args(args)
        .output()
        .map_err(|e| format!("调用 reg.exe 失败：{e}"))?;
    if !status.status.success() {
        let stderr = String::from_utf8_lossy(&status.stderr);
        let stdout = String::from_utf8_lossy(&status.stdout);
        return Err(format!("写注册表失败：{} {}", stdout.trim(), stderr.trim()));
    }
    Ok(())
}
