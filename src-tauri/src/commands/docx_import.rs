//! Word(.docx) → 源 HTML + Markdown（Phase 2）。
//! 使用 docx-rs 解析 OOXML；表格展开 gridSpan / verticalMerge。

use docx_rs::*;
use serde_json::Value as JsonValue;
use std::fs;
use tauri::AppHandle;

use super::convert::OfficeConvertResult;
use crate::jobs::{create_job, emit_phase, finish_job};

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
    let bold = prop
        .get("bold")
        .map(is_truthy_flag)
        .unwrap_or(false)
        || prop.get("boldCs").map(is_truthy_flag).unwrap_or(false);
    let italic = prop
        .get("italic")
        .map(is_truthy_flag)
        .unwrap_or(false)
        || prop.get("italicCs").map(is_truthy_flag).unwrap_or(false);
    let strike = prop
        .get("strike")
        .map(is_truthy_flag)
        .unwrap_or(false)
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

fn run_text(run: &Run) -> String {
    let mut out = String::new();
    for child in &run.children {
        match child {
            RunChild::Text(t) => out.push_str(&unescape_xml(&t.text)),
            RunChild::Tab(_) | RunChild::PTab(_) => out.push('\t'),
            RunChild::Break(_) | RunChild::CarriageReturn(_) => out.push('\n'),
            RunChild::InstrTextString(s) => out.push_str(s),
            _ => {}
        }
    }
    out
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

fn render_run_md(run: &Run) -> String {
    let (bold, italic, strike, mono) = run_flags(run);
    wrap_md_inline(&run_text(run), bold, italic, strike, mono)
}

fn render_run_html(run: &Run) -> String {
    let (bold, italic, strike, mono) = run_flags(run);
    wrap_html_inline(&run_text(run), bold, italic, strike, mono)
}

fn paragraph_children_md(children: &[ParagraphChild]) -> String {
    let mut out = String::new();
    for child in children {
        match child {
            ParagraphChild::Run(run) => out.push_str(&render_run_md(run)),
            ParagraphChild::Hyperlink(link) => {
                let label = paragraph_children_md(&link.children);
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
                        out.push_str(&render_run_md(run.as_ref()));
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn paragraph_children_html(children: &[ParagraphChild]) -> String {
    let mut out = String::new();
    for child in children {
        match child {
            ParagraphChild::Run(run) => out.push_str(&render_run_html(run)),
            ParagraphChild::Hyperlink(link) => {
                let label = paragraph_children_html(&link.children);
                let href = match &link.link {
                    HyperlinkData::External { path, .. } => escape_html(path),
                    HyperlinkData::Anchor { anchor } => format!("#{}", escape_html(anchor)),
                };
                out.push_str(&format!(r#"<a href="{href}">{label}</a>"#));
            }
            ParagraphChild::Insert(ins) => {
                for c in &ins.children {
                    if let InsertChild::Run(run) = c {
                        out.push_str(&render_run_html(run.as_ref()));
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
    paragraph_children_md(&p.children)
        .replace("**", "")
        .replace('*', "")
        .replace('`', "")
        .replace("~~", "")
        .trim()
        .to_string()
}

fn render_paragraph_md(p: &Paragraph) -> String {
    let body = paragraph_children_md(&p.children);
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

fn render_paragraph_html(p: &Paragraph) -> String {
    let body = paragraph_children_html(&p.children);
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

fn convert_docx_bytes(bytes: &[u8]) -> Result<OfficeConvertResult, String> {
    if bytes.is_empty() {
        return Err("Word 文件为空".into());
    }
    let options = ReadDocxOptions::default().with_image_previews(false);
    let docx = read_docx_with_options(bytes, options)
        .map_err(|e| format!("无法解析 Word：{e}"))?;

    let mut md = String::new();
    let mut html = String::new();
    let mut list_open = false;
    let mut warnings: Vec<String> = Vec::new();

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
                    md.push_str(&render_paragraph_md(p));
                    html.push_str(&render_paragraph_html(p));
                } else {
                    flush_list(&mut list_open, &mut html);
                    md.push_str(&render_paragraph_md(p));
                    html.push_str(&render_paragraph_html(p));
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

    Ok(OfficeConvertResult {
        html: html.trim().to_string(),
        markdown: md.trim().to_string(),
        warnings,
    })
}

/// path 优先：大文件不必经 JS 堆
#[tauri::command]
pub fn docx_to_source_and_markdown(
    app: AppHandle,
    path: Option<String>,
    bytes: Option<Vec<u8>>,
) -> Result<OfficeConvertResult, String> {
    let (job_id, _cancel) = create_job();
    emit_phase(&app, &job_id, "read", 10.0, "正在读取 Word…");
    let data = if let Some(p) = path.filter(|s| !s.trim().is_empty()) {
        let meta = fs::metadata(&p).map_err(|e| {
            finish_job(&job_id);
            format!("无法访问 Word：{e}")
        })?;
        if !meta.is_file() {
            finish_job(&job_id);
            return Err("路径不是有效的 Word 文件".into());
        }
        if meta.len() == 0 {
            finish_job(&job_id);
            return Err("Word 文件为空".into());
        }
        fs::read(&p).map_err(|e| {
            finish_job(&job_id);
            format!("读取 Word 失败：{e}")
        })?
    } else if let Some(b) = bytes {
        if b.is_empty() {
            finish_job(&job_id);
            return Err("Word 文件为空".into());
        }
        b
    } else {
        finish_job(&job_id);
        return Err("请提供 Word 文件路径或内容".into());
    };
    emit_phase(&app, &job_id, "convert", 55.0, "正在转换 Word…");
    let result = convert_docx_bytes(&data);
    if result.is_ok() {
        emit_phase(&app, &job_id, "done", 100.0, "Word 转换完成");
    }
    finish_job(&job_id);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_bytes_errors() {
        assert!(convert_docx_bytes(&[]).is_err());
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
        doc.build()
            .pack(&mut cursor)
            .expect("pack docx");
        let bytes = cursor.into_inner();
        let result = convert_docx_bytes(&bytes).expect("convert");
        assert!(result.markdown.contains("标题甲"), "{}", result.markdown);
        assert!(result.markdown.contains("正文内容"), "{}", result.markdown);
        assert!(result.html.contains("标题甲"), "{}", result.html);
    }
}
