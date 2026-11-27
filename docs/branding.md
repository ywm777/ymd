# 阅然

产品原名 MarkFlow，显示名称现为「阅然」。不改变已有文档或用户数据，也未执行商标、域名查重。

已同步：启动页、窗口默认标题、设置与关于页、诊断文本、导出默认标题、设置备份文件名、Windows 文件关联显示名称、安装包产品名与 README。

兼容标识继续保留：

- 应用标识：`com.exchangemd.app`
- 程序文件名 / Rust crate / npm 包名：`markflow`
- 文件关联 ProgID：`ExchangeMD.md`
- localStorage、IndexedDB 和设置备份内部格式：原 `markflow` 标识
- 旧版发布记录和授权署名不改写

Windows 新安装包名为 `阅然_1.1.0_x64-setup.exe`；内部启动文件仍是 `markflow.exe`。

发布前注意：NSIS 默认以 productName 生成卸载项键，本轮未实现从旧 MarkFlow 安装项自动迁移，也未验证旧安装包覆盖升级。改名不等于安装升级迁移已验收；当前可直接运行构建后的程序验证新名称。文件关联新显示名称在重新注册后生效。
