# 可靠性修复记录（2026-09-14）

本轮只覆盖导出、恢复与发布检查，不包含批量转换、阅读位置或历史版本 UI。

## 行为

- 普通相对路径、Office 占位、Base64、引用式及 HTML 图片进入统一 Markdown 导出流水线；代码示例不参与导出。
- 保留 Base64 / 图片目录 / 原始引用三种选择。网络图不自动下载，完成状态明确标注保留引用。
- 任一图片准备或写入失败都停止提交 Markdown，并提供重试；源编辑内容不被替换成半成品。失败时可能留下已成功写入的内容寻址图片，可在下次重试复用，不自动删除用户目录。
- 关闭文件自动保存仍按文档保存独立 IndexedDB 恢复副本。重新打开时由用户选择恢复或丢弃；恢复加载本身不写回原文件。Office/PDF 浏览缓存不进入恢复副本。
- 已打开 Markdown 的自动保存和手动保存共用基线核对：外部修改、删除或读取失败会停止覆盖。冲突后可取消、另存为或明确丢弃。核对和原子写入不构成跨进程事务，仍存在极短的外部并发写入窗口。
- 修复弹窗隐藏按钮被 CSS 显示，以及替换弹窗时旧事件监听未清理的问题。

## 验证

- `npm test`：原有转换/契约检查，加 `scripts/reliability.test.mjs` 行为测试。
- 本轮最终结果：原有 247 项检查、新增 21 项行为测试、37 项 Rust 测试通过；类型检查、Clippy 与格式检查通过，Windows NSIS 安装包已重新构建。本轮未再次执行安装/卸载测试，也未发布 Release。
- 行为测试覆盖 236 张图片及并发上限、跨目录真实文件读回、失败与重试、恢复数据库重开、冲突保护、空正文恢复、取消/丢弃。
- Rust 单元测试使用临时文件验证外部修改和文件删除不被覆盖。
- Playwright 在隔离 Edge 浏览器会话验证恢复弹窗、恢复后的 dirty 标记、导出失败取消/重试、只读 Office 离开无提示；桌面文件 I/O 在浏览器检查中使用替身。截图在忽略目录 `output/playwright/reliability/`，此检查不是原生 WebView 端到端测试。

## 构建与依赖

- Node 20 运行契约测试复现 `ERR_UNKNOWN_FILE_EXTENSION .ts`；开发、CI 和发布统一到 `.node-version` 的 Node 24.14.0。
- 升级 calamine 0.36.1、plist 1.10.1，将两个旧 quick-xml 版本收敛为 0.42.0；chacha20 升级到非撤回版本 0.10.2。
- 当日 cargo-audit：0 个 vulnerability，仍有 7 个 unmaintained 与 1 个 unsound 警告；未添加忽略规则。后者 glib 0.18.5 来自 Linux GTK 依赖，需要持续追踪，不能称为全平台零风险。
- 发布任务新增 Rust 安全审计前置依赖；质量检查以 Bash fail-fast 执行，Rust 使用锁文件。
- 未推送本轮修改，GitHub 云端重新运行的结果仍需在后续推送后验证。

参考：[quick-xml 属性检查公告](https://rustsec.org/advisories/RUSTSEC-2026-0194.html)、[命名空间分配公告](https://rustsec.org/advisories/RUSTSEC-2026-0195.html)、[Node TypeScript 支持](https://nodejs.org/api/typescript.html)。
