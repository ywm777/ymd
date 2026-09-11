# MarkFlow 文档引擎边界

版本：与应用同号（当前 `1.0.0`）  
原则：**任务型计算在 Rust，交互与 DOM 在前端；桌面原生失败直接报错，不做静默 JS 降级。**

软件工程 backlog / 模块收敛顺序见 [`ARCHITECTURE_AUDIT.md`](./ARCHITECTURE_AUDIT.md)。

## 架构

```text
前端 TypeScript          invoke / listen           Rust 文档引擎
· 编辑器 / 菜单 / 布局  ──────────────────────►  · Office ↔ Markdown
· 预览 DOM / 滚动同步                             · 大纲 / 搜索分析
· 任务进度 UI / Toast                             · 文件 IO / 窗口 / 单实例
· 小文档快路径（TS）                              · jobs 进度与取消骨架
```

## 环境策略

| 环境 | 转换 / 导出 | 大纲 / 搜索（≥ 48KB） | 大纲 / 搜索（较小文档） | block map |
|------|-------------|----------------------|------------------------|-----------|
| 桌面 Tauri | **仅原生**，失败 toast | **仅原生**，失败 toast | TS 快路径 | 始终 TS（与 markdown-it DOM 同序；预览单次 parse） |
| 非桌面 / 纯 Web | JS（`lib/convert` 等） | TS | TS | TS |

探测：`engine_info` → `analyzeReady`、各 `convert*` 标志。  
桥接层：[`src/lib/native-engine.ts`](../src/lib/native-engine.ts)（业务勿散落裸 `invoke`）。

## Rust 命令一览

### 引擎

| Command | 说明 |
|---------|------|
| `engine_info` | 能力探测（camelCase DTO） |
| `cancel_task` | 取消 `jobId`（进度任务骨架） |

### 转换 / 导出

| Command | 入参 | 出参 |
|---------|------|------|
| `document_to_markdown` | `path?` / `bytes?` / `format?` | `{ html, markdown, warnings? }`；anydoc 通用导入 |
| `xlsx_to_markdown` | `path?` / `bytes?`（path 优先） | `{ html, markdown, warnings? }` |
| `docx_to_source_and_markdown` | `path?` / `bytes?` | 同上 |
| `markdown_to_html_document` | `markdown`, `title` | HTML 字符串 |
| `markdown_to_docx` | `markdown`, `outPath` | 写盘 |
| `markdown_to_docx_bytes_cmd` | `markdown` | `Vec<u8>`（小文档 / 测试） |

### 分析

| Command | 入参 | 出参 | 偏移契约 |
|---------|------|------|----------|
| `analyze_outline` | `source` | `OutlineHeading[]` | **UTF-16 code unit**，与 JS / CM 一致 |
| `analyze_search` | `source`, `options` | `SearchMatch[]`（cap 50_000） | 同上 |

`OutlineHeading`：`level`, `text`, `start`, `end`, `line`（0-based）。  
`SearchOptions`：`query`, `caseSensitive`, `useRegex`（非法正则 → 空列表，与 JS 一致）。

未下沉：`analyze_block_map`（预览与 markdown-it 顶层 token 强绑定，仍在 [`markdown-blocks.ts`](../src/lib/markdown-blocks.ts)）。

## 前端入口

| 能力 | Controller | 原生桥 |
|------|------------|--------|
| 文档导入 / 导出 | [`import-export/controller.ts`](../src/features/import-export/controller.ts) | `nativeDocument*` / `nativeXlsx*` / `nativeDocx*` / `nativeMarkdownTo*` |
| 查找 | [`find/controller.ts`](../src/features/find/controller.ts) | `nativeAnalyzeSearch`（≥ 48KB；面板关闭不算） |
| 预览块地图 | [`preview/controller.ts`](../src/features/preview/controller.ts) | 无（TS only） |

长任务 UI：`setBusy` + 状态栏文案（导入/导出已接）。  
进度事件：`task-progress` / `task-error` + `cancel_task` 骨架已在 `jobs.rs` / `native-engine`，重量级异步 job 可按需挂接。

## 明确不迁（保留前端）

- CodeMirror 编辑与即时编辑反馈  
- 预览 DOM、阅读模式、viewport 同步、hljs 装饰  
- DOMPurify / XSS 边界  
- 外观、菜单、窗控  
- 浏览器 File 拖放编排（桌面 path 优先进 Rust）

## 产品约束（与引擎无关但必须遵守）

- **首次打开不自动关联** 桌面/用户目录；仅用户手动「+ 关联」  
- 窗口几何：Rust 显示前应用磁盘记忆，避免默认尺寸闪一下  
- 公开发布仓库：`ywm777/Markflow`

## 工作区布局轴（前端）

**固定单区**：源码与预览同一主区域切换，不再提供左右分屏。

| 状态 | 值 | 持久化 |
|------|-----|--------|
| `mainSurface` | `editor` \| `preview` | `markflow:mainSurface`（默认 editor） |

- 固定功能栏：左「源码/预览」切换，右「导出 / 查找 / 粘贴 / 复制」
- `isPreviewDomVisible`：源码表面时只维护 block map
- viewport-sync：单区不同时可见两侧，不做双向滚动同步

## 测试

```bash
# JS 转换 smoke + analyze 契约（fixtures/analyze，不依赖 Tauri）
npm run test

# 仅契约
npm run test:contract

# Rust 单测 + 契约（lib + tests/contract_analyze.rs）
npm run test:rust
# 或：cd src-tauri && cargo test

# 前端类型
npm run typecheck
```

Word 导出样式规格见 [`WORD_EXPORT_SPEC.md`](./WORD_EXPORT_SPEC.md)。

## 依赖减脂

- 桌面运行路径不依赖前端 `mammoth` / `xlsx` / `docx`（业务经 native-engine）。  
- **桌面前端构建**：`npm run build:desktop`（`--mode desktop`）将 `src/lib/convert.ts` 替换为 stub，产物中 **无 office-js chunk**。  
  Tauri `beforeBuildCommand` 已指向 `build:desktop`。  
- 上述库仍保留在 `package.json`，供 **非桌面** 与 `scripts/smoke-convert.mjs`；`import-export` 对 JS 路径使用 **动态 import**。  
- 预览仍依赖 `markdown-it`、`dompurify`、`highlight.js`。

## 任务进度

转换 / 导出同步 command 内会：

1. `create_job`  
2. `emit` `task-progress`（phase / percent / message）  
3. `finish_job`

前端：`bindTaskProgressToStatus` + `setBusy`（导入导出已接）。  
`cancel_task` 已暴露；当前同步 command 在返回前结束，取消主要留给未来后台线程任务。

## 后续可选

1. 超大 Office 转后台线程 + 可取消  
2. 若预览渲染迁到与 Rust 同序的管线，再评估 `analyze_block_map`  
