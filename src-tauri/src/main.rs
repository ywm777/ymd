// 防止 release 模式下弹出黑色控制台窗口（仅 Windows 生效，其它平台忽略）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::ipc::Response;

const PROG_ID: &str = "ExchangeMD.md";
const APP_NAME: &str = "MarkFlow.exe";
const MD_EXTS: &[&str] = &[".md", ".markdown", ".mdown"];
static WINDOW_COUNTER: AtomicU64 = AtomicU64::new(1);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

// ---------- 跨平台「用系统默认程序打开」 ----------

// Windows：用 ShellExecuteW（无 cmd 黑框、无引号转义问题）
#[cfg(windows)]
mod platform {
    use std::ffi::c_void;
    use std::ffi::OsStr;
    use std::iter;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            op: *const u16,
            file: *const u16,
            params: *const u16,
            dir: *const u16,
            show: i32,
        ) -> isize;
        fn SHChangeNotify(event_id: u32, flags: u32, item1: *const c_void, item2: *const c_void);
    }

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(iter::once(0)).collect()
    }

    pub(crate) fn shell_open(target: &str) -> Result<(), String> {
        let op = wide("open");
        let file = wide(target);
        let h = unsafe {
            ShellExecuteW(0, op.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), 1)
        };
        if h as usize <= 32 {
            Err(format!("无法打开（错误码 {h}）"))
        } else {
            Ok(())
        }
    }

    pub(crate) fn notify_association_changed() {
        unsafe { SHChangeNotify(0x0800_0000, 0, std::ptr::null(), std::ptr::null()) }
    }
}

// macOS / Linux：用系统命令打开
#[cfg(not(windows))]
mod platform {
    use std::process::Command;

    pub(crate) fn shell_open(target: &str) -> Result<(), String> {
        let cmd = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        match Command::new(cmd).arg(target).status() {
            Ok(s) if s.success() => Ok(()),
            Ok(_) => Err("打开失败".into()),
            Err(e) => Err(format!("无法打开：{e}")),
        }
    }

    pub(crate) fn notify_association_changed() {}
}

use platform::{notify_association_changed, shell_open};

// ---------- 文件读写（跨平台） ----------

/// 读取文本文件（用于 .md / .html）
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("读取文件失败：{e}"))
}

/// 读取二进制文件为原始字节（用于 .docx / .xlsx），零拷贝传给前端
#[tauri::command]
fn read_file_bytes(path: String) -> Result<Response, String> {
    let bytes = fs::read(&path).map_err(|e| format!("读取文件失败：{e}"))?;
    Ok(Response::new(bytes))
}

/// 写入文本文件
#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    fs::write(&path, content).map_err(|e| format!("写入文件失败：{e}"))
}

/// 写入二进制文件（用于导出 .docx）
#[tauri::command]
fn write_file_bytes(path: String, bytes: Vec<u8>) -> Result<(), String> {
    fs::write(&path, bytes).map_err(|e| format!("写入文件失败：{e}"))
}

#[derive(Serialize)]
struct DirectoryEntry {
    name: String,
    path: String,
    is_dir: bool,
}

/// 读取一个目录的直接子项；文件树按需展开，不递归扫描整个文件夹。
#[tauri::command]
fn read_directory(path: String) -> Result<Vec<DirectoryEntry>, String> {
    let mut entries = fs::read_dir(&path)
        .map_err(|e| format!("读取文件夹失败：{e}"))?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let file_type = entry.file_type().ok()?;
            Some(DirectoryEntry {
                name: entry.file_name().to_string_lossy().to_string(),
                path: entry.path().to_string_lossy().to_string(),
                is_dir: file_type.is_dir(),
            })
        })
        .collect::<Vec<_>>();
    entries.sort_by(|left, right| {
        right.is_dir.cmp(&left.is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(entries)
}

fn child_path(parent: &str, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) {
        return Err("名称不能为空，且不能包含路径分隔符".into());
    }
    Ok(Path::new(parent).join(name))
}

#[tauri::command]
fn create_workspace_file(parent: String, name: String) -> Result<String, String> {
    let path = child_path(&parent, &name)?;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| format!("新建文件失败：{e}"))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn create_workspace_folder(parent: String, name: String) -> Result<String, String> {
    let path = child_path(&parent, &name)?;
    fs::create_dir(&path).map_err(|e| format!("新建文件夹失败：{e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// 删除本地文件或文件夹（文件夹递归删除）。前端需二次确认。
#[tauri::command]
fn delete_path(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err("目标不存在".into());
    }
    if target.is_dir() {
        fs::remove_dir_all(target).map_err(|e| format!("删除文件夹失败：{e}"))?;
    } else {
        fs::remove_file(target).map_err(|e| format!("删除文件失败：{e}"))?;
    }
    Ok(())
}

/// 重命名本地文件或文件夹（仅改名称，不移动目录）。
#[tauri::command]
fn rename_path(path: String, new_name: String) -> Result<String, String> {
    let source = Path::new(&path);
    if !source.exists() {
        return Err("目标不存在".into());
    }
    let parent = source
        .parent()
        .ok_or_else(|| "无法确定父目录".to_string())?
        .to_string_lossy()
        .to_string();
    let dest = child_path(&parent, &new_name)?;
    if dest.exists() {
        return Err("同名文件或文件夹已存在".into());
    }
    fs::rename(source, &dest).map_err(|e| format!("重命名失败：{e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

/// 在系统资源管理器中显示路径。
#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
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
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        // 非 Windows：打开所在目录或文件本身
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

/// 返回 target 相对于 Markdown 文件所在目录的路径，用于图片引用。
#[tauri::command]
fn relative_path(from_file: String, target: String) -> Result<String, String> {
    let base = Path::new(&from_file)
        .parent()
        .ok_or_else(|| "无法确定当前文档所在文件夹".to_string())?;
    let relative = pathdiff::diff_paths(Path::new(&target), base)
        .ok_or_else(|| "无法生成相对路径".to_string())?;
    Ok(relative.to_string_lossy().replace('\\', "/"))
}

#[tauri::command]
fn resolve_relative_path(from_file: String, relative: String) -> Result<String, String> {
    let base = Path::new(&from_file)
        .parent()
        .ok_or_else(|| "无法确定当前文档所在文件夹".to_string())?;
    Ok(base.join(relative).to_string_lossy().to_string())
}

#[tauri::command]
fn new_window(app: tauri::AppHandle) -> Result<(), String> {
    let label = format!("document-{}", WINDOW_COUNTER.fetch_add(1, Ordering::Relaxed));
    tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App("index.html".into()))
        .title("MarkFlow 文档转换工作台")
        .inner_size(1320.0, 820.0)
        .min_inner_size(960.0, 640.0)
        .decorations(false)
        .center()
        .build()
        .map(|_| ())
        .map_err(|e| format!("新建窗口失败：{e}"))
}

/// 启动时传入的文件路径（通过双击 / 右键打开时由系统传入 argv）
#[tauri::command]
fn get_launch_file() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|a| MD_EXTS.iter().any(|ext| a.to_lowercase().ends_with(ext)))
}

/// 用系统默认浏览器打开外部链接（不在应用窗口内跳转）
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    shell_open(&url)
}

/// 打开系统「默认应用」设置页
#[tauri::command]
fn open_default_apps_settings() -> Result<(), String> {
    if cfg!(windows) {
        shell_open("ms-settings:defaultapps")
    } else if cfg!(target_os = "macos") {
        shell_open("x-apple.systempreferences:")
    } else {
        Err("Linux 请在系统设置中手动配置默认应用".into())
    }
}

/// 把 MarkFlow 注册进 .md 的「打开方式」列表（仅 Windows；HKCU，无需管理员）
#[cfg(windows)]
#[tauri::command]
fn register_md_handler() -> Result<String, String> {
    register_md_handler_windows()
}

#[cfg(not(windows))]
#[tauri::command]
fn register_md_handler() -> Result<String, String> {
    Err("文件关联注册目前仅在 Windows 上支持".into())
}

// ---------- Windows 文件关联实现 ----------

#[cfg(windows)]
fn resolve_md_file_icon_path() -> Result<PathBuf, String> {
    // 优先：exe 同目录（打包后 resources 常在这里或其上级）
    let exe = std::env::current_exe().map_err(|e| format!("无法获取程序路径：{e}"))?;
    let exe_dir = exe
        .parent()
        .ok_or_else(|| "无法解析程序目录".to_string())?
        .to_path_buf();

    let candidates = [
        exe_dir.join("md-file.ico"),
        exe_dir.join("icons").join("md-file.ico"),
        exe_dir.join("resources").join("md-file.ico"),
        // 开发态：src-tauri/icons/md-file.ico
        exe_dir
            .join("..")
            .join("..")
            .join("icons")
            .join("md-file.ico"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("icons").join("md-file.ico"),
    ];

    let source = candidates
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "未找到 md-file.ico，请先生成文档图标".to_string())?;

    // 复制到稳定的用户目录，避免 debug 路径变动导致图标丢失
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| exe_dir.clone());
    let stable_dir = local.join("MarkFlow");
    fs::create_dir_all(&stable_dir).map_err(|e| format!("创建图标目录失败：{e}"))?;
    let stable = stable_dir.join("md-file.ico");
    // 源更新时覆盖
    let need_copy = match (fs::metadata(&source), fs::metadata(&stable)) {
        (Ok(src), Ok(dst)) => src.len() != dst.len()
            || src
                .modified()
                .ok()
                .zip(dst.modified().ok())
                .map(|(a, b)| a > b)
                .unwrap_or(true),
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
    let exe = std::env::current_exe()
        .map_err(|e| format!("无法获取程序路径：{e}"))?
        .to_string_lossy()
        .to_string();
    let open_cmd = format!("\"{}\" \"%1\"", exe);
    // 使用独立文档图标（不是应用 exe 图标）
    let icon_path = resolve_md_file_icon_path()?;
    let icon = format!("\"{}\",0", icon_path.to_string_lossy());

    let base = format!("HKCU\\Software\\Classes\\{}", PROG_ID);

    // 1) ProgID 基本信息
    reg_add(&["add", &base, "/ve", "/d", "MarkFlow Markdown 文档", "/f"])?;
    reg_add(&["add", &format!("{}\\DefaultIcon", base), "/ve", "/d", &icon, "/f"])?;
    reg_add(&[
        "add",
        &format!("{}\\shell\\open\\command", base),
        "/ve",
        "/d",
        &open_cmd,
        "/f",
    ])?;

    // 2) 把 ProgID 加进各 Markdown 扩展名的 OpenWithProgids / OpenWithList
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

    // 3) 标准「新建」子菜单：创建空白 Markdown 文件，不覆盖现有关联程序。
    let markdown_extension = "HKCU\\Software\\Classes\\.md";
    reg_add(&[
        "add",
        markdown_extension,
        "/ve",
        "/d",
        PROG_ID,
        "/f",
    ])?;
    let shell_new = "HKCU\\Software\\Classes\\.md\\ShellNew";
    reg_add(&[
        "add",
        shell_new,
        "/v",
        "NullFile",
        "/t",
        "REG_SZ",
        "/d",
        "",
        "/f",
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

    // 清理旧版添加的独立右键命令，避免与「新建」菜单重复。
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

    Ok(format!("已注册 Markdown 打开方式和「新建」菜单（程序：{}）", exe))
}

#[cfg(windows)]
fn reg_add(args: &[&str]) -> Result<(), String> {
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_text_file,
            read_file_bytes,
            write_text_file,
            write_file_bytes,
            read_directory,
            create_workspace_file,
            create_workspace_folder,
            delete_path,
            rename_path,
            reveal_in_explorer,
            relative_path,
            resolve_relative_path,
            new_window,
            get_launch_file,
            register_md_handler,
            open_default_apps_settings,
            open_url,
        ])
        .run(tauri::generate_context!())
        .expect("运行 MarkFlow 时出错");
}
