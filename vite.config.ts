import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const rootDir = path.dirname(fileURLToPath(import.meta.url))
const convertReal = path.resolve(rootDir, 'src/lib/convert.ts')
const convertStub = path.resolve(rootDir, 'src/lib/convert.desktop-stub.ts')

function desktopConvertStubPlugin(enabled: boolean): Plugin {
  return {
    name: 'markflow-desktop-convert-stub',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!enabled) return null
      // 动态/静态 import 到 lib/convert（含 .ts 与无扩展名）
      const normalized = source.replace(/\\/g, '/')
      const isConvert =
        normalized === '../../lib/convert'
        || normalized === '../lib/convert'
        || normalized === './convert'
        || normalized.endsWith('/lib/convert')
        || normalized.endsWith('/lib/convert.ts')
        || normalized === convertReal.replace(/\\/g, '/')
      if (!isConvert) return null
      if (importer && importer.replace(/\\/g, '/').includes('convert.desktop-stub')) {
        return null
      }
      return convertStub
    },
  }
}

// Tauri 期望前端 dev server 跑在 1420 端口
// 桌面产物（--mode desktop 或 TAURI_ENV_*）：不打包 mammoth/xlsx/docx。
export default defineConfig(({ mode }) => {
  const isDesktopBuild =
    mode === 'desktop'
    || Boolean(process.env.TAURI_ENV_PLATFORM)
    || process.env.MARKFLOW_DESKTOP === '1'

  return {
    base: './',
    clearScreen: false,
    plugins: [desktopConvertStubPlugin(isDesktopBuild)],
    server: {
      host: '127.0.0.1',
      port: 1420,
      strictPort: true,
    },
    resolve: {
      alias: isDesktopBuild
        ? [
            {
              find: convertReal,
              replacement: convertStub,
            },
            {
              // Windows 路径大小写 / 分隔符变体
              find: /[\\/]src[\\/]lib[\\/]convert\.ts$/,
              replacement: convertStub,
            },
          ]
        : [],
    },
    build: {
      target: 'esnext',
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (isDesktopBuild) return
            if (
              id.includes('node_modules/mammoth')
              || id.includes('node_modules/xlsx')
              || id.includes('node_modules/docx')
              || id.includes('node_modules/jszip')
              || id.includes('node_modules/underscore')
              || id.includes('src/lib/convert')
            ) {
              return 'office-js'
            }
          },
        },
      },
    },
    define: {
      __MARKFLOW_DESKTOP_BUILD__: JSON.stringify(isDesktopBuild),
    },
  }
})
