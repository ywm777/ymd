import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { materializeMarkdownImages, ImageExportError } from '../src/features/import-export/markdown-images.ts'
import { listMarkdownImageSources } from '../src/core/markdown-image-policy.ts'
import { saveRecovery, loadRecovery, removeRecovery, recoveryNeedsAttention } from '../src/core/recovery.ts'
import { createPersistenceService } from '../src/services/persistence.ts'
import { createDocumentLeaveGuard } from '../src/services/document-leave-guard.ts'

const data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/S9sAAAAASUVORK5CYII='
const io = (overrides = {}) => ({
  resolveDataUrl: async () => data,
  ensureDir: async () => {},
  writeBytes: async () => {},
  ...overrides,
})

test('ordinary local Markdown images are embedded; title and ordinary links survive', async () => {
  const result = await materializeMarkdownImages('![图片](<images/a b.png> "标题")\n[链接](images/a.png)', '/out/n.md', 'base64', io())
  assert.equal(result.imageCount, 1)
  assert.match(result.markdown, /data:image\/png;base64,/)
  assert.ok(result.markdown.includes('"标题"'))
  assert.ok(result.markdown.includes('[链接](images/a.png)'))
})

test('an alt label equal to the image path is not rewritten', async () => {
  const result = await materializeMarkdownImages('![images/a.png](images/a.png)', '/out/n.md', 'base64', io())
  assert.ok(result.markdown.startsWith('![images/a.png](data:image/png;base64,'))
})

test('folder export can be reopened from a different directory (real filesystem)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'markflow-image-test-'))
  try {
    const target = join(root, 'output', '带 空格.md')
    const result = await materializeMarkdownImages('![图](images/a.png)', target, 'folder', io({
      ensureDir: (path) => mkdir(path, { recursive: true }),
      writeBytes: writeFile,
    }))
    await writeFile(target, result.markdown)
    const [source] = listMarkdownImageSources(await readFile(target, 'utf8'))
    assert.deepEqual(await readFile(join(dirname(target), decodeURIComponent(source))), Buffer.from(data.split(',')[1], 'base64'))
    assert.equal(result.imageCount, 1)
  } finally {
    // mkdtemp creates this isolated test directory; never use a user-supplied path here.
    await rm(root, { recursive: true })
  }
})

test('missing images abort before directory or Markdown commit', async () => {
  let writes = 0
  await assert.rejects(materializeMarkdownImages('![好](ok.png) ![坏](missing.png)', '/out/n.md', 'folder', io({
    resolveDataUrl: async (source) => { if (source === 'missing.png') throw Error('不存在'); return data },
    ensureDir: async () => { writes++ },
    writeBytes: async () => { writes++ },
  })), (error) => error instanceof ImageExportError && error.completed === 1 && error.failures.length === 1)
  assert.equal(writes, 0)
})

test('folder permission and write errors never return success', async () => {
  for (const stage of ['ensureDir', 'writeBytes']) {
    await assert.rejects(materializeMarkdownImages('![图](word-image-1)', '/out/n.md', 'folder', io({
      [stage]: async () => { throw Error('permission denied') },
    })), ImageExportError)
  }
})

test('invalid embedded images and unresolved Office placeholders fail explicitly', async () => {
  for (const markdown of ['![图](data:image/png;base64,%%%)', '![图](document-image-23)']) {
    await assert.rejects(materializeMarkdownImages(markdown, '/out/n.md', 'base64', io({
      resolveDataUrl: async () => { throw Error('原文图片不存在') },
    })), ImageExportError)
  }
})

test('236 images are all materialized with at most 6 concurrent readers', async () => {
  let active = 0
  let peak = 0
  const markdown = Array.from({ length: 236 }, (_, i) => `![图${i}](image${i}.png)`).join('\n')
  const result = await materializeMarkdownImages(markdown, '/out/n.md', 'base64', io({
    resolveDataUrl: async () => {
      peak = Math.max(peak, ++active)
      await new Promise((resolve) => setImmediate(resolve))
      active--
      return data
    },
  }))
  assert.equal(result.imageCount, 236)
  assert.ok(peak <= 6)
  assert.equal(result.markdown.match(/data:image/g).length, 236)
})

test('retry works and content-named assets do not overwrite different previous images', async () => {
  const names = []
  const writeIo = io({ writeBytes: async (name) => { names.push(name) } })
  const first = await materializeMarkdownImages('![图](local.png)', '/out/n.md', 'folder', writeIo)
  const retry = await materializeMarkdownImages('![图](local.png)', '/out/n.md', 'folder', writeIo)
  assert.equal(first.markdown, retry.markdown)
  await materializeMarkdownImages('![图](local.png)', '/out/n.md', 'folder', io({
    resolveDataUrl: async () => 'data:image/png;base64,AQID', writeBytes: async (name) => { names.push(name) },
  }))
  assert.notEqual(names[0], names[2])
})

test('original preserves references; remote references are counted, not downloaded', async () => {
  const markdown = '![本地](local.png) ![网络](https://example.com/a.png)'
  const original = await materializeMarkdownImages(markdown, '/out/n.md', 'original', io({
    resolveDataUrl: async () => { throw Error('不应读取') },
  }))
  assert.equal(original.markdown, markdown)
  assert.equal(original.linkedCount, 2)
  const embedded = await materializeMarkdownImages(markdown, '/out/n.md', 'base64', io())
  assert.equal(embedded.linkedCount, 1)
  assert.ok(embedded.markdown.includes('https://example.com/a.png'))
})

test('reference-style and HTML images are exported; code examples and shared links stay intact', async () => {
  const markdown = '![图][asset]\n[普通链接][asset]\n\n[asset]: images/a.png "标题"\n\n<img src="images/b.png" alt="HTML">\n`![示例](code.png)`\n```md\n![示例](fence.png)\n```'
  const requested = []
  const result = await materializeMarkdownImages(markdown, '/out/n.md', 'base64', io({
    resolveDataUrl: async (source) => { requested.push(source); return data },
  }))
  assert.deepEqual(requested.sort(), ['images/a.png', 'images/b.png'])
  assert.ok(result.markdown.includes('[普通链接][asset]'))
  assert.ok(result.markdown.includes('[asset]: images/a.png "标题"'))
  assert.ok(result.markdown.includes('`![示例](code.png)`'))
  assert.ok(result.markdown.includes('![示例](fence.png)'))
  assert.ok(result.markdown.includes('<img src="data:image/png;base64,'))
})

function persistenceHarness(options = {}, overrides = {}) {
  const state = { path: 'D:/test/n.md', value: 'old', source: false, auto: false, disk: 'old', ...options }
  const notices = []
  const recovery = new Map()
  let writes = 0
  const service = createPersistenceService({
    getCurrentFile: () => state.path, getDraftFileName: () => 'n', getEditorValue: () => state.value,
    isSourceMode: () => state.source, isFileAutoSaveEnabled: () => state.auto,
    setStatus: (message) => notices.push(message), showToast: (message) => notices.push(message),
    io: {
      isDesktop: () => true, writeSessionMeta: () => {}, saveSessionMarkdown: async () => {},
      saveRecovery: async (record) => { recovery.set(record.path, record) },
      removeRecovery: async (path, expected) => { if (recovery.get(path)?.markdown === expected) recovery.delete(path) },
      writeChecked: async (_path, value, expected) => {
        writes++
        if (state.disk !== expected && state.disk !== value) throw Error('外部修改冲突')
        state.disk = value
      },
      ...overrides,
    },
  })
  service.markDiskSaveBaseline(state.path, 'old')
  return { state, notices, recovery, service, writes: () => writes }
}

test('autosave disabled still records modified bound Markdown without touching disk', async () => {
  const h = persistenceHarness()
  h.state.value = 'unsaved'
  await h.service.flushPersist()
  await h.service.flushDiskSave()
  assert.equal(h.recovery.get(h.state.path).markdown, 'unsaved')
  assert.equal(h.state.disk, 'old')
  assert.equal(h.writes(), 0)
  assert.equal(h.service.isDirty(), true)
})

test('Office browsing and unchanged Markdown create no recovery copies and no save writes', async () => {
  for (const source of [true, false]) {
    const h = persistenceHarness({ source, auto: true })
    await h.service.flushPersist()
    await h.service.flushDiskSave()
    assert.equal(h.recovery.size, 0)
    assert.equal(h.writes(), 0)
    assert.equal(h.service.isDirty(), false)
  }
})

test('successful explicit save clears dirty and matching recovery', async () => {
  const h = persistenceHarness()
  h.state.value = 'saved'
  await h.service.flushDiskSave({ force: true, throwOnError: true })
  assert.equal(h.state.disk, 'saved')
  assert.equal(h.service.isDirty(), false)
  assert.equal(h.recovery.size, 0)
})

test('recovery quota failure does not prevent a safe explicit disk save', async () => {
  const h = persistenceHarness({}, { saveRecovery: async () => { throw Error('quota') } })
  h.state.value = 'save me'
  await h.service.flushDiskSave({ force: true, throwOnError: true })
  assert.equal(h.state.disk, 'save me')
  assert.equal(h.service.isDirty(), false)
})

test('external modification stops autosave, retains recovery and allows explicit retry', async () => {
  const h = persistenceHarness({ auto: true })
  h.state.value = 'mine'
  h.state.disk = 'external'
  await assert.rejects(h.service.flushDiskSave({ force: true, throwOnError: true }), /冲突/)
  assert.equal(h.state.disk, 'external')
  assert.equal(h.recovery.get(h.state.path).markdown, 'mine')
  const count = h.writes()
  await h.service.flushDiskSave()
  assert.equal(h.writes(), count)
  h.state.disk = 'old'
  await h.service.flushDiskSave({ force: true, throwOnError: true })
  assert.equal(h.state.disk, 'mine')
})

test('IndexedDB recovery survives re-open, isolates documents and protects newer copies', async () => {
  const first = { path: 'D:\\tests\\one.md', markdown: 'mine', baseline: 'old', updatedAt: 1 }
  const second = { ...first, path: 'D:/tests/two.md', markdown: 'other' }
  await saveRecovery(first)
  await saveRecovery(second)
  assert.deepEqual(await loadRecovery('d:/tests/ONE.md'), first)
  await removeRecovery(first.path, 'stale body')
  assert.ok(await loadRecovery(first.path))
  await removeRecovery(first.path, 'mine')
  assert.equal(await loadRecovery(first.path), null)
  assert.deepEqual(await loadRecovery(second.path), second)
})

test('recovery recognizes deletion-to-empty as a real edit, but not a stale saved copy', () => {
  const record = { path: '/n.md', markdown: '', baseline: 'old', updatedAt: 1 }
  assert.equal(recoveryNeedsAttention(record, 'old'), true)
  assert.equal(recoveryNeedsAttention(record, null), true)
  assert.equal(recoveryNeedsAttention(record, ''), false)
  assert.equal(recoveryNeedsAttention({ ...record, markdown: 'old' }, 'external'), false)
})

test('explicit discard removes recovery; cancellation preserves it', async () => {
  for (const choice of ['secondary', 'cancel']) {
    let discarded = false
    const guard = createDocumentLeaveGuard({
      isDirty: () => true, getCurrentFile: () => '/n.md', isFileAutoSaveEnabled: () => false,
      flushPersist: async () => {}, flushDiskSave: async () => {}, saveCurrentDocument: async () => false,
      discardRecovery: async () => { discarded = true }, appDecision: async () => choice,
      setStatus: () => {}, showToast: () => {},
    })
    assert.equal(await guard.requestLeave('切换'), choice === 'secondary')
    assert.equal(discarded, choice === 'secondary')
  }
})

test('failed recovery storage blocks destructive leave and produces a visible warning', async () => {
  const notices = []
  const guard = createDocumentLeaveGuard({
    isDirty: () => true, getCurrentFile: () => '/n.md', isFileAutoSaveEnabled: () => false,
    flushPersist: async () => { throw Error('quota') }, flushDiskSave: async () => {}, saveCurrentDocument: async () => false,
    appDecision: async () => { throw Error('不应请求丢弃') },
    setStatus: () => {}, showToast: (message) => notices.push(message),
  })
  assert.equal(await guard.requestLeave('关闭'), false)
  assert.equal(notices.length, 1)
})

test('failed automatic save still lets the user cancel or explicitly discard', async () => {
  for (const choice of ['cancel', 'secondary']) {
    let discarded = false
    const guard = createDocumentLeaveGuard({
      isDirty: () => true, getCurrentFile: () => '/n.md', isFileAutoSaveEnabled: () => true,
      flushPersist: async () => {}, flushDiskSave: async () => { throw Error('conflict') },
      saveCurrentDocument: async () => false, appDecision: async () => choice,
      discardRecovery: async () => { discarded = true }, setStatus: () => {}, showToast: () => {},
    })
    assert.equal(await guard.requestLeave('关闭'), choice === 'secondary')
    assert.equal(discarded, choice === 'secondary')
  }
})

test('readonly browsing is not blocked by an unavailable recovery database', async () => {
  const guard = createDocumentLeaveGuard({
    isDirty: () => false, getCurrentFile: () => null, isFileAutoSaveEnabled: () => true,
    flushPersist: async () => { throw Error('quota') }, flushDiskSave: async () => {},
    saveCurrentDocument: async () => false,
    appDecision: async () => { throw Error('只读浏览不应弹窗') }, setStatus: () => {}, showToast: () => {},
  })
  assert.equal(await guard.requestLeave('切换'), true)
})
