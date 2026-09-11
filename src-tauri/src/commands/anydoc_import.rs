//! anydoc 通用文档导入：把多种 Office/电子书/PDF 格式统一转换为 Markdown。
//!
//! 默认的文件选择、拖放、文件树和外部打开都统一进入本模块。
//! MarkFlow 原有 `.docx` / `.xlsx` 解析器仅作为用户明确选择的兼容入口保留。

use anydoc::{
    model::{Block, CellSlot, ImageSource, Inline, LinkTarget},
    Format,
};
use pulldown_cmark::{html, Options, Parser};
use rayon::prelude::*;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::{Cursor, Read},
    path::Path,
};
use tauri::AppHandle;

use super::docx_import::{base64_encode, make_preview_jpeg};
use crate::jobs::{create_job, emit_phase, finish_job};
use crate::limits::{
    ensure_generated_text_size, ensure_source_document_size, MAX_DOCUMENT_BLOCKS,
    MAX_EMBEDDED_IMAGES, MAX_EMBEDDED_IMAGE_BYTES, MAX_MARKDOWN_BYTES, MAX_RENDERED_HTML_BYTES,
};
use crate::worker::{run_isolated, WorkerKind, WorkerSource};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnydocEmbeddedImage {
    pub index: usize,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnydocConvertResult {
    pub html: String,
    pub markdown: String,
    pub warnings: Vec<String>,
    pub embedded_images: Vec<AnydocEmbeddedImage>,
    pub embedded_image_count: usize,
}

fn markdown_fragment(markdown: &str) -> String {
    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_FOOTNOTES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);
    let parser = Parser::new_ext(markdown, options);
    let mut out = String::new();
    html::push_html(&mut out, parser);
    out
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn render_inlines(inlines: &[Inline], image_indices: &HashMap<usize, usize>) -> String {
    let mut out = String::new();
    for inline in inlines {
        match inline {
            Inline::Text { text, style } => {
                let mut value = escape_html(text);
                if style.code {
                    value = format!("<code>{value}</code>");
                }
                if style.bold {
                    value = format!("<strong>{value}</strong>");
                }
                if style.italic {
                    value = format!("<em>{value}</em>");
                }
                if style.strike {
                    value = format!("<s>{value}</s>");
                }
                out.push_str(&value);
            }
            Inline::Link { content, target } => {
                let href = match target {
                    LinkTarget::External(value) | LinkTarget::Relative(value) => value.clone(),
                    LinkTarget::Anchor(value) => format!("#{value}"),
                };
                out.push_str(&format!(
                    "<a href=\"{}\">{}</a>",
                    escape_html(&href),
                    render_inlines(content, image_indices)
                ));
            }
            Inline::Image { alt, source } => match source {
                ImageSource::Asset(asset_id) => {
                    if let Some(index) = image_indices.get(&asset_id.0) {
                        out.push_str(&format!(
                            "<img class=\"source-embedded-image\" src=\"document-image-{index}\" data-mf-rel=\"document-image-{index}\" alt=\"{}\" loading=\"lazy\" decoding=\"async\" />",
                            escape_html(alt)
                        ));
                    } else if !alt.trim().is_empty() {
                        out.push_str(&escape_html(alt));
                    }
                }
                ImageSource::External(url) => out.push_str(&format!(
                    "<img class=\"source-embedded-image\" src=\"{}\" alt=\"{}\" loading=\"lazy\" decoding=\"async\" />",
                    escape_html(url),
                    escape_html(alt)
                )),
                ImageSource::Unavailable => out.push_str(&escape_html(alt)),
            },
            Inline::Anchor(id) => {
                out.push_str(&format!("<span id=\"{}\"></span>", escape_html(id)))
            }
            Inline::NoteRef(id) => {
                out.push_str(&format!("<sup>{}</sup>", escape_html(id)))
            }
            Inline::LineBreak => out.push_str("<br />"),
            Inline::Math(tex) => {
                out.push_str(&format!("<code class=\"math-inline\">{}</code>", escape_html(tex)))
            }
            Inline::Checkbox(checked) => out.push_str(if *checked { "☑ " } else { "☐ " }),
        }
    }
    out
}

fn table_colgroup(widths: &[usize], column_count: usize) -> Option<String> {
    if widths.len() != column_count || widths.is_empty() || widths.contains(&0) {
        return None;
    }
    let total: usize = widths.iter().sum();
    if total == 0 {
        return None;
    }
    let mut out = String::from("<colgroup>");
    for width in widths {
        let percent = (*width as f64 / total as f64) * 100.0;
        out.push_str(&format!("<col style=\"width:{percent:.4}%\" />"));
    }
    out.push_str("</colgroup>");
    Some(out)
}

fn docx_table_grids(bytes: &[u8]) -> VecDeque<Vec<usize>> {
    let Ok(mut archive) = zip::ZipArchive::new(Cursor::new(bytes)) else {
        return VecDeque::new();
    };
    let Ok(mut document) = archive.by_name("word/document.xml") else {
        return VecDeque::new();
    };
    let mut xml = String::new();
    if document.read_to_string(&mut xml).is_err() {
        return VecDeque::new();
    }

    // anydoc 目前不会把 Word 的 tblGrid 带入统一模型。直接读取这个轻量 XML
    // 片段即可保留原始列宽，同时避免为含大量图片的文档再完整解析一次 DOCX。
    let Ok(table_grid) = Regex::new(
        r#"(?s)<(?:[A-Za-z_][\w.-]*:)?tblGrid\b[^>]*>(.*?)</(?:[A-Za-z_][\w.-]*:)?tblGrid\s*>"#,
    ) else {
        return VecDeque::new();
    };
    let Ok(grid_column) = Regex::new(
        r#"<(?:[A-Za-z_][\w.-]*:)?gridCol\b[^>]*\b(?:[A-Za-z_][\w.-]*:)?w\s*=\s*[\"'](\d+)[\"'][^>]*/?>"#,
    ) else {
        return VecDeque::new();
    };

    table_grid
        .captures_iter(&xml)
        .filter_map(|capture| capture.get(1))
        .map(|body| {
            grid_column
                .captures_iter(body.as_str())
                .filter_map(|capture| capture.get(1))
                .filter_map(|value| value.as_str().parse::<usize>().ok())
                .collect::<Vec<_>>()
        })
        .filter(|grid| !grid.is_empty())
        .collect()
}

fn render_blocks(
    blocks: &[Block],
    image_indices: &HashMap<usize, usize>,
    table_grids: &mut VecDeque<Vec<usize>>,
) -> String {
    let mut out = String::new();
    for block in blocks {
        match block {
            Block::Heading {
                level,
                anchor,
                content,
            } => {
                let level = (*level).clamp(1, 6);
                let id = anchor
                    .as_ref()
                    .map(|value| format!(" id=\"{}\"", escape_html(value)))
                    .unwrap_or_default();
                out.push_str(&format!(
                    "<h{level}{id}>{}</h{level}>",
                    render_inlines(content, image_indices)
                ));
            }
            Block::Paragraph(content) => out.push_str(&format!(
                "<p>{}</p>",
                render_inlines(content, image_indices)
            )),
            Block::List(list) => {
                let (tag, start) = if list.ordered() {
                    ("ol", format!(" start=\"{}\"", list.start))
                } else {
                    ("ul", String::new())
                };
                out.push_str(&format!("<{tag}{start}>"));
                for item in &list.items {
                    out.push_str("<li>");
                    out.push_str(&render_blocks(&item.blocks, image_indices, table_grids));
                    out.push_str("</li>");
                }
                out.push_str(&format!("</{tag}>"));
            }
            Block::Table(table) => {
                let column_count = table.grid.iter().map(Vec::len).max().unwrap_or(0);
                let colgroup = table_grids
                    .pop_front()
                    .and_then(|widths| table_colgroup(&widths, column_count));
                if colgroup.is_some() {
                    out.push_str(
                        "<div class=\"source-table-wrap\"><table class=\"source-table--word-grid\">",
                    );
                    out.push_str(colgroup.as_deref().unwrap_or_default());
                } else {
                    out.push_str("<div class=\"source-table-wrap\"><table>");
                }
                for (row_index, row) in table.grid.iter().enumerate() {
                    out.push_str("<tr>");
                    for slot in row {
                        if let CellSlot::Origin(cell) = slot {
                            let tag = if row_index < table.header_rows {
                                "th"
                            } else {
                                "td"
                            };
                            let col = if cell.col_span > 1 {
                                format!(" colspan=\"{}\"", cell.col_span)
                            } else {
                                String::new()
                            };
                            let row = if cell.row_span > 1 {
                                format!(" rowspan=\"{}\"", cell.row_span)
                            } else {
                                String::new()
                            };
                            out.push_str(&format!("<{tag}{col}{row}>"));
                            out.push_str(&render_blocks(&cell.blocks, image_indices, table_grids));
                            out.push_str(&format!("</{tag}>"));
                        }
                    }
                    out.push_str("</tr>");
                }
                out.push_str("</table></div>");
            }
            Block::BlockQuote(children) => out.push_str(&format!(
                "<blockquote>{}</blockquote>",
                render_blocks(children, image_indices, table_grids)
            )),
            Block::CodeBlock { lang, text } => out.push_str(&format!(
                "<pre><code{}>{}</code></pre>",
                lang.as_ref()
                    .map(|value| format!(" class=\"language-{}\"", escape_html(value)))
                    .unwrap_or_default(),
                escape_html(text)
            )),
            Block::Rule => out.push_str("<hr />"),
            Block::Math(tex) => out.push_str(&format!(
                "<pre class=\"math-block\">{}</pre>",
                escape_html(tex)
            )),
        }
    }
    out
}

fn document_html(
    document: &anydoc::model::Document,
    image_indices: &HashMap<usize, usize>,
    mut table_grids: VecDeque<Vec<usize>>,
) -> String {
    let mut out = render_blocks(&document.blocks, image_indices, &mut table_grids);
    if !document.notes.is_empty() {
        out.push_str("<section class=\"document-notes\"><h2>注释</h2>");
        for note in &document.notes {
            out.push_str(&format!(
                "<div id=\"note-{}\">{}</div>",
                escape_html(&note.id),
                render_blocks(&note.blocks, image_indices, &mut table_grids)
            ));
        }
        out.push_str("</section>");
    }
    out
}

fn named_format(name: Option<&str>) -> Result<Option<Format>, String> {
    let Some(name) = name.map(str::trim).filter(|name| !name.is_empty()) else {
        return Ok(None);
    };
    Format::from_extension(name.trim_start_matches('.'))
        .map(Some)
        .ok_or_else(|| format!("不支持的文档格式：{name}"))
}

fn embedded_image_previews(
    document: &anydoc::model::Document,
) -> (Vec<AnydocEmbeddedImage>, Vec<String>) {
    let assets: Vec<_> = document
        .assets
        .iter()
        .filter(|asset| supported_image_media_type(&asset.media_type))
        .collect();
    let results: Vec<_> = assets
        .par_iter()
        .enumerate()
        .map(|(index, asset)| {
            let data_url = if let Some(jpeg) = make_preview_jpeg(&asset.bytes) {
                Some(format!("data:image/jpeg;base64,{}", base64_encode(&jpeg)))
            } else {
                Some(format!(
                    "data:{};base64,{}",
                    asset.media_type,
                    base64_encode(&asset.bytes)
                ))
            };
            data_url.map(|data_url| AnydocEmbeddedImage { index, data_url })
        })
        .collect();
    (results.into_iter().flatten().collect(), Vec::new())
}

fn validate_document_complexity(document: &anydoc::model::Document) -> Result<(), String> {
    if document.blocks.len() > MAX_DOCUMENT_BLOCKS {
        return Err(format!(
            "文档包含过多内容块（{}），请拆分文档后重试",
            document.blocks.len()
        ));
    }

    let image_assets = document
        .assets
        .iter()
        .filter(|asset| supported_image_media_type(&asset.media_type));
    let mut image_count = 0usize;
    let mut image_bytes = 0usize;
    for asset in image_assets {
        image_count += 1;
        image_bytes = image_bytes.saturating_add(asset.bytes.len());
        if image_count > MAX_EMBEDDED_IMAGES || image_bytes > MAX_EMBEDDED_IMAGE_BYTES {
            return Err(format!(
                "文档图片规模过大（{image_count} 张），请压缩图片或拆分文档后重试"
            ));
        }
    }
    Ok(())
}

fn supported_image_media_type(media_type: &str) -> bool {
    matches!(
        media_type,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp" | "image/svg+xml"
    )
}

fn image_asset_indices(document: &anydoc::model::Document) -> HashMap<usize, usize> {
    document
        .assets
        .iter()
        .filter(|asset| supported_image_media_type(&asset.media_type))
        .enumerate()
        .map(|(index, asset)| (asset.id.0, index))
        .collect()
}

fn append_image_gallery(markdown: &mut String, image_count: usize) {
    if image_count == 0 {
        return;
    }
    if !markdown.ends_with('\n') {
        markdown.push('\n');
    }
    markdown.push_str("\n## 文档内图片\n\n");
    for index in 0..image_count {
        markdown.push_str(&format!(
            "![文档图片 {}](document-image-{index})\n\n",
            index + 1
        ));
    }
}

fn convert_bytes(
    bytes: &[u8],
    format: Option<&str>,
    include_previews: bool,
) -> Result<AnydocConvertResult, String> {
    ensure_source_document_size(bytes.len() as u64, "文档")?;
    let named = named_format(format)?;
    let resolved = named
        .or_else(|| Format::from_bytes(bytes))
        .ok_or_else(|| "无法识别文档格式".to_string())?;
    let mut markdown = anydoc::to_markdown_bytes(bytes, resolved)
        .map_err(|error| format!("文档转换失败：{error}"))?;
    ensure_generated_text_size(markdown.len(), "转换后的 Markdown", MAX_MARKDOWN_BYTES)?;
    let (embedded_images, embedded_image_count, mut warnings, html) = if resolved == Format::Pdf {
        (Vec::new(), 0, Vec::new(), markdown_fragment(&markdown))
    } else {
        let document = anydoc::to_document(bytes, resolved)
            .map_err(|error| format!("文档图片提取失败：{error}"))?;
        validate_document_complexity(&document)?;
        let image_indices = image_asset_indices(&document);
        let image_count = image_indices.len();
        let (images, warnings) = if include_previews {
            embedded_image_previews(&document)
        } else {
            (Vec::new(), Vec::new())
        };
        let table_grids = if resolved == Format::Docx {
            docx_table_grids(bytes)
        } else {
            VecDeque::new()
        };
        let html = document_html(&document, &image_indices, table_grids);
        ensure_generated_text_size(html.len(), "原文预览", MAX_RENDERED_HTML_BYTES)?;
        (images, image_count, warnings, html)
    };
    append_image_gallery(&mut markdown, embedded_image_count);
    if embedded_image_count > 0 {
        warnings.push(if include_previews {
            format!("已加载 {embedded_image_count} 张图片")
        } else {
            format!("检测到 {embedded_image_count} 张图片，正在后台加载")
        });
    }
    Ok(AnydocConvertResult {
        html,
        markdown,
        warnings,
        embedded_images,
        embedded_image_count,
    })
}

pub(crate) fn convert_path(path: &Path) -> Result<AnydocConvertResult, String> {
    let meta = fs::metadata(path).map_err(|error| format!("无法访问文档：{error}"))?;
    if !meta.is_file() {
        return Err("路径不是有效的文档文件".into());
    }
    ensure_source_document_size(meta.len(), "文档")?;
    let bytes = fs::read(path).map_err(|error| format!("读取文档失败：{error}"))?;
    let format = path.extension().and_then(|value| value.to_str());
    convert_bytes(&bytes, format, false)
}

/// 后台批量生成 anydoc 图片预览。初始转换不等待本步骤，以保证首屏速度。
#[tauri::command]
pub async fn document_image_previews(path: String) -> Result<Vec<AnydocEmbeddedImage>, String> {
    if path.trim().is_empty() {
        return Err("缺少文档路径".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let meta = fs::metadata(&path).map_err(|error| format!("无法访问文档：{error}"))?;
        if !meta.is_file() {
            return Err("路径不是有效的文档文件".into());
        }
        ensure_source_document_size(meta.len(), "文档")?;
        let bytes = fs::read(&path).map_err(|error| format!("读取文档失败：{error}"))?;
        let named = Path::new(&path)
            .extension()
            .and_then(|value| value.to_str())
            .and_then(Format::from_extension);
        let format = named
            .or_else(|| Format::from_bytes(&bytes))
            .ok_or_else(|| "无法识别文档格式".to_string())?;
        if format == Format::Pdf {
            return Ok(Vec::new());
        }
        let document = anydoc::to_document(&bytes, format)
            .map_err(|error| format!("文档图片提取失败：{error}"))?;
        validate_document_complexity(&document)?;
        Ok(embedded_image_previews(&document).0)
    })
    .await
    .unwrap_or_else(|error| Err(format!("图片预览任务失败：{error}")))
}

/// 通用文档 → 原文预览 HTML + Markdown。
///
/// `path` 优先，避免桌面端把大文件复制进 WebView/IPC；浏览器 File 拖放
/// 没有本地路径时可传 `bytes`，此时 CSV 等无签名格式还需传 `format`。
#[tauri::command]
pub async fn document_to_markdown(
    app: AppHandle,
    path: Option<String>,
    bytes: Option<Vec<u8>>,
    format: Option<String>,
) -> Result<AnydocConvertResult, String> {
    let (job_id, cancel) = create_job();
    emit_phase(&app, &job_id, "read", 10.0, "正在读取文档…");

    let path = path.filter(|value| !value.trim().is_empty());
    let format = format.filter(|value| !value.trim().is_empty());
    let source = if let Some(path) = path {
        WorkerSource::Path(path.into())
    } else if let Some(bytes) = bytes {
        WorkerSource::Bytes {
            bytes,
            extension: format.unwrap_or_else(|| "bin".into()),
        }
    } else {
        finish_job(&job_id);
        return Err("请提供文档路径或内容".into());
    };

    emit_phase(&app, &job_id, "convert", 50.0, "正在隔离进程中解析文档…");
    let result = tauri::async_runtime::spawn_blocking(move || {
        run_isolated(WorkerKind::Document, source, false, cancel.as_ref())
    })
    .await
    .unwrap_or_else(|error| Err(format!("文档转换任务失败：{error}")));

    if result.is_ok() {
        emit_phase(&app, &job_id, "done", 100.0, "文档转换完成");
    }
    finish_job(&job_id);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_rtf_through_anydoc() {
        let bytes = br#"{\rtf1\ansi \b MarkFlow\b0  document import}"#;
        let result = convert_bytes(bytes, Some("rtf"), true).expect("convert rtf");
        assert!(result.markdown.contains("MarkFlow"));
        assert!(result.html.contains("MarkFlow"));
    }

    #[test]
    fn csv_bytes_require_and_accept_a_named_format() {
        let bytes = b"name,value\nalpha,1\n";
        assert!(convert_bytes(bytes, None, true).is_err());
        let result = convert_bytes(bytes, Some("csv"), true).expect("convert csv");
        assert!(result.markdown.contains("alpha"));
        assert!(result.markdown.contains("|"));
    }

    #[test]
    fn preserves_docx_table_grid_as_relative_column_widths() {
        let xml = r#"<w:document xmlns:w="urn:test"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2160"/><w:gridCol w:w="2160"/><w:gridCol w:w="2160"/><w:gridCol w:w="2160"/></w:tblGrid></w:tbl></w:body></w:document>"#;
        let grid_pattern = Regex::new(
            r#"(?s)<(?:[A-Za-z_][\w.-]*:)?tblGrid\b[^>]*>(.*?)</(?:[A-Za-z_][\w.-]*:)?tblGrid\s*>"#,
        )
        .unwrap();
        let column_pattern = Regex::new(
            r#"<(?:[A-Za-z_][\w.-]*:)?gridCol\b[^>]*\b(?:[A-Za-z_][\w.-]*:)?w\s*=\s*[\"'](\d+)[\"'][^>]*/?>"#,
        )
        .unwrap();
        let body = grid_pattern.captures(xml).unwrap().get(1).unwrap().as_str();
        let widths = column_pattern
            .captures_iter(body)
            .map(|capture| capture[1].parse::<usize>().unwrap())
            .collect::<Vec<_>>();

        assert_eq!(widths, vec![2160, 2160, 2160, 2160]);
        assert_eq!(
            table_colgroup(&widths, 4).as_deref(),
            Some("<colgroup><col style=\"width:25.0000%\" /><col style=\"width:25.0000%\" /><col style=\"width:25.0000%\" /><col style=\"width:25.0000%\" /></colgroup>")
        );
        assert!(table_colgroup(&widths, 3).is_none());
    }

    #[test]
    fn docx_conversion_emits_original_table_column_widths() {
        use docx_rs::{Docx, Paragraph, Run, Table, TableCell, TableRow};
        use std::io::Cursor;

        let cells = ["模块", "功能点数", "优先级", "MVP范围"]
            .into_iter()
            .map(|text| {
                TableCell::new().add_paragraph(Paragraph::new().add_run(Run::new().add_text(text)))
            })
            .collect();
        let document = Docx::new().add_table(
            Table::new(vec![TableRow::new(cells)]).set_grid(vec![2160, 2160, 2160, 2160]),
        );
        let mut docx = Cursor::new(Vec::new());
        document.build().pack(&mut docx).expect("pack docx");

        let result = convert_bytes(docx.get_ref(), Some("docx"), false).expect("convert docx");
        assert!(result.html.contains("source-table--word-grid"));
        assert_eq!(result.html.matches("width:25.0000%").count(), 4);
    }

    #[test]
    fn docx_embedded_image_is_exposed_for_preview() {
        use docx_rs::{Docx, Paragraph, Pic, Run};
        use std::io::Cursor;

        let image = image::RgbaImage::from_raw(2, 2, [255, 0, 0, 255].repeat(4)).unwrap();
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut png, image::ImageFormat::Png)
            .expect("encode png");
        let document = Docx::new()
            .add_paragraph(Paragraph::new().add_run(Run::new().add_text("图片之前")))
            .add_paragraph(
                Paragraph::new()
                    .add_run(Run::new().add_image(Pic::new(png.get_ref()).size(40, 40))),
            )
            .add_paragraph(Paragraph::new().add_run(Run::new().add_text("图片之后")));
        let mut docx = Cursor::new(Vec::new());
        document.build().pack(&mut docx).expect("pack docx");

        let result = convert_bytes(docx.get_ref(), Some("docx"), true).expect("convert docx");
        assert_eq!(result.embedded_images.len(), 1);
        assert!(result.embedded_images[0]
            .data_url
            .starts_with("data:image/"));
        assert!(result.markdown.contains("document-image-0"));
        assert!(result.html.contains("document-image-0"));
        let before = result.html.find("图片之前").expect("before");
        let image = result.html.find("document-image-0").expect("image");
        let after = result.html.find("图片之后").expect("after");
        assert!(before < image && image < after, "图片应保留在正文原位置");

        let lazy = convert_bytes(docx.get_ref(), Some("docx"), false).expect("lazy docx");
        assert_eq!(lazy.embedded_image_count, 1);
        assert!(lazy.embedded_images.is_empty());
        assert!(lazy.html.contains("document-image-0"));
        assert!(lazy
            .warnings
            .iter()
            .any(|warning| warning.contains("正在后台加载")));
    }
}
