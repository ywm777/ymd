# 发布与 Windows 客户端更新

Windows 客户端通过「设置 → 关于 → 检查更新」读取 [GitHub Releases 的更新清单](https://github.com/ywm777/ymd/releases/latest/download/latest.json)。客户端下载 NSIS 安装包，用内置公钥验证签名，经用户确认并处理未保存的文档后安装。

发布新版本时，同步更新 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock`，在 `.github/release-notes/` 增加对应版本说明，再推送 `vX.Y.Z` 标签。发布工作流先上传草稿，核对 Windows 更新清单和安装包资源后发布。

Windows 签名构建使用 `src-tauri/tauri.release.conf.json`，生成安装包及其 `.sig`。签名私钥由 GitHub Actions secret `TAURI_SIGNING_PRIVATE_KEY` 提供。本机维护副本在 `%LOCALAPPDATA%\YueranRelease\updater.key`。请把私钥保存在受保护的备份中，并使用同一把密钥发布后续版本。丢失密钥时，已有客户端不能信任用新密钥签发的安装包，需手动重新安装。

更新签名供阅然客户端验证安装包，与 Windows Authenticode 签名用途不同。
