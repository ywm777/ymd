//! 文档转换引擎：xlsx→md、md→html、md→docx。
//! Word→md 见 `docx_import`。

use calamine::{open_workbook_from_rs, Data, Reader, Xlsx};
use docx_rs::*;
use image::imageops::FilterType;
use image::GenericImageView;
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use zip::ZipArchive;

/// A4 内容区宽（9026 DXA）→ EMU，图片最大显示宽度
const MAX_IMAGE_WIDTH_EMU: u32 = 9026 * 635;
/// 页高 16838 DXA、上下边距各 1440 → 内容高约 13958 DXA → EMU
const MAX_IMAGE_HEIGHT_EMU: u32 = 13958 * 635;
const PNG_SIGNATURE: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];

use crate::jobs::{create_job, emit_phase, finish_job};
use crate::limits::{ensure_generated_text_size, MAX_MARKDOWN_BYTES, MAX_RENDERED_HTML_BYTES};
use crate::worker::{run_isolated, WorkerKind, WorkerSource};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeConvertResult {
    pub html: String,
    pub markdown: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

type SheetRows = Vec<Vec<String>>;
type WorkbookSheets = Vec<(String, SheetRows)>;
type ImagesBySheet = HashMap<String, Vec<usize>>;
type XlsxImageCollection = (Vec<XlsxImageRef>, ImagesBySheet, Vec<String>);

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn escape_md_cell(text: &str) -> String {
    text.replace('|', "\\|")
        .replace('\n', " ")
        .trim()
        .to_string()
}

fn cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Float(f) => {
            if f.fract() == 0.0 && *f >= i64::MIN as f64 && *f <= i64::MAX as f64 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => dt.to_string(),
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("#ERR({e:?})"),
    }
}

fn read_xlsx_sheets(bytes: &[u8]) -> Result<WorkbookSheets, String> {
    let cursor = Cursor::new(bytes);
    let mut workbook: Xlsx<_> =
        open_workbook_from_rs(cursor).map_err(|e| format!("无法打开 Excel：{e}"))?;
    let names = workbook.sheet_names().to_vec();
    let mut sheets = Vec::with_capacity(names.len());

    for name in names {
        let range = workbook
            .worksheet_range(&name)
            .map_err(|e| format!("读取工作表「{name}」失败：{e}"))?;
        let mut rows: Vec<Vec<String>> = range
            .rows()
            .map(|row| row.iter().map(cell_to_string).collect())
            .collect();
        rows.retain(|row| row.iter().any(|c| !c.trim().is_empty()));
        let width = rows.iter().map(|r| r.len()).max().unwrap_or(0);
        for row in &mut rows {
            while row.len() < width {
                row.push(String::new());
            }
        }
        sheets.push((name, rows));
    }
    Ok(sheets)
}

fn rows_to_markdown_table(rows: &[Vec<String>]) -> Vec<String> {
    if rows.is_empty() {
        return vec![];
    }
    let width = rows.iter().map(|r| r.len()).max().unwrap_or(0).max(1);
    let pad = |row: &[String]| {
        let mut cells: Vec<String> = row.iter().map(|c| escape_md_cell(c)).collect();
        while cells.len() < width {
            cells.push(String::new());
        }
        format!("| {} |", cells.join(" | "))
    };
    let header = pad(&rows[0]);
    let sep = format!(
        "| {} |",
        (0..width).map(|_| "---").collect::<Vec<_>>().join(" | ")
    );
    let mut out = vec![header, sep];
    for row in rows.iter().skip(1) {
        out.push(pad(row));
    }
    out
}

fn sheets_to_html(sheets: &[(String, SheetRows)], images_by_sheet: &ImagesBySheet) -> String {
    if sheets.is_empty() {
        return "<p class=\"source-empty\">空工作簿</p>".to_string();
    }
    sheets
        .iter()
        .map(|(name, rows)| {
            let title = format!("<h2>{}</h2>", escape_html(name));
            let mut body = String::new();
            if rows.is_empty() {
                body.push_str("<p class=\"source-empty\">空工作表</p>");
            } else {
                let table_rows: String = rows
                    .iter()
                    .enumerate()
                    .map(|(i, row)| {
                        let tag = if i == 0 { "th" } else { "td" };
                        let cells: String = row
                            .iter()
                            .map(|c| format!("<{tag}>{}</{tag}>", escape_html(c)))
                            .collect();
                        format!("<tr>{cells}</tr>")
                    })
                    .collect();
                body.push_str(&format!(
                    "<div class=\"source-table-wrap\"><table>{table_rows}</table></div>"
                ));
            }
            if let Some(idxs) = images_by_sheet.get(name) {
                for &idx in idxs {
                    body.push_str(&format!(
                        r#"<img class="source-embedded-image" src="excel-image-{idx}" data-mf-rel="excel-image-{idx}" alt="图片" loading="lazy" decoding="async" />"#
                    ));
                }
            }
            format!("{title}{body}")
        })
        .collect()
}

fn sheets_to_markdown(sheets: &[(String, SheetRows)], images_by_sheet: &ImagesBySheet) -> String {
    let mut lines = vec!["# Excel 表格".to_string(), String::new()];
    for (name, rows) in sheets {
        lines.push(format!("## {name}"));
        if rows.is_empty() {
            lines.push(String::new());
            lines.push("_空工作表_".to_string());
            lines.push(String::new());
        } else {
            lines.extend(rows_to_markdown_table(rows));
            lines.push(String::new());
        }
        if let Some(idxs) = images_by_sheet.get(name) {
            for &idx in idxs {
                lines.push(format!("![图片](excel-image-{idx})"));
                lines.push(String::new());
            }
        }
    }
    lines.join("\n").trim().to_string()
}

/// Excel 内嵌图：按出现顺序的全局序号 + 所属工作表
struct XlsxImageRef {
    #[allow(dead_code)]
    sheet: String,
    media_path: String,
}

fn attr_value<'a>(attrs: &'a str, key: &str) -> Option<&'a str> {
    let pat = format!(r#"{key}=""#);
    let start = attrs.find(&pat)? + pat.len();
    let rest = &attrs[start..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

fn local_xml_name(tag: &str) -> &str {
    tag.rsplit(':').next().unwrap_or(tag)
}

/// 从 xlsx 包中收集图片：drawing 锚点顺序 → media 文件
fn collect_xlsx_images(bytes: &[u8]) -> Result<XlsxImageCollection, String> {
    let cursor = Cursor::new(bytes);
    let mut archive = ZipArchive::new(cursor).map_err(|e| format!("无法解析 Excel 包：{e}"))?;
    let mut warnings = Vec::new();

    // 1) workbook.xml → sheet rId 顺序与名称
    let wb = {
        let mut f = archive
            .by_name("xl/workbook.xml")
            .map_err(|e| format!("缺少 workbook.xml：{e}"))?;
        let mut s = String::new();
        f.read_to_string(&mut s)
            .map_err(|e| format!("读取 workbook.xml 失败：{e}"))?;
        s
    };
    let wb_rels = {
        let mut f = archive
            .by_name("xl/_rels/workbook.xml.rels")
            .map_err(|e| format!("缺少 workbook.xml.rels：{e}"))?;
        let mut s = String::new();
        f.read_to_string(&mut s)
            .map_err(|e| format!("读取 workbook.xml.rels 失败：{e}"))?;
        s
    };
    let mut rid_to_target: HashMap<String, String> = HashMap::new();
    for part in wb_rels.split("<Relationship") {
        if !part.contains("Id=") {
            continue;
        }
        let Some(id) = attr_value(part, "Id") else {
            continue;
        };
        let Some(target) = attr_value(part, "Target") else {
            continue;
        };
        rid_to_target.insert(id.to_string(), target.replace('\\', "/"));
    }
    // sheet 顺序
    let mut sheets: Vec<(String, String)> = Vec::new(); // (name, sheet_path)
    for part in wb.split("<sheet") {
        if !part.contains("name=") {
            continue;
        }
        let Some(name) = attr_value(part, "name") else {
            continue;
        };
        // r:id or rid
        let rid = attr_value(part, "r:id")
            .or_else(|| attr_value(part, "id"))
            .unwrap_or("");
        if rid.is_empty() {
            continue;
        }
        let Some(target) = rid_to_target.get(rid) else {
            continue;
        };
        let path = if target.starts_with('/') {
            target.trim_start_matches('/').to_string()
        } else if target.starts_with("xl/") {
            target.to_string()
        } else {
            format!("xl/{target}")
        };
        sheets.push((name.to_string(), path));
    }

    let mut images: Vec<XlsxImageRef> = Vec::new();
    let mut images_by_sheet: HashMap<String, Vec<usize>> = HashMap::new();

    for (sheet_name, sheet_path) in &sheets {
        // sheet → drawing
        let sheet_file = Path::new(sheet_path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        let sheet_rels_path = format!("xl/worksheets/_rels/{sheet_file}.rels");
        let sheet_rels = match archive.by_name(&sheet_rels_path) {
            Ok(mut f) => {
                let mut s = String::new();
                if f.read_to_string(&mut s).is_err() {
                    continue;
                }
                s
            }
            Err(_) => continue,
        };
        let mut drawing_targets = Vec::new();
        for part in sheet_rels.split("<Relationship") {
            if !part.contains("drawing") {
                continue;
            }
            let Some(target) = attr_value(part, "Target") else {
                continue;
            };
            let t = target.replace('\\', "/");
            let path = if t.starts_with('/') {
                t.trim_start_matches('/').to_string()
            } else if t.starts_with("xl/") {
                t
            } else if t.starts_with("../") {
                // ../drawings/drawing1.xml → xl/drawings/drawing1.xml
                format!("xl/{}", t.trim_start_matches("../"))
            } else {
                format!("xl/worksheets/{t}")
            };
            drawing_targets.push(path);
        }

        for drawing_path in drawing_targets {
            let drawing_xml = match archive.by_name(&drawing_path) {
                Ok(mut f) => {
                    let mut s = String::new();
                    if f.read_to_string(&mut s).is_err() {
                        continue;
                    }
                    s
                }
                Err(_) => continue,
            };
            let drawing_file = Path::new(&drawing_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("drawing1.xml");
            let drawing_rels_path = format!("xl/drawings/_rels/{drawing_file}.rels");
            let drawing_rels = match archive.by_name(&drawing_rels_path) {
                Ok(mut f) => {
                    let mut s = String::new();
                    if f.read_to_string(&mut s).is_err() {
                        String::new()
                    } else {
                        s
                    }
                }
                Err(_) => String::new(),
            };
            let mut draw_rid_to_media: HashMap<String, String> = HashMap::new();
            for part in drawing_rels.split("<Relationship") {
                if !part.contains("Id=") {
                    continue;
                }
                let Some(id) = attr_value(part, "Id") else {
                    continue;
                };
                let Some(target) = attr_value(part, "Target") else {
                    continue;
                };
                let t = target.replace('\\', "/");
                let media = if t.starts_with('/') {
                    t.trim_start_matches('/').to_string()
                } else if t.starts_with("xl/") {
                    t
                } else if t.starts_with("../") {
                    format!("xl/{}", t.trim_start_matches("../"))
                } else {
                    format!("xl/drawings/{t}")
                };
                draw_rid_to_media.insert(id.to_string(), media);
            }

            // 按 blip 出现顺序收集 embed rId
            let mut pos = 0usize;
            while let Some(idx) = drawing_xml[pos..].find("a:blip") {
                let start = pos + idx;
                let end = drawing_xml[start..]
                    .find("/>")
                    .or_else(|| drawing_xml[start..].find('>'))
                    .map(|e| start + e)
                    .unwrap_or(drawing_xml.len());
                let tag = &drawing_xml[start..end];
                let rid = attr_value(tag, "r:embed")
                    .or_else(|| attr_value(tag, "embed"))
                    .unwrap_or("");
                pos = end;
                if rid.is_empty() {
                    continue;
                }
                let Some(media_path) = draw_rid_to_media.get(rid) else {
                    continue;
                };
                // 仅常见位图
                let lower = media_path.to_ascii_lowercase();
                if !(lower.ends_with(".png")
                    || lower.ends_with(".jpg")
                    || lower.ends_with(".jpeg")
                    || lower.ends_with(".gif")
                    || lower.ends_with(".bmp")
                    || lower.ends_with(".webp"))
                {
                    warnings.push(format!("跳过非位图：{media_path}"));
                    continue;
                }
                // 确认 media 存在
                if archive.by_name(media_path).is_err() {
                    warnings.push(format!("缺少图片文件：{media_path}"));
                    continue;
                }
                let global_idx = images.len();
                images.push(XlsxImageRef {
                    sheet: sheet_name.clone(),
                    media_path: media_path.clone(),
                });
                images_by_sheet
                    .entry(sheet_name.clone())
                    .or_default()
                    .push(global_idx);
            }
        }
    }

    // 若 drawing 未关联到任何图，但 media 目录有文件：按文件名顺序挂到首个 sheet
    if images.is_empty() {
        let mut media_names: Vec<String> = Vec::new();
        for i in 0..archive.len() {
            if let Ok(f) = archive.by_index(i) {
                let Ok(name) = f.name() else { continue };
                let n = name.replace('\\', "/");
                let lower = n.to_ascii_lowercase();
                if lower.starts_with("xl/media/")
                    && (lower.ends_with(".png")
                        || lower.ends_with(".jpg")
                        || lower.ends_with(".jpeg")
                        || lower.ends_with(".gif")
                        || lower.ends_with(".bmp")
                        || lower.ends_with(".webp"))
                {
                    media_names.push(n);
                }
            }
        }
        media_names.sort();
        if !media_names.is_empty() {
            let sheet = sheets
                .first()
                .map(|(n, _)| n.clone())
                .unwrap_or_else(|| "Sheet1".into());
            for media_path in media_names {
                let global_idx = images.len();
                images.push(XlsxImageRef {
                    sheet: sheet.clone(),
                    media_path,
                });
                images_by_sheet
                    .entry(sheet.clone())
                    .or_default()
                    .push(global_idx);
            }
            warnings.push("未解析到 drawing 锚点，已将 media 内图片挂到首个工作表下方".into());
        }
    }

    let _ = local_xml_name; // keep helper available for future stricter parsing
    Ok((images, images_by_sheet, warnings))
}

pub(crate) fn xlsx_bytes_to_result(bytes: &[u8]) -> Result<OfficeConvertResult, String> {
    let sheets = read_xlsx_sheets(bytes)?;
    let (images, images_by_sheet, mut img_warnings) =
        collect_xlsx_images(bytes).unwrap_or_else(|e| {
            (
                Vec::new(),
                HashMap::new(),
                vec![format!("Excel 图片扫描失败：{e}")],
            )
        });
    let html = sheets_to_html(&sheets, &images_by_sheet);
    let markdown = sheets_to_markdown(&sheets, &images_by_sheet);
    if !images.is_empty() {
        img_warnings.push(format!(
            "检测到 {} 张 Excel 图片（打开时不预编码；源码/预览按需加载）",
            images.len()
        ));
    }
    Ok(OfficeConvertResult {
        html,
        markdown,
        warnings: img_warnings,
    })
}

const XLSX_PREVIEW_MAX_EDGE: u32 = 720;
const XLSX_PREVIEW_JPEG_QUALITY: u8 = 65;
const XLSX_RAW_LIMIT: usize = 20 * 1024 * 1024;
const XLSX_PREVIEW_LIMIT: usize = 180 * 1024;

fn make_xlsx_preview_jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.is_empty() || bytes.len() > XLSX_RAW_LIMIT {
        return None;
    }
    let img = image::load_from_memory(bytes).ok()?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let long = w.max(h);
    let resized = if long > XLSX_PREVIEW_MAX_EDGE {
        let scale = XLSX_PREVIEW_MAX_EDGE as f64 / long as f64;
        let nw = ((w as f64) * scale).round().max(1.0) as u32;
        let nh = ((h as f64) * scale).round().max(1.0) as u32;
        img.resize(nw, nh, FilterType::Triangle)
    } else {
        img
    };
    let mut out = Cursor::new(Vec::new());
    let mut encoder =
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, XLSX_PREVIEW_JPEG_QUALITY);
    encoder.encode_image(&resized).ok()?;
    let jpeg = out.into_inner();
    if jpeg.is_empty() {
        return None;
    }
    if jpeg.len() <= XLSX_PREVIEW_LIMIT {
        return Some(jpeg);
    }
    let (w2, h2) = resized.dimensions();
    let smaller = resized.resize((w2 / 2).max(1), (h2 / 2).max(1), FilterType::Triangle);
    let mut out2 = Cursor::new(Vec::new());
    let mut enc2 = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out2, 58);
    enc2.encode_image(&smaller).ok()?;
    let jpeg2 = out2.into_inner();
    if jpeg2.is_empty() || jpeg2.len() > XLSX_PREVIEW_LIMIT {
        return None;
    }
    Some(jpeg2)
}

fn base64_encode_bytes(data: &[u8]) -> String {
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
pub struct ExcelImagePreview {
    pub index: usize,
    pub data_url: String,
}

/// 按序号取 Excel 内嵌图压缩预览（打开后按需调用）
#[tauri::command]
pub async fn xlsx_preview_image(path: String, index: usize) -> Result<ExcelImagePreview, String> {
    if path.trim().is_empty() {
        return Err("缺少 Excel 路径".into());
    }
    let path_owned = path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = fs::read(&path_owned).map_err(|e| format!("读取 Excel 失败：{e}"))?;
        let (images, _, _) = collect_xlsx_images(&bytes)?;
        let item = images
            .get(index)
            .ok_or_else(|| format!("图片序号超出范围：{index}"))?;
        let cursor = Cursor::new(&bytes);
        let mut archive = ZipArchive::new(cursor).map_err(|e| format!("无法解析 Excel 包：{e}"))?;
        let mut file = archive
            .by_name(&item.media_path)
            .map_err(|e| format!("读取图片失败：{e}"))?;
        let mut raw = Vec::new();
        file.read_to_end(&mut raw)
            .map_err(|e| format!("读取图片字节失败：{e}"))?;
        let jpeg = make_xlsx_preview_jpeg(&raw).ok_or_else(|| "图片无法生成预览".to_string())?;
        Ok(ExcelImagePreview {
            index,
            data_url: format!("data:image/jpeg;base64,{}", base64_encode_bytes(&jpeg)),
        })
    })
    .await
    .unwrap_or_else(|e| Err(format!("Excel 图片任务失败：{e}")))
}

/// path 优先：大文件不必经 JS 堆
#[tauri::command]
pub async fn xlsx_to_markdown(
    app: AppHandle,
    path: Option<String>,
    bytes: Option<Vec<u8>>,
) -> Result<OfficeConvertResult, String> {
    let (job_id, cancel) = create_job();
    emit_phase(&app, &job_id, "read", 10.0, "正在读取 Excel…");
    let source = if let Some(p) = path.filter(|s| !s.trim().is_empty()) {
        WorkerSource::Path(p.into())
    } else if let Some(b) = bytes {
        WorkerSource::Bytes {
            bytes: b,
            extension: "xlsx".into(),
        }
    } else {
        finish_job(&job_id);
        return Err("请提供 Excel 文件路径或内容".into());
    };
    emit_phase(&app, &job_id, "convert", 55.0, "正在隔离进程中转换 Excel…");
    let result = tauri::async_runtime::spawn_blocking(move || {
        run_isolated(WorkerKind::Xlsx, source, false, cancel.as_ref())
    })
    .await
    .unwrap_or_else(|error| Err(format!("Excel 转换任务失败：{error}")));
    if result.is_ok() {
        emit_phase(&app, &job_id, "done", 100.0, "Excel 转换完成");
    }
    finish_job(&job_id);
    result
}

fn markdown_to_html_fragment(markdown: &str) -> String {
    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);
    let parser = Parser::new_ext(markdown, options);
    let mut html = String::new();
    pulldown_cmark::html::push_html(&mut html, parser);
    html
}

/// Markdown → 完整 HTML 文档（导出用）
#[tauri::command]
pub fn markdown_to_html_document(
    app: AppHandle,
    markdown: String,
    title: String,
) -> Result<String, String> {
    let (job_id, _cancel) = create_job();
    if let Err(error) = ensure_generated_text_size(markdown.len(), "Markdown", MAX_MARKDOWN_BYTES) {
        finish_job(&job_id);
        return Err(error);
    }
    emit_phase(&app, &job_id, "convert", 40.0, "正在生成 HTML…");
    let body = markdown_to_html_fragment(&markdown);
    let safe_title = escape_html(&title);
    let html = format!(
        r#"<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{safe_title}</title>
  <style>
    body {{ font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif; margin: 40px auto; max-width: 920px; line-height: 1.7; color: #1c1917; padding: 0 24px; }}
    h1, h2, h3 {{ color: #1f1a12; }}
    table {{ border-collapse: collapse; width: 100%; margin: 24px 0; }}
    th, td {{ border: 1px solid #d6d3d1; padding: 10px 12px; text-align: left; }}
    th {{ background: #f5f2ee; }}
    pre {{ background: #111827; color: #f9fafb; padding: 16px; overflow: auto; border-radius: 8px; }}
    code {{ font-family: 'Cascadia Code', Consolas, monospace; }}
    blockquote {{ border-left: 4px solid #c96f2d; margin: 0; padding: 4px 16px; color: #6a5c49; background: #faf6ef; }}
    img {{ max-width: 100%; }}
  </style>
</head>
<body>
{body}
</body>
</html>
"#
    );
    if let Err(error) =
        ensure_generated_text_size(html.len(), "生成的 HTML", MAX_RENDERED_HTML_BYTES)
    {
        finish_job(&job_id);
        return Err(error);
    }
    emit_phase(&app, &job_id, "done", 100.0, "HTML 生成完成");
    finish_job(&job_id);
    Ok(html)
}

/// Markdown → DOCX：写到 out_path（优先 path，避免大数组过 IPC）。
/// `source_path`：当前 Markdown 文件路径，用于解析相对图片路径；可空。
#[tauri::command]
pub fn markdown_to_docx(
    app: AppHandle,
    markdown: String,
    out_path: String,
    source_path: Option<String>,
) -> Result<(), String> {
    let (job_id, _cancel) = create_job();
    if out_path.trim().is_empty() {
        finish_job(&job_id);
        return Err("请指定 Word 导出路径".into());
    }
    if let Err(error) = ensure_generated_text_size(markdown.len(), "Markdown", MAX_MARKDOWN_BYTES) {
        finish_job(&job_id);
        return Err(error);
    }
    emit_phase(&app, &job_id, "convert", 35.0, "正在生成 Word…");
    let bytes = match markdown_to_docx_bytes(&markdown, source_path.as_deref()) {
        Ok(b) => b,
        Err(e) => {
            finish_job(&job_id);
            return Err(e);
        }
    };
    emit_phase(&app, &job_id, "write", 80.0, "正在写入 Word 文件…");
    if let Some(parent) = Path::new(&out_path).parent() {
        if !parent.as_os_str().is_empty() {
            if let Err(e) = fs::create_dir_all(parent) {
                finish_job(&job_id);
                return Err(format!("创建目录失败：{e}"));
            }
        }
    }
    if let Err(e) = fs::write(&out_path, bytes) {
        finish_job(&job_id);
        return Err(format!("写入 Word 失败：{e}"));
    }
    emit_phase(&app, &job_id, "done", 100.0, "Word 导出完成");
    finish_job(&job_id);
    Ok(())
}

/// 需要 bytes 回传时用（小文档 / 测试）
#[tauri::command]
pub fn markdown_to_docx_bytes_cmd(
    markdown: String,
    source_path: Option<String>,
) -> Result<Vec<u8>, String> {
    ensure_generated_text_size(markdown.len(), "Markdown", MAX_MARKDOWN_BYTES)?;
    markdown_to_docx_bytes(&markdown, source_path.as_deref())
}

/// 解析 Markdown 图片 URL → 本地绝对路径（仅本地文件，不下载网络图）。
fn resolve_image_path(source_path: Option<&str>, dest_url: &str) -> Option<PathBuf> {
    let raw = dest_url.trim();
    if raw.is_empty() {
        return None;
    }
    // data: / 网络 URL 不嵌入
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("mailto:")
    {
        return None;
    }

    let path_str = if let Some(rest) = raw.strip_prefix("file://") {
        // file:///C:/... 或 file://localhost/C:/...
        let rest = rest.trim_start_matches('/');
        if rest.len() >= 2 && rest.as_bytes()[1] == b':' {
            rest.to_string()
        } else if rest.starts_with("localhost/") {
            rest.trim_start_matches("localhost/").to_string()
        } else {
            rest.to_string()
        }
    } else {
        // 解码常见 %20 等（失败则用原文）
        percent_decode_path(raw)
    };

    let path = PathBuf::from(&path_str);
    if path.is_absolute() {
        return if path.is_file() { Some(path) } else { None };
    }

    let base = source_path.map(Path::new).and_then(|p| p.parent())?;
    let joined = base.join(path);
    let canonical = joined.canonicalize().unwrap_or(joined);
    if canonical.is_file() {
        Some(canonical)
    } else {
        None
    }
}

fn percent_decode_path(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push((a * 16 + b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 读取本地图片并构造 docx-rs Pic（非 PNG 转 PNG；失败返回 None）。
fn load_pic_from_path(path: &Path) -> Option<Pic> {
    let bytes = fs::read(path).ok()?;
    if bytes.is_empty() || bytes.len() > 25 * 1024 * 1024 {
        return None;
    }

    // 纯 PNG：直接读尺寸，避免再编码
    if bytes.starts_with(&PNG_SIGNATURE) {
        let reader = image::ImageReader::new(Cursor::new(&bytes))
            .with_guessed_format()
            .ok()?;
        let (w, h) = reader.into_dimensions().ok()?;
        if w == 0 || h == 0 {
            return None;
        }
        return Some(fit_pic(Pic::new_with_dimensions(bytes, w, h), w, h));
    }

    let img = image::load_from_memory(&bytes).ok()?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let mut png_buf = Cursor::new(Vec::new());
    img.write_to(&mut png_buf, image::ImageFormat::Png).ok()?;
    Some(fit_pic(
        Pic::new_with_dimensions(png_buf.into_inner(), w, h),
        w,
        h,
    ))
}

/// 限制图片最大宽/高为 A4 内容区，保持宽高比（过高也缩小，避免 Word 裁切/难见）。
fn fit_pic(pic: Pic, width_px: u32, height_px: u32) -> Pic {
    let mut w_emu = from_px(width_px.max(1));
    let mut h_emu = from_px(height_px.max(1));
    let scale_w = if w_emu > MAX_IMAGE_WIDTH_EMU {
        MAX_IMAGE_WIDTH_EMU as f64 / w_emu as f64
    } else {
        1.0
    };
    let scale_h = if h_emu > MAX_IMAGE_HEIGHT_EMU {
        MAX_IMAGE_HEIGHT_EMU as f64 / h_emu as f64
    } else {
        1.0
    };
    let scale = scale_w.min(scale_h);
    if scale < 1.0 {
        w_emu = ((w_emu as f64) * scale).round().max(1.0) as u32;
        h_emu = ((h_emu as f64) * scale).round().max(1.0) as u32;
    }
    pic.size(w_emu, h_emu)
}

fn image_placeholder_run(dest_url: &str) -> Run {
    let label = if dest_url.is_empty() {
        "[图片]".to_string()
    } else {
        format!("[图片: {dest_url}]")
    };
    Run::new()
        .add_text(label)
        .italic()
        .color("888888")
        .fonts(body_fonts())
        .size(20)
}

/// Word 正文默认字体：西文 Calibri，中文 宋体（与 Word 中文版常见默认接近）
fn body_fonts() -> RunFonts {
    RunFonts::new()
        .ascii("Calibri")
        .hi_ansi("Calibri")
        .east_asia("宋体")
        .cs("Calibri")
}

/// 代码/等宽：西文 Consolas，中文 微软雅黑
fn mono_fonts() -> RunFonts {
    RunFonts::new()
        .ascii("Consolas")
        .hi_ansi("Consolas")
        .east_asia("微软雅黑")
        .cs("Consolas")
}

fn heading_style_id(level: usize) -> &'static str {
    match level {
        1 => "Heading1",
        2 => "Heading2",
        3 => "Heading3",
        4 => "Heading4",
        5 => "Heading5",
        _ => "Heading6",
    }
}

/// half-points：Word 字号 * 2
fn heading_size_half_points(level: usize) -> usize {
    match level {
        1 => 32, // 16pt
        2 => 28, // 14pt
        3 => 26, // 13pt
        4 => 24, // 12pt
        5 => 22, // 11pt
        _ => 20, // 10pt
    }
}

fn heading_style(level: usize) -> Style {
    let id = heading_style_id(level);
    let name = format!("Heading {level}");
    Style::new(id, StyleType::Paragraph)
        .name(name)
        .based_on("Normal")
        .next("Normal")
        .q_format(true)
        .bold()
        .size(heading_size_half_points(level))
        .fonts(body_fonts())
        .color(if level <= 2 { "1F4E79" } else { "2F5496" })
        .outline_lvl(level.saturating_sub(1).min(9))
        .line_spacing(
            LineSpacing::new()
                .line_rule(LineSpacingType::Auto)
                .line(276) // 1.15 倍
                .before(if level == 1 { 240 } else { 200 })
                .after(120),
        )
}

fn list_level(level: usize, ordered: bool) -> Level {
    let start = Start::new(1);
    let (format, text) = if ordered {
        (
            NumberFormat::new("decimal"),
            LevelText::new(format!("%{}.", level + 1)),
        )
    } else {
        let bullet = match level % 3 {
            0 => "•",
            1 => "○",
            _ => "▪",
        };
        (NumberFormat::new("bullet"), LevelText::new(bullet))
    };
    let indent_left = 420 * (level as i32 + 1);
    Level::new(level, start, format, text, LevelJc::new("left")).indent(
        Some(indent_left),
        Some(SpecialIndentType::Hanging(420)),
        None,
        None,
    )
}

fn abstract_list(id: usize, ordered: bool) -> AbstractNumbering {
    let mut abs = AbstractNumbering::new(id);
    for level in 0..9 {
        abs = abs.add_level(list_level(level, ordered));
    }
    abs
}

fn table_borders() -> TableBorders {
    let mk = |pos: TableBorderPosition| {
        TableBorder::new(pos)
            .border_type(BorderType::Single)
            .size(4)
            .color("BFBFBF")
    };
    TableBorders::with_empty()
        .set(mk(TableBorderPosition::Top))
        .set(mk(TableBorderPosition::Bottom))
        .set(mk(TableBorderPosition::Left))
        .set(mk(TableBorderPosition::Right))
        .set(mk(TableBorderPosition::InsideH))
        .set(mk(TableBorderPosition::InsideV))
}

fn code_shading() -> Shading {
    Shading::new()
        .shd_type(ShdType::Clear)
        .fill("F4F4F4")
        .color("auto")
}

fn header_cell_shading() -> Shading {
    Shading::new()
        .shd_type(ShdType::Clear)
        .fill("F5F2EE")
        .color("auto")
}

fn quote_left_border() -> ParagraphBorders {
    ParagraphBorders::with_empty().set(
        ParagraphBorder::new(ParagraphBorderPosition::Left)
            .val(BorderType::Single)
            .size(18)
            .space(8)
            .color("5B9BD5"),
    )
}

fn horizontal_rule_paragraph() -> Paragraph {
    let borders = ParagraphBorders::with_empty().set(
        ParagraphBorder::new(ParagraphBorderPosition::Bottom)
            .val(BorderType::Single)
            .size(12)
            .space(1)
            .color("999999"),
    );
    Paragraph::new()
        .set_borders(borders)
        .line_spacing(
            LineSpacing::new()
                .before(120)
                .after(120)
                .line_rule(LineSpacingType::Auto)
                .line(240),
        )
        .add_run(Run::new().add_text(""))
}

/// 段落子内容：普通 run 或超链接（flush 时写入 Paragraph）
enum InlinePiece {
    Run(Box<Run>),
    Link { url: String, runs: Vec<Run> },
}

struct DocxBuilder {
    /// 文档流：段落与表格按出现顺序交错
    blocks: Vec<DocxBlock>,
    paragraph_pieces: Vec<InlinePiece>,
    current_heading: Option<usize>,
    in_code: bool,
    code_buf: String,
    /// 列表栈：true=有序，false=无序；嵌套深度 = len-1
    list_stack: Vec<bool>,
    /// 当前列表项是否已写出首段（后续段落作为续段缩进）
    list_item_open: bool,
    table_rows: Vec<TableRowDraft>,
    table_row: Vec<String>,
    table_cell: String,
    in_table: bool,
    in_table_head: bool,
    bold: bool,
    italic: bool,
    strike: bool,
    /// 链接栈：开始时压入 url，收集 run，结束时弹出成 Hyperlink
    link_stack: Vec<(String, Vec<Run>)>,
    in_quote: usize,
    /// Markdown 源文件路径：解析相对图片
    source_path: Option<String>,
}

enum DocxBlock {
    Paragraph(Box<Paragraph>),
    Table(Box<Table>),
}

struct TableCellDraft {
    text: String,
    is_header: bool,
}

type TableRowDraft = Vec<TableCellDraft>;

impl DocxBuilder {
    fn new(source_path: Option<&str>) -> Self {
        Self {
            blocks: Vec::new(),
            paragraph_pieces: Vec::new(),
            current_heading: None,
            in_code: false,
            code_buf: String::new(),
            list_stack: Vec::new(),
            list_item_open: false,
            table_rows: Vec::new(),
            table_row: Vec::new(),
            table_cell: String::new(),
            in_table: false,
            in_table_head: false,
            bold: false,
            italic: false,
            strike: false,
            link_stack: Vec::new(),
            in_quote: 0,
            source_path: source_path
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
        }
    }

    fn push_image(&mut self, dest_url: &str) {
        // 表格内图片：docx-rs 表格单元较复杂，降级为可读占位
        if self.in_table {
            self.table_cell.push_str(&if dest_url.is_empty() {
                "[图片]".to_string()
            } else {
                format!("[图片: {dest_url}]")
            });
            return;
        }
        if let Some(path) = resolve_image_path(self.source_path.as_deref(), dest_url) {
            if let Some(pic) = load_pic_from_path(&path) {
                self.push_run_to_target(Run::new().add_image(pic));
                return;
            }
        }
        self.push_run_to_target(image_placeholder_run(dest_url));
    }

    fn list_level(&self) -> usize {
        self.list_stack.len().saturating_sub(1)
    }

    fn list_numbering_id(&self) -> Option<usize> {
        self.list_stack
            .last()
            .map(|ordered| if *ordered { 2 } else { 1 })
    }

    fn push_run_to_target(&mut self, run: Run) {
        if let Some((_, runs)) = self.link_stack.last_mut() {
            runs.push(run);
        } else {
            self.paragraph_pieces.push(InlinePiece::Run(Box::new(run)));
        }
    }

    fn styled_run(&self, text: &str) -> Run {
        let mut run = Run::new().add_text(text).fonts(body_fonts()).size(21); // 10.5pt
        if self.bold {
            run = run.bold();
        }
        if self.italic {
            run = run.italic();
        }
        if self.strike {
            run = run.strike();
        }
        run
    }

    fn push_text_run(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.push_run_to_target(self.styled_run(text));
    }

    fn push_code_run(&mut self, text: &str) {
        let mut run = Run::new()
            .add_text(text)
            .fonts(mono_fonts())
            .size(18)
            .shading(code_shading());
        if self.bold {
            run = run.bold();
        }
        if self.italic {
            run = run.italic();
        }
        self.push_run_to_target(run);
    }

    fn apply_paragraph_context(&self, mut p: Paragraph) -> Paragraph {
        if let Some(level) = self.current_heading {
            p = p
                .style(heading_style_id(level))
                .outline_lvl(level.saturating_sub(1).min(9));
        } else {
            p = p.style("Normal").line_spacing(
                LineSpacing::new()
                    .line_rule(LineSpacingType::Auto)
                    .line(276)
                    .after(120),
            );
        }

        if let Some(num_id) = self.list_numbering_id() {
            // 列表项首段使用 Word 编号；同一 item 的续段仅缩进
            if self.list_item_open {
                let level = self.list_level();
                p = p.numbering(NumberingId::new(num_id), IndentLevel::new(level));
            } else {
                let left = 420 * (self.list_level() as i32 + 1);
                p = p.indent(Some(left), None, None, None);
            }
        }

        if self.in_quote > 0 && self.current_heading.is_none() {
            p = p
                .indent(Some(360 * self.in_quote as i32), None, None, None)
                .set_borders(quote_left_border())
                .color("595959");
        }

        p
    }

    fn flush_paragraph(&mut self) {
        let has_heading = self.current_heading.is_some();
        if self.paragraph_pieces.is_empty() && !has_heading {
            return;
        }

        let mut p = self.apply_paragraph_context(Paragraph::new());
        if self.paragraph_pieces.is_empty() {
            // 空标题也保留段落，避免大纲层级丢失
            p = p.add_run(Run::new().add_text("").fonts(body_fonts()));
        } else {
            for piece in self.paragraph_pieces.drain(..) {
                match piece {
                    InlinePiece::Run(run) => p = p.add_run(*run),
                    InlinePiece::Link { url, runs } => {
                        let mut link = Hyperlink::new(url, HyperlinkType::External);
                        for run in runs {
                            // 超链接外观：蓝色 + 下划线
                            link = link.add_run(run.color("0563C1").underline("single"));
                        }
                        p = p.add_hyperlink(link);
                    }
                }
            }
        }

        // 列表项首段写出后，后续段落改为续段
        if self.list_numbering_id().is_some() && self.list_item_open {
            self.list_item_open = false;
        }
        // heading 在 End 时 take
        if has_heading {
            self.current_heading = None;
        }
        self.blocks.push(DocxBlock::Paragraph(Box::new(p)));
    }

    fn finish_table(&mut self) {
        if self.table_rows.is_empty() {
            return;
        }
        let col_count = self
            .table_rows
            .iter()
            .map(|r| r.len())
            .max()
            .unwrap_or(0)
            .max(1);
        // A4 内容宽约 9026 DXA（210mm - 左右 2.54cm）
        let table_width = 9026usize;
        let col_width = table_width / col_count;

        let mut rows_built = Vec::new();
        for row in self.table_rows.drain(..) {
            let mut cells = Vec::with_capacity(col_count);
            for i in 0..col_count {
                let draft = row.get(i);
                let text = draft.map(|c| c.text.as_str()).unwrap_or("");
                let is_header = draft.map(|c| c.is_header).unwrap_or(false);
                let para = Paragraph::new()
                    .style("Normal")
                    .add_run(Run::new().add_text(text).fonts(body_fonts()).size(20));
                let mut cell = TableCell::new()
                    .width(col_width, WidthType::Dxa)
                    .add_paragraph(para);
                if is_header {
                    cell = cell.shading(header_cell_shading());
                }
                cells.push(cell);
            }
            rows_built.push(TableRow::new(cells));
        }

        let table = Table::new(rows_built)
            .width(table_width, WidthType::Dxa)
            .set_borders(table_borders())
            .set_grid(vec![col_width; col_count]);
        self.blocks.push(DocxBlock::Table(Box::new(table)));
    }

    fn push_code_block(&mut self) {
        let content = std::mem::take(&mut self.code_buf);
        let lines: Vec<&str> = if content.is_empty() {
            vec![""]
        } else {
            // 去掉末尾多余空行，但保留中间空行
            let trimmed = content.trim_end_matches('\n');
            if trimmed.is_empty() {
                vec![""]
            } else {
                trimmed.split('\n').collect()
            }
        };

        for (idx, line) in lines.iter().enumerate() {
            let run = Run::new()
                .add_text(*line)
                .fonts(mono_fonts())
                .size(18)
                .shading(code_shading());
            let mut p = Paragraph::new().style("Normal").add_run(run).line_spacing(
                LineSpacing::new()
                    .line_rule(LineSpacingType::Auto)
                    .line(240)
                    .before(if idx == 0 { 80 } else { 0 })
                    .after(if idx + 1 == lines.len() { 80 } else { 0 }),
            );
            // 用段落底纹模拟代码块背景
            p = Paragraph {
                property: {
                    let mut prop = p.property;
                    prop = prop.shading(code_shading());
                    prop
                },
                ..p
            };
            // 上面直接改 property 依赖公开字段；docx-rs 的 Paragraph.property 是 pub
            self.blocks.push(DocxBlock::Paragraph(Box::new(p)));
        }
    }

    fn build(mut self) -> Result<Vec<u8>, String> {
        self.flush_paragraph();

        let mut doc = Docx::new()
            // A4
            .page_size(11906, 16838)
            .page_margin(PageMargin {
                top: 1440, // 2.54cm
                right: 1440,
                bottom: 1440,
                left: 1440,
                header: 720,
                footer: 720,
                gutter: 0,
            })
            .default_size(21) // 10.5pt
            .default_fonts(body_fonts())
            .default_line_spacing(
                LineSpacing::new()
                    .line_rule(LineSpacingType::Auto)
                    .line(276),
            )
            .add_style(
                Style::new("Normal", StyleType::Paragraph)
                    .name("Normal")
                    .fonts(body_fonts())
                    .size(21)
                    .line_spacing(
                        LineSpacing::new()
                            .line_rule(LineSpacingType::Auto)
                            .line(276)
                            .after(120),
                    ),
            );

        for level in 1..=6 {
            doc = doc.add_style(heading_style(level));
        }

        // numId 1 = 无序，numId 2 = 有序（abstract 1 / 2）
        doc = doc
            .add_abstract_numbering(abstract_list(1, false))
            .add_numbering(Numbering::new(1, 1))
            .add_abstract_numbering(abstract_list(2, true))
            .add_numbering(Numbering::new(2, 2));

        for block in self.blocks {
            match block {
                DocxBlock::Paragraph(p) => doc = doc.add_paragraph(*p),
                DocxBlock::Table(t) => doc = doc.add_table(*t),
            }
        }

        let mut cursor = Cursor::new(Vec::new());
        doc.build()
            .pack(&mut cursor)
            .map_err(|e| format!("生成 Word 失败：{e}"))?;
        Ok(cursor.into_inner())
    }
}

fn markdown_to_docx_bytes(markdown: &str, source_path: Option<&str>) -> Result<Vec<u8>, String> {
    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);
    let parser = Parser::new_ext(markdown, options);
    let mut b = DocxBuilder::new(source_path);

    for event in parser {
        match event {
            Event::Start(Tag::Heading { level, .. }) => {
                b.flush_paragraph();
                b.current_heading = Some(level as usize);
            }
            Event::End(TagEnd::Heading(_)) => {
                b.flush_paragraph();
            }
            Event::Start(Tag::Paragraph) => {}
            Event::End(TagEnd::Paragraph) => {
                if !b.in_table {
                    b.flush_paragraph();
                }
            }
            Event::Start(Tag::CodeBlock(_)) => {
                b.flush_paragraph();
                b.in_code = true;
                b.code_buf.clear();
            }
            Event::End(TagEnd::CodeBlock) => {
                b.in_code = false;
                b.push_code_block();
            }
            Event::Start(Tag::List(ordered)) => {
                b.list_stack.push(ordered.is_some());
            }
            Event::End(TagEnd::List(_)) => {
                b.list_stack.pop();
                b.list_item_open = false;
            }
            Event::Start(Tag::Item) => {
                b.list_item_open = true;
            }
            Event::End(TagEnd::Item) => {
                b.flush_paragraph();
                b.list_item_open = false;
            }
            Event::Start(Tag::BlockQuote(_)) => {
                b.in_quote += 1;
            }
            Event::End(TagEnd::BlockQuote(_)) => {
                b.flush_paragraph();
                b.in_quote = b.in_quote.saturating_sub(1);
            }
            Event::Start(Tag::Table(_)) => {
                b.flush_paragraph();
                b.in_table = true;
                b.table_rows.clear();
            }
            Event::End(TagEnd::Table) => {
                b.in_table = false;
                b.in_table_head = false;
                b.finish_table();
            }
            Event::Start(Tag::TableHead) => {
                b.in_table_head = true;
                b.table_row.clear();
            }
            Event::End(TagEnd::TableHead) => {
                if !b.table_row.is_empty() {
                    let is_header = true;
                    let row: TableRowDraft = b
                        .table_row
                        .drain(..)
                        .map(|text| TableCellDraft { text, is_header })
                        .collect();
                    b.table_rows.push(row);
                }
                b.in_table_head = false;
            }
            Event::Start(Tag::TableRow) => {
                b.table_row.clear();
            }
            Event::End(TagEnd::TableRow) => {
                if !b.table_row.is_empty() {
                    let is_header = b.in_table_head;
                    let row: TableRowDraft = b
                        .table_row
                        .drain(..)
                        .map(|text| TableCellDraft { text, is_header })
                        .collect();
                    b.table_rows.push(row);
                }
            }
            Event::Start(Tag::TableCell) => {
                b.table_cell.clear();
            }
            Event::End(TagEnd::TableCell) => {
                b.table_row.push(std::mem::take(&mut b.table_cell));
            }
            Event::Start(Tag::Strong) => b.bold = true,
            Event::End(TagEnd::Strong) => b.bold = false,
            Event::Start(Tag::Emphasis) => b.italic = true,
            Event::End(TagEnd::Emphasis) => b.italic = false,
            Event::Start(Tag::Strikethrough) => b.strike = true,
            Event::End(TagEnd::Strikethrough) => b.strike = false,
            Event::Start(Tag::Link { dest_url, .. }) => {
                b.link_stack.push((dest_url.to_string(), Vec::new()));
            }
            Event::End(TagEnd::Link) => {
                if let Some((url, runs)) = b.link_stack.pop() {
                    if b.link_stack.is_empty() {
                        b.paragraph_pieces.push(InlinePiece::Link { url, runs });
                    } else if let Some((_, parent)) = b.link_stack.last_mut() {
                        // 嵌套链接极少见：扁平并入父链接
                        parent.extend(runs);
                    }
                }
            }
            Event::Code(code) => {
                if b.in_table {
                    b.table_cell.push_str(&code);
                } else {
                    b.push_code_run(code.as_ref());
                }
            }
            Event::Text(text) => {
                if b.in_code {
                    b.code_buf.push_str(&text);
                } else if b.in_table {
                    b.table_cell.push_str(&text);
                } else {
                    b.push_text_run(text.as_ref());
                }
            }
            Event::SoftBreak | Event::HardBreak => {
                if b.in_code {
                    b.code_buf.push('\n');
                } else if b.in_table {
                    b.table_cell.push(' ');
                } else {
                    b.push_run_to_target(
                        Run::new()
                            .fonts(body_fonts())
                            .add_break(BreakType::TextWrapping),
                    );
                }
            }
            Event::Rule => {
                b.flush_paragraph();
                b.blocks
                    .push(DocxBlock::Paragraph(Box::new(horizontal_rule_paragraph())));
            }
            Event::Start(Tag::Image { dest_url, .. }) => {
                b.push_image(dest_url.as_ref());
            }
            Event::End(TagEnd::Image) => {}
            Event::TaskListMarker(checked) => {
                let mark = if checked { "☑ " } else { "☐ " };
                b.push_text_run(mark);
            }
            _ => {}
        }
    }

    b.build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_html_has_title() {
        let body = markdown_to_html_fragment("# Hi");
        let html = format!(
            "<html><head><title>{}</title></head><body>{body}</body></html>",
            escape_html("测试")
        );
        assert!(html.contains("<title>测试</title>"));
        assert!(html.contains("<h1>Hi</h1>"));
    }

    #[test]
    fn markdown_docx_non_empty() {
        let bytes = markdown_to_docx_bytes("# Hello\n\nworld", None).unwrap();
        assert!(bytes.len() > 100);
        assert_eq!(&bytes[0..2], b"PK");
    }

    #[test]
    fn markdown_docx_rich_markdown_is_nontrivial() {
        let md = r#"# 标题一

正文 **加粗** 与 *斜体*，以及 `code`。

## 列表

- 无序 A
- 无序 B

1. 有序一
2. 有序二

> 引用段落

| 列1 | 列2 |
| --- | --- |
| a | b |

[链接](https://example.com)

---

```
fn main() {}
```
"#;
        let bytes = markdown_to_docx_bytes(md, None).unwrap();
        // 含标题/列表/表格/链接后的 docx 应明显大于纯文本
        assert!(bytes.len() > 1200, "docx too small: {}", bytes.len());
        assert_eq!(&bytes[0..2], b"PK");
    }

    #[test]
    fn markdown_docx_embeds_local_png() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!(
            "markflow-docx-img-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        let md_path = dir.join("doc.md");
        let png_path = dir.join("pic.png");

        // 1×1 透明 PNG
        let png: &[u8] = &[
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        fs::write(&png_path, png).unwrap();
        {
            let mut f = fs::File::create(&md_path).unwrap();
            writeln!(f, "# Img\n\n![x](pic.png)\n").unwrap();
        }
        let md = fs::read_to_string(&md_path).unwrap();
        let with_img =
            markdown_to_docx_bytes(&md, Some(md_path.to_string_lossy().as_ref())).unwrap();
        let without = markdown_to_docx_bytes("# Img\n\n![x](pic.png)\n", None).unwrap();
        // 嵌入真实图片后包体应明显更大；无 source 时仅占位
        assert!(
            with_img.len() > without.len() + 40,
            "expected embedded image: with={} without={}",
            with_img.len(),
            without.len()
        );
        assert_eq!(&with_img[0..2], b"PK");
        let _ = fs::remove_dir_all(&dir);
    }
}
