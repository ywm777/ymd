import {
  DEFAULT_EDITOR_PREFS,
  DEFAULT_GENERAL_PREFS,
  normalizeContentZoom,
  normalizeEditorPrefs,
  normalizeEditorFontSize,
  normalizeEditorLineHeight,
  normalizeAccessibilityPrefs,
  DEFAULT_ACCESSIBILITY_PREFS,
  normalizeGeneralPrefs,
  isExportImageMode,
} from '../src/core/preferences-schema.ts'
import {
  isLocalImageSource,
  isSyntheticImageSource,
  listMarkdownImageSources,
  rewriteMarkdownImageSources,
} from '../src/core/markdown-image-policy.ts'
import { computeAdaptiveSize } from '../src/core/window-geometry.ts'
import { shouldStoreSessionBody } from '../src/core/session-policy.ts'
import {
  backgroundPresetPatch,
  isBackgroundPreset,
} from '../src/lib/appearance.ts'
import { createDocumentLeaveGuard } from '../src/services/document-leave-guard.ts'
import { existsSync, readFileSync } from 'node:fs'

let pass = 0
let fail = 0

function check(name, condition, detail = '') {
  if (condition) {
    pass += 1
    console.log('  ✓', name)
  } else {
    fail += 1
    console.error('  ✗', name, detail ? `— ${detail}` : '')
  }
}

console.log('契约：设置归一化')
check('常规设置缺失时使用默认值', JSON.stringify(normalizeGeneralPrefs(null)) === JSON.stringify(DEFAULT_GENERAL_PREFS))
check('常规设置拒绝非布尔值', normalizeGeneralPrefs({ autoSaveFiles: 'yes' }).autoSaveFiles === true)
check('缩放下限', normalizeContentZoom(20) === 70)
check('缩放上限', normalizeContentZoom(900) === 180)
check('缩放非法值回退', normalizeContentZoom('bad') === DEFAULT_EDITOR_PREFS.contentZoom)
check('缩放对齐到 10% 步进', normalizeContentZoom(126) === 130)
check('编辑器设置保留有效布尔值', normalizeEditorPrefs({ lineWrapping: false }).lineWrapping === false)
check('编辑器字号限制在可读范围', normalizeEditorFontSize(40) === 20 && normalizeEditorFontSize(8) === 12)
check('编辑器行距限制在舒适范围', normalizeEditorLineHeight(5) === 2 && normalizeEditorLineHeight(1) === 1.4)
check('辅助功能缺失时使用默认值', JSON.stringify(normalizeAccessibilityPrefs(null)) === JSON.stringify(DEFAULT_ACCESSIBILITY_PREFS))
check('导出策略接受 Base64', isExportImageMode('base64'))
check('导出策略接受图片文件夹', isExportImageMode('folder'))
check('导出策略接受保留引用', isExportImageMode('original'))
check('导出策略拒绝未知值', !isExportImageMode('automatic'))

console.log('契约：Markdown 图片策略')
const markdown = [
  '![普通](images/a.png)',
  '![带空格](<images/a b.png> "标题")',
  '![带括号](images/figure(1).png)',
  '[普通链接](images/not-image.png)',
  '![Word](word-image-2)',
  '![远程](https://example.com/a.png)',
].join('\n')
const sources = listMarkdownImageSources(markdown)
check('只提取图片目标', sources.length === 5, JSON.stringify(sources))
check('识别带空格尖括号路径', sources.includes('images/a b.png'))
check('识别带括号路径', sources.includes('images/figure(1).png'))
check('识别 Office 合成引用', isSyntheticImageSource('word-image-2'))
check('识别通用文档合成引用', isSyntheticImageSource('document-image-12'))
check('识别本地相对路径', isLocalImageSource('images/a.png'))
check('不把网络图当本地图', !isLocalImageSource('https://example.com/a.png'))

const rewritten = rewriteMarkdownImageSources(markdown, new Map([
  ['images/a.png', 'data:image/png;base64,AAAA'],
  ['images/a b.png', 'doc_images/asset_1.png'],
  ['word-image-2', 'data:image/jpeg;base64,BBBB'],
]))
check('Base64 替换只修改图片目标', rewritten.includes('![普通](data:image/png;base64,AAAA)'))
check('尖括号路径可改写且保留标题', rewritten.includes('![带空格](<doc_images/asset_1.png> "标题")'))
check('普通链接不被改写', rewritten.includes('[普通链接](images/not-image.png)'))
check('合成引用可改为 Base64', rewritten.includes('![Word](data:image/jpeg;base64,BBBB)'))

console.log('契约：默认窗口')
const geometry = computeAdaptiveSize({ width: 1920, height: 1080, x: 0, y: 0 })
check('桌面默认宽度不过度放大', geometry.width === 1100, JSON.stringify(geometry))
check('桌面默认高度不过度放大', geometry.height === 720, JSON.stringify(geometry))
check('小屏最小尺寸不越界', computeAdaptiveSize({ width: 720, height: 500, x: 0, y: 0 }).width <= 688)

console.log('契约：任务取消入口')
const overlayCss = readFileSync(new URL('../src/styles/overlays.css', import.meta.url), 'utf8')
check(
  '任务结束后取消按钮可可靠隐藏',
  /\.task-cancel-btn\[hidden\]\s*\{[^}]*display:\s*none\s*!important\s*;/s.test(overlayCss),
)

console.log('契约：关于与支持')
const appShell = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const settingsCss = readFileSync(new URL('../src/styles/settings-workspace.css', import.meta.url), 'utf8')
const tokensCss = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')
const editorShellCss = readFileSync(new URL('../src/styles/editor-shell.css', import.meta.url), 'utf8')
const workspaceCss = readFileSync(new URL('../src/styles/workspace.css', import.meta.url), 'utf8')
const supportCommand = readFileSync(new URL('../src-tauri/src/commands/support.rs', import.meta.url), 'utf8')
check('设置侧栏提供关于入口', /data-settings-page="about"/.test(appShell))
check('返回编辑器使用带无障碍名称的紧凑图标按钮', /id="settings-close-btn"[^>]*aria-label="返回编辑器"[^>]*>[\s\S]*?ph-arrow-left/.test(appShell)
  && /\.settings-sidebar-heading\s*\{[^}]*grid-template-columns:\s*36px\s+minmax\(0, 1fr\)/s.test(settingsCss))
check('设置侧栏提供独立辅助功能入口与有效图标', /data-settings-page="accessibility"[^>]*>[\s\S]*?ph-person-arms-spread/.test(appShell)
  && !/ph-accessibility/.test(appShell))
check('设置搜索提供具体结果列表', /id="settings-search-results"/.test(appShell) && /settings-search-highlight/.test(settingsCss))
check('高级设置支持偏好备份与恢复', /id="export-settings-backup-btn"/.test(appShell) && /id="import-settings-backup-btn"/.test(appShell))
check('导出策略区分仅下一次与默认值', /id="use-next-export-btn"/.test(appShell) && /id="save-export-default-btn"/.test(appShell))
check('辅助功能覆盖透明度、动态效果与对比度', /id="reduce-transparency-toggle"/.test(appShell)
  && /id="reduce-motion-toggle"/.test(appShell)
  && /id="enhanced-contrast-toggle"/.test(appShell))
check('关于页显示动态版本与运行环境', /id="about-version"/.test(appShell) && /id="about-runtime"/.test(appShell))
check('诊断信息明确不包含文档内容', /不包含文档内容/.test(appShell))
check('支持操作具备键盘焦点样式', /\.about-support-action:focus-visible/.test(settingsCss))
check('本机支持入口拒绝任意路径', /不支持的支持入口/.test(supportCommand))

console.log('契约：外观设置体验')
check('外观页提供实时编辑器预览', /id="appearance-preview-canvas"/.test(appShell))
check('外观页展示当前主题、背景、材质和密度', /id="appearance-preview-theme"/.test(appShell)
  && /id="appearance-preview-background"/.test(appShell)
  && /id="appearance-preview-material"/.test(appShell)
  && /id="appearance-preview-density"/.test(appShell))
check('外观修改支持就近撤销', /id="appearance-undo-btn"/.test(appShell))
check('外观页与高级页均提供恢复入口', (appShell.match(/data-reset-appearance/g) ?? []).length >= 2)
check('外观预览在窄窗口回到单列', /@media \(max-width: 980px\)[\s\S]*?\.appearance-layout\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/.test(settingsCss))

console.log('契约：背景预设')
check('薄荷绿映射为柔和纯色', backgroundPresetPatch('mint')?.backgroundColor === '#deeee4')
check('内置远山使用图片背景材质', backgroundPresetPatch('mountains')?.backgroundMaterial === 'custom')
check('远山雾使用浅灰绿色底色', backgroundPresetPatch('mountains')?.backgroundColor === '#e5eeeb')
check('晨曦使用压深后的粉灰底色', backgroundPresetPatch('sunrise')?.backgroundColor === '#e5cfd2')
check('自定义背景保留用户底色', !('backgroundColor' in (backgroundPresetPatch('custom') ?? {})))
check('未知背景预设被拒绝', !isBackgroundPreset('neon-rainbow'))
check('内置背景图片随应用提供', existsSync(new URL('../public/backgrounds/mist-mountains.svg', import.meta.url))
  && existsSync(new URL('../public/backgrounds/blush-dawn.svg', import.meta.url)))
const sunriseArtwork = readFileSync(new URL('../public/backgrounds/blush-dawn.svg', import.meta.url), 'utf8')
const mountainArtwork = readFileSync(new URL('../public/backgrounds/mist-mountains.svg', import.meta.url), 'utf8')
check(
  '晨曦使用更深底色与更浅纹理',
  sunriseArtwork.includes('stop-color="#edcfd3"')
    && sunriseArtwork.includes('stop-color="#cfdee0"')
    && sunriseArtwork.includes('stop-opacity="0.34"'),
)
check(
  '远山雾降低山体对比度',
  mountainArtwork.includes('fill="#a9c2bb" fill-opacity="0.26"')
    && mountainArtwork.includes('fill="#91afa7" fill-opacity="0.22"')
    && mountainArtwork.includes('stop-opacity="0.18"'),
)
const appearanceController = readFileSync(new URL('../src/features/appearance-ui/controller.ts', import.meta.url), 'utf8')
check('背景预设只给按钮绑定事件', /querySelectorAll<HTMLButtonElement>\('button\[data-background-preset\]'\)/.test(appearanceController))
check('背景材质只给按钮绑定事件', /querySelectorAll<HTMLButtonElement>\('button\[data-background-material\]'\)/.test(appearanceController))
check('自定义背景不再提供重复材质入口', !/data-background-material="custom"/.test(appShell))
check(
  '图片背景对编辑、预览与 Office 原文使用同一阅读遮罩',
  /data-background-material='custom'\]\s+#editor\.cm-host,\s*html\[data-background-material='custom'\]\s+#preview,\s*html\[data-background-material='custom'\]\s+\.source-view\s*\{[\s\S]*?var\(--wallpaper-reading-surface\)/.test(settingsCss),
)
check(
  '中大文档性能模式不再覆盖图片背景',
  /data-background-material='custom'\]\s+#preview\.is-medium-doc,[\s\S]*?#preview\.is-large-doc\s*\{[\s\S]*?var\(--wallpaper-reading-surface\)/.test(workspaceCss),
)
check(
  '大文档只关闭壁纸模糊而不改变全局遮罩',
  /data-large-doc='1'\]\[data-background-material='custom'\]\s+\.app-glass\s*\{\s*background:\s*var\(--wallpaper-wash/.test(tokensCss),
)
check(
  '内置插画与用户照片使用分级阅读遮罩',
  /data-background-preset='mountains'\]\s*\{\s*--wallpaper-reading-surface:\s*rgba\(250, 251, 249, 0\.42\)/.test(settingsCss)
    && /data-background-material='custom'\]\s*\{[\s\S]*?--wallpaper-reading-surface:\s*rgba\(246, 248, 246, 0\.56\)/.test(settingsCss),
)
check(
  '图片背景禁用全屏毛玻璃以保持图形稳定',
  /data-background-material='custom'\]\s+\.app-glass\s*\{[^}]*backdrop-filter:\s*none/.test(settingsCss),
)
check(
  '远山壁纸固定在画布底部',
  /data-background-preset='mountains'\][^{]*\{[^}]*background-position:\s*50%\s+100%/.test(tokensCss),
)
check(
  '图片背景会透过标题栏、工具栏与侧栏形成统一环境色',
  /data-background-preset='mountains'[\s\S]*?body:not\(\.settings-open\)[\s\S]*?--chrome-titlebar:\s*rgba\(248, 249, 247, 0\.34\)[\s\S]*?--chrome-commandbar:\s*rgba\(248, 249, 247, 0\.26\)[\s\S]*?--chrome-sidebar:\s*rgba\(248, 249, 247, 0\.3\)/.test(editorShellCss),
)
check(
  '设置界面也继承内置图片背景',
  /data-background-preset='mountains'[\s\S]*?\.settings-workspace[\s\S]*?--settings-bg:\s*rgba\(248, 248, 247, 0\.28\)[\s\S]*?--settings-sidebar:\s*rgba\(248, 248, 247, 0\.38\)/.test(settingsCss),
)

console.log('契约：文档离开保护')
let readOnlyDecisionCount = 0
const readOnlyGuard = createDocumentLeaveGuard({
  isDirty: () => false,
  getCurrentFile: () => null,
  isFileAutoSaveEnabled: () => false,
  flushPersist: async () => undefined,
  flushDiskSave: async () => undefined,
  saveCurrentDocument: async () => true,
  appDecision: async () => {
    readOnlyDecisionCount += 1
    return 'cancel'
  },
  setStatus: () => undefined,
  showToast: () => undefined,
})
check(
  '只读浏览 Office/PDF 可直接切换',
  await readOnlyGuard.requestLeave('打开另一份文档') && readOnlyDecisionCount === 0,
)

const officePreviewStoresBody = shouldStoreSessionBody({
  currentFile: null,
  sourceMode: true,
})
check(
  'Office/PDF 浏览缓存不写入可恢复草稿',
  officePreviewStoresBody === false,
)
const realDraftStoresBody = shouldStoreSessionBody({
  currentFile: null,
  sourceMode: false,
})
check(
  '真正的未保存草稿仍会进入会话恢复',
  realDraftStoresBody === true,
)
check(
  '已绑定的 Markdown 正文仍以磁盘为准',
  shouldStoreSessionBody({ currentFile: 'D:\\docs\\note.md', sourceMode: false }) === false,
)

let dirtyDecisionCount = 0
const dirtyDraftGuard = createDocumentLeaveGuard({
  isDirty: () => true,
  getCurrentFile: () => null,
  isFileAutoSaveEnabled: () => false,
  flushPersist: async () => undefined,
  flushDiskSave: async () => undefined,
  saveCurrentDocument: async () => true,
  appDecision: async () => {
    dirtyDecisionCount += 1
    return 'secondary'
  },
  setStatus: () => undefined,
  showToast: () => undefined,
})
check(
  '真实编辑后仍保留离开确认',
  await dirtyDraftGuard.requestLeave('打开另一份文档') && dirtyDecisionCount === 1,
)

console.log(`\n结果：${pass} 通过，${fail} 失败`)
if (fail > 0) process.exit(1)
