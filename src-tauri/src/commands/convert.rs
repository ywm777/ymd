//! 文档转换引擎：xlsx→md、md→html、md→docx。
//! Word→md 见 `docx_import`。

use calamine::{open_workbook_from_rs, Data, Reader, Xlsx};
use docx_rs::*;
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use serde::Serialize;
use std::fs;
use std::io::Cursor;
use std::path::Path;
use tauri::AppHandle;

use crate::jobs::{create_job, emit_phase, finish_job};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeConvertResult {
    pub html: String,
    pub markdown: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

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

fn read_xlsx_sheets(bytes: &[u8]) -> Result<Vec<(String, Vec<Vec<String>>)>, String> {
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

fn sheets_to_html(sheets: &[(String, Vec<Vec<String>>)]) -> String {
    if sheets.is_empty() {
        return "<p class=\"source-empty\">空工作簿</p>".to_string();
    }
    sheets
        .iter()
        .map(|(name, rows)| {
            let title = format!("<h2>{}</h2>", escape_html(name));
            if rows.is_empty() {
                return format!("{title}<p class=\"source-empty\">空工作表</p>");
            }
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
            format!("{title}<div class=\"source-table-wrap\"><table>{table_rows}</table></div>")
        })
        .collect()
}

fn sheets_to_markdown(sheets: &[(String, Vec<Vec<String>>)]) -> String {
    let mut lines = vec!["# Excel 表格".to_string(), String::new()];
    for (name, rows) in sheets {
        lines.push(format!("## {name}"));
        if rows.is_empty() {
            lines.push(String::new());
            lines.push("_空工作表_".to_string());
            lines.push(String::new());
            continue;
        }
        lines.extend(rows_to_markdown_table(rows));
        lines.push(String::new());
    }
    lines.join("\n").trim().to_string()
}

fn xlsx_bytes_to_result(bytes: &[u8]) -> Result<OfficeConvertResult, String> {
    let sheets = read_xlsx_sheets(bytes)?;
    Ok(OfficeConvertResult {
        html: sheets_to_html(&sheets),
        markdown: sheets_to_markdown(&sheets),
        warnings: vec![],
    })
}

/// path 优先：大文件不必经 JS 堆
#[tauri::command]
pub fn xlsx_to_markdown(
    app: AppHandle,
    path: Option<String>,
    bytes: Option<Vec<u8>>,
) -> Result<OfficeConvertResult, String> {
    let (job_id, _cancel) = create_job();
    emit_phase(&app, &job_id, "read", 10.0, "正在读取 Excel…");
    let data = if let Some(p) = path.filter(|s| !s.trim().is_empty()) {
        let meta = fs::metadata(&p).map_err(|e| {
            finish_job(&job_id);
            format!("无法访问 Excel：{e}")
        })?;
        if !meta.is_file() {
            finish_job(&job_id);
            return Err("路径不是有效的 Excel 文件".into());
        }
        if meta.len() == 0 {
            finish_job(&job_id);
            return Err("Excel 文件为空".into());
        }
        fs::read(&p).map_err(|e| {
            finish_job(&job_id);
            format!("读取 Excel 失败：{e}")
        })?
    } else if let Some(b) = bytes {
        if b.is_empty() {
            finish_job(&job_id);
            return Err("Excel 文件为空".into());
        }
        b
    } else {
        finish_job(&job_id);
        return Err("请提供 Excel 文件路径或内容".into());
    };
    emit_phase(&app, &job_id, "convert", 55.0, "正在转换 Excel…");
    let result = xlsx_bytes_to_result(&data);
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
    emit_phase(&app, &job_id, "done", 100.0, "HTML 生成完成");
    finish_job(&job_id);
    Ok(html)
}

/// Markdown → DOCX：写到 out_path（优先 path，避免大数组过 IPC）
#[tauri::command]
pub fn markdown_to_docx(
    app: AppHandle,
    markdown: String,
    out_path: String,
) -> Result<(), String> {
    let (job_id, _cancel) = create_job();
    if out_path.trim().is_empty() {
        finish_job(&job_id);
        return Err("请指定 Word 导出路径".into());
    }
    emit_phase(&app, &job_id, "convert", 35.0, "正在生成 Word…");
    let bytes = match markdown_to_docx_bytes(&markdown) {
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
pub fn markdown_to_docx_bytes_cmd(markdown: String) -> Result<Vec<u8>, String> {
    markdown_to_docx_bytes(&markdown)
}

struct DocxBuilder {
    paragraphs: Vec<Paragraph>,
    tables: Vec<(usize, Table)>,
    paragraph_runs: Vec<Run>,
    current_heading: Option<usize>,
    in_code: bool,
    code_buf: String,
    list_ordered: Option<bool>,
    list_index: usize,
    table_rows: Vec<Vec<String>>,
    table_row: Vec<String>,
    table_cell: String,
    in_table: bool,
    bold: bool,
    italic: bool,
    strike: bool,
}

impl DocxBuilder {
    fn new() -> Self {
        Self {
            paragraphs: Vec::new(),
            tables: Vec::new(),
            paragraph_runs: Vec::new(),
            current_heading: None,
            in_code: false,
            code_buf: String::new(),
            list_ordered: None,
            list_index: 0,
            table_rows: Vec::new(),
            table_row: Vec::new(),
            table_cell: String::new(),
            in_table: false,
            bold: false,
            italic: false,
            strike: false,
        }
    }

    fn flush_paragraph(&mut self) {
        if self.paragraph_runs.is_empty() && self.current_heading.is_none() {
            return;
        }
        let mut p = if let Some(level) = self.current_heading.take() {
            let style = match level {
                1 => "Heading1",
                2 => "Heading2",
                3 => "Heading3",
                4 => "Heading4",
                5 => "Heading5",
                _ => "Heading6",
            };
            Paragraph::new().style(style)
        } else {
            Paragraph::new()
        };
        if let Some(ordered) = self.list_ordered {
            let prefix = if ordered {
                format!("{}. ", self.list_index)
            } else {
                "• ".to_string()
            };
            p = p.add_run(Run::new().add_text(prefix));
        }
        for run in self.paragraph_runs.drain(..) {
            p = p.add_run(run);
        }
        self.paragraphs.push(p);
    }

    fn push_text_run(&mut self, text: &str) {
        let mut run = Run::new().add_text(text);
        if self.bold {
            run = run.bold();
        }
        if self.italic {
            run = run.italic();
        }
        if self.strike {
            run = run.strike();
        }
        self.paragraph_runs.push(run);
    }

    fn finish_table(&mut self) {
        if self.table_rows.is_empty() {
            return;
        }
        let mut rows_built = Vec::new();
        for row in &self.table_rows {
            let cells: Vec<TableCell> = row
                .iter()
                .map(|text| {
                    TableCell::new()
                        .add_paragraph(Paragraph::new().add_run(Run::new().add_text(text)))
                })
                .collect();
            rows_built.push(TableRow::new(cells));
        }
        let table = Table::new(rows_built);
        self.tables.push((self.paragraphs.len(), table));
        self.table_rows.clear();
    }

    fn build(mut self) -> Result<Vec<u8>, String> {
        self.flush_paragraph();

        let mut doc = Docx::new();
        let mut table_iter = self.tables.into_iter().peekable();
        for (i, p) in self.paragraphs.into_iter().enumerate() {
            while let Some((idx, _)) = table_iter.peek() {
                if *idx == i {
                    let (_, table) = table_iter.next().unwrap();
                    doc = doc.add_table(table);
                } else {
                    break;
                }
            }
            doc = doc.add_paragraph(p);
        }
        for (_, table) in table_iter {
            doc = doc.add_table(table);
        }

        let mut cursor = Cursor::new(Vec::new());
        doc.build()
            .pack(&mut cursor)
            .map_err(|e| format!("生成 Word 失败：{e}"))?;
        Ok(cursor.into_inner())
    }
}

fn markdown_to_docx_bytes(markdown: &str) -> Result<Vec<u8>, String> {
    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);
    let parser = Parser::new_ext(markdown, options);
    let mut b = DocxBuilder::new();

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
                for line in b.code_buf.lines() {
                    let run = Run::new()
                        .fonts(RunFonts::new().ascii("Consolas"))
                        .add_text(line);
                    b.paragraphs.push(Paragraph::new().add_run(run));
                }
                if b.code_buf.is_empty() {
                    b.paragraphs.push(Paragraph::new());
                }
                b.code_buf.clear();
            }
            Event::Start(Tag::List(ordered)) => {
                b.list_ordered = Some(ordered.is_some());
                b.list_index = 0;
            }
            Event::End(TagEnd::List(_)) => {
                b.list_ordered = None;
                b.list_index = 0;
            }
            Event::Start(Tag::Item) => {
                b.list_index += 1;
            }
            Event::End(TagEnd::Item) => {
                b.flush_paragraph();
            }
            Event::Start(Tag::BlockQuote(_)) => {}
            Event::End(TagEnd::BlockQuote(_)) => {
                b.flush_paragraph();
            }
            Event::Start(Tag::Table(_)) => {
                b.flush_paragraph();
                b.in_table = true;
                b.table_rows.clear();
            }
            Event::End(TagEnd::Table) => {
                b.in_table = false;
                b.finish_table();
            }
            Event::Start(Tag::TableHead) | Event::Start(Tag::TableRow) => {
                b.table_row.clear();
            }
            Event::End(TagEnd::TableHead) | Event::End(TagEnd::TableRow) => {
                if !b.table_row.is_empty() {
                    b.table_rows.push(std::mem::take(&mut b.table_row));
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
            Event::Code(code) => {
                if b.in_table {
                    b.table_cell.push_str(&code);
                } else {
                    let run = Run::new()
                        .fonts(RunFonts::new().ascii("Consolas"))
                        .add_text(code.as_ref());
                    b.paragraph_runs.push(run);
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
                    b.paragraph_runs
                        .push(Run::new().add_break(BreakType::TextWrapping));
                }
            }
            Event::Rule => {
                b.flush_paragraph();
                b.paragraphs
                    .push(Paragraph::new().add_run(Run::new().add_text("────────")));
            }
            Event::Start(Tag::Link { .. }) | Event::End(TagEnd::Link) => {}
            Event::Start(Tag::Image { dest_url, .. }) => {
                b.push_text_run(&format!("[图片: {dest_url}]"));
            }
            Event::End(TagEnd::Image) => {}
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
        let bytes = markdown_to_docx_bytes("# Hello\n\nworld").unwrap();
        assert!(bytes.len() > 100);
        assert_eq!(&bytes[0..2], b"PK");
    }
}
