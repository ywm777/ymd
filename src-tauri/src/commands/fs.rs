//! 本机文件读写与工作区路径操作。

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::ipc::Response;

static WINDOW_COUNTER: AtomicU64 = AtomicU64::new(1);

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
    fs::write(&path, content).map_err(|e| format!("写入文件失败：{e}"))
}

/// 写入二进制文件（用于导出 .docx）
#[tauri::command]
pub fn write_file_bytes(path: String, bytes: Vec<u8>) -> Result<(), String> {
    fs::write(&path, bytes).map_err(|e| format!("写入文件失败：{e}"))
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

/// 删除本地文件或文件夹（文件夹递归删除）。前端需二次确认。
#[tauri::command]
pub fn delete_path(path: String) -> Result<(), String> {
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
        .title("MarkFlow 文档转换工作台")
        .inner_size(1320.0, 820.0)
        .min_inner_size(960.0, 640.0)
        .decorations(false)
        .visible(false)
        .center()
        .build()
        .map(|_| ())
        .map_err(|e| format!("新建窗口失败：{e}"))
}
