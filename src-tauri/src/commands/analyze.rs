//! 文档分析：大纲 / 搜索（Phase 3）。
//! 偏移量与前端 JS 字符串一致，使用 **UTF-16 code unit** 索引。

use regex::RegexBuilder;
use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// engine_info
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub convert_xlsx: bool,
    pub convert_docx: bool,
    pub convert_markdown_html: bool,
    pub convert_markdown_docx: bool,
    pub analyze_ready: bool,
    pub version: String,
}

#[tauri::command]
pub fn engine_info() -> EngineInfo {
    EngineInfo {
        convert_xlsx: true,
        convert_docx: true,
        convert_markdown_html: true,
        convert_markdown_docx: true,
        analyze_ready: true,
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

// ---------------------------------------------------------------------------
// outline
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OutlineHeading {
    pub level: u8,
    pub text: String,
    /// 标题文本在全文中的 UTF-16 起始偏移
    pub start: usize,
    /// 标题文本结束 UTF-16 偏移（不含换行）
    pub end: usize,
    /// 0-based 行号
    pub line: usize,
}

#[tauri::command]
pub fn analyze_outline(source: String) -> Result<Vec<OutlineHeading>, String> {
    Ok(parse_markdown_outline(&source))
}

/// 与 `src/lib/markdown-outline.ts` 行为对齐。
pub fn parse_markdown_outline(source: &str) -> Vec<OutlineHeading> {
    let mut atx_and_setext: Vec<OutlineHeading> = Vec::new();
    let mut toc_links: Vec<OutlineHeading> = Vec::new();

    let mut line_byte = 0usize;
    let mut line_utf16 = 0usize;
    let mut line_index = 0usize;
    let mut fence_marker: Option<(char, usize)> = None; // (marker char, count)
    let mut prev_line: Option<PrevLine> = None;

    let bytes = source.as_bytes();
    let len = bytes.len();

    loop {
        let line_end = match source[line_byte..].find('\n') {
            Some(rel) => line_byte + rel,
            None => len,
        };
        let raw_line = &source[line_byte..line_end];
        let trimmed_start = raw_line.trim_start();
        let leading_ws_bytes = raw_line.len() - trimmed_start.len();
        let trimmed = trimmed_start.trim_end();

        if let Some((marker_ch, open_count)) = parse_fence_open(trimmed_start) {
            match fence_marker {
                None => {
                    fence_marker = Some((marker_ch, open_count));
                    prev_line = None;
                }
                Some((open_ch, open_n)) => {
                    if marker_ch == open_ch
                        && open_count >= open_n
                        && fence_info_suffix_empty(trimmed_start, marker_ch, open_count)
                    {
                        fence_marker = None;
                    }
                    prev_line = None;
                }
            }
        } else if fence_marker.is_none() {
            // Setext：上一非空行 + 本行 === / ---
            let mut handled_setext = false;
            if let Some(ref prev) = prev_line {
                if !prev.empty
                    && is_setext_underline(trimmed)
                    && !is_atx_heading_line(prev.text.trim_start())
                    && !is_toc_link_line(prev.text.trim_start())
                {
                    let level: u8 = if trimmed.starts_with('=') { 1 } else { 2 };
                    let text = prev.text.trim();
                    if !text.is_empty() {
                        let lead = prev.text.len() - prev.text.trim_start().len();
                        let start = prev.utf16_offset
                            + utf16_len(&prev.text[..lead.min(prev.text.len())]);
                        let end = start + utf16_len(text);
                        atx_and_setext.push(OutlineHeading {
                            level,
                            text: text.to_string(),
                            start,
                            end,
                            line: prev.line,
                        });
                    }
                    prev_line = None;
                    handled_setext = true;
                }
            }
            if !handled_setext {
                if let Some(heading) =
                    parse_atx_heading(raw_line, trimmed_start, line_utf16, line_index)
                {
                    atx_and_setext.push(heading);
                    prev_line = None;
                } else if let Some(heading) =
                    parse_toc_link(raw_line, trimmed_start, line_utf16, line_index)
                {
                    toc_links.push(heading);
                    prev_line = Some(PrevLine {
                        text: raw_line.to_string(),
                        utf16_offset: line_utf16,
                        line: line_index,
                        empty: trimmed.is_empty(),
                    });
                } else {
                    prev_line = Some(PrevLine {
                        text: raw_line.to_string(),
                        utf16_offset: line_utf16,
                        line: line_index,
                        empty: trimmed.is_empty(),
                    });
                }
            }
            let _ = leading_ws_bytes;
        } else {
            prev_line = None;
        }

        if line_end >= len {
            break;
        }
        // 含 '\n'
        let line_with_nl = &source[line_byte..line_end + 1];
        line_utf16 += utf16_len(line_with_nl);
        line_byte = line_end + 1;
        line_index += 1;
    }

    if should_prefer_toc_links(&atx_and_setext, &toc_links) {
        toc_links
    } else {
        atx_and_setext
    }
}

struct PrevLine {
    text: String,
    utf16_offset: usize,
    line: usize,
    empty: bool,
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn is_setext_underline(trimmed: &str) -> bool {
    if trimmed.is_empty() {
        return false;
    }
    let bytes = trimmed.as_bytes();
    let ch = bytes[0];
    if ch != b'=' && ch != b'-' {
        return false;
    }
    // 允许末尾空白（已 trim_end）；全部为同一字符
    bytes.iter().all(|&b| b == ch)
}

fn is_atx_heading_line(trimmed_start: &str) -> bool {
    parse_atx_parts(trimmed_start).is_some()
}

fn is_toc_link_line(trimmed_start: &str) -> bool {
    parse_toc_parts(trimmed_start).is_some()
}

fn parse_fence_open(trimmed_start: &str) -> Option<(char, usize)> {
    let mut chars = trimmed_start.chars();
    let first = chars.next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let mut count = 1usize;
    for c in chars.by_ref() {
        if c == first {
            count += 1;
        } else {
            break;
        }
    }
    if count < 3 {
        return None;
    }
    Some((first, count))
}

fn fence_info_suffix_empty(trimmed_start: &str, marker: char, count: usize) -> bool {
    // 关闭围栏：仅 marker 重复 + 可选空白
    let rest = trimmed_start
        .chars()
        .skip(count)
        .collect::<String>();
    let _ = marker;
    rest.trim().is_empty()
}

fn parse_atx_parts(trimmed_start: &str) -> Option<(usize, &str)> {
    // /^(#{1,6})\s+(.+?)\s*#*\s*$/
    let bytes = trimmed_start.as_bytes();
    let mut hash_count = 0usize;
    while hash_count < bytes.len() && bytes[hash_count] == b'#' {
        hash_count += 1;
    }
    if hash_count == 0 || hash_count > 6 {
        return None;
    }
    if hash_count >= bytes.len() {
        return None;
    }
    // 需要至少一个空白
    let after_hash = &trimmed_start[hash_count..];
    if !after_hash.starts_with(|c: char| c.is_whitespace()) {
        return None;
    }
    let content = after_hash.trim_start();
    // 去掉尾部可选的 closing hashes
    let content = content.trim_end_matches(|c: char| c == '#' || c.is_whitespace());
    let content = content.trim_end();
    // 与 JS `.+?` 再 trim：空则无效
    let text = content.trim();
    if text.is_empty() {
        return None;
    }
    Some((hash_count, text))
}

fn parse_atx_heading(
    raw_line: &str,
    trimmed_start: &str,
    line_utf16: usize,
    line_index: usize,
) -> Option<OutlineHeading> {
    let (hash_count, text) = parse_atx_parts(trimmed_start)?;
    let leading = raw_line.len() - trimmed_start.len();
    // afterHashes = rawLine.slice(leading + hashes.length)
    let after_hashes_byte = leading + hash_count;
    if after_hashes_byte > raw_line.len() {
        return None;
    }
    let after_hashes = &raw_line[after_hashes_byte..];
    let text_lead = after_hashes.len() - after_hashes.trim_start().len();
    let text_start_in_line = after_hashes_byte + text_lead;
    let text_in_line = &raw_line[text_start_in_line..];

    // trailingClose = /\s+#+\s*$/
    let text_end_in_line = match trailing_close_hashes(text_in_line) {
        Some(close_len) => text_start_in_line + text_in_line.len() - close_len,
        None => text_start_in_line + text.len(), // JS: textStartInLine + text.length (UTF-16 of text!)
    };

    // JS 用的是字符串下标（UTF-16）。这里 text 是 trim 后的可见文案；
    // 无 trailing close 时 end = start + utf16_len(text)，与 JS text.length 一致。
    let start = line_utf16 + utf16_len(&raw_line[..text_start_in_line.min(raw_line.len())]);
    let end = if trailing_close_hashes(text_in_line).is_some() {
        line_utf16 + utf16_len(&raw_line[..text_end_in_line.min(raw_line.len())])
    } else {
        start + utf16_len(text)
    };

    Some(OutlineHeading {
        level: hash_count as u8,
        text: text.to_string(),
        start,
        end: end.max(start),
        line: line_index,
    })
}

fn trailing_close_hashes(text_in_line: &str) -> Option<usize> {
    // \s+#+\s*$
    let trimmed_end = text_in_line.trim_end();
    let _trailing_ws = text_in_line.len() - trimmed_end.len();
    let without_trail_ws = trimmed_end;
    let hash_end = without_trail_ws.len();
    let mut i = hash_end;
    while i > 0 && without_trail_ws.as_bytes()[i - 1] == b'#' {
        i -= 1;
    }
    if i == hash_end {
        return None; // 没有 #
    }
    // 要求 # 前至少有一个空白
    if i == 0 {
        return None;
    }
    let before = without_trail_ws.as_bytes()[i - 1];
    if before != b' ' && before != b'\t' {
        return None;
    }
    // 关闭段长度：从第一个空白到行尾
    let mut start = i - 1;
    while start > 0
        && (without_trail_ws.as_bytes()[start - 1] == b' '
            || without_trail_ws.as_bytes()[start - 1] == b'\t')
    {
        start -= 1;
    }
    // start 指向空白开始；close 从 start 到原文末尾
    Some(text_in_line.len() - start)
}

fn parse_toc_parts(trimmed_start: &str) -> Option<(&str, &str)> {
    // /^\[([^\]]+)\]\((#[^)\s]+)\)\s*$/
    if !trimmed_start.starts_with('[') {
        return None;
    }
    let close_bracket = trimmed_start.find(']')?;
    if close_bracket == 1 {
        return None; // 空 label
    }
    let label = &trimmed_start[1..close_bracket];
    let rest = &trimmed_start[close_bracket + 1..];
    if !rest.starts_with("(#") {
        return None;
    }
    let close_paren = rest.find(')')?;
    let target = &rest[1..close_paren]; // 含 #
    if !target.starts_with('#') || target.chars().any(|c| c == ')' || c.is_whitespace()) {
        return None;
    }
    let after = rest[close_paren + 1..].trim();
    if !after.is_empty() {
        return None;
    }
    Some((label, target))
}

fn parse_toc_link(
    raw_line: &str,
    trimmed_start: &str,
    line_utf16: usize,
    line_index: usize,
) -> Option<OutlineHeading> {
    let (label_raw, _target) = parse_toc_parts(trimmed_start)?;
    let label = label_raw.trim();
    if label.is_empty() {
        return None;
    }
    let (text, level) = normalize_toc_label(label);
    if text.is_empty() {
        return None;
    }
    let leading = raw_line.len() - trimmed_start.len();
    // 选中链接可见文字：从 [ 后到 ] 前 → label 在 raw 中的位置
    // trimmed_start 相对 raw 的 leading；label 在 trimmed 内从 index 1
    let label_start_byte = leading + 1;
    let label_end_byte = label_start_byte + label_raw.len();
    let start = line_utf16 + utf16_len(&raw_line[..label_start_byte.min(raw_line.len())]);
    let end = line_utf16 + utf16_len(&raw_line[..label_end_byte.min(raw_line.len())]);
    Some(OutlineHeading {
        level,
        text,
        start,
        end,
        line: line_index,
    })
}

fn should_prefer_toc_links(headings: &[OutlineHeading], toc_links: &[OutlineHeading]) -> bool {
    if toc_links.is_empty() {
        return false;
    }
    if headings.is_empty() {
        return true;
    }
    if headings.len() == 1 {
        let t = headings[0].text.trim();
        if is_toc_title_only(t) {
            return true;
        }
    }
    if headings.len() <= 2 && toc_links.len() >= 3 {
        return true;
    }
    false
}

fn is_toc_title_only(text: &str) -> bool {
    matches!(
        text.to_lowercase().as_str(),
        "目录" | "目次" | "contents" | "table of contents"
    )
}

/// 与 `normalizeTocLabel` 对齐。
pub fn normalize_toc_label(label: &str) -> (String, u8) {
    let raw = label.split_whitespace().collect::<Vec<_>>().join(" ");
    let raw = raw.trim();
    if raw.is_empty() {
        return (String::new(), 1);
    }

    // /^(\d+(?:\.\d+)*)(?:\s+)(.+?)(?:\s+(\d{1,4}))?$/
    if let Some((numbering, rest)) = split_numbered_toc(raw) {
        let level = numbering.split('.').count().clamp(1, 6) as u8;
        let mut title = rest.trim().to_string();
        // 去掉末尾页码
        title = strip_trailing_page_number(&title);
        if title.is_empty() {
            title = rest.trim().to_string();
        }
        let text = format!("{numbering} {title}").trim().to_string();
        return (text, level);
    }

    let text = {
        let stripped = strip_trailing_page_number(raw);
        if stripped.is_empty() {
            raw.to_string()
        } else {
            stripped
        }
    };
    (text, 1)
}

fn split_numbered_toc(raw: &str) -> Option<(&str, &str)> {
    let mut i = 0usize;
    let bytes = raw.as_bytes();
    if i >= bytes.len() || !bytes[i].is_ascii_digit() {
        return None;
    }
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            i += 1;
        } else if bytes[i] == b'.'
            && i + 1 < bytes.len()
            && bytes[i + 1].is_ascii_digit()
        {
            i += 1;
        } else {
            break;
        }
    }
    if i == 0 {
        return None;
    }
    let numbering = &raw[..i];
    let rest = raw[i..].trim_start();
    if rest.is_empty() || rest.len() == raw[i..].len() && !raw[i..].starts_with(char::is_whitespace)
    {
        // 必须有空白分隔
        if !raw[i..].starts_with(|c: char| c.is_whitespace()) {
            return None;
        }
    }
    if rest.is_empty() {
        return None;
    }
    Some((numbering, rest))
}

fn strip_trailing_page_number(s: &str) -> String {
    // \s+\d{1,4}$
    let trimmed = s.trim_end();
    let bytes = trimmed.as_bytes();
    let mut i = bytes.len();
    let mut digits = 0usize;
    while i > 0 && bytes[i - 1].is_ascii_digit() && digits < 4 {
        i -= 1;
        digits += 1;
    }
    if digits == 0 || digits > 4 {
        return trimmed.to_string();
    }
    // 前面需要空白
    if i == 0 {
        return trimmed.to_string();
    }
    let mut j = i;
    while j > 0 && (bytes[j - 1] == b' ' || bytes[j - 1] == b'\t') {
        j -= 1;
    }
    if j == i {
        return trimmed.to_string(); // 无空白
    }
    trimmed[..j].trim_end().to_string()
}

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub use_regex: bool,
}

const SEARCH_MATCH_CAP: usize = 50_000;

#[tauri::command]
pub fn analyze_search(source: String, options: SearchOptions) -> Result<Vec<SearchMatch>, String> {
    Ok(find_all_matches(&source, &options))
}

/// 与 `src/lib/markdown-search.ts` 对齐；非法正则返回空列表。
pub fn find_all_matches(source: &str, options: &SearchOptions) -> Vec<SearchMatch> {
    let query = options.query.as_str();
    if query.is_empty() {
        return Vec::new();
    }

    let utf16_map = Utf16IndexMap::new(source);

    if options.use_regex {
        return find_regex_matches(source, query, options.case_sensitive, &utf16_map);
    }

    find_literal_matches(source, query, options.case_sensitive, &utf16_map)
}

struct Utf16IndexMap {
    /// 每个 byte 起点对应的 utf16 偏移；`map[source.len()]` 为总长
    map: Vec<usize>,
}

impl Utf16IndexMap {
    fn new(source: &str) -> Self {
        let mut map = vec![0usize; source.len() + 1];
        let mut u = 0usize;
        for (i, c) in source.char_indices() {
            map[i] = u;
            let next = i + c.len_utf8();
            // 多字节字符的中间 byte 也标为同一 utf16（正常不会用到）
            for b in (i + 1)..next {
                map[b] = u;
            }
            u += c.len_utf16();
        }
        map[source.len()] = u;
        Self { map }
    }

    fn at(&self, byte: usize) -> usize {
        self.map[byte.min(self.map.len() - 1)]
    }
}

fn find_literal_matches(
    source: &str,
    query: &str,
    case_sensitive: bool,
    map: &Utf16IndexMap,
) -> Vec<SearchMatch> {
    let mut matches = Vec::new();
    if case_sensitive {
        let mut from = 0usize;
        while from <= source.len() {
            if let Some(rel) = source[from..].find(query) {
                let index = from + rel;
                let end_byte = index + query.len();
                matches.push(SearchMatch {
                    start: map.at(index),
                    end: map.at(end_byte),
                });
                from = index + query.len().max(1);
                if matches.len() > SEARCH_MATCH_CAP {
                    break;
                }
            } else {
                break;
            }
        }
        return matches;
    }

    // 大小写不敏感：在 lower 串上找，再映射回原串 byte（ASCII 快速路径 + 通用路径）
    // 与 JS 一致：toLowerCase 后 indexOf；非 BMP / 特殊大小写差异可接受。
    let haystack: String = source.chars().flat_map(|c| c.to_lowercase()).collect();
    let needle: String = query.chars().flat_map(|c| c.to_lowercase()).collect();
    if needle.is_empty() {
        return matches;
    }

    // 若 lower 后长度与原串 UTF-8 字符数不一致（如 ß→ss），回退按 char 扫描
    let source_chars: Vec<(usize, char)> = source.char_indices().collect();
    let lower_chars: Vec<char> = source.chars().flat_map(|c| c.to_lowercase()).collect();
    let needle_chars: Vec<char> = query.chars().flat_map(|c| c.to_lowercase()).collect();

    if lower_chars.len() == source_chars.len() {
        // 1:1 字符映射
        let nlen = needle_chars.len();
        let mut i = 0usize;
        while i + nlen <= lower_chars.len() {
            if lower_chars[i..i + nlen] == needle_chars[..] {
                let start_byte = source_chars[i].0;
                let end_byte = if i + nlen < source_chars.len() {
                    source_chars[i + nlen].0
                } else {
                    source.len()
                };
                matches.push(SearchMatch {
                    start: map.at(start_byte),
                    end: map.at(end_byte),
                });
                i += nlen.max(1);
                if matches.len() > SEARCH_MATCH_CAP {
                    break;
                }
            } else {
                i += 1;
            }
        }
        return matches;
    }

    // 长度变化：在 lower 字符序列上找，再按原字符边界近似映射
    let nlen = needle_chars.len();
    let mut i = 0usize;
    while i + nlen <= lower_chars.len() {
        if lower_chars[i..i + nlen] == needle_chars[..] {
            // 粗映射：用 char 比例 — 优先用 char index 截断
            let char_start = approx_char_index_for_lower(source, i);
            let char_end = approx_char_index_for_lower(source, i + nlen);
            let start_byte = source_chars
                .get(char_start)
                .map(|(b, _)| *b)
                .unwrap_or(0);
            let end_byte = source_chars
                .get(char_end)
                .map(|(b, _)| *b)
                .unwrap_or(source.len());
            matches.push(SearchMatch {
                start: map.at(start_byte),
                end: map.at(end_byte),
            });
            i += nlen.max(1);
            if matches.len() > SEARCH_MATCH_CAP {
                break;
            }
        } else {
            i += 1;
        }
    }
    let _ = haystack;
    let _ = needle;
    matches
}

fn approx_char_index_for_lower(source: &str, lower_index: usize) -> usize {
    let mut li = 0usize;
    for (ci, c) in source.chars().enumerate() {
        let add = c.to_lowercase().count();
        if li + add > lower_index {
            return ci;
        }
        if li == lower_index {
            return ci;
        }
        li += add;
        if li >= lower_index {
            return ci + 1;
        }
    }
    source.chars().count()
}

fn find_regex_matches(
    source: &str,
    pattern: &str,
    case_sensitive: bool,
    map: &Utf16IndexMap,
) -> Vec<SearchMatch> {
    let re = match RegexBuilder::new(pattern)
        .case_insensitive(!case_sensitive)
        .build()
    {
        Ok(r) => r,
        Err(_) => return Vec::new(),
    };

    let mut matches = Vec::new();
    let mut last_end = 0usize;
    for m in re.find_iter(source) {
        let start_byte = m.start();
        let end_byte = m.end();
        if end_byte == start_byte {
            // 零宽：跳过并前进，防死循环（regex crate 通常会前进，仍防护）
            if start_byte < source.len() {
                last_end = start_byte + 1;
            }
            continue;
        }
        if start_byte < last_end {
            continue;
        }
        matches.push(SearchMatch {
            start: map.at(start_byte),
            end: map.at(end_byte),
        });
        last_end = end_byte;
        if matches.len() > SEARCH_MATCH_CAP {
            break;
        }
    }
    matches
}

// ---------------------------------------------------------------------------
// tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outline_atx_two_levels() {
        let src = "# 欢迎\n\n## 小节\n\n正文\n";
        let o = parse_markdown_outline(src);
        assert_eq!(o.len(), 2);
        assert_eq!(o[0].text, "欢迎");
        assert_eq!(o[0].level, 1);
        assert_eq!(o[1].level, 2);
        assert_eq!(o[1].text, "小节");
        // UTF-16：纯 BMP，与 byte 同
        assert_eq!(o[0].start, 2); // after "# "
        assert_eq!(o[0].end, 2 + "欢迎".encode_utf16().count());
    }

    #[test]
    fn outline_word_toc_links() {
        let src = [
            "目录",
            "",
            "[1 基本信息 4](#_Toc187060783)",
            "",
            "[2 业务需求说明 4](#_Toc187060784)",
            "",
            "[2.1 业务需求概述 4](#_Toc187060785)",
            "",
            "[3 功能设计 5](#_Toc187060786)",
            "",
            "[3.1.1 自定义表/结构 5](#_Toc187060788)",
            "",
        ]
        .join("\n");
        let o = parse_markdown_outline(&src);
        assert_eq!(o.len(), 5);
        assert_eq!(o[0].text, "1 基本信息");
        assert_eq!(o[2].level, 2);
        assert_eq!(o[4].level, 3);
        assert_eq!(o[4].text, "3.1.1 自定义表/结构");
    }

    #[test]
    fn outline_toc_only_title_prefers_links() {
        let src = [
            "# 目录",
            "",
            "[1 基本信息 4](#_Toc1)",
            "[2 说明 5](#_Toc2)",
            "[3 设计 6](#_Toc3)",
            "",
        ]
        .join("\n");
        let o = parse_markdown_outline(&src);
        assert_eq!(o.len(), 3);
        assert_eq!(o[0].text, "1 基本信息");
    }

    #[test]
    fn outline_real_atx_prefers_headings() {
        let src = "# A\n\n## B\n\n### C\n\n[1 目录项 1](#_TocX)\n";
        let o = parse_markdown_outline(src);
        let texts: Vec<_> = o.iter().map(|h| h.text.as_str()).collect();
        assert_eq!(texts, vec!["A", "B", "C"]);
    }

    #[test]
    fn normalize_toc_label_numbering() {
        let (text, level) = normalize_toc_label("3.2.1 选择屏幕 5");
        assert_eq!(level, 3);
        assert_eq!(text, "3.2.1 选择屏幕");
    }

    #[test]
    fn outline_skips_fenced_code() {
        let src = "# Real\n\n```\n# NotAHeading\n```\n\n## Also\n";
        let o = parse_markdown_outline(src);
        assert_eq!(o.len(), 2);
        assert_eq!(o[0].text, "Real");
        assert_eq!(o[1].text, "Also");
    }

    #[test]
    fn outline_setext() {
        let src = "Title\n=====\n\nSub\n---\n";
        let o = parse_markdown_outline(src);
        assert_eq!(o.len(), 2);
        assert_eq!(o[0].level, 1);
        assert_eq!(o[0].text, "Title");
        assert_eq!(o[1].level, 2);
        assert_eq!(o[1].text, "Sub");
    }

    #[test]
    fn search_literal_case_insensitive() {
        let src = "Hello HELLO hello";
        let m = find_all_matches(
            src,
            &SearchOptions {
                query: "hello".into(),
                case_sensitive: false,
                use_regex: false,
            },
        );
        assert_eq!(m.len(), 3);
        assert_eq!(m[0], SearchMatch { start: 0, end: 5 });
    }

    #[test]
    fn search_literal_case_sensitive() {
        let src = "Hello hello";
        let m = find_all_matches(
            src,
            &SearchOptions {
                query: "hello".into(),
                case_sensitive: true,
                use_regex: false,
            },
        );
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].start, 6);
    }

    #[test]
    fn search_regex_and_invalid() {
        let src = "a1 b22 c3";
        let m = find_all_matches(
            src,
            &SearchOptions {
                query: r"\d+".into(),
                case_sensitive: true,
                use_regex: true,
            },
        );
        assert_eq!(m.len(), 3);
        assert_eq!(m[1], SearchMatch { start: 4, end: 6 });

        let bad = find_all_matches(
            src,
            &SearchOptions {
                query: "(".into(),
                case_sensitive: false,
                use_regex: true,
            },
        );
        assert!(bad.is_empty());
    }

    #[test]
    fn search_cjk_utf16_offsets() {
        let src = "前言中文结尾";
        let m = find_all_matches(
            src,
            &SearchOptions {
                query: "中文".into(),
                case_sensitive: true,
                use_regex: false,
            },
        );
        assert_eq!(m.len(), 1);
        // 前 = 1 UTF-16 unit
        assert_eq!(m[0].start, 2);
        assert_eq!(m[0].end, 4);
    }
}
