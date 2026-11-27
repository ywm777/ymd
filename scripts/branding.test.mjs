import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('阅然 brand is consistent across window, about page and installer', () => {
  const config = JSON.parse(read('src-tauri/tauri.conf.json'))
  assert.equal(config.productName, '阅然')
  assert.ok(config.app.windows[0].title.includes('阅然'))
  const shell = read('index.html')
  assert.ok(shell.includes('关于 阅然'))
  assert.ok(shell.includes('id="about-product-name">阅然'))
  assert.ok(!shell.includes('MarkFlow'))
  assert.ok(read('src/features/settings-workspace/about.ts').includes('阅然 诊断信息'))
  assert.match(read('src-tauri/src/commands/shell.rs'), /"FriendlyAppName",\s*"\/d",\s*"阅然"/)
})

test('renaming preserves installed app identity, settings and backup compatibility', () => {
  assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).identifier, 'com.exchangemd.app')
  assert.equal(JSON.parse(read('package.json')).name, 'markflow')
  assert.ok(read('src-tauri/Cargo.toml').includes('name = "markflow"'))
  assert.ok(read('src/core/settings-backup.ts').includes("const BACKUP_KIND = 'markflow-settings'"))
  assert.ok(read('src/core/session.ts').includes("'markflow-session'"))
  assert.ok(read('src/core/recovery.ts').includes("'markflow-recovery'"))
  assert.ok(read('src/lib/appearance.ts').includes("'markflow:appearance'"))
})
