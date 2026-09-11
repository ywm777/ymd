# Word table proportion and density QA

## Comparison target

- Before: `D:/AGI/ymd/output/word-table-proportion-fix-2026-09-04/before.png`
- After: `D:/AGI/ymd/output/word-table-proportion-fix-2026-09-04/after.png`
- Combined evidence: `D:/AGI/ymd/output/word-table-proportion-fix-2026-09-04/comparison.png`
- State: `Product Requirements Document.docx`, Word original preview, paper background, 100% zoom, `3.1 Feature Module Overview` table.
- CSS viewport: native Tauri 1100 x 720 at device scale 1.

## Findings

- Original DOCX `tblGrid` defines four equal columns (`2160 / 2160 / 2160 / 2160`).
- The previous renderer discarded `tblGrid`; browser auto-layout then made columns follow text length.
- The active preview surface retained paragraph margins, cell padding, and middle alignment, inflating single-line rows to about 76px.
- After the fix, Word tables emit a percentage `colgroup`, use fixed layout only for Word-grid tables, and trim paragraph margins inside read-only Word cells.
- After measurement: four columns are equal at 25% each; representative single-line rows are about 30.6px high; multiline rows remain content-driven.

## Required fidelity surfaces

- Layout: original Word column proportions are preserved without forcing a global fixed layout on Markdown or Excel tables.
- Density: Word cells use content-adaptive height, compact 5px vertical padding, and top alignment.
- Typography: body and heading typography remain unchanged; only table-cell line height is normalized.
- Theme: existing paper/canvas and theme-linked table header/stripe colors remain unchanged.
- Content: all Word table text, spans, and images remain unchanged.

## Implementation details

- `src-tauri/src/commands/anydoc_import.rs` reads `word/document.xml` `tblGrid` widths with the existing ZIP/regex dependencies and emits a Word-grid class plus relative `<colgroup>` widths.
- `src/styles/workspace.css` scopes compact cell rules to read-only Word tables in `#preview`; Excel reading mode and Markdown editing tables are not changed.
- Rust regression tests cover equal-width grid emission and DOCX conversion output.

## Interaction and regression checks

- Kept the exact Word file open and verified the table at 100% zoom.
- App remained responsive after Rust rebuild and CSS hot reload.
- Native CDP inspection confirmed `#preview` is the active surface for converted Word documents.
- Typecheck, test suite, Rust tests, and desktop build are run for final verification.

## Follow-up

- Mixed-width Word tables should be spot-checked with a document containing intentionally unequal `tblGrid` values; the implementation preserves those values proportionally.

## Header fill iteration

- Source visual truth: `D:/AGI/ymd/output/word-table-header-fill-fix-2026-09-04/before.png` (1084 x 711).
- Rendered implementation: `D:/AGI/ymd/output/word-table-header-fill-fix-2026-09-04/after.png` (1100 x 720).
- Side-by-side evidence: `D:/AGI/ymd/output/word-table-header-fill-fix-2026-09-04/comparison.png`.
- Viewport and state: native Tauri window at 100% zoom, light paper theme, `Product Requirements Document.docx`, source mode, `3.1 Feature Module Overview` table.
- [P2 resolved] The table's own `12px` top margin exposed the wrapper surface above the header fill. The wrapper now owns all external spacing and its direct table child has zero margin, so the header reaches the rounded top border.
- Post-fix evidence: the header fill is continuous from the wrapper's top edge across all four columns; the compact row height, equal column widths, border radius, typography, theme colors, and document copy remain unchanged.
- Focused crop was unnecessary because the full-size side-by-side comparison keeps the complete 1030px-wide header readable at native density.
- No image assets are involved; image quality is not applicable to this iteration.

final result: passed
