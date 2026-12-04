// 移动端程序化视觉审阅：溢出 / 出屏 / 点击目标 / 文字截断 / 安全区 / 对比度 / 弹层高度 / 暗色模式
import { chromium } from 'playwright-core'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSamplePack } from './make-mobile-fixture.mjs'

const MOBILE_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'mobile')
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'cspaper-mobile-visual-'))
const PACK = createSamplePack()
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.cspack': 'application/octet-stream' }
const server = http.createServer((req, res) => {
  if (req.url?.split('?')[0] === '/__fixture.cspack') { res.writeHead(200, { 'Content-Type': MIME['.cspack'] }); return res.end(PACK) }
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html'
  try { const data = fs.readFileSync(path.join(MOBILE_DIR, p)); res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' }); res.end(data) } catch { res.writeHead(404); res.end() }
})
await new Promise(r => server.listen(8124, '127.0.0.1', r))
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const findings = []
const add = (sev, scope, msg) => findings.push({ sev, scope, msg })

// 在页面内执行的审阅函数：返回所有可见元素的几何问题
const AUDIT = () => {
  const vw = innerWidth, vh = innerHeight
  const out = []
  const visible = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0' }
  const label = el => (el.id ? '#' + el.id : el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : el.tagName.toLowerCase()) + (el.textContent ? ' "' + el.textContent.trim().slice(0, 18) + '"' : '')
  if (document.documentElement.scrollWidth > vw + 1) out.push({ kind: 'hscroll', msg: `页面横向溢出 scrollWidth=${document.documentElement.scrollWidth} > ${vw}` })
  for (const el of document.body.querySelectorAll('*')) {
    if (!visible(el)) continue
    if (el.closest('.tl') || el.closest('#hlbar') || el.closest('.toast') || el.closest('#statusChips') !== null && el.id!=='statusChips') continue
    const r = el.getBoundingClientRect()
    const inSheet = !!el.closest('.sheet')
    const inHlbar = !!el.closest('#hlbar')
    if (!inSheet && !inHlbar && (r.right > vw + 2 || r.left < -2)) {
      // 固定定位的弹层/浮条允许贴边，这里只报真正出屏的内容
      const cs = getComputedStyle(el)
      if (cs.position !== 'fixed' || r.right > vw + 2) out.push({ kind: 'offscreen', msg: `${label(el)} 出屏 left=${Math.round(r.left)} right=${Math.round(r.right)} (vw=${vw})` })
    }
    if (el.matches('button:not(.chip),.btn,.paper,.thumb,.search-result,.hl-item') && !inSheet) {
      if (r.height < 40 && !el.classList.contains('x')) out.push({ kind: 'tap', msg: `${label(el)} 点击目标过小 ${Math.round(r.width)}×${Math.round(r.height)}` })
    }
    if (el.matches('.chip,.cat') && !inSheet && r.height < 36) out.push({ kind: 'tap', msg: `${label(el)} 点击目标过小 ${Math.round(r.width)}×${Math.round(r.height)}` })
    const cs = getComputedStyle(el)
    if (cs.overflow === 'hidden' && cs.textOverflow !== 'ellipsis' && el.children.length === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 2)
      out.push({ kind: 'clip', msg: `${label(el)} 文字被裁切 scrollW=${el.scrollWidth} clientW=${el.clientWidth}` })
    if (parseFloat(cs.fontSize) < 10.5 && el.textContent.trim() && el.children.length === 0) out.push({ kind: 'font', msg: `${label(el)} 字号过小 ${cs.fontSize}` })
  }
  // 底部导航与最后内容重叠
  const nav = document.getElementById('navBar'); const pages = document.getElementById('pages')
  if (nav && nav.classList.contains('show') && pages) {
    pages.scrollTop = pages.scrollHeight
    const last = [...pages.querySelectorAll('.pg')].pop()
    if (last && last.getBoundingClientRect().bottom > nav.getBoundingClientRect().top - 4) out.push({ kind: 'overlap', msg: `滚到底后最后一页仍被导航条遮挡 ${Math.round(last.getBoundingClientRect().bottom)} > ${Math.round(nav.getBoundingClientRect().top)}` })
  }
  // 安全区：顶栏在刘海下是否留白
  const header = document.querySelector('header')
  if (header) { const pt = parseFloat(getComputedStyle(header).paddingTop); if (pt < 10) out.push({ kind: 'safe', msg: `顶栏 padding-top=${pt} 可能贴刘海` }) }
  // 对比度（近似）
  const lum = c => { const m = c.match(/[\d.]+/g).map(Number); const [r, g, b] = m.length >= 3 ? m : [0, 0, 0]; const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4) }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b) }
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05) }
  const bgOf = el => { let e = el; while (e) { const bg = getComputedStyle(e).backgroundColor; if (bg && !bg.includes('rgba(0, 0, 0, 0)')) return bg; e = e.parentElement } return 'rgb(255,255,255)' }
  for (const el of document.body.querySelectorAll('.m,.badge,.sum,.pageno,.hint,.stat,.chip,#navInfo,.paper .t,.cat')) {
    if (!visible(el) || !el.textContent.trim()) continue
    const cr = ratio(getComputedStyle(el).color, bgOf(el))
    if (cr < 4.2) out.push({ kind: 'contrast', msg: `${label(el)} 对比度 ${cr.toFixed(1)}:1 (${getComputedStyle(el).color} on ${bgOf(el)})` })
  }
  return out
}

async function audit(page, scope) {
  const issues = await page.evaluate(AUDIT)
  for (const i of issues) add(i.kind === 'contrast' || i.kind === 'font' ? 'low' : 'high', scope, i.msg)
}

const viewports = [[420, 860], [360, 740]]
for (const [w, h] of viewports) {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme })
    await ctx.addInitScript(mode=>localStorage.setItem('cspaper.mobile.appearance',mode),scheme)
    const page = await ctx.newPage()
    await page.goto('http://127.0.0.1:8124/?pack=__fixture.cspack')
    await page.waitForTimeout(3500)
    await audit(page, `library ${w}x${h} ${scheme}`)
    await page.screenshot({ path: path.join(OUT, `library-${w}-${scheme}.png`) })
    {
      // 筛选 + 排序
      await page.locator('#statusChips .chip').nth(1).click(); await page.waitForTimeout(200)
      await audit(page, `library-filter ${scheme}`)
      // 打开论文
      await page.locator('.paper').first().click()
      await page.waitForSelector('#pages canvas[data-rendered="true"]', { timeout: 30000 })
      await audit(page, `reader ${scheme}`)
      await page.screenshot({ path: path.join(OUT, `reader-${w}-${scheme}.png`) })
      // 各弹层
      for (const [label, name, inTools] of [['目录', 'toc'], ['缩略图', 'thumbs', true], ['搜索', 'search'], ['笔记', 'notes'], ['标注', 'highlights', true], ['专注', 'focus', true], ['AI 精读', 'ai', true]]) {
        if (inTools) await page.getByRole('button',{name:'工具',exact:true}).click()
        const scope=inTools?page.getByRole('dialog'):page.locator('#reader')
        await scope.getByRole('button',{name:label,exact:true}).click(); await page.getByRole('dialog').waitFor()
        const sh = await page.evaluate(() => { const s = document.querySelector('.sheet'); if (!s) return null; const r = s.getBoundingClientRect(); return { top: Math.round(r.top), h: Math.round(r.height), vh: innerHeight, scrollH: s.scrollHeight, clientH: s.clientHeight } })
        if (!sh) add('high', `sheet ${name}`, '弹层未打开')
        else if (sh.top < 0) add('high', `sheet ${name}`, `弹层超出顶部 top=${sh.top}`)
        if (sh && sh.scrollH > sh.clientH + 2 && name !== 'toc') { /* 可滚动，可接受 */ }
        await audit(page, `sheet ${name} ${scheme}`)
        await page.screenshot({ path: path.join(OUT, `sheet-${name}-${w}-${scheme}.png`) })
        await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click()
      }
      // 设置弹层
      await page.getByRole('button',{name:'返回文献库'}).click()
      await page.getByRole('button',{name:'设置',exact:true}).click()
      await audit(page, `sheet settings ${scheme}`)
      await page.screenshot({ path: path.join(OUT, `sheet-settings-${w}-${scheme}.png`) })
      await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click()
    }
    await ctx.close()
  }
}
await browser.close(); server.close()
const high = findings.filter(f => f.sev === 'high'), low = findings.filter(f => f.sev === 'low')
console.log(JSON.stringify({ total: findings.length, high: high.length, low: low.length }, null, 0))
for (const f of high) console.log(`[HIGH] ${f.scope}: ${f.msg}`)
for (const f of low.slice(0, 40)) console.log(`[low ] ${f.scope}: ${f.msg}`)
fs.writeFileSync(path.join(OUT, 'findings.json'), JSON.stringify(findings, null, 2))
console.log('SCREENSHOTS='+OUT)
if(high.length)process.exitCode=1
