//! 长任务：jobId / 进度事件 / 取消标志。
//! 短任务仍可用同步 command；重计算可在后台线程里轮询 cancel。

use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

static JOB_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgress {
    pub job_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskError {
    pub job_id: String,
    pub message: String,
}

#[derive(Default)]
struct JobRegistry {
    cancels: HashMap<String, Arc<AtomicBool>>,
}

fn registry() -> &'static Mutex<JobRegistry> {
    static REG: OnceLock<Mutex<JobRegistry>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(JobRegistry::default()))
}

/// 分配 job，返回 (job_id, cancel_flag)
pub fn create_job() -> (String, Arc<AtomicBool>) {
    let id = format!("job-{}", JOB_SEQ.fetch_add(1, Ordering::Relaxed));
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut reg) = registry().lock() {
        reg.cancels.insert(id.clone(), Arc::clone(&flag));
    }
    (id, flag)
}

#[allow(dead_code)] // 后台线程任务轮询取消时使用
pub fn is_cancelled(flag: &AtomicBool) -> bool {
    flag.load(Ordering::Relaxed)
}

pub fn finish_job(job_id: &str) {
    if let Ok(mut reg) = registry().lock() {
        reg.cancels.remove(job_id);
    }
}

pub fn emit_progress(app: &AppHandle, progress: TaskProgress) {
    let _ = app.emit("task-progress", progress);
}

#[allow(dead_code)] // 异步任务失败路径
pub fn emit_error(app: &AppHandle, job_id: String, message: String) {
    let _ = app.emit("task-error", TaskError { job_id, message });
}

/// 短任务阶段进度（同步 command 内调用）
pub fn emit_phase(
    app: &AppHandle,
    job_id: &str,
    phase: &str,
    percent: f64,
    message: &str,
) {
    emit_progress(
        app,
        TaskProgress {
            job_id: job_id.to_string(),
            phase: Some(phase.to_string()),
            percent: Some(percent.clamp(0.0, 100.0)),
            message: Some(message.to_string()),
        },
    );
}

/// 前端可调用：取消进行中的任务
#[tauri::command]
pub fn cancel_task(job_id: String) -> Result<bool, String> {
    let reg = registry()
        .lock()
        .map_err(|_| "任务注册表不可用".to_string())?;
    if let Some(flag) = reg.cancels.get(&job_id) {
        flag.store(true, Ordering::Relaxed);
        Ok(true)
    } else {
        Ok(false)
    }
}
