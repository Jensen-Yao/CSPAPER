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
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.cspack': 'application/octet-stream', '.png': 'image/png' }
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
const tool = async label => {
  await page.getByRole('button',{name:'工具',exact:true}).click()
  await page.getByRole('dialog').getByRole('button',{name:label,exact:true}).click()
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
check('T-m1b 首次打开尚无继续阅读', (await page.locator('.continue').count()) === 0 && (await page.locator('.stat').innerText()).includes('6 篇文献'))
const localFaces=await page.evaluate(async()=>{
  const roles=[['400 14px "CSPaper Mobile Sans"','文献'],['650 16px "CSPaper Mobile Song"','研究'],['400 14px "CSPaper Mobile Kai"','摘句'],['600 14px "CSPaper Mobile Times"','Paper']]
  return Promise.all(roles.map(async([font,sample])=>(await document.fonts.load(font,sample)).some(face=>face.status==='loaded')))
})
check('T-m1c 本地思源可变字体、宋体、楷体和 Times 字体均可用',localFaces.every(Boolean),JSON.stringify(localFaces))
check('T-m1d 界面菜单和文献标题采用各自字族',await page.evaluate(()=>getComputedStyle(document.body).fontFamily.includes('CSPaper Mobile Sans')&&
  getComputedStyle(document.querySelector('.paper .t')).fontFamily.includes('CSPaper Mobile Song')))

await page.locator('.paper').first().click()
let canvasOk = true
try { await page.waitForSelector('#pages canvas[data-rendered="true"]', { timeout: 40000 }) } catch { canvasOk = false }
await page.waitForTimeout(2500)
const canvases = await page.locator('#pages canvas').count()
check('T-m2 PDF 渲染', canvasOk && canvases >= 1, `${canvases} pages`)
const aligned = await page.evaluate(() => {
  const canvas=document.querySelector('.pg canvas[data-rendered="true"]')
  const span=document.querySelector('.pg .tl span')
  if(!canvas||!span)return false
  const data=canvas.getContext('2d').getImageData(0,0,canvas.width,Math.floor(canvas.height*.12))
  let first
  for(let y=0;y<data.height&&first===undefined;y++){
    for(let x=0;x<data.width;x++){
      const i=(y*data.width+x)*4
      if(data.data[i]<100&&data.data[i+1]<100&&data.data[i+2]<100&&data.data[i+3]>200){first={x,y};break}
    }
  }
  if(!first)return false
  const rendered=canvas.getBoundingClientRect(), selectable=span.getBoundingClientRect()
  const left=rendered.left+first.x*rendered.width/canvas.width
  const top=rendered.top+first.y*rendered.height/canvas.height
  return Math.abs(left-selectable.left)<8&&Math.abs(top-selectable.top)<9
})
check('T-m2a 划词层与 PDF 字形对齐',aligned)
await page.screenshot({ path: path.join(shotDir, 'mobile-reader.png') })

const statusText = await page.evaluate(() => document.getElementById('statusBtn').textContent.trim())
check('T-m2b 打开不改显式阅读状态', statusText === '未读', statusText)
await page.locator('#statusBtn').click()
await page.getByRole('dialog').getByRole('button',{name:'在读',exact:true}).click()

// 翻页 → 进度持久化
await page.locator('#nextBtn').click()
await page.waitForTimeout(400)
await page.locator('#nextBtn').click()
await page.waitForTimeout(600)
const navInfo = await page.evaluate(() => document.getElementById('navInfo').textContent)
check('T-m2c 页码导航条', navInfo.includes('3 / 3'), navInfo)

// 全文对照
await tool('对照翻译')
let bilingualOk = true
try {
  await page.waitForFunction(() => {
    const elements = [...document.querySelectorAll('.bil .dst')]
    return elements.length >= 1 && elements.some((element) => (element.textContent ?? '').trim().length > 4)
  }, null, { timeout: 20000 })
} catch { bilingualOk = false }
check('T-m3 全文对照翻译', bilingualOk)

// AI 面板
await tool('关闭对照翻译')
await tool('AI 精读')
await page.waitForTimeout(400)
const aiText = await page.evaluate(() => [...document.querySelectorAll('.sheet')].map((element) => element.innerText).join(' | '))
check('T-m4 AI 问答面板', aiText.includes('未配置') || aiText.includes('AI 问答'), aiText.slice(0, 80))
await page.screenshot({ path: path.join(shotDir, 'mobile-ai.png') })
await page.keyboard.press('Escape')
check('T-m4b Escape 关闭弹层', (await page.locator('.sheet').count())===0)

// 返回文库 → 阅读进度已保存
await page.locator('#backBtn').click()
await page.waitForTimeout(400)
const progressBadge = await page.locator('.paper').first().locator('.badge').filter({ hasText: 'p.3' }).count()
check('T-m5 阅读进度保存', progressBadge >= 1, String(progressBadge))
check('T-m5b 继续阅读入口与页码', await page.locator('.continue').count()===1 && (await page.locator('.continue').innerText()).includes('第 3 页'))

// 状态筛选
await page.locator('#statusChips .chip').filter({ hasText: '在读' }).click()
await page.waitForTimeout(300)
const readingCards = await page.locator('.paper').count()
check('T-m6 状态筛选', readingCards >= 1 && readingCards < cards, `${readingCards}/${cards}`)
await page.locator('#statusChips .chip').filter({ hasText: '全部' }).click()
await page.waitForTimeout(200)

// 重新打开第一篇 → 恢复到第 3 页
await page.locator('.paper').first().click()
await page.waitForTimeout(2500)
const restored = await page.evaluate(() => document.getElementById('navInfo').textContent)
check('T-m7 进度恢复', restored.includes('3 / 3'), restored)

const reflow=await page.locator('#pages').evaluate(async host=>{
  const oldTop=host.scrollTop
  const oldHeight=host.clientHeight
  host.style.flex='none'
  host.style.height=(oldHeight-3)+'px'
  host.scrollTop=oldTop
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
  host.dispatchEvent(new Event('scroll'))
  const last=host.querySelector('.pg:last-child')
  return {nav:document.querySelector('#navInfo').textContent, gap:host.scrollHeight-host.clientHeight-host.scrollTop,
    lastFullyVisible:last.offsetTop>=host.scrollTop&&last.offsetTop+last.offsetHeight<=host.scrollTop+host.clientHeight+1}
})
check('T-m7b 最后一页铺满时，3px 高度变化保留续读页',reflow.nav==='3 / 3'&&reflow.gap>=2&&reflow.lastFullyVisible,JSON.stringify(reflow))
const readerBox=await page.locator('#pages').boundingBox()
await page.mouse.move(readerBox.x+readerBox.width/2,readerBox.y+readerBox.height/2)
await page.mouse.wheel(0,-360)
await page.waitForFunction(()=>document.querySelector('#navInfo').textContent==='2 / 3')
check('T-m7c 手动上滚仍可离开恢复页',await page.locator('#navInfo').innerText()==='2 / 3')
await page.locator('#pages').evaluate(host=>{host.style.removeProperty('flex');host.style.removeProperty('height')})
await page.locator('#nextBtn').click()
await page.waitForFunction(()=>document.querySelector('#navInfo').textContent==='3 / 3')

// 缩略图
await tool('缩略图')
await page.waitForTimeout(1200)
const thumbs = await page.locator('.thumb').count()
check('T-m8 缩略图', thumbs >= 3, String(thumbs))
await page.getByRole('button',{name:'关闭',exact:true}).click()

// 文内搜索
await page.locator('#searchBtn').click()
await page.waitForTimeout(800)
await page.fill('#docQ', 'offline rendering')
await page.waitForTimeout(600)
const results = await page.locator('.search-result').count()
check('T-m9 文内搜索', results >= 1, String(results))
await page.getByRole('button',{name:'关闭',exact:true}).click()

// 笔记
await page.locator('#notesBtn').click()
await page.waitForTimeout(300)
await page.fill('#noteTa', 'MOBILE-NOTE-REGRESSION')
await page.keyboard.press('Escape')
await page.locator('#notesBtn').click()
check('T-m10b 关闭并重新打开保留草稿', (await page.locator('#noteTa').inputValue())==='MOBILE-NOTE-REGRESSION')
await page.locator('#noteSave').click()
await page.waitForTimeout(300)
const noteSaved = await page.evaluate(() => JSON.parse(localStorage.getItem('cspaper.mobile.v2')).notes['mobile-fixture-01'])
check('T-m10 笔记保存', noteSaved === 'MOBILE-NOTE-REGRESSION', String(noteSaved))

// 专注计时面板
await tool('专注')
await page.waitForTimeout(300)
const focusOk = await page.evaluate(() => {
  const s = document.querySelector('.sheet')
  return !!(s && s.textContent.includes('阅读专注') && s.querySelector('.focus-ring'))
})
check('T-m11 专注计时面板', focusOk)
await page.getByRole('button',{name:'关闭',exact:true}).click()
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

await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller))
await context.setOffline(true)
try {
  await page.reload()
  await page.locator('.paper').first().click()
  await page.locator('canvas[data-rendered="true"]').first().waitFor()
  check('T-m12c 离线刷新仍恢复文献库、字体和 PDF 资源',await page.evaluate(async()=>
    (await document.fonts.load('600 14px "CSPaper Mobile Song"','研究')).some(face=>face.status==='loaded')&&document.querySelector('#navInfo').textContent.includes('3 / 3')))
  await page.locator('#backBtn').click()
} finally { await context.setOffline(false) }

await page.locator('#fileInput').setInputFiles({name:'bad.cspack',mimeType:'application/octet-stream',buffer:Buffer.from('broken archive')})
await page.getByRole('status').filter({hasText:'读取数据包失败'}).waitFor()
await page.locator('.paper').first().click()
await page.locator('canvas[data-rendered="true"]').first().waitFor()
check('T-m13 导入损坏的包保留原 PDF', (await page.locator('canvas[data-rendered="true"]').count())>0)
await page.locator('#backBtn').click()
const downloadReady=page.waitForEvent('download')
await page.locator('#exportBtn').click()
const download=await downloadReady
const exported=JSON.parse(fs.readFileSync(await download.path(),'utf8'))
check('T-m14 文件导出含实际笔记及进度',exported.notes.some(note=>note.text==='MOBILE-NOTE-REGRESSION')&&exported.progress.some(entry=>entry.page===3))
const workspaceA=createSamplePack({workspaceId:'ws_fixture-a',highlights:[{id:'desktop-1',paperId:'1',slug:'mobile-fixture-01',page:3,text:'研究摘句 · Desktop highlight',rects:[{x:.1,y:.15,w:.3,h:.02}],color:'yellow'}]})
page.once('dialog', dialog=>dialog.accept())
await page.locator('#fileInput').setInputFiles({name:'workspace-a.cspack',mimeType:'application/octet-stream',buffer:workspaceA})
await page.waitForFunction(()=>JSON.parse(localStorage.getItem('cspaper.mobile.library.ws_fixture-a'))?.notes['1'])
await page.locator('.paper').first().click()
await page.locator('canvas[data-rendered="true"]').first().waitFor()
await tool('标注')
check('T-m14b 旧包笔记迁入指定工作区且桌面标注可见', (await page.getByRole('dialog').innerText()).includes('Desktop highlight'))
check('T-m14d 摘句文字使用楷体与 Times 字族',await page.getByText('研究摘句 · Desktop highlight',{exact:true}).evaluate(node=>{
  const family=getComputedStyle(node).fontFamily
  return family.includes('CSPaper Mobile Kai')&&family.includes('CSPaper Mobile Times')
}))
await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click()
await page.locator('#backBtn').click()
await page.locator('#fileInput').setInputFiles({name:'workspace-b.cspack',mimeType:'application/octet-stream',buffer:createSamplePack({workspaceId:'ws_fixture-b'})})
await page.locator('.paper').filter({hasText:'Mobile fixture paper 01'}).waitFor()
await page.locator('.paper').first().click()
await page.locator('#notesBtn').click()
check('T-m14c 同一论文的另一工作区保持自己的记录', (await page.locator('#noteTa').inputValue())==='')
await page.keyboard.press('Escape')
await page.locator('#backBtn').click()
page.once('dialog', dialog=>dialog.accept())
await page.locator('#settingsBtn').click()
await page.locator('#stForget').click()
await page.getByRole('heading',{name:'把文献库装进手机'}).waitFor()
check('T-m15 清包后恢复导入指引',await page.getByRole('button',{name:'选择 .cspack 文件'}).count()===1)
check('T-m16 默认蓝白主题',await page.locator('html').getAttribute('data-theme')==='light'&&await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())==='#1461d4')
await page.locator('#settingsBtn').click()
await page.locator('#stAppearance').selectOption('dark')
await page.locator('#stSave').click()
await page.reload()
await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
check('T-m16b 深色主题可选且重启保留',await page.locator('html').getAttribute('data-theme')==='dark')
await page.emulateMedia({reducedMotion:'reduce'})
check('T-m16c 减少动效时关闭平滑滚动',await page.evaluate(()=>getComputedStyle(document.documentElement).scrollBehavior)==='auto')

console.log('console errors:', errors.length ? errors.slice(0, 4) : '无')
if (errors.length) failures.push('renderer errors')
await browser.close()
server.close()
if (failures.length) {
  console.error(`MOBILE_TEST_FAILED: ${failures.join(', ')}`)
  process.exit(1)
}
