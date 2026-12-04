// Run after npm run build: node scripts/test-reading-deck.mjs [--previews]
// CSPAPER_TEST_APP_ROOT accepts a build root or win-unpacked. Optional previews require Pillow.
// CSPAPER_DECK_OA_PDF can point to the official PDF for arXiv:1512.03385 in the previews.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { _electron } from 'playwright-core'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

const root = process.cwd()
const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cspaper-reading-deck-'))
const previews = process.argv.includes('--previews')
const previewDir = path.join(root, 'dist', 'previews')
const sampleDir = path.join(root, 'resources', 'samples')
const seed = fs.readFileSync(path.join(root, 'scripts', 'e2e-seed.cjs'), 'utf8')
const electron = path.join(root, 'node_modules', 'electron', 'dist',
  process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron')
const appRoot = path.resolve(process.env.CSPAPER_TEST_APP_ROOT || root)
const packed = path.join(appRoot, 'CSPAPER.exe')
const build = fs.existsSync(packed) ? { executablePath: packed, args: [] } : { executablePath: electron, args: [appRoot] }
const manifest = JSON.parse(fs.readFileSync(path.join(sampleDir, 'samples.json'), 'utf8'))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const testLog = []
const reduced = 'reduce'
console.log('READING_DECK_FIXTURE=' + runDir)

async function withPages(sample, source, resume) {
  const task = getDocument({ data: new Uint8Array(fs.readFileSync(source)), useSystemFonts: true })
  try {
    const pdf = await task.promise
    assert.ok(resume <= pdf.numPages, sample.slug + ' does not have the assigned resume page')
    if (sample.slug === '2016-deep-residual-learning') {
      const firstPage = await pdf.getPage(1)
      const { items } = await firstPage.getTextContent()
      assert.ok(items.map(item => item.str || '').join(' ').includes(sample.title), 'The optional public PDF is not the verified ResNet paper')
    }
    return { ...sample, source, pages: pdf.numPages, resume }
  } finally {
    await task.destroy()
  }
}

const order = ['2024-evidence-synthesis', '2023-reading-focus', '2025-web-evidence']
const samples = await Promise.all(order.map((slug, index) => {
  const entry = manifest.find(item => item.slug === slug)
  assert.ok(entry)
  return withPages(entry, path.join(sampleDir, slug, 'paper.pdf'), [2, 3, 1][index])
}))

async function profile(label, papers, theme, run) {
  const base = path.join(runDir, label)
  const library = path.join(base, 'library')
  const settings = path.join(base, 'data')
  const appdata = path.join(base, 'appdata')
  const local = path.join(base, 'local')
  for (const dir of [library, settings, appdata, local]) fs.mkdirSync(dir, { recursive: true })
  for (const { source, resume, pages, slug, ...metadata } of papers) {
    const dest = path.join(library, 'papers', '01-示例文献', slug)
    fs.mkdirSync(dest, { recursive: true })
    fs.copyFileSync(source, path.join(dest, 'paper.pdf'))
    const frontmatter = Object.entries({ ...metadata, source_kind: 'pdf' })
      .map(([key, value]) => key + ': ' + JSON.stringify(value)).join('\n')
    fs.writeFileSync(path.join(dest, slug + '.md'), '---\n' + frontmatter + '\n---\n')
  }
  const env = { ...process.env, APPDATA: appdata, LOCALAPPDATA: local, XDG_CONFIG_HOME: appdata, XDG_CACHE_HOME: local,
    CSPAPER_DATA_DIR: settings, CSPAPER_E2E_BACKGROUND: '1' }
  delete env.ELECTRON_RENDERER_URL
  const seedFile = path.join(base, 'seed.cjs')
  fs.writeFileSync(seedFile, seed
    .replace("'F:/tmp/cspaper-sample'", JSON.stringify(library))
    .replaceAll("'mock-key'", "''")
    .replace("embedProvider: 'local'", "embedProvider: 'ollama', ollamaUrl: 'http://127.0.0.1:1', webEnabled: false")
    .replace("theme: 'light'", 'theme: ' + JSON.stringify(theme)))
  execFileSync(electron, [seedFile, settings], { cwd: root, env, windowsHide: true })
  const app = await _electron.launch({ ...build, args: [...build.args, '--force-device-scale-factor=1'], cwd: root, env, timeout: 25000 })
  const errors = []
  try {
    const page = await app.firstWindow()
    page.on('pageerror', error => errors.push(String(error)))
    await page.waitForFunction(async count => window.api && (await window.api.listPapers()).length === count, papers.length)
    if (papers.length) {
      const publicRows = await page.evaluate(() => window.api.listPapers())
      for (const paper of papers) {
        assert.ok(publicRows.some(row => row.slug === paper.slug && row.title === paper.title && row.venue === paper.venue
          && (row.doi || '') === (paper.doi || '') && row.source_kind === 'pdf'), 'Incorrect ingested metadata for ' + paper.slug)
      }
      const rows = papers.map(({ slug, pages, resume }, index) => ({
        slug, pages, resume, opened: new Date(Date.now() - (index + 1) * 86400000).toISOString()
      }))
      await app.evaluate((_electron, { rows, settings, root }) => {
        const { createRequire } = process.getBuiltinModule('node:module')
        const require = createRequire(process.getBuiltinModule('node:path').join(root, 'package.json'))
        const Database = require('better-sqlite3')
        const db = new Database(process.getBuiltinModule('node:path').join(settings, 'cspaper.db'), { fileMustExist: true })
        try {
          const save = db.prepare("UPDATE papers SET n_pages=?,last_page=?,furthest_page=?,opened_at=?,status='reading' WHERE slug=?")
          db.transaction(() => {
            for (const row of rows) {
              if (save.run(row.pages, row.resume, row.resume, row.opened, row.slug).changes !== 1) throw Error('Missing PDF: ' + row.slug)
            }
          })()
        } finally { db.close() }
      }, { rows, settings, root })
      await page.reload()
    }
    await home(page)
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme)
    await run(app, page)
    assert.deepEqual(errors, [], 'Uncaught renderer errors')
  } finally {
    await app.close()
  }
}

const carousel = page => page.getByRole('region', { name: '最近阅读文献', exact: true })
const sides = deck => deck.locator('.reading-side-card')
const side = (deck, position) => sides(deck).and(deck.locator('[data-side="' + position + '"]'))
const activeTitle = deck => deck.locator('.reading-sheet h3')
const resumeButton = deck => deck.locator('.reading-sheet-open')
const currentIndex = deck => deck.locator('.reading-reel-index')
const normalize = text => text.replace(/\s+/g, '')
const nameOf = card => card.locator('.reading-side-copy strong').innerText()
const exactText = (locator, value) => locator.and(locator.page().getByText(value, { exact: true })).waitFor()
const report = (label, data = {}) => { testLog.push({ label, ...data }); console.log('PASS ' + label) }

async function home(page) {
  await page.getByRole('button', { name: 'Paper', exact: true }).click()
  await page.locator('.workspace-nav button').and(page.getByTitle('研究台', { exact: true })).click()
  await page.getByRole('heading', { name: '文献研究台', exact: true }).waitFor()
  await page.locator('.rh-loading').first().waitFor({ state: 'hidden' })
  await page.locator('.rh-scroll').evaluate(node => { node.scrollTop = 0 })
  await page.evaluate(() => document.fonts.ready)
}

async function size(app, page, width, height) {
  const win = await app.evaluate(({ BrowserWindow }, { width, height }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setContentSize(width, height)
    return { ...window.getContentBounds(), visible: window.isVisible() }
  }, { width, height })
  assert.deepEqual([win.width, win.height, win.visible], [width, height, false])
  await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, [width, height])
}

async function selection(deck, paper, index, count) {
  await exactText(activeTitle(deck), paper.title)
  const progress = await deck.locator('.reading-sheet-progress strong').innerText()
  assert.equal(normalize(progress), '第' + paper.resume + '页/' + paper.pages + '页')
  assert.match(await resumeButton(deck).getAttribute('aria-label'), new RegExp('第 ' + paper.resume + ' 页'))
  if (count > 1) assert.equal(normalize(await currentIndex(deck).innerText()), index + '/' + count)
}

async function neighbors(deck, current, expected) {
  assert.equal(await sides(deck).count(), expected.length)
  const names = await sides(deck).locator('.reading-side-copy strong').allInnerTexts()
  assert.deepEqual(names.sort(), expected.map(paper => paper.title).sort())
  assert.ok(!names.includes(current.title))
  const images = sides(deck).locator('.reading-side-cover .card-thumb img')
  await Promise.all((await sides(deck).all()).map(card => card.locator('.reading-side-cover .card-thumb img').waitFor()))
  const sources = await images.evaluateAll(nodes => nodes.map(node => node.naturalWidth > 0 ? node.src : ''))
  assert.ok(sources.every(Boolean))
  assert.equal(new Set(sources).size, expected.length, 'Neighbor PDFs must use distinct rendered previews')
  for (const card of await sides(deck).all()) assert.ok(await card.isVisible())
}

async function keyboard(page, deck, key) {
  await deck.focus()
  await page.keyboard.press(key)
}

async function drag(page, deck, delta) {
  const area = deck.locator('.reading-deck')
  await area.scrollIntoViewIfNeeded()
  const box = await activeTitle(deck).boundingBox()
  assert.ok(box)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  try {
    const steps = 18
    for (let step = 1; step <= steps; step++) {
      await page.mouse.move(x + step / steps * delta, y)
      if (step === 6) assert.equal(await deck.getAttribute('data-dragging'), 'true', 'Pointer movement entered the drag state')
      await delay(14)
    }
  } finally {
    await page.mouse.up()
  }
}

async function resume(page, deck, paper) {
  await resumeButton(deck).click()
  const viewer = page.locator('.reader-surface:not(.pane-hidden)')
  const shown = viewer.locator('.page-ind')
  await shown.filter({ hasText: new RegExp('^\\s*' + paper.resume + '\\s*/\\s*' + paper.pages + '\\s*$') }).waitFor()
  assert.equal(await viewer.locator('.viewer-toolbar .slug').getAttribute('title'), paper.title)
  await viewer.locator('.page-wrap').nth(paper.resume - 1).locator('canvas').waitFor()
}

async function viewport(page, label) {
  const bounds = await page.evaluate(() => ({
    width: innerWidth, scrollX: window.scrollX, content: document.documentElement.scrollWidth,
    titlebarTop: document.querySelector('.titlebar').getBoundingClientRect().top
  }))
  assert.ok(bounds.content <= bounds.width + 1, label + ' horizontal overflow')
  assert.equal(bounds.scrollX, 0)
  assert.equal(bounds.titlebarTop, 0)
}

async function staticImage(page, name) {
  await page.locator('.rh-scroll').evaluate(node => { node.scrollTop = 0 })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await page.evaluate(() => window.cspaperTest.captureWindow())
  const data = await page.evaluate(() => window.cspaperTest.captureWindow())
  assert.ok(data.length > 10000, 'Screenshot did not capture the window')
  fs.writeFileSync(path.join(previewDir, name + '.png'), Buffer.from(data, 'base64'))
}

async function animation(app, page, deck) {
  const area = await deck.boundingBox()
  assert.ok(area)
  const crop = { x: Math.floor(area.x) - 12, y: Math.floor(area.y) - 10,
    width: Math.ceil(area.width) + 24, height: Math.ceil(area.height) + 20 }
  assert.ok(crop.x >= 0 && crop.y >= 0)
  const framesPath = path.join(runDir, 'frames')
  fs.mkdirSync(framesPath)
  await app.evaluate(async ({ BrowserWindow }, { crop, framesPath }) => {
    const window = BrowserWindow.getAllWindows()[0]
    const fs = process.getBuiltinModule('node:fs')
    const path = process.getBuiltinModule('node:path')
    const frames = []
    let last = -Infinity
    const save = image => {
      const time = performance.now()
      if (time - last < 30 || frames.length > 160) return
      last = time
      const file = path.join(framesPath, String(frames.length).padStart(3, '0') + '.jpg')
      fs.writeFileSync(file, image.toJPEG(95))
      frames.push({ time, file })
    }
    const paint = (_event, _dirty, image) => {
      if (image.getSize().width >= crop.x + crop.width && image.getSize().height >= crop.y + crop.height) save(image.crop(crop))
    }
    save(await window.webContents.capturePage(crop, { stayHidden: true, stayAwake: true }))
    window.webContents.on('paint', paint)
    globalThis.stopDeckCapture = () => {
      window.webContents.off('paint', paint)
      return frames
    }
  }, { crop, framesPath })
  let frames
  try {
    await delay(380)
    const following = await nameOf(side(deck, 'next'))
    await drag(page, deck, -168)
    await exactText(activeTitle(deck), following)
    await delay(620)
    const previous = await nameOf(side(deck, 'previous'))
    await drag(page, deck, 168)
    await exactText(activeTitle(deck), previous)
    await delay(530)
  } finally {
    frames = await app.evaluate(() => {
      const result = globalThis.stopDeckCapture()
      delete globalThis.stopDeckCapture
      return result
    })
  }
  assert.ok(frames.length >= 14, 'Too few actual animation frames: ' + frames.length)
  assert.ok(new Set(frames.map(({file}) => fs.readFileSync(file).toString('base64'))).size >= 10, 'Animation lacks distinct frames')
  const manifestFile = path.join(runDir, 'frames.json')
  fs.writeFileSync(manifestFile, JSON.stringify(frames))
  const output = path.join(previewDir, 'Paper-液态玻璃轮播-拖动.webp')
  const encoded = path.join(runDir, 'reading-deck.webp')
  execFileSync(process.env.CSPAPER_TEST_PYTHON || 'python', ['-c', [
    'import json, sys',
    'from PIL import Image',
    'with open(sys.argv[1], encoding="utf-8") as f: records = json.load(f)',
    'images = [Image.open(record["file"]).convert("RGB") for record in records]',
    'duration = [max(30, min(800, round(after["time"] - before["time"]))) for before, after in zip(records, records[1:])] + [550]',
    'images[0].save(sys.argv[2], save_all=True, append_images=images[1:], duration=duration, loop=0, quality=90, method=4, kmin=9, kmax=17)',
    'with Image.open(sys.argv[2]) as result: assert result.is_animated and result.n_frames >= 10'
  ].join('\n'), manifestFile, encoded], { windowsHide: true, stdio: 'inherit' })
  fs.copyFileSync(encoded, output)
  report('animated preview from real pointer drags', { frames: frames.length, output })
}

try {
  const [first, second, third] = samples
  await profile('wide', samples, 'light', async (app, page) => {
    await size(app, page, 1440, 900)
    const deck = carousel(page)
    assert.equal(await deck.getAttribute('data-count'), '3')
    await keyboard(page, deck, 'Home')
    await selection(deck, first, 1, 3)
    await neighbors(deck, first, [second, third])
    await side(deck, 'previous').click()
    await selection(deck, third, 3, 3)
    await keyboard(page, deck, 'Home')
    await selection(deck, first, 1, 3)
    const clicked = await nameOf(side(deck, 'next'))
    await side(deck, 'next').click()
    assert.equal(clicked, second.title)
    await selection(deck, second, 2, 3)
    await keyboard(page, deck, 'ArrowLeft')
    await selection(deck, first, 1, 3)
    await drag(page, deck, -165)
    await selection(deck, second, 2, 3)
    await neighbors(deck, second, [first, third])
    await deck.getByRole('button', { name: '切换到《' + first.title + '》', exact: true }).click()
    await selection(deck, first, 1, 3)
    await deck.getByRole('button', { name: '上一份文献', exact: true }).click()
    await selection(deck, third, 3, 3)
    await deck.getByRole('button', { name: '下一份文献', exact: true }).click()
    await selection(deck, first, 1, 3)
    await keyboard(page, deck, 'End')
    await selection(deck, third, 3, 3)
    await keyboard(page, deck, 'Home')
    await selection(deck, first, 1, 3)
    await viewport(page, 'wide')
    await resume(page, deck, first)
    report('wide light: side click, keyboard, drag, different PDFs, native reader resume')
  })
  await profile('narrow', samples, 'dark', async (app, page) => {
    await size(app, page, 1080, 680)
    const deck = carousel(page)
    await keyboard(page, deck, 'Home')
    await neighbors(deck, first, [second, third])
    await side(deck, 'next').click()
    await selection(deck, second, 2, 3)
    await viewport(page, 'narrow dark')
    await page.emulateMedia({ reducedMotion: reduced })
    assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true)
    await keyboard(page, deck, 'Home')
    await selection(deck, first, 1, 3)
    const motion = await deck.locator('.reading-deck, .reading-sheet, .reading-side-card').evaluateAll(nodes => nodes.flatMap(node => {
      const style = getComputedStyle(node)
      return [style.animationDuration, style.transitionDuration].flatMap(value => value.split(',').map(part =>
        Number.parseFloat(part) * (part.trim().endsWith('ms') ? 1 : 1000)))
    }))
    assert.ok(motion.every(milliseconds => milliseconds <= 50), 'Reduced motion left a prolonged deck animation: ' + motion)
    assert.equal(await deck.evaluate(node => node.getAnimations({ subtree: true })
      .filter(animation => animation.playState === 'running' && Number(animation.effect?.getTiming().duration) > 50).length), 0)
    await side(deck, 'next').click()
    await selection(deck, second, 2, 3)
    await keyboard(page, deck, 'Home')
    await selection(deck, first, 1, 3)
    await drag(page, deck, -138)
    await selection(deck, second, 2, 3)
    await resume(page, deck, second)
    report('narrow dark: recognizable side cards, click, reduced motion and end-page resume')
  })
  await profile('two', [first, second], 'light', async (app, page) => {
    await size(app, page, 1080, 680)
    const deck = carousel(page)
    await selection(deck, first, 1, 2)
    await neighbors(deck, first, [second])
    await sides(deck).click()
    await selection(deck, second, 2, 2)
    await neighbors(deck, second, [first])
    report('two papers: only one side card for the other paper')
  })
  await profile('one', [first], 'light', async (app, page) => {
    await size(app, page, 1080, 680)
    const deck = carousel(page)
    await selection(deck, first, 1, 1)
    assert.equal(await sides(deck).count(), 0)
    assert.equal(await deck.getByRole('button', { name: /上一份文献|下一份文献/ }).count(), 0)
    await keyboard(page, deck, 'ArrowRight')
    await selection(deck, first, 1, 1)
    report('single paper: correct page, no neighbors or navigation')
  })
  await profile('empty', [], 'light', async (app, page) => {
    await size(app, page, 1080, 680)
    const deck = page.getByRole('region', { name: '内置示例文献', exact: true })
    const libraryRows = () => page.evaluate(() => window.api.listPapers())
    assert.equal(await deck.getAttribute('data-count'), '3')
    assert.equal((await libraryRows()).length, 0)
    await deck.getByText(/内置示例/).first().waitFor()
    const firstTitle = await activeTitle(deck).innerText()
    const secondTitle = await nameOf(side(deck, 'next'))
    assert.notEqual(firstTitle, secondTitle)
    await side(deck, 'next').click()
    await exactText(activeTitle(deck), secondTitle)
    assert.equal(normalize(await currentIndex(deck).innerText()), '2/3')
    assert.equal((await libraryRows()).length, 0, 'Browsing examples must not import any paper')
    assert.ok(manifest.some(paper => paper.title === secondTitle), 'Example title must match the built-in manifest')
    const button = deck.getByRole('button', { name: '试读示例《' + secondTitle + '》', exact: true })
    await button.click()
    const viewer = page.locator('.reader-surface:not(.pane-hidden)')
    await viewer.locator('.page-ind').filter({ hasText: /^1\s*\/\s*\d+$/ }).waitFor()
    const rows = await libraryRows()
    assert.equal(rows.length, 1, 'Choosing an example must import only that paper')
    assert.equal(await viewer.locator('.viewer-toolbar .slug').getAttribute('title'), rows[0].title)
    assert.equal(secondTitle, rows[0].title)
    report('empty library: three marked examples, browsing without writes, one chosen PDF imported and opened')
  })
  if (previews) {
    fs.mkdirSync(previewDir, { recursive: true })
    const localized = [
      { ...first, title: '证据整理与综合：可复现的文献综述流程', venue: 'CSPAPER 内置示例 · 中文题名', authors: '', doi: '' },
      { ...second, title: '科研中的专注阅读、笔记与间隔复习', venue: 'CSPAPER 内置示例 · 中文题名', authors: '', doi: '' }
    ]
    const oa = process.env.CSPAPER_DECK_OA_PDF
    localized.push(oa ? await withPages({
      slug: '2016-deep-residual-learning', title: 'Deep Residual Learning for Image Recognition',
      venue: 'CVPR', year: 2016, authors: 'Kaiming He, Xiangyu Zhang, Shaoqing Ren, Jian Sun', doi: '10.1109/CVPR.2016.90'
    }, path.resolve(oa), 1) : { ...third, venue: 'CSPAPER 内置示例', authors: '', doi: '' })
    for (const theme of ['light', 'dark']) {
      await profile('preview-' + theme, localized, theme, async (app, page) => {
        await size(app, page, theme === 'light' ? 1440 : 1080, theme === 'light' ? 900 : 680)
        await page.evaluate(async () => {
          const papers = await window.api.listPapers()
          const collection = await window.api.collectionsCreate('文献综述与证据整理')
          for (const paper of papers.filter(paper => paper.slug.startsWith('2023-') || paper.slug.startsWith('2024-'))) {
            await window.api.collectionsTogglePaper(paper.id, collection, true)
          }
          await window.api.standaloneNotesSave(null, '为每条论断保留原文定位',
            '记录文献题名、原文页码和摘录。整理证据时，回到方法或结果段检查论断是否准确。')
          window.dispatchEvent(new Event('cspaper:notes-changed'))
        })
        await page.getByRole('button', { name: /为每条论断保留原文定位/ }).waitFor()
        const deck = carousel(page)
        const preview = deck.locator('.reading-sheet-preview .card-thumb img')
        if (theme === 'light') {
          // Let the real PDF decoder render each resume page before recording transitions.
          for (const paper of localized.slice(1)) {
            await deck.getByRole('button', { name: '切换到《' + paper.title + '》', exact: true }).click()
            await exactText(activeTitle(deck), paper.title)
            await preview.waitFor()
          }
        }
        await keyboard(page, deck, 'Home')
        await selection(deck, localized[0], 1, 3)
        await neighbors(deck, localized[0], localized.slice(1))
        await preview.waitFor()
        await deck.evaluate(node => Promise.all(node.getAnimations({ subtree: true })
          .filter(animation => animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime))
          .map(animation => animation.finished.catch(() => {}))))
        await page.evaluate(() => document.activeElement?.blur())
        await staticImage(page, theme === 'light' ? 'Paper-液态玻璃轮播' : 'Paper-液态玻璃轮播-暗色窄窗')
        if (theme === 'light') await animation(app, page, deck)
      })
    }
  }
} finally {
  fs.writeFileSync(path.join(runDir, 'results.json'), JSON.stringify(testLog, null, 2))
}
