<div align="center">

<img src="app-icon.png" width="96" alt="阅然 logo" />

# 阅然

本地优先的 Markdown 文档转换与编辑工作台

Markdown、Word、PowerPoint、Excel、PDF、OpenDocument、RTF、EPUB、CSV 和 HTML 的转换、编辑与预览都在一个桌面应用中完成。

[![Version](https://img.shields.io/badge/version-1.2.0-1f7a8c.svg)](https://github.com/ywm777/ymd/releases/latest)
![Tauri](https://img.shields.io/badge/desktop-Tauri%20v2-24c8db.svg)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-3a6ea5.svg)
[![License](https://img.shields.io/badge/license-MIT-4c956c.svg)](LICENSE)

[下载最新版本](https://github.com/ywm777/ymd/releases/latest) · [核心功能](#核心功能) · [使用方式](#使用方式) · [自行构建](#自行构建)

</div>

---

## 项目简介

阅然 是一款面向日常写作、文档整理和格式转换的桌面工具。它提供 Markdown 源码编辑与实时预览，并通过 anydoc 在本地导入 Word、PowerPoint、Excel、PDF、OpenDocument、RTF、EPUB 和 CSV；Markdown 仍可导出为 Word 或独立 HTML。

当前源码版本为 `1.2.0`。文档转换、预览和外观设置均在本机运行，文件不会上传到服务端。

## 核心功能

### Markdown 编辑与预览

- 左侧 Markdown 源码编辑，右侧实时渲染预览。
- 支持隐藏或展开编辑区，预览区可获得完整宽度。
- 可拖动中间分隔条调整编辑区和预览区比例。
- 编辑区和预览区上下滚动自动同步，便于边改边核对排版。
- 工具栏可快速插入标题、加粗、斜体、列表、引用、表格、代码块和链接。
- 支持复制 Markdown 源码、实时字数统计和上次会话恢复。

### 预览复制增强

- 预览表格中双击单元格，可直接选中该单元格内容。
- 每个代码块右上角提供复制按钮。
- 外部链接在系统默认浏览器中打开，不会替换当前工作区。

### 内容显示缩放

- 支持 `Ctrl/Command + 滚轮` 调整内容大小。
- 支持 `Ctrl/Command + +` 与 `Ctrl/Command + -` 调整内容大小。
- 缩放范围限制为 `70% - 180%`，仅影响编辑和预览内容，不缩放整套界面。

### 外观与背景定制

- 支持 PNG、JPG、WebP、GIF、MP4、WebM 作为静态或动态背景素材，单个文件最大 `100 MB`。
- 支持设置背景底色、背景透明度、面板与按钮透明度。
- 编辑区和预览区透明度最低可调整到 `5%`。
- 支持分别设置编辑器和预览区字体颜色。
- 提供独立的面板背景模糊开关。
- 按钮、编辑区和预览区统一使用白色半透明玻璃质感，并保留清晰的层级和焦点状态。
- 外观设置、背景素材和透明度会在本机保存，重启后自动恢复。

### 文档转换

所有转换在本机完成，不上传文档内容。

| 转换方向 | 说明 |
| --- | --- |
| Word/Excel/PPT/PDF/ODF/RTF/EPUB/CSV -> Markdown | 默认通过 anydoc 在本地提取可读内容、标题、列表、表格、公式和注释等结构。Word/Excel 原有解析器保留为显式兼容入口。 |
| Markdown -> Word | 生成真实 `.docx`，支持标题、列表、表格、代码块、链接和嵌套文本格式。 |
| Markdown -> HTML | 导出带基础排版的独立 HTML 文档。 |

### 桌面集成

- 自动恢复上次编辑内容和文件名。
- 可将 阅然 加入 `.md` 文件右键“打开方式”。
- 可注册为 Markdown 默认应用，并跳转至 Windows 系统设置确认默认程序。
- 双击 `.md` 文件或通过右键菜单打开时，文件会直接载入编辑区。

## 截图

### 编辑与实时预览

![阅然 主界面](docs/screenshots/01-main.png)

### Word 转 Markdown

![Word 转 Markdown 效果](docs/screenshots/03-conversion.png)

### 可调节分栏

![可拖动分栏](docs/screenshots/04-resizable.png)

## 下载与使用

前往 [GitHub Releases](https://github.com/ywm777/ymd/releases/latest) 下载对应平台的安装包。

| 平台 | 文件名格式 |
| --- | --- |
| Windows x64 | `Yueran_<version>_x64-setup.exe` |
| Windows x64 | `阅然_<version>_x64_en-US.msi` |
| macOS Apple Silicon | `阅然_<version>_aarch64.dmg` |
| macOS Intel | `阅然_<version>_x64.dmg` |

Windows 10/11 通常已内置 WebView2。少数旧系统如缺少该运行时，可从 [Microsoft Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) 安装。

从 1.2.0 起，Windows 用户可在「设置 → 关于 → 检查更新」安装后续版本。旧版需先下载完整安装包。版本发布与签名说明见 [发布维护](docs/releases.md)。

首次打开后，可通过右上角“设置 -> 外观设置”配置背景、透明度、字体颜色和模糊效果。

## 使用方式

1. 在左侧输入或粘贴 Markdown，右侧即时查看渲染结果。
2. 需要转换文件时，可直接拖入文件，或使用顶部“转换 -> 导入文档”。
3. 使用“保存 MD”“MD 转 Word”“导出 HTML”保存所需格式。
4. 使用编辑区右上方的显示切换按钮隐藏或展开编辑区。
5. 使用右上角“设置 -> 外观设置”调整背景与玻璃面板效果。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl/Command + B` | 加粗 |
| `Ctrl/Command + I` | 斜体 |
| `Ctrl/Command + 滚轮` | 放大或缩小内容显示 |
| `Ctrl/Command + +` | 放大内容显示 |
| `Ctrl/Command + -` | 缩小内容显示 |
| `Tab` | 插入两个空格，或为选中行增加缩进 |
| `Shift + Tab` | 减少缩进 |
| `Esc` | 关闭设置菜单或对话框 |

## 自行构建

### 环境要求

- Node.js `24.14.0`（见 `.node-version`，本地与 CI 使用相同版本；测试直接执行 TypeScript）。
- Rust stable 工具链和 Cargo。
- Windows 构建需安装 WebView2 运行时。

### 开发与测试

```bash
# 安装依赖
npm install

# 启动 Tauri 开发应用
npm run tauri -- dev

# 仅启动前端页面，访问 http://127.0.0.1:1420
npm run dev

# 前端生产构建
npm run build

# 转换逻辑冒烟测试
node scripts/smoke-convert.mjs
```

### 打包

```bash
# 根据当前系统生成默认安装产物
npm run tauri -- build

# 仅构建 Windows NSIS 安装程序
npm run tauri -- build --bundles nsis
```

Windows NSIS 安装程序输出至：

```text
src-tauri/target/release/bundle/nsis/阅然_1.2.0_x64-setup.exe
```

## 项目结构

```text
├─ index.html                 界面结构（id / data-* 契约）
├─ package.json               前端依赖与脚本
├─ docs/screenshots/          README 截图
├─ scripts/smoke-convert.mjs  转换与大纲冒烟测试（54 项）
├─ src/
│  ├─ main.ts                 bootstrap：装载 DOM / 服务 / features / 启动
│  ├─ style.css               样式入口（转发到 styles/）
│  ├─ app/
│  │  ├─ bootstrap.ts         组装 status / persistence / features
│  │  ├─ dom.ts               集中 querySelector
│  │  ├─ document-session.ts  文档身份、源模式、会话恢复、标题栏
│  │  ├─ action-bindings.ts   data-file / data-quick-action 绑定
│  │  ├─ external-links.ts    外部链接用系统浏览器打开
│  │  └─ events.ts            轻量事件总线
│  ├─ core/                   领域状态与规则（尽量无 DOM）
│  │  ├─ document.ts          文档模型：正文 / 路径 / 草稿 / Office 源 / 撤销
│  │  ├─ workspace.ts         本地项目列表
│  │  ├─ session.ts           会话 meta + IndexedDB 草稿
│  │  ├─ layout.ts            分栏 / 文件树 / 大纲偏好
│  │  └─ file-kinds.ts        Markdown / anydoc 文档 / 图片判定
│  ├─ services/               副作用边界
│  │  ├─ status.ts            状态栏 / busy / toast / 对话框
│  │  ├─ persistence.ts       会话防抖 + 磁盘 autosave
│  │  └─ fs.ts                lib/io 门面 + 错误归一
│  ├─ features/               有 DOM 的功能控制器
│  │  ├─ preview/             预览渲染、相对图片
│  │  ├─ find/                查找替换
│  │  ├─ outline/             大纲导航
│  │  ├─ editor/              工具栏、右键菜单、表格编辑、选区变换
│  │  ├─ import-export/       打开 / 保存 / 导入导出 / 拖放
│  │  ├─ workspace-tree/      项目列表、文件树、侧边栏菜单（controller + render/ops/actions 子模块）
│  │  ├─ menus-shortcuts/     顶栏菜单、文件关联、快捷键、缩放
│  │  ├─ layout/              分栏拖拽、文件树显隐、同步滚动
│  │  ├─ appearance-ui/       外观对话框与背景素材
│  │  └─ window-chrome/       无边框窗口控制
│  ├─ styles/                 按区域拆分的 CSS
│  │  ├─ index.css
│  │  ├─ tokens.css
│  │  ├─ shell.css
│  │  ├─ workspace.css
│  │  ├─ overlays.css
│  │  └─ window.css
│  └─ lib/                    稳定纯库与 IPC 门面
│     ├─ appearance.ts         外观设置与背景素材本地存储
│     ├─ convert.ts            docx、xlsx、Markdown 转换（smoke 稳定导出）
│     ├─ io.ts                 Tauri 文件读写封装（唯一前端 IPC 门面）
│     ├─ markdown.ts           Markdown 渲染与 HTML 导出
│     ├─ markdown-outline.ts   大纲解析
│     ├─ markdown-search.ts    查找替换
│     ├─ markdown-tables.ts    表格结构
│     ├─ code-highlight.ts     代码高亮
│     ├─ path.ts               路径工具
│     └─ storage.ts            localStorage 迁移辅助
└─ src-tauri/
   ├─ src/main.rs             Rust 命令、文件关联与外部链接处理
   ├─ icons/                  Windows 与 macOS 应用图标
   └─ tauri.conf.json         窗口、CSP 与打包配置
```

## 技术栈

- 桌面外壳：[Tauri v2](https://tauri.app/) 和 Rust。
- 通用文档导入：[anydoc](https://github.com/firecrawl/anydoc)（MIT）。
- 前端：原生 TypeScript 与 [Vite](https://vitejs.dev/)。
- Word 导入：[mammoth](https://github.com/mwilliamson/mammoth)。
- Excel 导入：[SheetJS](https://sheetjs.com/)。
- Word 导出：[docx](https://github.com/dolanmiu/docx)。
- HTML 转 Markdown：[turndown](https://github.com/mixmark-io/turndown) 和 `turndown-plugin-gfm`。
- 渲染与清理：[markdown-it](https://github.com/markdown-it/markdown-it) 和 [DOMPurify](https://github.com/cure53/DOMPurify)。

## 许可证

本项目采用 [MIT License](LICENSE) 开源。你可以使用、复制、修改、发布和商用本项目代码，但需保留原始版权和许可声明。
