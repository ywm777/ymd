//! Word(.docx) → 源 HTML + Markdown（Phase 2）。
//! 使用 docx-rs 解析 OOXML；表格展开 gridSpan / verticalMerge。

use docx_rs::*;
use image::imageops::FilterType;
use image::GenericImageView;
use serde::Serialize;
use serde_json::Value as JsonValue;
use std::collections::HashMap;
use std::fs;
use std::io::Cursor;
use std::path::Path;
use tauri::AppHandle;

use super::convert::OfficeConvertResult;
use crate::jobs::{create_job, emit_phase, finish_job};
use crate::worker::{run_isolated, WorkerKind, WorkerSource};

/// 单张图：原图字节（打开阶段不预压缩）
struct ImageAsset {
    /// 包内路径，用于猜扩展名
    media_path: String,
    original: Vec<u8>,
}

/// rId → 资源
type ImageMap = HashMap<String, ImageAsset>;

/// rId → Markdown 相对路径（仅 save_images 成功时）
type SavedImagePaths = HashMap<String, String>;

/// 预留：按需预览 data URL（打开阶段为空，避免卡顿）
type ImageDataUrls = HashMap<String, String>;

const PREVIEW_MAX_EDGE_PX: u32 = 720;
const PREVIEW_JPEG_QUALITY: u8 = 65;
const RAW_IMAGE_HARD_LIMIT: usize = 20 * 1024 * 1024;
const PREVIEW_BYTES_LIMIT: usize = 180 * 1024;

pub(crate) fn make_preview_jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.is_empty() || bytes.len() > RAW_IMAGE_HARD_LIMIT {
        return None;
    }
    let img = image::load_from_memory(bytes).ok()?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let long = w.max(h);
    let resized = if long > PREVIEW_MAX_EDGE_PX {
        let scale = PREVIEW_MAX_EDGE_PX as f64 / long as f64;
        let nw = ((w as f64) * scale).round().max(1.0) as u32;
        let nh = ((h as f64) * scale).round().max(1.0) as u32;
        img.resize(nw, nh, FilterType::Triangle)
    } else {
        img
    };
    let mut out = Cursor::new(Vec::new());
    let mut encoder =
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, PREVIEW_JPEG_QUALITY);
    encoder.encode_image(&resized).ok()?;
    let jpeg = out.into_inner();
    if jpeg.is_empty() {
        return None;
    }
    if jpeg.len() <= PREVIEW_BYTES_LIMIT {
        return Some(jpeg);
    }
    let (w2, h2) = resized.dimensions();
    let smaller = resized.resize((w2 / 2).max(1), (h2 / 2).max(1), FilterType::Triangle);
    let mut out2 = Cursor::new(Vec::new());
    let mut enc2 = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out2, 58);
    enc2.encode_image(&smaller).ok()?;
    let jpeg2 = out2.into_inner();
    if jpeg2.is_empty() || jpeg2.len() > PREVIEW_BYTES_LIMIT {
        return None;
    }
    Some(jpeg2)
}

pub(crate) fn base64_encode(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    let mut i = 0;
    while i + 3 <= data.len() {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8) | (data[i + 2] as u32);
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(T[((n >> 6) & 63) as usize] as char);
        out.push(T[(n & 63) as usize] as char);
        i += 3;
    }
    let rest = data.len() - i;
    if rest == 1 {
        let n = (data[i] as u32) << 16;
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rest == 2 {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8);
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(T[((n >> 6) & 63) as usize] as char);
        out.push('=');
    }
    out
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WordImagePreview {
    pub index: usize,
    pub data_url: String,
}

fn build_image_map(docx: &Docx) -> ImageMap {
    let mut map = ImageMap::new();
    for (id, path, Image(original), Png(preview)) in &docx.images {
        if original.is_empty() && preview.is_empty() {
            continue;
        }
        let bytes = if !original.is_empty() {
            original.clone()
        } else {
            preview.clone()
        };
        map.insert(
            id.clone(),
            ImageAsset {
                media_path: path.clone(),
                original: bytes,
            },
        );
    }
    map
}

/// 转换阶段不预编码图片：保持转换瞬间完成（仅写 word-image-N 占位符）。
/// 图片由前端批量取图命令（`docx_all_preview_images`）一次性读取+并行压缩，
/// 避免逐张重读 docx。
fn build_image_data_urls(_images: &ImageMap) -> ImageDataUrls {
    ImageDataUrls::new()
}

fn guess_image_ext(media_path: &str, bytes: &[u8]) -> &'static str {
    let lower = media_path.to_ascii_lowercase();
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        return "jpg";
    }
    if lower.ends_with(".gif") {
        return "gif";
    }
    if lower.ends_with(".webp") {
        return "webp";
    }
    if lower.ends_with(".bmp") {
        return "bmp";
    }
    if lower.ends_with(".png") {
        return "png";
    }
    // magic
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        return "png";
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return "jpg";
    }
    if bytes.starts_with(b"GIF8") {
        return "gif";
    }
    if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "webp";
    }
    "png"
}

/// 按魔数判定 MIME（供原图直传 data URL 用）。
/// 浏览器能原生渲染的位图格式都覆盖；矢量图元文件（EMF/WMF）返回 octet-stream，调用方据此报错。
fn image_mime_from_bytes(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        return "image/png";
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return "image/jpeg";
    }
    if bytes.starts_with(b"GIF8") {
        return "image/gif";
    }
    if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp";
    }
    if bytes.starts_with(b"BM") {
        return "image/bmp";
    }
    // TIFF（II/MM 字节序）
    if bytes.len() >= 2
        && (bytes[0..2] == [0x49, 0x49] || bytes[0..2] == [0x4D, 0x4D])
        && bytes.len() >= 4
        && (bytes[2..4] == [0x2A, 0x00] || bytes[2..4] == [0x00, 0x2A])
    {
        return "image/tiff";
    }
    "application/octet-stream"
}

/// 用原图字节构造 data URL（MIME 由魔数判定）。
/// 用于 image crate 解码不了（如 BMP/TIFF）但浏览器原生能渲染的格式直传。
fn original_bytes_data_url(bytes: &[u8]) -> String {
    format!(
        "data:{};base64,{}",
        image_mime_from_bytes(bytes),
        base64_encode(bytes)
    )
}

fn sanitize_stem(name: &str) -> String {
    let stem = Path::new(name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    let cleaned: String = stem
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.');
    if cleaned.is_empty() {
        "document".into()
    } else {
        cleaned.chars().take(80).collect()
    }
}

/// 将图片写到「源 docx 同级 / {stem}_images / imageN.ext」，返回 rId → 相对路径
fn save_images_to_disk(
    images: &ImageMap,
    source_docx_path: &str,
    used_rids: &[String],
    warnings: &mut Vec<String>,
) -> SavedImagePaths {
    let mut saved = SavedImagePaths::new();
    if used_rids.is_empty() {
        return saved;
    }
    let src = Path::new(source_docx_path);
    let parent = match src.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => {
            warnings.push("无法确定 Word 所在目录，图片未落盘".into());
            return saved;
        }
    };
    let file_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("document.docx");
    let stem = sanitize_stem(file_name);
    let dir_name = format!("{stem}_images");
    let dir_path = parent.join(&dir_name);
    if let Err(e) = fs::create_dir_all(&dir_path) {
        warnings.push(format!("创建图片目录失败：{e}"));
        return saved;
    }

    let mut index = 0usize;
    for rid in used_rids {
        let Some(asset) = images.get(rid) else {
            continue;
        };
        if asset.original.is_empty() {
            continue;
        }
        index += 1;
        let ext = guess_image_ext(&asset.media_path, &asset.original);
        let file = format!("image{index}.{ext}");
        let abs = dir_path.join(&file);
        match fs::write(&abs, &asset.original) {
            Ok(()) => {
                // Markdown 相对路径：相对源 docx 所在目录（用户保存 md 到同目录时可用）
                let rel = format!("{dir_name}/{file}").replace('\\', "/");
                saved.insert(rid.clone(), rel);
            }
            Err(e) => {
                warnings.push(format!("写入图片 {file} 失败：{e}"));
            }
        }
    }
    if !saved.is_empty() {
        warnings.push(format!(
            "已保存 {} 张图片到「{}」",
            saved.len(),
            dir_path.display()
        ));
    }
    saved
}

fn collect_used_image_rids(docx: &Docx, images: &ImageMap) -> Vec<String> {
    let mut order = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut visit_run = |run: &Run| {
        for child in &run.children {
            if let RunChild::Drawing(drawing) = child {
                if let Some(rid) = drawing_image_rid(drawing) {
                    if images.contains_key(&rid) && seen.insert(rid.clone()) {
                        order.push(rid);
                    }
                }
            }
        }
    };
    for child in &docx.document.children {
        if let DocumentChild::Paragraph(p) = child {
            for pc in &p.children {
                match pc {
                    ParagraphChild::Run(run) => visit_run(run),
                    ParagraphChild::Hyperlink(link) => {
                        for c in &link.children {
                            if let ParagraphChild::Run(run) = c {
                                visit_run(run);
                            }
                        }
                    }
                    ParagraphChild::Insert(ins) => {
                        for c in &ins.children {
                            if let InsertChild::Run(run) = c {
                                visit_run(run.as_ref());
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    // 正文未引用但包内存在的图也导出（可选：仅 used）
    order
}

/// 文档中所有 Drawing 引用的 rId，**按出现顺序、不去重**。
///
/// 与 `convert_docx_bytes` 生成的 `word-image-N` 占位符编号一一对应：
/// 占位符按「每个 Drawing 出现一次」递增编号，因此取图也必须按出现次数（不去重）
/// 才能让 index N 命中同一张图。否则重复图（页眉 logo / 重复图标）会让编号越界。
fn collect_drawing_rids_in_order(docx: &Docx) -> Vec<String> {
    let mut order = Vec::new();
    let mut visit_run = |run: &Run| {
        for child in &run.children {
            if let RunChild::Drawing(drawing) = child {
                if let Some(rid) = drawing_image_rid(drawing) {
                    order.push(rid);
                }
            }
        }
    };
    for child in &docx.document.children {
        if let DocumentChild::Paragraph(p) = child {
            for pc in &p.children {
                match pc {
                    ParagraphChild::Run(run) => visit_run(run),
                    ParagraphChild::Hyperlink(link) => {
                        for c in &link.children {
                            if let ParagraphChild::Run(run) = c {
                                visit_run(run);
                            }
                        }
                    }
                    ParagraphChild::Insert(ins) => {
                        for c in &ins.children {
                            if let InsertChild::Run(run) = c {
                                visit_run(run.as_ref());
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    order
}

fn drawing_image_rid(drawing: &Drawing) -> Option<String> {
    match &drawing.data {
        Some(DrawingData::Pic(pic)) if !pic.id.is_empty() => Some(pic.id.clone()),
        _ => None,
    }
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn unescape_xml(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn escape_md_cell(text: &str) -> String {
    text.replace('|', "\\|")
        .replace('\n', " ")
        .trim()
        .to_string()
}

fn is_truthy_flag(v: &JsonValue) -> bool {
    match v {
        JsonValue::Bool(b) => *b,
        JsonValue::Object(map) => map
            .get("val")
            .map(|x| match x {
                JsonValue::Bool(b) => *b,
                JsonValue::String(s) => s != "false" && s != "0",
                JsonValue::Number(n) => n.as_i64() != Some(0),
                _ => true,
            })
            .unwrap_or(true),
        JsonValue::Null => false,
        _ => true,
    }
}

fn run_flags(run: &Run) -> (bool, bool, bool, bool) {
    // bold / italic / strike / code-ish (via font name)
    let prop = serde_json::to_value(&run.run_property).unwrap_or(JsonValue::Null);
    let bold = prop.get("bold").map(is_truthy_flag).unwrap_or(false)
        || prop.get("boldCs").map(is_truthy_flag).unwrap_or(false);
    let italic = prop.get("italic").map(is_truthy_flag).unwrap_or(false)
        || prop.get("italicCs").map(is_truthy_flag).unwrap_or(false);
    let strike = prop.get("strike").map(is_truthy_flag).unwrap_or(false)
        || prop.get("dstrike").map(is_truthy_flag).unwrap_or(false);
    let mono = prop
        .get("fonts")
        .and_then(|f| f.get("ascii").or_else(|| f.get("hiAnsi")))
        .and_then(|v| v.as_str())
        .map(|name| {
            let lower = name.to_ascii_lowercase();
            lower.contains("consolas")
                || lower.contains("courier")
                || lower.contains("mono")
                || lower.contains("menlo")
        })
        .unwrap_or(false);
    (bold, italic, strike, mono)
}

fn wrap_md_inline(text: &str, bold: bool, italic: bool, strike: bool, mono: bool) -> String {
    if text.is_empty() {
        return String::new();
    }
    // 空白不包格式标记，避免破坏列表/段落
    if text.trim().is_empty() {
        return text.to_string();
    }
    let mut s = text.to_string();
    if mono {
        s = format!("`{}`", s.replace('`', "'"));
    }
    if bold {
        s = format!("**{s}**");
    }
    if italic {
        s = format!("*{s}*");
    }
    if strike {
        s = format!("~~{s}~~");
    }
    s
}

fn wrap_html_inline(text: &str, bold: bool, italic: bool, strike: bool, mono: bool) -> String {
    if text.is_empty() {
        return String::new();
    }
    let mut s = escape_html(text).replace('\n', "<br>");
    if mono {
        s = format!("<code>{s}</code>");
    }
    if bold {
        s = format!("<strong>{s}</strong>");
    }
    if italic {
        s = format!("<em>{s}</em>");
    }
    if strike {
        s = format!("<s>{s}</s>");
    }
    s
}

fn render_run_md(run: &Run, saved: &SavedImagePaths, _data_urls: &ImageDataUrls) -> String {
    let (bold, italic, strike, mono) = run_flags(run);
    let mut out = String::new();
    let mut text_buf = String::new();
    let flush_text = |buf: &mut String, out: &mut String| {
        if buf.is_empty() {
            return;
        }
        out.push_str(&wrap_md_inline(buf, bold, italic, strike, mono));
        buf.clear();
    };
    for child in &run.children {
        match child {
            RunChild::Text(t) => text_buf.push_str(&unescape_xml(&t.text)),
            RunChild::Tab(_) | RunChild::PTab(_) => text_buf.push('\t'),
            RunChild::Break(_) | RunChild::CarriageReturn(_) => text_buf.push('\n'),
            RunChild::InstrTextString(s) => text_buf.push_str(s),
            RunChild::Drawing(drawing) => {
                flush_text(&mut text_buf, &mut out);
                // 落盘相对路径优先；否则用 word-image 占位，前端批量取图命令一次解析。
                if let Some(rid) = drawing_image_rid(drawing) {
                    if let Some(rel) = saved.get(&rid) {
                        if rel
                            .chars()
                            .any(|c| c.is_whitespace() || c == '(' || c == ')')
                        {
                            out.push_str(&format!("![图片](<{rel}>)"));
                        } else {
                            out.push_str(&format!("![图片]({rel})"));
                        }
                    } else {
                        out.push_str("![图片](word-image)");
                    }
                }
            }
            _ => {}
        }
    }
    flush_text(&mut text_buf, &mut out);
    out
}

fn render_run_html(
    run: &Run,
    _images: &ImageMap,
    saved: &SavedImagePaths,
    _data_urls: &ImageDataUrls,
) -> String {
    let (bold, italic, strike, mono) = run_flags(run);
    let mut out = String::new();
    let mut text_buf = String::new();
    let flush_text = |buf: &mut String, out: &mut String| {
        if buf.is_empty() {
            return;
        }
        out.push_str(&wrap_html_inline(buf, bold, italic, strike, mono));
        buf.clear();
    };
    for child in &run.children {
        match child {
            RunChild::Text(t) => text_buf.push_str(&unescape_xml(&t.text)),
            RunChild::Tab(_) | RunChild::PTab(_) => text_buf.push('\t'),
            RunChild::Break(_) | RunChild::CarriageReturn(_) => text_buf.push('\n'),
            RunChild::InstrTextString(s) => text_buf.push_str(s),
            RunChild::Drawing(drawing) => {
                flush_text(&mut text_buf, &mut out);
                if let Some(rid) = drawing_image_rid(drawing) {
                    // 落盘相对路径优先；否则 word-image 占位，前端批量取图解析。
                    if let Some(rel) = saved.get(&rid) {
                        let safe = escape_html(rel);
                        out.push_str(&format!(
                            r#"<img class="source-embedded-image" src="{safe}" data-mf-rel="{safe}" alt="图片" loading="lazy" decoding="async" />"#
                        ));
                    } else {
                        out.push_str(
                            r#"<img class="source-embedded-image" src="word-image" data-mf-rel="word-image" alt="图片" loading="lazy" decoding="async" />"#,
                        );
                    }
                }
            }
            _ => {}
        }
    }
    flush_text(&mut text_buf, &mut out);
    out
}

fn paragraph_children_md(
    children: &[ParagraphChild],
    saved: &SavedImagePaths,
    data_urls: &ImageDataUrls,
) -> String {
    let mut out = String::new();
    for child in children {
        match child {
            ParagraphChild::Run(run) => out.push_str(&render_run_md(run, saved, data_urls)),
            ParagraphChild::Hyperlink(link) => {
                let label = paragraph_children_md(&link.children, saved, data_urls);
                let href = match &link.link {
                    HyperlinkData::External { path, .. } => path.clone(),
                    HyperlinkData::Anchor { anchor } => format!("#{anchor}"),
                };
                if label.is_empty() {
                    out.push_str(&format!("<{href}>"));
                } else {
                    out.push_str(&format!("[{label}]({href})"));
                }
            }
            ParagraphChild::Insert(ins) => {
                // 修订：插入内容保留
                for c in &ins.children {
                    if let InsertChild::Run(run) = c {
                        out.push_str(&render_run_md(run.as_ref(), saved, data_urls));
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn paragraph_children_html(
    children: &[ParagraphChild],
    images: &ImageMap,
    saved: &SavedImagePaths,
    data_urls: &ImageDataUrls,
) -> String {
    let mut out = String::new();
    for child in children {
        match child {
            ParagraphChild::Run(run) => {
                out.push_str(&render_run_html(run, images, saved, data_urls))
            }
            ParagraphChild::Hyperlink(link) => {
                let label = paragraph_children_html(&link.children, images, saved, data_urls);
                let href = match &link.link {
                    HyperlinkData::External { path, .. } => escape_html(path),
                    HyperlinkData::Anchor { anchor } => format!("#{}", escape_html(anchor)),
                };
                out.push_str(&format!(r#"<a href="{href}">{label}</a>"#));
            }
            ParagraphChild::Insert(ins) => {
                for c in &ins.children {
                    if let InsertChild::Run(run) = c {
                        out.push_str(&render_run_html(run.as_ref(), images, saved, data_urls));
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn heading_level(p: &Paragraph) -> Option<usize> {
    if let Some(lvl) = p.property.outline_lvl.as_ref() {
        let level = lvl.v + 1;
        if (1..=6).contains(&level) {
            return Some(level);
        }
    }
    if let Some(style) = p.property.style.as_ref() {
        let raw = style.val.trim();
        let lower = raw.to_ascii_lowercase().replace(' ', "");
        for n in 1..=6 {
            if lower == format!("heading{n}")
                || lower == format!("标题{n}")
                || lower == format!("标题{n}")
                || lower.ends_with(&format!("heading{n}"))
            {
                return Some(n);
            }
        }
        // 中文 Word 常见：标题 1
        for n in 1..=6 {
            if raw.contains(&format!("标题 {n}")) || raw.contains(&format!("标题{n}")) {
                return Some(n);
            }
        }
    }
    None
}

fn is_list_item(p: &Paragraph) -> bool {
    p.has_numbering || p.property.numbering_property.is_some()
}

fn paragraph_plain_text(p: &Paragraph) -> String {
    // 表格单元格等场景不需要图片 data URL
    let empty_saved = SavedImagePaths::new();
    let empty_urls = ImageDataUrls::new();
    let raw = paragraph_children_md(&p.children, &empty_saved, &empty_urls);
    // 去掉图片 markdown，避免单元格塞入超长 base64
    let mut s = String::new();
    let mut rest = raw.as_str();
    while let Some(start) = rest.find("![") {
        s.push_str(&rest[..start]);
        if let Some(mid) = rest[start..].find("](") {
            let after = &rest[start + mid + 2..];
            if let Some(end) = after.find(')') {
                rest = &after[end + 1..];
                continue;
            }
        }
        // 解析失败：丢弃剩余图片标记前缀
        rest = &rest[start + 2..];
    }
    s.push_str(rest);
    s.replace("**", "")
        .replace(['*', '`'], "")
        .replace("~~", "")
        .replace("![图片](word-image)", "")
        .trim()
        .to_string()
}

fn render_paragraph_md(
    p: &Paragraph,
    saved: &SavedImagePaths,
    data_urls: &ImageDataUrls,
) -> String {
    let body = paragraph_children_md(&p.children, saved, data_urls);
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(level) = heading_level(p) {
        return format!("{} {}\n", "#".repeat(level), trimmed);
    }
    if is_list_item(p) {
        return format!("- {trimmed}\n");
    }
    format!("{trimmed}\n\n")
}

fn render_paragraph_html(
    p: &Paragraph,
    images: &ImageMap,
    saved: &SavedImagePaths,
    data_urls: &ImageDataUrls,
) -> String {
    let body = paragraph_children_html(&p.children, images, saved, data_urls);
    if body.trim().is_empty() {
        return String::new();
    }
    if let Some(level) = heading_level(p) {
        return format!("<h{level}>{body}</h{level}>");
    }
    if is_list_item(p) {
        return format!("<li>{body}</li>");
    }
    format!("<p>{body}</p>")
}

fn cell_grid_span(cell: &TableCell) -> usize {
    let prop = serde_json::to_value(&cell.property).unwrap_or(JsonValue::Null);
    prop.get("gridSpan")
        .and_then(|v| v.as_u64())
        .unwrap_or(1)
        .max(1) as usize
}

fn cell_vmerge(cell: &TableCell) -> Option<&'static str> {
    let prop = serde_json::to_value(&cell.property).unwrap_or(JsonValue::Null);
    match prop.get("verticalMerge").and_then(|v| v.as_str()) {
        Some("continue") => Some("continue"),
        Some("restart") => Some("restart"),
        _ => None,
    }
}

fn cell_text(cell: &TableCell) -> String {
    let mut parts = Vec::new();
    for child in &cell.children {
        match child {
            TableCellContent::Paragraph(p) => {
                let t = paragraph_plain_text(p);
                if !t.is_empty() {
                    parts.push(t);
                }
            }
            TableCellContent::Table(inner) => {
                // 嵌套表：压成一行文本
                parts.push(table_to_plain(inner));
            }
            _ => {}
        }
    }
    parts.join(" ").replace('\n', " ").trim().to_string()
}

fn table_to_plain(table: &Table) -> String {
    let mut cells = Vec::new();
    for row in &table.rows {
        let TableChild::TableRow(r) = row;
        for c in &r.cells {
            let TableRowChild::TableCell(cell) = c;
            let t = cell_text(cell);
            if !t.is_empty() {
                cells.push(t);
            }
        }
    }
    cells.join(" ")
}

/// 展开 colspan / rowspan 成规整网格（对齐前端 tableNodeToMarkdown）
fn table_to_grid(table: &Table) -> Vec<Vec<String>> {
    let mut grid: Vec<Vec<Option<String>>> = Vec::new();
    let mut r = 0usize;
    for row_child in &table.rows {
        let TableChild::TableRow(row) = row_child;
        while grid.len() <= r {
            grid.push(Vec::new());
        }
        let mut c = 0usize;
        for cell_child in &row.cells {
            let TableRowChild::TableCell(cell) = cell_child;
            while c < grid[r].len() && grid[r][c].is_some() {
                c += 1;
            }
            let colspan = cell_grid_span(cell);
            let vmerge = cell_vmerge(cell);
            // continue 的纵向合并：此行该位置被上方占用，docx 仍会写一个空 cell
            if vmerge == Some("continue") {
                // 仍推进列，但文本留空（上方已写）
                for i in 0..colspan {
                    while grid[r].len() <= c + i {
                        grid[r].push(None);
                    }
                    if grid[r][c + i].is_none() {
                        grid[r][c + i] = Some(String::new());
                    }
                }
                c += colspan;
                continue;
            }
            let text = cell_text(cell);
            // rowspan：docx-rs 用 vMerge restart + 后续 continue；无明确 rowspan 数时仅占本行
            // 对 restart：写文本；continue 行在上面处理为空
            while grid[r].len() <= c {
                grid[r].push(None);
            }
            grid[r][c] = Some(text);
            for i in 1..colspan {
                while grid[r].len() <= c + i {
                    grid[r].push(None);
                }
                grid[r][c + i] = Some(String::new());
            }
            c += colspan;
        }
        r += 1;
    }

    let width = grid.iter().map(|row| row.len()).max().unwrap_or(0);
    grid.into_iter()
        .map(|row| {
            let mut out = Vec::with_capacity(width);
            for i in 0..width {
                out.push(row.get(i).and_then(|x| x.clone()).unwrap_or_default());
            }
            out
        })
        .filter(|row| row.iter().any(|c| !c.trim().is_empty()) || !row.is_empty())
        .collect()
}

fn grid_to_markdown(grid: &[Vec<String>]) -> String {
    if grid.is_empty() {
        return String::new();
    }
    let width = grid.iter().map(|r| r.len()).max().unwrap_or(0).max(1);
    let pad = |row: &[String]| {
        let mut cells: Vec<String> = row.iter().map(|c| escape_md_cell(c)).collect();
        while cells.len() < width {
            cells.push(String::new());
        }
        format!("| {} |", cells.join(" | "))
    };
    let mut lines = vec![pad(&grid[0])];
    lines.push(format!(
        "| {} |",
        (0..width).map(|_| "---").collect::<Vec<_>>().join(" | ")
    ));
    if grid.len() > 1 {
        for row in grid.iter().skip(1) {
            lines.push(pad(row));
        }
    } else {
        lines.push(pad(&vec![String::new(); width]));
    }
    lines.join("\n")
}

fn grid_to_html(grid: &[Vec<String>]) -> String {
    if grid.is_empty() {
        return "<table></table>".to_string();
    }
    let mut rows = String::new();
    for (i, row) in grid.iter().enumerate() {
        let tag = if i == 0 { "th" } else { "td" };
        let cells: String = row
            .iter()
            .map(|c| format!("<{tag}>{}</{tag}>", escape_html(c)))
            .collect();
        rows.push_str(&format!("<tr>{cells}</tr>"));
    }
    format!("<div class=\"source-table-wrap\"><table>{rows}</table></div>")
}

fn render_table_md(table: &Table) -> String {
    let grid = table_to_grid(table);
    if grid.is_empty() {
        return String::new();
    }
    format!("\n{}\n\n", grid_to_markdown(&grid))
}

fn render_table_html(table: &Table) -> String {
    let grid = table_to_grid(table);
    grid_to_html(&grid)
}

pub(crate) fn convert_docx_bytes(
    bytes: &[u8],
    source_path: Option<&str>,
    save_images: bool,
) -> Result<OfficeConvertResult, String> {
    if bytes.is_empty() {
        return Err("Word 文件为空".into());
    }
    // 读取包内图片字节；预览用压缩 JPEG base64 直接写入 MD/HTML
    let options = ReadDocxOptions::default().with_image_previews(false);
    let docx = read_docx_with_options(bytes, options).map_err(|e| format!("无法解析 Word：{e}"))?;
    let images = build_image_map(&docx);
    let data_urls = build_image_data_urls(&images);
    let mut warnings: Vec<String> = Vec::new();

    let used_rids = collect_used_image_rids(&docx, &images);
    // 可选：额外落盘原图（归档/再导出）；预览不依赖落盘
    let saved = if save_images {
        if let Some(src) = source_path.filter(|s| !s.trim().is_empty()) {
            save_images_to_disk(&images, src, &used_rids, &mut warnings)
        } else {
            warnings.push(
                "已开启「保存图片到本地」，但本次无 Word 文件路径，仅使用 base64 预览".into(),
            );
            SavedImagePaths::new()
        }
    } else {
        SavedImagePaths::new()
    };

    if !images.is_empty() {
        warnings.push(format!(
            "文档含 {} 张图片（转换瞬间完成；图片由批量取图命令一次读盘+并行压缩）",
            images.len()
        ));
    }

    let mut md = String::new();
    let mut html = String::new();
    let mut list_open = false;

    let flush_list = |list_open: &mut bool, html: &mut String| {
        if *list_open {
            html.push_str("</ul>");
            *list_open = false;
        }
    };

    for child in &docx.document.children {
        match child {
            DocumentChild::Paragraph(p) => {
                let is_list = is_list_item(p) && heading_level(p).is_none();
                if is_list {
                    if !list_open {
                        html.push_str("<ul>");
                        list_open = true;
                    }
                    md.push_str(&render_paragraph_md(p, &saved, &data_urls));
                    html.push_str(&render_paragraph_html(p, &images, &saved, &data_urls));
                } else {
                    flush_list(&mut list_open, &mut html);
                    md.push_str(&render_paragraph_md(p, &saved, &data_urls));
                    html.push_str(&render_paragraph_html(p, &images, &saved, &data_urls));
                }
            }
            DocumentChild::Table(t) => {
                flush_list(&mut list_open, &mut html);
                md.push_str(&render_table_md(t));
                html.push_str(&render_table_html(t));
            }
            DocumentChild::TableOfContents(_) => {
                warnings.push("目录域未完整展开，仅保留可见文本（如有）".into());
            }
            _ => {}
        }
    }
    flush_list(&mut list_open, &mut html);

    if !images.is_empty() && !html.contains("<img ") && !md.contains("data:image") {
        warnings.push("文档含图片资源，但正文锚点未解析到（可能为浮动图/特殊 Drawing）".into());
    }

    // 给占位图编号：word-image → word-image-0 / word-image-1 … 源码/预览按需取图
    if md.contains("![图片](word-image)") {
        let mut idx = 0usize;
        let token = "![图片](word-image)";
        let mut rebuilt = String::with_capacity(md.len() + 32);
        let mut rest = md.as_str();
        while let Some(pos) = rest.find(token) {
            rebuilt.push_str(&rest[..pos]);
            rebuilt.push_str(&format!("![图片](word-image-{idx})"));
            rest = &rest[pos + token.len()..];
            idx += 1;
        }
        rebuilt.push_str(rest);
        md = rebuilt;
    }
    if html.contains(r#"src="word-image""#) {
        let mut idx = 0usize;
        let token = r#"src="word-image""#;
        let mut rebuilt = String::with_capacity(html.len() + 64);
        let mut rest = html.as_str();
        while let Some(pos) = rest.find(token) {
            rebuilt.push_str(&rest[..pos]);
            rebuilt.push_str(&format!(
                r#"src="word-image-{idx}" data-mf-rel="word-image-{idx}""#
            ));
            rest = &rest[pos + token.len()..];
            // 去掉紧随的重复 data-mf-rel="word-image"
            if rest.starts_with(r#" data-mf-rel="word-image""#) {
                rest = &rest[r#" data-mf-rel="word-image""#.len()..];
            }
            idx += 1;
        }
        rebuilt.push_str(rest);
        html = rebuilt;
    }

    Ok(OfficeConvertResult {
        html: html.trim().to_string(),
        markdown: md.trim().to_string(),
        warnings,
    })
}

/// 按序号取出 Word 内嵌图的压缩预览（打开后再按需调用，避免打开时卡死）
#[tauri::command]
pub async fn docx_preview_image(path: String, index: usize) -> Result<WordImagePreview, String> {
    if path.trim().is_empty() {
        return Err("缺少 Word 路径".into());
    }
    let path_owned = path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = fs::read(&path_owned).map_err(|e| format!("读取 Word 失败：{e}"))?;
        let options = ReadDocxOptions::default().with_image_previews(false);
        let docx =
            read_docx_with_options(&bytes, options).map_err(|e| format!("无法解析 Word：{e}"))?;
        let images = build_image_map(&docx);
        // 用「按出现顺序、不去重」的列表，与 word-image-N 占位符编号一一对应。
        // 不能用 collect_used_image_rids（去重），否则重复图会让编号越界。
        let occurrences = collect_drawing_rids_in_order(&docx);
        let rid = occurrences.get(index).ok_or_else(|| {
            format!(
                "图片序号超出范围：{index}（文档共 {} 处图引用）",
                occurrences.len()
            )
        })?;
        let asset = images
            .get(rid)
            .ok_or_else(|| format!("图片资源缺失：{rid}"))?;
        // 先尝试压缩 JPEG（png/jpg/gif/webp/bmp 经 image crate 解码重编码）。
        // 解码不了（如 TIFF/老式 BMP）或体积超限 → 直接回传原图字节 data URL，
        // 浏览器原生能渲染绝大多数位图格式，不再因 image crate 能力不足而破图。
        let data_url = match make_preview_jpeg(&asset.original) {
            Some(jpeg) => format!("data:image/jpeg;base64,{}", base64_encode(&jpeg)),
            None => {
                let mime = image_mime_from_bytes(&asset.original);
                if mime == "application/octet-stream" {
                    return Err(format!(
                        "图片格式无法预览（{}，疑似 EMF/WMF 矢量图），已跳过",
                        asset.media_path
                    ));
                }
                original_bytes_data_url(&asset.original)
            }
        };
        Ok(WordImagePreview { index, data_url })
    })
    .await
    .unwrap_or_else(|e| Err(format!("预览图片任务失败：{e}")))
}

/// 一次性取出 Word 内**所有**图片的压缩预览，按出现顺序（与 word-image-N 编号一一对应）。
///
/// 为什么需要批量：`docx_preview_image` 每次调用都重读整个 docx，N 张图 = N 次重读。
/// 本命令只读一次 docx，并用 rayon 并行压缩全部图，N 张图约一次 I/O + 并行编码。
#[tauri::command]
pub async fn docx_all_preview_images(path: String) -> Result<Vec<WordImagePreview>, String> {
    if path.trim().is_empty() {
        return Err("缺少 Word 路径".into());
    }
    let path_owned = path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        use rayon::prelude::*;
        let bytes = fs::read(&path_owned).map_err(|e| format!("读取 Word 失败：{e}"))?;
        let options = ReadDocxOptions::default().with_image_previews(false);
        let docx =
            read_docx_with_options(&bytes, options).map_err(|e| format!("无法解析 Word：{e}"))?;
        let images = build_image_map(&docx);
        // 按出现顺序、不去重，与 word-image-N 占位符编号一一对应
        let occurrences = collect_drawing_rids_in_order(&docx);
        let previews: Vec<WordImagePreview> = occurrences
            .par_iter()
            .enumerate()
            .filter_map(|(index, rid)| {
                let asset = images.get(rid)?;
                let data_url = match make_preview_jpeg(&asset.original) {
                    Some(jpeg) => format!("data:image/jpeg;base64,{}", base64_encode(&jpeg)),
                    None => {
                        let mime = image_mime_from_bytes(&asset.original);
                        if mime == "application/octet-stream" {
                            return None;
                        }
                        original_bytes_data_url(&asset.original)
                    }
                };
                Some(WordImagePreview { index, data_url })
            })
            .collect();
        Ok(previews)
    })
    .await
    .unwrap_or_else(|e| Err(format!("批量取图任务失败：{e}")))
}

/// path 优先：大文件不必经 JS 堆。
/// 转换放到阻塞线程池，避免卡住 UI（「未响应」）。
#[tauri::command]
pub async fn docx_to_source_and_markdown(
    app: AppHandle,
    path: Option<String>,
    bytes: Option<Vec<u8>>,
    save_images: Option<bool>,
) -> Result<OfficeConvertResult, String> {
    let (job_id, cancel) = create_job();
    emit_phase(&app, &job_id, "read", 10.0, "正在读取 Word…");
    let source_path = path.clone().filter(|s| !s.trim().is_empty());
    let source = if let Some(p) = source_path.as_ref() {
        WorkerSource::Path(p.into())
    } else if let Some(b) = bytes {
        WorkerSource::Bytes {
            bytes: b,
            extension: "docx".into(),
        }
    } else {
        finish_job(&job_id);
        return Err("请提供 Word 文件路径或内容".into());
    };
    emit_phase(&app, &job_id, "convert", 55.0, "正在隔离进程中转换 Word…");
    let do_save = save_images.unwrap_or(false);
    let worker_save_images = do_save && source_path.is_some();
    let convert_job = job_id.clone();
    let mut result = tauri::async_runtime::spawn_blocking(move || {
        run_isolated::<OfficeConvertResult>(
            WorkerKind::Docx,
            source,
            worker_save_images,
            cancel.as_ref(),
        )
    })
    .await
    .unwrap_or_else(|e| Err(format!("Word 转换任务失败：{e}")));
    if do_save && source_path.is_none() {
        if let Ok(converted) = result.as_mut() {
            converted
                .warnings
                .push("本次无 Word 文件路径，无法把原图保存到本地".into());
        }
    }
    if result.is_ok() {
        emit_phase(&app, &convert_job, "done", 100.0, "Word 转换完成");
    }
    finish_job(&convert_job);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_bytes_errors() {
        assert!(convert_docx_bytes(&[], None, false).is_err());
    }

    /// 生成 1×1 红色 PNG（用已依赖的 image crate），用于测试带图 docx 链路
    fn red_png() -> Vec<u8> {
        let img = image::RgbaImage::from_raw(1, 1, vec![255, 0, 0, 255]).unwrap();
        let mut buf = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut buf, image::ImageFormat::Png)
            .expect("encode png");
        buf.into_inner()
    }

    #[test]
    fn docx_with_image_emits_word_image_placeholder() {
        let png = red_png();
        let pic = Pic::new(&png).size(40, 40);
        let doc = Docx::new()
            .add_paragraph(Paragraph::new().add_run(Run::new().add_text("图前文字")))
            .add_paragraph(Paragraph::new().add_run(Run::new().add_image(pic)));
        let mut cursor = std::io::Cursor::new(Vec::new());
        doc.build().pack(&mut cursor).expect("pack docx");
        let bytes = cursor.into_inner();

        let result = convert_docx_bytes(&bytes, None, false).expect("convert");
        eprintln!("--- MD ---\n{}", result.markdown);
        eprintln!("--- HTML ---\n{}", result.html);
        eprintln!("--- WARNINGS --- {:?}", result.warnings);
        // 转换保持瞬间：只写 word-image 占位符，图片由批量取图命令解析
        assert!(
            result.markdown.contains("![图片](word-image-0)"),
            "应生成占位符: {}",
            result.markdown
        );
    }

    #[test]
    fn preview_image_decodes_by_index() {
        let png = red_png();
        let pic = Pic::new(&png).size(40, 40);
        let doc = Docx::new().add_paragraph(Paragraph::new().add_run(Run::new().add_image(pic)));
        let mut cursor = std::io::Cursor::new(Vec::new());
        doc.build().pack(&mut cursor).expect("pack docx");
        let bytes = cursor.into_inner();

        // 复刻 docx_preview_image 的取图逻辑（不经过文件路径）
        let options = ReadDocxOptions::default().with_image_previews(false);
        let docx = read_docx_with_options(&bytes, options).expect("read");
        let images = build_image_map(&docx);
        eprintln!("images keys: {:?}", images.keys().collect::<Vec<_>>());
        let used = collect_used_image_rids(&docx, &images);
        eprintln!("used rids (dedup, order): {:?}", used);
        let rid = used.first().expect("应能取到第 0 张图");
        let asset = images.get(rid).expect("应能找到资源");
        let jpeg = make_preview_jpeg(&asset.original);
        eprintln!(
            "make_preview_jpeg => {}",
            if jpeg.is_some() { "Some" } else { "None" }
        );
        assert!(jpeg.is_some(), "PNG 应能生成预览");
    }

    /// 文档里同一张图重复出现 3 次：占位符应编号 0/1/2（不去重），
    /// 且按任一序号取图都能命中。回归「编号越界」bug。
    #[test]
    fn repeated_image_keeps_per_occurrence_index() {
        let png = red_png();
        let mk_img_para =
            || Paragraph::new().add_run(Run::new().add_image(Pic::new(&png).size(20, 20)));
        let doc = Docx::new()
            .add_paragraph(mk_img_para())
            .add_paragraph(Paragraph::new().add_run(Run::new().add_text("中间文字")))
            .add_paragraph(mk_img_para())
            .add_paragraph(mk_img_para());
        let mut cursor = std::io::Cursor::new(Vec::new());
        doc.build().pack(&mut cursor).expect("pack docx");
        let bytes = cursor.into_inner();

        let result = convert_docx_bytes(&bytes, None, false).expect("convert");
        eprintln!("MD:\n{}", result.markdown);
        // 重复图各自编号 0/1/2（占位符，不去重），批量取图时按下标一一对应
        assert!(
            result.markdown.contains("![图片](word-image-0)"),
            "{}",
            result.markdown
        );
        assert!(
            result.markdown.contains("![图片](word-image-1)"),
            "{}",
            result.markdown
        );
        assert!(
            result.markdown.contains("![图片](word-image-2)"),
            "{}",
            result.markdown
        );

        // 取图逻辑：occurrences 应有 3 项（不去重），每个序号都能取到
        let options = ReadDocxOptions::default().with_image_previews(false);
        let docx = read_docx_with_options(&bytes, options).expect("read");
        let occurrences = collect_drawing_rids_in_order(&docx);
        eprintln!("occurrences = {:?}", occurrences);
        assert_eq!(occurrences.len(), 3, "不去重应返回 3 次出现");
        let images = build_image_map(&docx);
        let deduped = collect_used_image_rids(&docx, &images);
        assert_eq!(deduped.len(), 1, "去重版本应只有 1 个唯一图");
        for idx in 0..3 {
            let rid = occurrences.get(idx).expect("序号应存在");
            assert!(images.contains_key(rid), "序号 {idx} 的资源应存在");
        }
    }

    #[test]
    fn preview_image_handles_bmp_via_passthrough() {
        // 1×1 24bit BMP：14 字节文件头 + 40 字节信息头 + 4 字节像素（行需 4 字节对齐）
        let mut bmp = Vec::new();
        bmp.extend_from_slice(b"BM");
        bmp.extend_from_slice(&58u32.to_le_bytes()); // file size
        bmp.extend_from_slice(&0u16.to_le_bytes()); // reserved
        bmp.extend_from_slice(&0u16.to_le_bytes()); // reserved
        bmp.extend_from_slice(&54u32.to_le_bytes()); // pixel offset
        bmp.extend_from_slice(&40u32.to_le_bytes()); // header size
        bmp.extend_from_slice(&1i32.to_le_bytes()); // width
        bmp.extend_from_slice(&1i32.to_le_bytes()); // height
        bmp.extend_from_slice(&1u16.to_le_bytes()); // planes
        bmp.extend_from_slice(&24u16.to_le_bytes()); // bpp
        bmp.extend_from_slice(&0u32.to_le_bytes()); // compression
        bmp.extend_from_slice(&4u32.to_le_bytes()); // image size
        bmp.extend_from_slice(&0i32.to_le_bytes()); // x ppm
        bmp.extend_from_slice(&0i32.to_le_bytes()); // y ppm
        bmp.extend_from_slice(&0u32.to_le_bytes()); // colors used
        bmp.extend_from_slice(&0u32.to_le_bytes()); // important colors
        bmp.extend_from_slice(&[0, 0, 255, 0]); // BGR + padding
        assert_eq!(image_mime_from_bytes(&bmp), "image/bmp");

        // 路径1：image crate 已开 bmp 特性 → 应能压缩成 JPEG
        let jpeg = make_preview_jpeg(&bmp);
        eprintln!(
            "bmp make_preview_jpeg => {}",
            if jpeg.is_some() { "Some" } else { "None" }
        );

        // 路径2：即便压缩失败，原图直传也必须给出 image/bmp data URL
        let url = original_bytes_data_url(&bmp);
        assert!(
            url.starts_with("data:image/bmp;base64,"),
            "BMP 直传应为 image/bmp data URL, got: {url}"
        );
    }

    #[test]
    fn roundtrip_simple_docx_from_builder() {
        // 用 docx-rs 自己生成再读回
        let doc = Docx::new()
            .add_paragraph(
                Paragraph::new()
                    .style("Heading1")
                    .add_run(Run::new().add_text("标题甲")),
            )
            .add_paragraph(Paragraph::new().add_run(Run::new().add_text("正文内容")));
        let mut cursor = std::io::Cursor::new(Vec::new());
        doc.build().pack(&mut cursor).expect("pack docx");
        let bytes = cursor.into_inner();
        let result = convert_docx_bytes(&bytes, None, false).expect("convert");
        assert!(result.markdown.contains("标题甲"), "{}", result.markdown);
        assert!(result.markdown.contains("正文内容"), "{}", result.markdown);
        assert!(result.html.contains("标题甲"), "{}", result.html);
    }
}
