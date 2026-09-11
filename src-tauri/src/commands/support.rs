//! 关于与支持：只暴露固定的本机诊断字段和受控目录入口。

use crate::platform::shell_open;
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportInfo {
    pub app_version: String,
    pub platform: String,
    pub architecture: String,
    pub build_profile: String,
    pub config_dir: String,
    pub data_dir: String,
    pub log_dir: String,
}

fn display_platform() -> String {
    match std::env::consts::OS {
        "windows" => "Windows",
        "macos" => "macOS",
        "linux" => "Linux",
        other => other,
    }
    .to_string()
}

fn ensure_dir(path: PathBuf, label: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(&path).map_err(|error| format!("无法创建{label}：{error}"))?;
    Ok(path)
}

fn support_dirs(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    let resolver = app.path();
    let config = ensure_dir(
        resolver
            .app_config_dir()
            .map_err(|error| format!("无法定位配置目录：{error}"))?,
        "配置目录",
    )?;
    let data = ensure_dir(
        resolver
            .app_data_dir()
            .map_err(|error| format!("无法定位数据目录：{error}"))?,
        "数据目录",
    )?;
    let logs = ensure_dir(
        resolver
            .app_log_dir()
            .map_err(|error| format!("无法定位日志目录：{error}"))?,
        "日志目录",
    )?;
    Ok((config, data, logs))
}

fn support_document(app: &tauri::AppHandle, file_name: &str) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join(file_name));
        candidates.push(resource_dir.join("_up_").join(file_name));
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(file_name),
    );
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| format!("未找到 {file_name}"))
}

#[tauri::command]
pub fn support_info(app: tauri::AppHandle) -> Result<SupportInfo, String> {
    let (config, data, logs) = support_dirs(&app)?;
    Ok(SupportInfo {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: display_platform(),
        architecture: std::env::consts::ARCH.to_string(),
        build_profile: if cfg!(debug_assertions) {
            "Debug"
        } else {
            "Release"
        }
        .to_string(),
        config_dir: config.to_string_lossy().to_string(),
        data_dir: data.to_string_lossy().to_string(),
        log_dir: logs.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn open_support_target(app: tauri::AppHandle, target: String) -> Result<(), String> {
    let (config, _data, logs) = support_dirs(&app)?;
    let path = match target.as_str() {
        "config" => config,
        "logs" => logs,
        "license" => support_document(&app, "LICENSE")?,
        "third-party" => support_document(&app, "THIRD_PARTY_NOTICES.md")?,
        _ => return Err("不支持的支持入口".to_string()),
    };
    shell_open(&path.to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::display_platform;

    #[test]
    fn display_platform_is_never_empty() {
        assert!(!display_platform().is_empty());
    }
}
