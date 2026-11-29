// 移动端 Web 真浏览器实测（Edge 无头）：内存生成 cspack → 打开论文 → pdf.js 渲染 → 新功能回归。
// 覆盖：卡片列表、PDF 渲染、阅读状态、全文对照、AI 面板、
//       IndexedDB 数据包持久化（重启恢复）、阅读进度恢复、状态筛选、缩略图、文内搜索、笔记、专注计时。
import { chromium } from 'playwright-core'
import http from 'node:http'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { createSamplePack } from './make-mobile-fixture.mjs'

const MOBILE_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'mobile')
const FIXTURE_PACK = createSamplePack()
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.cspack': 'application/octet-stream', '.png': 'image/png' }
const server = http.createServer((req, res) => {
  if (req.url?.split('?')[0] === '/__fixture.cspack') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': FIXTURE_PACK.length })
    return res.end(FIXTURE_PACK)
  }
  let p = decodeURIComponent(req.url.split('?')[0])
  if (p === '/') p = '/index.html'
  const file = path.join(MOBILE_DIR, p)
  try {
    const data = fs.readFileSync(file)
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' })
    res.end(data)
  } catch {
    res.writeHead(404); res.end('not found')
  }
})
await new Promise((resolve) => server.listen(8123, '127.0.0.1', resolve))

const browser = await chromium.launch({ channel: 'msedge', headless: true })
const context = await browser.newContext({ viewport: { width: 420, height: 860 } })
const page = await context.newPage()
const shotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cspaper-mobile-'))
const errors = []
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${name}: ${ok ? 'PASS' : 'FAIL'}${ok || !detail ? '' : ` (${detail})`}`)
  if (!ok) failures.push(name)
}
page.on('pageerror', (error) => errors.push('pageerror: ' + String(error).slice(0, 200)))
page.on('console', (message) => { if (message.type() === 'error') errors.push('console: ' + message.text().slice(0, 200)) })

// 免费翻译通道固定响应，避免公共接口抖动
await page.route(/https:\/\/translate\.googleapis\.com\/.*/, async route => {
  const body = JSON.stringify([[['移动端对照翻译回归结果。', null, null, null]], null, 'en'])
  await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body })
})
await page.route(/https:\/\/api\.mymemory\.translated\.net\/.*/, async route => {
  await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ responseData: { translatedText: '移动端对照翻译回归结果。' } }) })
})

// 首次加载（带 ?pack=），IndexedDB 会持久化
await page.goto('http://127.0.0.1:8123/?pack=__fixture.cspack')
await page.waitForTimeout(5000)
const cards = await page.locator('.paper').count()
check('T-m1 卡片列表', cards >= 6, String(cards))
check('T-m1b 继续阅读卡与统计条', (await page.locator('.continue').count()) >= 0 && (await page.locator('.stat').count()) >= 5)

await page.locator('.paper').first().click()
let canvasOk = true
try { await page.waitForSelector('#pages canvas', { timeout: 40000 }) } catch { canvasOk = false }
await page.waitForTimeout(2500)
const canvases = await page.locator('#pages canvas').count()
check('T-m2 PDF 渲染', canvasOk && canvases >= 3, `${canvases} pages`)
await page.screenshot({ path: path.join(shotDir, 'mobile-reader.png') })

const statusText = await page.evaluate(() => document.getElementById('statusBtn').textContent.trim())
check('T-m2b 阅读状态', statusText === '在读', statusText)

// 翻页 → 进度持久化
await page.locator('#nextBtn').click()
await page.waitForTimeout(400)
await page.locator('#nextBtn').click()
await page.waitForTimeout(600)
const navInfo = await page.evaluate(() => document.getElementById('navInfo').textContent)
check('T-m2c 页码导航条', navInfo.includes('3 / 3'), navInfo)

// 全文对照
await page.locator('#bilBtn').click()
let bilingualOk = true
try {
  await page.waitForFunction(() => {
    const elements = [...document.querySelectorAll('.bil .dst')]
    return elements.length >= 1 && elements.some((element) => (element.textContent ?? '').trim().length > 4)
  }, null, { timeout: 20000 })
} catch { bilingualOk = false }
check('T-m3 全文对照翻译', bilingualOk)

// AI 面板
await page.evaluate(() => document.getElementById('aiBtn').click())
await page.waitForTimeout(400)
const aiText = await page.evaluate(() => [...document.querySelectorAll('.sheet')].map((element) => element.innerText).join(' | '))
check('T-m4 AI 问答面板', aiText.includes('未配置') || aiText.includes('AI 问答'), aiText.slice(0, 80))
await page.keyboard.press('Escape')
await page.evaluate(() => document.querySelectorAll('.sheet').forEach(s => s.remove()))
await page.screenshot({ path: path.join(shotDir, 'mobile-ai.png') })

// 返回文库 → 阅读进度已保存
await page.locator('#backBtn').click()
await page.waitForTimeout(400)
const progressBadge = await page.locator('.paper').first().locator('.badge').filter({ hasText: 'p.3' }).count()
check('T-m5 阅读进度保存', progressBadge >= 1, String(progressBadge))

// 状态筛选
await page.locator('#statusChips .chip').filter({ hasText: '在读' }).click()
await page.waitForTimeout(300)
const readingCards = await page.locator('.paper').count()
check('T-m6 状态筛选', readingCards >= 1 && readingCards < cards, `${readingCards}/${cards}`)
await page.locator('#statusChips .chip').filter({ hasText: '全部' }).click()
await page.waitForTimeout(200)

// 重新打开第一篇 → 恢复到第 3 页
await page.locator('#statusChips .chip').filter({ hasText: '全部' }).click()
await page.waitForTimeout(200)
await page.locator('.paper').first().click()
await page.waitForTimeout(2500)
const restored = await page.evaluate(() => document.getElementById('navInfo').textContent)
check('T-m7 进度恢复', restored.includes('3 / 3'), restored)

// 缩略图
await page.locator('#thumbsBtn').click()
await page.waitForTimeout(1200)
const thumbs = await page.locator('.thumb').count()
check('T-m8 缩略图', thumbs >= 3, String(thumbs))
await page.evaluate(() => document.querySelectorAll('.sheet').forEach(s => s.remove()))

// 文内搜索
await page.locator('#searchBtn').click()
await page.waitForTimeout(800)
await page.fill('#docQ', 'offline rendering')
await page.waitForTimeout(600)
const results = await page.locator('.search-result').count()
check('T-m9 文内搜索', results >= 1, String(results))
await page.evaluate(() => document.querySelectorAll('.sheet').forEach(s => s.remove()))

// 笔记
await page.locator('#notesBtn').click()
await page.waitForTimeout(300)
await page.fill('#noteTa', 'MOBILE-NOTE-REGRESSION')
await page.locator('#noteSave').click()
await page.waitForTimeout(300)
const noteSaved = await page.evaluate(() => JSON.parse(localStorage.getItem('cspaper.mobile.v2')).notes['mobile-fixture-01'])
check('T-m10 笔记保存', noteSaved === 'MOBILE-NOTE-REGRESSION', String(noteSaved))

// 专注计时面板
await page.locator('#focusBtn').click()
await page.waitForTimeout(300)
const focusOk = await page.evaluate(() => {
  const s = document.querySelector('.sheet')
  return !!(s && s.textContent.includes('阅读专注') && s.querySelector('.focus-ring'))
})
check('T-m11 专注计时面板', focusOk)
await page.evaluate(() => document.querySelectorAll('.sheet').forEach(s => s.remove()))
await page.locator('#backBtn').click()
await page.waitForTimeout(300)

// 重启恢复：重新打开页面（不带 ?pack=），IndexedDB 里的数据包自动恢复
await page.goto('http://127.0.0.1:8123/')
await page.waitForTimeout(3000)
const restoredCards = await page.locator('.paper').count()
check('T-m12 数据包持久化（重启恢复）', restoredCards >= 6, String(restoredCards))
const restoredProgress = await page.locator('.paper').first().locator('.badge').filter({ hasText: 'p.3' }).count()
check('T-m12b 重启后进度仍在', restoredProgress >= 1, String(restoredProgress))
await page.screenshot({ path: path.join(shotDir, 'mobile-persisted.png') })

console.log('console errors:', errors.length ? errors.slice(0, 4) : '无')
if (errors.length) failures.push('renderer errors')
await browser.close()
server.close()
if (failures.length) {
  console.error(`MOBILE_TEST_FAILED: ${failures.join(', ')}`)
  process.exit(1)
}
