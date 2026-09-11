//! 与 `scripts/contract-analyze.mjs` / `fixtures/analyze/*` 对齐的 Rust 侧契约测试。
//! 运行：`cargo test --test contract_analyze`

use markflow::commands::analyze::{find_all_matches, parse_markdown_outline, SearchOptions};
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};

fn fixtures_dir() -> PathBuf {
    // CARGO_MANIFEST_DIR = src-tauri
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("fixtures")
        .join("analyze")
}

#[derive(Debug, Deserialize)]
struct OutlineExpect {
    level: u8,
    text: String,
    line: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchCaseOptions {
    query: String,
    #[serde(default)]
    case_sensitive: bool,
    #[serde(default)]
    use_regex: bool,
}

#[derive(Debug, Deserialize)]
struct SearchMatchExpect {
    start: usize,
    end: usize,
}

#[derive(Debug, Deserialize)]
struct SearchCase {
    id: String,
    source: String,
    options: SearchCaseOptions,
    matches: Vec<SearchMatchExpect>,
}

fn read_normalized(path: &Path) -> String {
    fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
        .replace("\r\n", "\n")
}

#[test]
fn outline_fixtures_match_expected() {
    let dir = fixtures_dir();
    assert!(dir.is_dir(), "missing fixtures dir {}", dir.display());

    let mut checked = 0usize;
    let entries = fs::read_dir(&dir).expect("read fixtures");
    let mut md_files: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("md"))
        .collect();
    md_files.sort();

    for md_path in md_files {
        let stem = md_path.file_stem().unwrap().to_string_lossy().into_owned();
        let expect_path = dir.join(format!("{stem}.outline.json"));
        if !expect_path.exists() {
            continue;
        }
        let source = read_normalized(&md_path);
        let expected: Vec<OutlineExpect> = serde_json::from_str(&read_normalized(&expect_path))
            .unwrap_or_else(|e| panic!("parse {}: {e}", expect_path.display()));
        let actual = parse_markdown_outline(&source);
        assert_eq!(
            actual.len(),
            expected.len(),
            "{stem}: heading count mismatch\nactual={actual:?}"
        );
        for (i, (a, e)) in actual.iter().zip(expected.iter()).enumerate() {
            assert_eq!(a.level, e.level, "{stem}[{i}].level");
            assert_eq!(a.text, e.text, "{stem}[{i}].text");
            assert_eq!(a.line, e.line, "{stem}[{i}].line");
            assert!(a.end >= a.start, "{stem}[{i}] end>=start");
        }
        checked += 1;
    }
    assert!(
        checked >= 6,
        "expected several outline fixtures, got {checked}"
    );
}

#[test]
fn search_fixtures_match_expected() {
    let path = fixtures_dir().join("search-cases.json");
    let raw = read_normalized(&path);
    let cases: Vec<SearchCase> =
        serde_json::from_str(&raw).unwrap_or_else(|e| panic!("parse search-cases: {e}"));
    assert!(!cases.is_empty());

    for c in cases {
        let opts = SearchOptions {
            query: c.options.query,
            case_sensitive: c.options.case_sensitive,
            use_regex: c.options.use_regex,
        };
        let actual = find_all_matches(&c.source, &opts);
        assert_eq!(actual.len(), c.matches.len(), "{}: match count", c.id);
        for (i, (a, e)) in actual.iter().zip(c.matches.iter()).enumerate() {
            assert_eq!(a.start, e.start, "{}[{i}].start", c.id);
            assert_eq!(a.end, e.end, "{}[{i}].end", c.id);
        }
    }
}
