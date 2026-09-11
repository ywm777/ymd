//! 应用级资源预算。
//!
//! 第三方解析器仍负责格式内部的安全检查；这里先限制进入解析器的数据量，
//! 再限制返回 WebView 的文本和图片规模，避免异常文档拖垮整个桌面进程。

pub const MAX_SOURCE_DOCUMENT_BYTES: u64 = 128 * 1024 * 1024;
pub const MAX_MARKDOWN_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_RENDERED_HTML_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_EMBEDDED_IMAGES: usize = 2_000;
pub const MAX_EMBEDDED_IMAGE_BYTES: usize = 256 * 1024 * 1024;
pub const MAX_DOCUMENT_BLOCKS: usize = 200_000;

pub fn ensure_source_document_size(bytes: u64, label: &str) -> Result<(), String> {
    if bytes == 0 {
        return Err(format!("{label}为空"));
    }
    if bytes > MAX_SOURCE_DOCUMENT_BYTES {
        return Err(format!(
            "{label}超过 128 MB 安全上限，请先压缩图片或拆分文档"
        ));
    }
    Ok(())
}

pub fn ensure_generated_text_size(bytes: usize, label: &str, max: usize) -> Result<(), String> {
    if bytes > max {
        return Err(format!(
            "{label}超过 {} MB 安全上限，请拆分文档后重试",
            max / 1024 / 1024
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_document_limit_accepts_boundary() {
        assert!(ensure_source_document_size(MAX_SOURCE_DOCUMENT_BYTES, "文档").is_ok());
    }

    #[test]
    fn source_document_limit_rejects_empty_and_oversized() {
        assert!(ensure_source_document_size(0, "文档").is_err());
        assert!(ensure_source_document_size(MAX_SOURCE_DOCUMENT_BYTES + 1, "文档").is_err());
    }

    #[test]
    fn generated_text_limit_rejects_oversized_output() {
        assert!(ensure_generated_text_size(11, "结果", 10).is_err());
    }
}
