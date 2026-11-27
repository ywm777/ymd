//! 本机文件读写与工作区路径操作。

use atomic_write_file::AtomicWriteFile;
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::ipc::Response;

static WINDOW_COUNTER: AtomicU64 = AtomicU64::new(1);
static TEXT_WRITE_LOCK: Mutex<()> = Mutex::new(());

/// 在目标文件所在目录写入临时文件，完整落盘后再原子替换目标。
/// 写入、同步或提交任一步失败时，旧文件保持不变。
pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file =
        AtomicWriteFile::open(path).map_err(|e| format!("创建原子写入临时文件失败：{e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("写入临时文件失败：{e}"))?;
    file.sync_all()
        .map_err(|e| format!("同步临时文件失败：{e}"))?;
    file.commit().map_err(|e| format!("替换目标文件失败：{e}"))
}

/// 读取文本文件（用于 .md / .html）
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("读取文件失败：{e}"))
}

/// 读取二进制文件为原始字节（用于 .docx / .xlsx）
#[tauri::command]
pub fn read_file_bytes(path: String) -> Result<Response, String> {
    let bytes = fs::read(&path).map_err(|e| format!("读取文件失败：{e}"))?;
    Ok(Response::new(bytes))
}

/// 写入文本文件
#[tauri::command]
pub fn write_text_file(path: String, content: String) -> Result<(), String> {
    let _guard = TEXT_WRITE_LOCK.lock().map_err(|e| e.to_string())?;
    atomic_write(Path::new(&path), content.as_bytes())
}

/// 保存已打开文件前核对基线；多窗口写入串行化，外部变更不能静默覆盖。
#[tauri::command]
pub fn write_text_file_checked(
    path: String,
    content: String,
    expected: String,
) -> Result<(), String> {
    let _guard = TEXT_WRITE_LOCK.lock().map_err(|e| e.to_string())?;
    let disk = fs::read_to_string(&path)
        .map_err(|e| format!("原文件无法读取，已停止覆盖。请另存为保留修改：{e}"))?;
    if disk == content {
        return Ok(());
    }
    if disk != expected {
        return Err("文件已被其他窗口或软件修改，已停止覆盖。请使用「另存为」保留当前修改，再重新打开原文件。".into());
    }
    atomic_write(Path::new(&path), content.as_bytes())
}

/// 写入二进制文件（用于导出 .docx）
#[tauri::command]
pub fn write_file_bytes(path: String, bytes: Vec<u8>) -> Result<(), String> {
    atomic_write(Path::new(&path), &bytes)
}

/// 递归创建目录（含所有父级）。用于保存 .md 时建 images 子目录。
#[tauri::command]
pub fn ensure_dir(path: String) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(|e| format!("创建目录失败：{e}"))
}

#[derive(Serialize)]
pub struct DirectoryEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// 读取一个目录的直接子项；文件树按需展开，不递归扫描整个文件夹。
#[tauri::command]
pub fn read_directory(path: String) -> Result<Vec<DirectoryEntry>, String> {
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
        right
            .is_dir
            .cmp(&left.is_dir)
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
pub fn create_workspace_file(parent: String, name: String) -> Result<String, String> {
    let path = child_path(&parent, &name)?;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| format!("新建文件失败：{e}"))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn create_workspace_folder(parent: String, name: String) -> Result<String, String> {
    let path = child_path(&parent, &name)?;
    fs::create_dir(&path).map_err(|e| format!("新建文件夹失败：{e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// 把本地文件或文件夹移入系统回收站。失败时绝不降级为永久删除。
#[tauri::command]
pub fn delete_path(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err("目标不存在".into());
    }
    trash::delete(target).map_err(|e| format!("移入系统回收站失败：{e}"))
}

/// 重命名本地文件或文件夹（仅改名称，不移动目录）。
#[tauri::command]
pub fn rename_path(path: String, new_name: String) -> Result<String, String> {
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

/// 返回 target 相对于 Markdown 文件所在目录的路径，用于图片引用。
#[tauri::command]
pub fn relative_path(from_file: String, target: String) -> Result<String, String> {
    let base = Path::new(&from_file)
        .parent()
        .ok_or_else(|| "无法确定当前文档所在文件夹".to_string())?;
    let relative = pathdiff::diff_paths(Path::new(&target), base)
        .ok_or_else(|| "无法生成相对路径".to_string())?;
    Ok(relative.to_string_lossy().replace('\\', "/"))
}

#[tauri::command]
pub fn resolve_relative_path(from_file: String, relative: String) -> Result<String, String> {
    let base = Path::new(&from_file)
        .parent()
        .ok_or_else(|| "无法确定当前文档所在文件夹".to_string())?;
    Ok(base.join(relative).to_string_lossy().to_string())
}

#[tauri::command]
pub fn new_window(app: tauri::AppHandle) -> Result<(), String> {
    let label = format!(
        "document-{}",
        WINDOW_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App("index.html".into()))
        .title("阅然 文档转换工作台")
        .inner_size(1320.0, 820.0)
        .min_inner_size(960.0, 640.0)
        .decorations(false)
        .visible(false)
        .center()
        .build()
        .map(|_| ())
        .map_err(|e| format!("新建窗口失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::{atomic_write, write_text_file_checked};
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

    fn test_path(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "markflow-fs-{}-{}-{name}",
            std::process::id(),
            TEST_COUNTER.fetch_add(1, Ordering::Relaxed)
        ))
    }

    #[test]
    fn atomic_write_creates_and_replaces_file() {
        let path = test_path("atomic.md");
        atomic_write(&path, b"first").expect("create atomically");
        assert_eq!(fs::read(&path).expect("read first"), b"first");

        atomic_write(&path, b"second version").expect("replace atomically");
        assert_eq!(
            fs::read(&path).expect("read replacement"),
            b"second version"
        );

        fs::remove_file(path).expect("cleanup test file");
    }

    #[test]
    fn checked_save_preserves_external_changes_and_missing_files() {
        let path = test_path("conflict.md");
        let name = path.to_string_lossy().to_string();
        atomic_write(&path, b"external").unwrap();
        assert!(write_text_file_checked(name.clone(), "mine".into(), "old".into()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
        write_text_file_checked(name.clone(), "mine".into(), "external".into()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "mine");
        // 另一窗口已经写入相同内容，无需报冲突。
        write_text_file_checked(name.clone(), "mine".into(), "old".into()).unwrap();
        fs::remove_file(&path).unwrap();
        assert!(write_text_file_checked(name, "mine".into(), "mine".into()).is_err());
        assert!(!path.exists());
    }
}
