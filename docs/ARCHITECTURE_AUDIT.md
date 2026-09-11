# MarkFlow 架构体检清单

**性质：** 软件工程 backlog（完善产品用），不是发版清单。  
**立场：** 主轴合理（任务在 Rust / 交互在 TS）；未定型处按本表收敛。  
**版本锚点：** 应用 `1.0.0`；引擎边界见 [`ENGINE.md`](./ENGINE.md)。

**评级约定**

| 标签 | 含义 |
|------|------|
| **保持** | 方向正确，只修缺陷，不大改 |
| **收敛** | 结构可留，边界/依赖/状态需收紧 |
| **重写边界** | 对外契约或分层要重划（实现可渐进） |
| **测试缺口** | 缺了会拖垮演进的验证 |

优先级：`P0` 正确性/一致性 · `P1` 可维护/体验核心 · `P2` 加固与加速 · `P3` 可选优化  

---

## 0. 先冻结的产品决议（未写死会反复返工）

| # | 决议 | 建议默认 | 影响 |
|---|------|----------|------|
| R1 | 一等公民是谁？ | **桌面 Tauri 为主**；Web = 开发预览 + smoke，非完整产品 | 双实现养到什么程度、减脂策略 |
| R2 | 失败策略 | **桌面原生失败显式报错，不静默降级**（已基本落地） | controller 禁止再写 fallback |
| R3 | 语义权威 | **契约 fixture 为准**；TS/Rust 双实现必须对齐 | 禁止“哪边顺手改哪边” |
| R4 | 状态权威 | **`DocumentModel` + session 编排为文档真相**；feature 不私藏身份态 | 打开/导入/转 MD/保存 |
| R5 | 用户反馈通道 | **状态栏为主**（toast 已静默）；忙碌/进度/错误统一走 status + busy | 文案与 UX |
| R6 | 预览坐标 | **BlockMap 与 markdown-it DOM 同序**；未换渲染管线前 block map 不下沉 | 禁止贸然 `analyze_block_map` |

> 完善功能前，R1–R6 应用一句话写进团队共识；有冲突先改决议再改代码。

---

## 1. 目标架构（验收用简图）

```text
                    ┌─────────────────────────────┐
                    │  main / windowAppRuntime      │  组装根：只接线，不写业务
                    └──────────────┬──────────────┘
                                   │
     ┌─────────────────────────────┼─────────────────────────────┐
     ▼                             ▼                             ▼
 DocumentSession              Features                       Services
 (身份/源模式/恢复)         (编辑/预览/大纲/查找/… )         (fs/status/persist)
     │                             │                             │
     ▼                             ▼                             ▼
 DocumentModel                  EditorPort                    native-engine
 (core 真相)                   (编辑抽象)                      (唯一 IPC 桥)
                                   │                             │
                                   └──────────► Rust commands / jobs
                                                (转换·分析·系统)
```

**禁止：** 新业务逻辑继续堆进 `bootstrap.ts`；业务 `invoke` 绕过 `native-engine`。

---

## 2. 模块体检表

### 2.1 组装与启动

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| 入口 | `src/main.ts` | **保持** | 启动顺序清楚 | 保持瘦；失败 `boot-failed` 可补用户可见文案 | P2 |
| 组装根 | `src/app/bootstrap.ts` (~460 行) | **收敛** | 大量后绑 `let fn = () => {}`；依赖网靠闭包 | 见 §3.1：分阶段创建 / 显式 `AppContext`，消灭前向空实现 | **P0** |
| DOM 查询 | `src/app/dom.ts` | **保持** | 集中 query | 缺节点时启动失败信息要可读 | P2 |
| 事件 | `src/app/events.ts` | **收敛** | 有 emit 钩子但未成为主总线 | 文档变更/源模式等关键事件列清单，避免再加平行回调 | P1 |
| 动作绑定 | `src/app/action-bindings.ts` | **保持** | 菜单/按钮到 API | 不塞业务 | P2 |
| 外链 | `src/app/external-links.ts` | **保持** | 薄 | — | — |

**测试缺口：** 无启动烟雾（DOM 缺 id、Tauri/非 Tauri 分支）。  
**完成定义（组装）：** 任意 feature 的 deps 在 `create*` 时已全部就绪，无“稍后赋值”的业务函数。

---

### 2.2 文档领域

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| 领域模型 | `src/core/document.ts` | **保持 + 加强** | `DocumentModel` 已有，字段偏少 | 明确是否纳入：脏标记、disk baseline、outputView、字数是否派生 | **P0** |
| 会话编排 | `src/app/document-session.ts` (~617 行) | **收敛** | 身份 + UI 副作用 + 启动恢复揉在一起 | 拆：`DocumentSession`（状态命令）/ `SessionUiBinder`（DOM）/ `launchRestore` | **P0** |
| 会话存储 | `src/core/session.ts` | **保持** | meta + markdown 恢复 | 与 `DocumentModel` 字段一一对应文档化 | P1 |
| 文件类型 | `src/core/file-kinds.ts` | **保持** | 扩展名策略 | 与导入导出 filters 单一来源 | P2 |
| 布局偏好 | `src/core/layout.ts` | **保持** | pref | — | — |
| 工作区 core | `src/core/workspace.ts` | **收敛** | 与 tree feature 边界 | 路径规范化、关联规则只在一处 | P1 |

**关键产品规则（必须可测）：**

- [ ] 首次打开 **不** 自动关联桌面/用户目录  
- [ ] `openOfficeSource` / `convertSourceToMarkdownEdit` / `clearSourceDocument` 后：徽章、空态、大纲/查找可用性一致  
- [ ] `bindFile` / 草稿名 / 标题栏 与保存路径一致  
- [ ] 关闭文档清源模式、预览、find 高亮  

**测试缺口：** 无 session 状态机单测；无“打开 Office → 转 MD → 保存”路径测试。

---

### 2.3 编辑器

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| 端口 | `src/features/editor/editor-port.ts` | **保持** | 抽象正确 | 接口变更走版本意识，避免 feature 直依赖 CM | P1 |
| CM6 实现 | `cm6-editor-port.ts` | **保持** | 实现细节集中 | 大文档选区/滚动性能个案再优化 | P2 |
| 编辑控制 | `editor/controller.ts` (~572 行) | **收敛** | 结构编辑 + 剪贴板 + 与 session 协作 | 结构编辑（list/indent）与剪贴板/清空拆分 | P1 |
| markdown-edit | `markdown-edit.ts` | **保持** | 纯函数倾向 | 补单测（列表续写、缩进） | P1 |

**测试缺口：** `markdown-edit` 规则；EditorPort 可用假实现测 outline/find 集成。

---

### 2.4 预览与坐标

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| BlockMap | `src/lib/markdown-blocks.ts` | **保持** | 与 DOM 同序是硬约束 | smoke 已有基础；补复杂 MD fixture | P1 |
| 渲染 | `src/lib/markdown.ts` | **保持** | markdown-it + sanitize | 与 BlockMap 同 parser 选项（breaks/html/linkify）写进注释与测试 | **P0** |
| 预览控制 | `preview/controller.ts` (~648 行) | **重写边界（渐进）** | static/light/virtual、装饰、表格、图片、锚点缠绕 | 拆：`buildRenderPlan` / `mountPreview` / `decorate` / `previewImages`；controller 只调度 | **P1** |
| 图片 | `preview/images.ts` | **保持** | 可继续独立 | 缓存生命周期挂 session close | P2 |
| 视口同步 | `viewport-sync/controller.ts` | **保持** | 依赖 BlockMap | 与 preview 的 API 收敛为 viewport 端口，去掉 deprecated 别名 | P2 |

**明确不做：** 在现有 markdown-it 预览下把 block map 下沉 Rust。  

**测试缺口：** 顶层 token 数 = 顶层 DOM 子节点数；滚动往返 offset↔viewport 金标。

---

### 2.5 大纲 / 查找（分析）

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| TS 大纲 | `lib/markdown-outline.ts` | **保持（快路径）** | 语义权威之一 | 与 Rust 共用 fixture | **P0** |
| Rust 大纲 | `commands/analyze.rs` | **保持** | UTF-16 契约 | 同上 | **P0** |
| 大纲 UI | `outline/controller.ts` | **收敛** | async + seq 有了 | 统一“分析中/失败/过期”状态；失败不留陈旧 list 的策略写清 | P1 |
| TS 搜索 | `lib/markdown-search.ts` | **保持** | 替换逻辑可留 TS | 匹配语义与 Rust 对齐 | **P0** |
| Rust 搜索 | `analyze_search` | **保持** | cap 50k | 正则方言差异（JS vs regex crate）写入 ENGINE 与测试 | P1 |
| 查找 UI | `find/controller.ts` | **收敛** | async 改造后仍偏长 | 装饰 cap 与计数分离已合理；补“源模式禁用”一致性 | P1 |

**阈值：** ≥8KB 原生 / 小文档 TS —— 保持，但写入 ENGINE 并允许配置化（P2）。

**测试缺口（最高优先级之一）：**  
`scripts/contract-analyze.mjs` 或 `cargo test` + node：同一批 source → headings/matches 完全一致（含 CJK、emoji 代理对、围栏内标题、TOC 链接、非法正则）。

---

### 2.6 转换 / 导入导出

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| 原生桥 | `lib/native-engine.ts` | **保持** | 唯一 IPC | 新 command 只加这里 | P0 纪律 |
| JS 转换 | `lib/convert.ts` | **收敛** | Web/smoke 用 | R1 若 Web 非一等，标注“非桌面专用”；禁止桌面静态依赖 | P1 |
| 桌面 stub | `convert.desktop-stub.ts` | **保持** | 减脂正确 | CI 断言 desktop build 无 mammoth/xlsx 字符串 | P1 |
| Rust xlsx/md 导出 | `commands/convert.rs` | **保持** | 进度 phase 已挂 | 错误信息结构化（可选） | P2 |
| Rust docx 导入 | `commands/docx_import.rs` | **收敛** | 保真度是产品核心 | 业务样张金标；warnings 列表产品化展示 | **P1** |
| 导入导出 UI | `import-export/controller.ts` (~592 行) | **收敛** | 拖放/对话框/转换编排 | 拆 path 导入 vs 导出；busy+progress 保持 | P1 |

**测试缺口：**  

- 现有 `smoke-convert` 偏 JS；补 **Rust 对照**（桌面 CI 或 dev 脚本 invoke）  
- 复杂表格 / CJK / 空文件 / 坏路径  

**jobs：** 现状 = 同步 command + 进度旁路。文档与口头均不得称为“可取消后台任务”，除非真正上线程轮询 `is_cancelled`（P2 可选）。

---

### 2.7 工作区 / 工程树

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| tree 总控 | `workspace-tree/controller.ts` | **收敛** | 文件多、职责杂 | 保持拆文件；**关联/最近/排序** 规则单测 | **P1** |
| 渲染/操作/排序 | `render` `tree-actions` `project-ops` `project-reorder` | **保持结构** | 已拆 | 禁止自动关联桌面：加回归测试或断言函数 | **P0** |
| 菜单/重命名 | `sidebar-menu` `rename` `recent-menu` | **保持** | — | — | P2 |

**产品铁律测试：** “空配置启动 → workspace 列表不含默认桌面路径”。

---

### 2.8 布局 / 外观 / 窗控 / 菜单

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| 布局 | `layout/controller.ts` | **保持（固定单区）** | 仅 `mainSurface` editor/preview；无分屏 | 勿再引入双栏对照 | P2 |
| 外观 | `appearance-ui/*` + `lib/appearance.ts` | **保持** | — | — | P2 |
| 窗几何 | `window-chrome/geometry.ts` + Rust | **保持** | 双写有意为之 | 保持“显示前应用”；补注释防再改回闪白 | P1 |
| 菜单快捷键 | `menus-shortcuts/controller.ts` | **收敛** | 绑定表可数据化 | 快捷键表单一来源，避免 HTML/JS 双分 | P2 |

---

### 2.9 服务与基础设施

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| status | `services/status.ts` | **收敛** | toast 空实现易误导调用方 | API 改名或文档：`showToast` = no-op；统一 `notify(level,msg)` | **P1** |
| fs | `services/fs.ts` | **保持** | 桌面/浏览器分支 | 错误映射中文稳定 | P2 |
| persistence | `services/persistence.ts` | **收敛** | 自动保存与 baseline | 与 DocumentModel 脏状态显式化 | P1 |
| storage | `lib/storage.ts` | **保持** | — | — | — |
| 路径 | `lib/path.ts` | **保持** | — | 与 Rust path 规则对照（分隔符） | P2 |

---

### 2.10 Rust 工程

| 模块 | 路径 | 判定 | 问题摘要 | 动作 | 优先级 |
|------|------|------|----------|------|--------|
| main | `src-tauri/src/main.rs` | **保持** | 已瘦 | handler 列表分组注释保持 | — |
| jobs | `jobs.rs` | **收敛** | 骨架≠运行时 | 命名/文档诚实；真异步另开设计 | P2 |
| platform/window | `platform.rs` `window_geometry.rs` | **保持** | — | — | — |
| fs/shell commands | `commands/fs.rs` `shell.rs` | **保持** | 系统能力 | 路径校验与错误 | P2 |
| analyze | `analyze.rs` (~900 行) | **收敛** | outline+search 同文件 | 可拆 `outline.rs` / `search.rs`；先契约后拆 | P2 |

**测试缺口：** 现有 15 单测偏引擎；缺命令级 path 校验、大输入 smoke。

---

## 3. 收敛专项（怎么改，改到什么算完）

### 3.1 P0 — 组装根治理（`bootstrap`）

**现状问题：** 创建顺序依赖后绑闭包，feature 之间隐式耦合。  

**目标结构：**

```text
1. status, persistence, editorPort
2. session（仅依赖已存在的端口 + status）
3. preview / outline / find / import-export / workspace / layout / menus
4. 把真实函数写入 session 或显式 context（禁止空函数占位）
5. setupAll() 只调用各 setup，不再 new 依赖
```

**完成定义：**

- [ ] `bootstrap` 中无“先占位再覆盖”的业务函数（或仅限事件桥且 ≤3 处并注释）  
- [ ] 新增 feature 不需要改 10+ 处前向声明  
- [ ] 依赖方向：`feature → session/ports/services`，不 `feature → feature`（跨 feature 经 session/events）

**不做：** 上大型 DI 框架。

---

### 3.2 P0 — 文档状态单一真相

**应属于 DocumentModel（或明确派生）的字段：**

| 字段/概念 | 今日 | 目标 |
|-----------|------|------|
| text / currentFile / draft / source | model 有 | 保持 |
| 脏（相对磁盘） | persistence 侧 | model 或 session 显式 API：`isDirty()` |
| outputView preview/source | session/DOM | session 状态 + UI 订阅 |
| 字数 | UI 更新 | 派生自 text，不另存真相 |

**完成定义：**

- [ ] 任意 UI 不问“三处变量是否一致”，只问 session API  
- [ ] 打开/关闭/导入/转 MD 有状态迁移表（写在本文件或 `document-session` 头注释）

**状态迁移（最小集）：**

```text
Empty → MarkdownEditing
Empty → OfficeSource (import)
OfficeSource → MarkdownEditing (convert)
* → Empty (close)
MarkdownEditing → MarkdownEditing (open other / setMarkdown)
```

---

### 3.3 P0 — TS ↔ Rust 契约门禁

**范围第一批：**

1. `parseMarkdownOutline` vs `analyze_outline`  
2. `findAllMatches` vs `analyze_search`（字面量 / 大小写 / 简单正则 / 非法正则）  
3. （P1）xlsx/docx 样张：warnings 可不同，**markdown 正文关键断言**（标题、表格单元格、列表项）

**实现建议：**

- `fixtures/analyze/*.md` + 期望 JSON  
- Node 跑 TS；`cargo test` 读同一 fixture；或 `scripts/contract-analyze.mjs` 调两边  

**完成定义：** CI（或本地 `npm run test`）一条命令失败即红；禁止只改一侧。

---

### 3.4 P1 — Preview 管线拆分

```text
source
  → buildDocumentBlockMap
  → renderMarkdown (HTML string)
  → mount + tagBlockAnchors
  → decorate (hljs/tables)
  → measure geometry / virtual window
```

**完成定义：**

- [ ] `preview/controller` 行数显著下降或职责段注释清晰到可单测 plan  
- [ ] deprecated API 删除或薄封装一层  
- [ ] 与 viewport-sync 仅通过 BlockMap + 少量端口函数交互  

---

### 3.5 P1 — 反馈与错误模型

| 今日 | 目标 |
|------|------|
| `showToast` 名存实亡 | 文档 + 类型注释标明 no-op，或改为 `notify` 只写 status |
| `Err(String)` | 用户可见中文保持；内部可 `code + message`（P2） |
| busy 无进度 | 已有 task-progress；确保长导入导出都 `withNativeTaskProgress` |

**完成定义：** 用户可感知失败 100% 进状态栏；开发者不误用 toast。

---

### 3.6 P1 — 工作区“不自动关联”固化

- 代码路径审计：启动、恢复 session、安装后首次运行  
- 单测或集成断言：默认 roots 为空或仅用户显式列表  
- 文档：`ENGINE.md` 产品约束已有 → 链到本条验收  

---

### 3.7 P2 — 分析子系统状态机

对 outline/find：

```text
idle → scheduled → running → ready
                    ↘ failed (保留旧结果 or 清空：二选一写死)
running + 新输入 → invalidate (seq++)
```

**完成定义：** 快速输入大文档不出现“旧大纲闪回”；失败有 status，可重试。

---

### 3.8 P2 — jobs 诚实化

- 文档：`同步任务进度旁路`  
- 若做真取消：仅 Office 大文件 `spawn` + 轮询 cancel + `emit_error`  
- 不先做通用任务队列（过度设计）

---

## 4. 测试体系目标（与功能并行，不后置）

| 层级 | 现状 | 目标 |
|------|------|------|
| Rust 单元 | 有（convert/docx/analyze） | 保持；fixture 驱动扩大 |
| JS smoke | `smoke-convert` 66 | 保留；改名为引擎 smoke |
| 契约 | `fixtures/analyze` + `test:contract` / `cargo test --test contract_analyze` | **P0 已落地 outline/search；P1 补 office 关键断言** |
| 领域 | `DocumentModel.mode` / `isDirty` + session 迁移表注释 | 补打开/转MD/关闭路径单测 |
| UI/E2E | **无** | P2：打开 md、导入失败提示、大纲跳转（少量） |
| 构建 | desktop stub 已验证 | CI：`build:desktop` 产物无 `office-js` / mammoth |

**建议 npm scripts（落地时）：**

```text
test           → smoke + contract-analyze
test:rust      → cargo test
typecheck      → tsc
build:desktop  → 已有
```

---

## 5. 依赖与边界纪律（长期）

| 允许 | 禁止 |
|------|------|
| feature → `lib/*` 纯函数、`services/*`、`native-engine`、`EditorPort`、session **API** | feature → 另一 feature 内部函数 |
| `bootstrap` 接线 | `bootstrap` 写转换/解析/DOM 业务 |
| Rust command 经 `native-engine` | 业务文件直接 `invoke('...')` |
| 桌面动态失败抛错 | 桌面 catch 后静默调用 `convert.ts` |
| BlockMap 服务预览/同步 | 无 map 的滚动启发式回流 |

---

## 6. 建议执行顺序（完善产品，非发版）

### 第一波（正确性地基）— 约可连续推进

1. 冻结 R1–R6（本文 §0）  
2. **契约测试 analyze**（§3.3）  
3. **文档状态 API + 迁移表**（§3.2）  
4. **不自动关联** 断言（§3.6）  
5. status/toast 语义诚实化（§3.5）

### 第二波（可维护性）

6. bootstrap 分阶段组装（§3.1）  
7. preview 管线拆分（§3.4）  
8. import-export / document-session 瘦身  
9. Office 样张金标（Rust 主路径）

### 第三波（体验与加固）

10. outline/find 状态机（§3.7）  
11. 少量 E2E  
12. 可选：真异步可取消转换（§3.8）  
13. analyze.rs 拆文件  

**明确后置：** 安装包、更新通道、商店物料——产品完善与契约稳定之后。

---

## 7. 每模块“一句话业主”

| 区域 | 业主模块 | 谁说了算 |
|------|----------|----------|
| 文档是谁、是否 Office 源 | `DocumentModel` / session | session API |
| 屏幕上字是什么 | `EditorPort` | editor，经 session `setMarkdown` 同步 |
| 预览怎么滚 | BlockMap + viewport-sync | map 与 DOM 同序 |
| 大纲/查找匹配 | 契约 fixture | TS/Rust 必须同结果 |
| 转换结果 | 桌面 Rust | native-engine |
| 项目树根 | workspace 显式关联 | 永不暗绑桌面 |
| IPC | native-engine | 唯一 |

---

## 8. 体检结论（归档用）

| 问题 | 答案 |
|------|------|
| 架构是否合理？ | **主轴合理，组装与双轨未定型** |
| 最大风险 | TS/Rust 语义漂移；bootstrap/session 复杂度；preview 巨石 |
| 最大杠杆 | 契约测试 + 文档状态单一真相 + 组装收敛 |
| 是否该继续堆功能？ | 可以，但 **P0 项应与功能穿插**，避免债滚雪球 |
| 是否该打包？ | 非本清单范围；完善度以 §6 第一波完成再议 |

---

## 9. 勾选板（可直接当迭代板）

### P0

- [ ] 决议 R1–R6 确认  
- [ ] analyze 契约测试绿灯  
- [ ] Document 状态迁移表 + `isDirty`/关闭路径一致  
- [ ] 不自动关联回归  
- [ ] bootstrap 后绑业务函数清零（或最小化并注释）  

### P1

- [ ] preview 拆分或等价清晰边界  
- [ ] status 反馈语义统一  
- [ ] Office 样张金标（Rust）  
- [ ] session / import-export 瘦身  
- [ ] desktop build CI 无 office 库  

### P2

- [ ] outline/find 状态机  
- [ ] jobs 文档诚实 / 可选真异步  
- [ ] E2E 最小集  
- [ ] analyze 模块拆分  

---

*本文随架构变更更新；功能 PR 若触及双实现或文档身份，必须勾选相关契约与状态项。*
