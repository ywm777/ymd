//! 隔离式文档转换工作进程。
//!
//! 第三方 Office/PDF 解析器通常无法在函数内部安全中断。主进程因此把重型导入
//! 放到当前可执行文件的 worker 模式中；取消或超时时直接终止子进程，保证 UI 与
//! 草稿进程继续存活。

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use crate::commands::anydoc_import::{self, AnydocConvertResult};
use crate::commands::convert::{self, OfficeConvertResult};
use crate::commands::docx_import;
use crate::limits::{
    ensure_generated_text_size, ensure_source_document_size, MAX_MARKDOWN_BYTES,
    MAX_RENDERED_HTML_BYTES,
};

const WORKER_FLAG: &str = "--markflow-convert-worker";
const WORKER_POLL_INTERVAL: Duration = Duration::from_millis(40);
const WORKER_TIMEOUT: Duration = Duration::from_secs(5 * 60);
static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy)]
pub enum WorkerKind {
    Document,
    Docx,
    Xlsx,
}

impl WorkerKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Document => "document",
            Self::Docx => "docx",
            Self::Xlsx => "xlsx",
        }
    }

    fn parse(value: &OsStr) -> Option<Self> {
        match value.to_str()? {
            "document" => Some(Self::Document),
            "docx" => Some(Self::Docx),
            "xlsx" => Some(Self::Xlsx),
            _ => None,
        }
    }
}

pub enum WorkerSource {
    Path(PathBuf),
    Bytes { bytes: Vec<u8>, extension: String },
}

#[derive(Debug, Serialize, Deserialize)]
struct WorkerResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn temp_path(role: &str, extension: &str) -> PathBuf {
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let ext = extension.trim().trim_start_matches('.');
    let suffix = if ext.is_empty() {
        String::new()
    } else {
        format!(".{ext}")
    };
    std::env::temp_dir().join(format!(
        "markflow-{role}-{}-{seq}{suffix}",
        std::process::id()
    ))
}

fn validate_office_result(result: &OfficeConvertResult) -> Result<(), String> {
    ensure_generated_text_size(
        result.markdown.len(),
        "转换后的 Markdown",
        MAX_MARKDOWN_BYTES,
    )?;
    ensure_generated_text_size(result.html.len(), "原文预览", MAX_RENDERED_HTML_BYTES)
}

fn execute_worker(kind: WorkerKind, input: &Path, save_images: bool) -> Result<Value, String> {
    let meta = fs::metadata(input).map_err(|error| format!("无法访问文档：{error}"))?;
    if !meta.is_file() {
        return Err("路径不是有效的文档文件".into());
    }
    ensure_source_document_size(meta.len(), "文档")?;

    match kind {
        WorkerKind::Document => {
            let result: AnydocConvertResult = anydoc_import::convert_path(input)?;
            serde_json::to_value(result).map_err(|error| format!("序列化转换结果失败：{error}"))
        }
        WorkerKind::Docx => {
            let bytes = fs::read(input).map_err(|error| format!("读取 Word 失败：{error}"))?;
            let result = docx_import::convert_docx_bytes(&bytes, input.to_str(), save_images)?;
            validate_office_result(&result)?;
            serde_json::to_value(result).map_err(|error| format!("序列化转换结果失败：{error}"))
        }
        WorkerKind::Xlsx => {
            let bytes = fs::read(input).map_err(|error| format!("读取 Excel 失败：{error}"))?;
            let result = convert::xlsx_bytes_to_result(&bytes)?;
            validate_office_result(&result)?;
            serde_json::to_value(result).map_err(|error| format!("序列化转换结果失败：{error}"))
        }
    }
}

/// 若当前进程由主程序以 worker 模式拉起，完成转换并返回退出码。
/// 普通桌面启动返回 `None`，继续创建 Tauri 窗口。
pub fn run_from_process_args() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new(WORKER_FLAG)) {
        return None;
    }

    let kind = args.next().as_deref().and_then(WorkerKind::parse);
    let input = args.next().map(PathBuf::from);
    let output = args.next().map(PathBuf::from);
    let save_images = args
        .next()
        .as_deref()
        .and_then(OsStr::to_str)
        .is_some_and(|value| value == "1");

    let response = match (kind, input, output.as_ref()) {
        (Some(kind), Some(input), Some(_)) => match execute_worker(kind, &input, save_images) {
            Ok(result) => WorkerResponse {
                ok: true,
                result: Some(result),
                error: None,
            },
            Err(error) => WorkerResponse {
                ok: false,
                result: None,
                error: Some(error),
            },
        },
        _ => WorkerResponse {
            ok: false,
            result: None,
            error: Some("转换工作进程参数无效".into()),
        },
    };

    let Some(output) = output else {
        return Some(2);
    };
    let serialized = match serde_json::to_vec(&response) {
        Ok(value) => value,
        Err(_) => return Some(3),
    };
    match fs::write(output, serialized) {
        Ok(()) => Some(0),
        Err(_) => Some(4),
    }
}

fn stage_source(source: WorkerSource) -> Result<(PathBuf, bool), String> {
    match source {
        WorkerSource::Path(path) => Ok((path, false)),
        WorkerSource::Bytes { bytes, extension } => {
            ensure_source_document_size(bytes.len() as u64, "文档")?;
            let path = temp_path("worker-input", &extension);
            fs::write(&path, bytes).map_err(|error| format!("准备转换文件失败：{error}"))?;
            Ok((path, true))
        }
    }
}

fn wait_for_child(
    child: &mut Child,
    cancel: &AtomicBool,
    timeout: Duration,
) -> Result<ExitStatus, String> {
    let started = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("任务已取消".into());
        }
        if started.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err("转换超过 5 分钟，已自动停止。请压缩图片或拆分文档后重试".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => thread::sleep(WORKER_POLL_INTERVAL),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("转换工作进程异常：{error}"));
            }
        }
    }
}

/// 在隔离子进程中运行转换。取消和超时都会终止子进程。
pub fn run_isolated<T: DeserializeOwned>(
    kind: WorkerKind,
    source: WorkerSource,
    save_images: bool,
    cancel: &AtomicBool,
) -> Result<T, String> {
    if cancel.load(Ordering::Relaxed) {
        return Err("任务已取消".into());
    }

    let (input, remove_input) = stage_source(source)?;
    let output = temp_path("worker-output", "json");
    let executable =
        std::env::current_exe().map_err(|error| format!("无法定位转换工作进程：{error}"))?;
    let mut command = Command::new(executable);
    command
        .arg(WORKER_FLAG)
        .arg(kind.as_str())
        .arg(&input)
        .arg(&output)
        .arg(if save_images { "1" } else { "0" })
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动转换工作进程：{error}"))?;
    let status = match wait_for_child(&mut child, cancel, WORKER_TIMEOUT) {
        Ok(status) => status,
        Err(error) => {
            if remove_input {
                let _ = fs::remove_file(&input);
            }
            let _ = fs::remove_file(&output);
            return Err(error);
        }
    };

    if remove_input {
        let _ = fs::remove_file(&input);
    }
    let response_bytes = fs::read(&output)
        .map_err(|error| format!("转换工作进程未返回结果（退出状态 {status}）：{error}"))?;
    let _ = fs::remove_file(&output);
    let response: WorkerResponse = serde_json::from_slice(&response_bytes)
        .map_err(|error| format!("读取转换结果失败：{error}"))?;
    if !response.ok {
        return Err(response.error.unwrap_or_else(|| "文档转换失败".into()));
    }
    let value = response
        .result
        .ok_or_else(|| "转换工作进程返回空结果".to_string())?;
    serde_json::from_value(value).map_err(|error| format!("解析转换结果失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn cancelled_job_does_not_spawn_worker() {
        let cancel = AtomicBool::new(true);
        let result = run_isolated::<OfficeConvertResult>(
            WorkerKind::Xlsx,
            WorkerSource::Bytes {
                bytes: vec![1],
                extension: "xlsx".into(),
            },
            false,
            &cancel,
        );
        assert_eq!(result.expect_err("应取消"), "任务已取消");
    }

    #[test]
    fn worker_kind_roundtrips() {
        assert!(matches!(
            WorkerKind::parse(OsStr::new(WorkerKind::Docx.as_str())),
            Some(WorkerKind::Docx)
        ));
    }

    #[test]
    fn running_child_is_actually_killed_when_cancelled() {
        let mut command = if cfg!(windows) {
            let mut command = Command::new("powershell.exe");
            command.args(["-NoProfile", "-Command", "Start-Sleep -Seconds 5"]);
            command
        } else {
            let mut command = Command::new("sleep");
            command.arg("5");
            command
        };
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut child = command.spawn().expect("spawn sleeping child");
        let cancel = Arc::new(AtomicBool::new(false));
        let signal = Arc::clone(&cancel);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            signal.store(true, Ordering::Relaxed);
        });

        let started = Instant::now();
        let error = wait_for_child(&mut child, cancel.as_ref(), Duration::from_secs(3))
            .expect_err("child should be cancelled");
        assert_eq!(error, "任务已取消");
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(child.try_wait().expect("query child").is_some());
    }
}
