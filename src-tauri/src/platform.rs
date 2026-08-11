//! 跨平台「用系统默认程序打开」与关联变更通知。

// Windows：ShellExecuteW（无 cmd 黑框、无引号转义问题）
#[cfg(windows)]
mod windows_impl {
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

    pub fn shell_open(target: &str) -> Result<(), String> {
        let op = wide("open");
        let file = wide(target);
        let h = unsafe {
            ShellExecuteW(
                0,
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if h as usize <= 32 {
            Err(format!("无法打开（错误码 {h}）"))
        } else {
            Ok(())
        }
    }

    pub fn notify_association_changed() {
        unsafe { SHChangeNotify(0x0800_0000, 0, std::ptr::null(), std::ptr::null()) }
    }
}

#[cfg(windows)]
pub use windows_impl::{notify_association_changed, shell_open};

// macOS / Linux
#[cfg(not(windows))]
mod unix_impl {
    use std::process::Command;

    pub fn shell_open(target: &str) -> Result<(), String> {
        let cmd = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        match Command::new(cmd).arg(target).status() {
            Ok(s) if s.success() => Ok(()),
            Ok(_) => Err("打开失败".into()),
            Err(e) => Err(format!("无法打开：{e}")),
        }
    }

    pub fn notify_association_changed() {}
}

#[cfg(not(windows))]
pub use unix_impl::{notify_association_changed, shell_open};
