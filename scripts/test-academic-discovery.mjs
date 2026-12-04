import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from 'playwright-core'

const root = process.cwd()
const isolated = fs.mkdtempSync(path.join(os.tmpdir(), 'cspaper-academic-'))
const library = path.join(isolated, 'library')
const profile = path.join(isolated, 'data')
const executable = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
for (const dir of [profile, library, path.join(isolated, 'appdata')]) fs.mkdirSync(dir, { recursive: true })
const env = { ...process.env, APPDATA: path.join(isolated, 'appdata'), CSPAPER_DATA_DIR: profile, CSPAPER_E2E_BACKGROUND: '1' }

function pdf(lines) {
  const pages = [lines, ['Appendix', 'Reading fixture page two'], ['Reading fixture page three']]
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  for (const [index, page] of pages.entries()) {
    const text = page.map((line, row) => row ? '0 -20 Td (' + line + ') Tj' : 'BT /F1 11 Tf 45 740 Td (' + line + ') Tj').join('\n') + '\nET'
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+index*2)+' 0 R >>',
      '<< /Length ' + Buffer.byteLength(text) + ' >>\nstream\n' + text + '\nendstream')
  }
  let content = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(content)
    content += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'
    return offset
  })
  const xref = Buffer.byteLength(content)
  return content + 'xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n' + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Root 1 0 R /Size '+(objects.length+1)+' >>\nstartxref\n' + xref + '\n%%EOF\n'
}

const rows = { a: ['b'], b: ['d'], c: ['a', 'g'], d: [], e: ['c'], f: ['b'], g: [] }
for (const [id, refs] of Object.entries(rows)) {
  const slug = 'citation-fixture-' + id
  const dir = path.join(library, 'papers', '01-graph', slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'paper.pdf'), pdf(['Citation fixture ' + id.toUpperCase(), 'References',
    ...refs.map((target, index) => '[' + (index + 1) + '] Citation fixture ' + target.toUpperCase() + ', doi:10.9000/fixture-' + target)]))
  fs.writeFileSync(path.join(dir, slug + '.md'), '---\ntitle: "Citation fixture ' + id.toUpperCase() +
    '"\nauthors: "Fixture Author"\nyear: 2025\ndoi: "10.9000/fixture-' + id + '"\n---\n')
}
const seedFile = path.join(isolated, 'seed.cjs')
let seed = fs.readFileSync(path.join(root, 'scripts/e2e-seed.cjs'), 'utf8')
seed = seed.replace("'F:/tmp/cspaper-sample'", JSON.stringify(library)).replace("embedProvider: 'local'", "embedProvider: 'ollama', ollamaUrl: 'http://127.0.0.1:1'")
fs.writeFileSync(seedFile, seed)
execFileSync(executable, [seedFile, profile], { cwd: root, env, windowsHide: true })

const cookies = path.join(isolated, 'cookies.json')
fs.writeFileSync(cookies, JSON.stringify([
  { domain: '.cnki.net', name: 'cspaper-fixture', value: 'test-only', path: '/', secure: true, expirationDate: Math.floor(Date.now() / 1000) + 3600 },
  { domain: '.acm.org', name: 'cspaper-fixture', value: 'out-of-scope', path: '/', secure: true }
]))

const app = await electron.launch({ executablePath: executable, args: [process.env.CSPAPER_TEST_APP_ROOT||'.'], cwd: root, env })
try {
  const page = await app.firstWindow()
  const size=async(width,height)=>{
    await page.evaluate(([w,h])=>window.cspaperTest.setContentSize(w,h),[width,height])
    await page.waitForFunction(([w,h])=>window.innerWidth===w&&window.innerHeight===h,[width,height])
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false)
  }
  const shot=async name=>{
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    fs.writeFileSync(path.join(isolated,name+'.png'),Buffer.from(await page.evaluate(()=>window.cspaperTest.captureWindow()),'base64'))
  }
  await size(1500,940)
  await page.waitForFunction(async () => (await window.api.listPapers()).length >= 7)
  const evidence = await page.evaluate(async () => {
    const paper = (await window.api.listPapers()).find(item => item.doi === '10.9000/fixture-a')
    return window.api.graphCitations({ paperId: paper.id, scan: true })
  })
  const targets = Object.fromEntries(evidence.neighbors.map(item => [item.relation, item.node.doi]))
  assert.deepEqual(targets, {
    references: '10.9000/fixture-b', secondReferences: '10.9000/fixture-d',
    citedBy: '10.9000/fixture-c', secondCitedBy: '10.9000/fixture-e',
    sharedReferences: '10.9000/fixture-f', coCited: '10.9000/fixture-g'
  })
  assert.equal(evidence.neighbors.find(item => item.relation === 'references').evidence[0].page, 1)
  assert.equal(evidence.neighbors.find(item => item.relation === 'coCited').witnesses[0].doi, '10.9000/fixture-c')
  assert.ok(evidence.neighbors.every(item => item.evidence.every(edge => edge.version && edge.source === 'PDF')))
  await page.evaluate(paperId => window.dispatchEvent(new CustomEvent('cspaper:workspace-action', { detail: { kind: 'graph', paperId } })), evidence.seed.paperId)
  await page.locator('.cg-selection').filter({ hasText: 'Citation fixture A' }).waitFor()
  const sky=page.getByRole('region',{name:/引文星图/})
  assert.equal(await sky.locator('.star-point').count(),7)
  await sky.getByRole('button',{name:'放大星图'}).click()
  assert.equal(await sky.locator('.kv-zoom-value').innerText(),'120%')
  const before=await sky.locator('.star-layer').getAttribute('style')
  const box=await sky.boundingBox()
  await page.mouse.move(box.x+36,box.y+55);await page.mouse.down()
  await page.mouse.move(box.x+112,box.y+90,{steps:6});await page.mouse.up()
  assert.notEqual(await sky.locator('.star-layer').getAttribute('style'),before)
  await sky.focus();await page.keyboard.press('Home')
  assert.equal(await sky.locator('.kv-zoom-value').innerText(),'100%')
  await sky.getByRole('button',{name:/Citation fixture B/}).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('button',{name:'核查所选关系证据'}).click()
  assert.equal(await page.locator('.cg-detail').evaluate(element=>document.activeElement===element),true)
  await shot('citation-stars-wide')
  await page.locator('.cg-filters button').filter({ hasText: /^二级参考文献/ }).click()
  await page.locator('.cg-list button').filter({ hasText: 'Citation fixture D' }).click()
  await page.getByRole('button', { name: '核验 PDF 第 1 页' }).first().waitFor()
  await size(1080,760)
  await page.locator('.cg-view').evaluate(element=>{element.scrollTop=0})
  assert.ok(await sky.getByRole('button',{name:'放大星图'}).evaluate(element=>element.getBoundingClientRect().bottom<window.innerHeight-22))
  await shot('citation-stars-narrow')
  await page.getByRole('button',{name:'核验 PDF 第 1 页'}).first().click()
  await page.locator('.ref-viewer .page-ind').filter({hasText:'p.1 / 3'}).waitFor()
  await page.evaluate(paperId=>window.dispatchEvent(new CustomEvent('cspaper:workspace-action',{detail:{kind:'graph',paperId}})),evidence.seed.paperId)
  await page.locator('.cg-selection').filter({hasText:'Citation fixture A'}).waitFor()
  console.log('PASS 引文星图缩放、拖移、键盘、六类关系及跳转确切 PDF 页')

  await app.evaluate(({net})=>{
    const fetch=net.fetch.bind(net)
    net.fetch=async (url,options)=>{
      const target=new URL(String(url))
      if(target.origin==='https://api.openalex.org'&&target.pathname==='/works'){
        const filter=target.searchParams.get('filter')
        if(filter==='doi:10.9000/fixture-a')return Response.json({results:[{id:'https://openalex.org/W1001',referenced_works:['https://openalex.org/W1002'],cited_by_count:0}]})
        if(filter==='openalex_id:W1002')return Response.json({results:[{id:'https://openalex.org/W1002',display_name:'OpenAlex record without a DOI',publication_year:2022}]})
      }
      return fetch(url,options)
    }
  })
  await page.locator('.cg-filters button').filter({hasText:/^全部关系/}).click()
  await page.getByRole('button',{name:'从 OpenAlex 补充'}).click()
  await page.getByRole('status').filter({hasText:'OpenAlex 参考文献 1 / 1'}).waitFor({timeout:12000})
  const external=page.locator('.cg-list button').filter({hasText:'OpenAlex record without a DOI'})
  await external.click()
  await page.getByRole('button',{name:'保存题录',exact:true}).click()
  assert.equal(await external.getAttribute('aria-pressed'),'true')
  await external.filter({hasText:'已入库'}).waitFor()
  const persisted=await page.evaluate(paperId=>window.api.graphCitations({paperId,online:true}),evidence.seed.paperId)
  assert.ok(persisted.neighbors.find(row=>row.node.title==='OpenAlex record without a DOI')?.node.paperId)
  console.log('PASS OpenAlex 无 DOI 题录即时入库并可再次匹配')

  const seededTopics=await page.evaluate(async()=>{
    const titles=['Graph partition spectral methods','Graph partition spectral refinement','Neural attention transformer inference','Neural attention transformer compression','Optical tomography photon reconstruction','Optical tomography photon acquisition']
    await window.api.academicCollect(titles.map((title,index)=>({id:'topic-'+index,title,doi:'10.9000/topic-'+index})))
    return window.api.graphTopics()
  })
  assert.ok(seededTopics.length>=4)
  await page.locator('.kv-nav').getByRole('button',{name:'主题星系',exact:true}).click()
  const topics=page.locator('.topic-explorer')
  await topics.getByRole('button',{name:'放大星图'}).waitFor()
  assert.ok(await topics.locator('.star-point').count()>=4)
  await topics.locator('.topic-list button').first().focus();await page.keyboard.press('Enter')
  assert.ok(await topics.locator('.topic-detail .kv-panel-list button').count()>0)
  await shot('topic-stars-narrow')
  await size(1500,940)
  await shot('topic-stars-wide')
  console.log('PASS 主题列表键盘选择与簇内文献')

  const readings=await page.evaluate(async()=>{
    const papers=(await window.api.listPapers()).filter(paper=>/fixture-[ab]$/.test(paper.doi??''))
    for(const [index,paper] of papers.entries()) {
      window.api.markOpened(paper.id)
      window.api.paperLastPage(paper.id,index+2)
    }
    return papers.map((paper,index)=>({id:paper.id,title:paper.title,page:index+2}))
  })
  await page.waitForFunction(async entries=>{
    const papers=await window.api.listPapers()
    return entries.every(entry=>papers.some(paper=>paper.id===entry.id&&paper.opened_at&&paper.last_page===entry.page))
  },readings)
  await page.reload()
  await page.locator('.workspace-nav button[title="研究台"]').click()
  const reel=page.getByRole('region',{name:'最近阅读文献'})
  await reel.locator('.reading-sheet h3').waitFor()
  const selectedBefore=await reel.locator('.reading-sheet h3').innerText()
  await reel.getByRole('button',{name:'下一份文献',exact:true}).click()
  const selected=await reel.locator('.reading-sheet h3').innerText()
  assert.notEqual(selected,selectedBefore)
  await reel.getByRole('button',{name:'上一份文献',exact:true}).focus()
  await page.keyboard.press('ArrowLeft')
  assert.equal(await reel.locator('.reading-sheet h3').innerText(),selectedBefore)
  await page.keyboard.press('ArrowRight')
  const selectedPage=readings.find(item=>item.title===selected).page
  await reel.locator('.reading-sheet h3').filter({hasText:selected}).waitFor()
  await reel.locator('.reading-sheet-progress strong').filter({hasText:'第 '+selectedPage+' 页'}).waitFor()
  await page.emulateMedia({reducedMotion:'reduce'})
  assert.equal(await reel.locator('.reading-sheet').evaluate(element=>getComputedStyle(element).animationName),'none')
  await size(1080,760)
  await shot('reading-reel-narrow')
  await size(1500,940)
  await shot('reading-reel-wide')
  await reel.getByRole('button',{name:/续读/}).click()
  await page.waitForFunction(progress=>document.querySelector('.reader-surface:not(.pane-hidden) .page-ind')?.textContent.trim()===progress,selectedPage+' / 3')
  await page.getByRole('button',{name:'首页',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('.reader-surface:not(.pane-hidden) .page-ind')?.textContent.trim()==='1 / 3')
  await page.locator('.workspace-nav button[title="研究台"]').click()
  assert.equal(await reel.locator('.reading-sheet h3').innerText(),selected)
  await reel.locator('.reading-sheet-progress strong').filter({hasText:'第 1 页'}).waitFor()
  console.log('PASS 继续阅读按钮、键盘、准确页码及切回恢复当前项')

  await app.evaluate(({ dialog }, name) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [name] })
  }, cookies)
  const cookieResult = await page.evaluate(() => window.api.webSiteSession({ siteId: 'cnki', action: 'import' }))
  assert.equal(cookieResult.imported, 1)
  assert.equal(cookieResult.skipped, 1)
  const inspect = await app.evaluate(async ({ session }) => ({
    cnki: (await session.fromPartition('persist:cspaper-academic-cnki').cookies.get({})).length,
    acm: (await session.fromPartition('persist:cspaper-academic-acm').cookies.get({})).length,
    shared: (await session.fromPartition('persist:cspaper-web').cookies.get({})).length
  }))
  assert.deepEqual(inspect, { cnki: 1, acm: 0, shared: 0 })
  await app.evaluate(({ session }) => {
    session.fromPartition('persist:cspaper-academic-cnki').fetch = async () => new Response('Fixture site')
  })
  const verified = await page.evaluate(() => window.api.webSiteSession({ siteId: 'cnki', action: 'verify' }))
  assert.equal(verified.count, 1)
  assert.equal(verified.reachable, true)
  const cleared = await page.evaluate(() => window.api.webSiteSession({ siteId: 'cnki', action: 'clear' }))
  assert.equal(cleared.count, 0)
  console.log('PASS 站点 Cookie 只存入允许的会话分区且可清除')

  const collect = await page.evaluate(async () => {
    const work = { id: 'fixture', title: 'Search Result Deduplication Fixture', url: 'https://doi.org/10.9000/collected',
      snippet: 'Fixture only', source: 'crossref', providers: ['crossref'], doi: '10.9000/collected', year: 2025 }
    const first = await window.api.academicCollect([work])
    const second = await window.api.academicCollect([work])
    const project = await window.api.projectsSave({ name: '检索收藏测试' })
    if (first[0]?.paperId) await window.api.projectPapersAdd(project.id, [first[0].paperId])
    return { first, second, links: await window.api.projectPapersList(project.id) }
  })
  assert.ok(collect.first[0].paperId, collect.first[0].error)
  assert.equal(collect.second[0].existing, true)
  assert.equal(collect.second[0].paperId, collect.first[0].paperId)
  assert.deepEqual(collect.links, [collect.first[0].paperId])
  await page.locator('.workspace-nav button[title="文献浏览器"]').click()
  const homeBounds = await page.evaluate(() => ({
    visibleStage: !!document.querySelector('.ws-stage')?.getClientRects().length,
    home: document.querySelector('.ws-home')?.getBoundingClientRect().height,
    host: document.querySelector('.ws-host')?.getBoundingClientRect().height
  }))
  assert.equal(homeBounds.visibleStage, false)
  assert.ok(homeBounds.home >= homeBounds.host - 1)
  await page.getByRole('textbox', { name: '筛选学术站点' }).fill('知网')
  assert.equal(await page.locator('.ws-platform').count(), 1)
  await page.getByRole('button', { name: '管理 中国知网 会话' }).click()
  await page.getByRole('button', { name: '导入 Cookie 文件' }).waitFor()
  await shot('discovery')
  console.log('PASS 题录重复入库、项目收藏、平台卡片筛选与会话入口')

  await app.evaluate(({ net, session }) => {
    const hosts = new Set(['api.crossref.org', 'api.openalex.org'])
    const mock = original => async (url, options) => {
      const target = new URL(String(url))
      if (hosts.has(target.hostname)) {
        if (target.protocol !== 'https:' || target.pathname !== '/works' || options.credentials !== 'omit' || options.redirect !== 'manual')
          throw new Error('Unexpected academic endpoint or credentials')
      }
      if (target.hostname === 'api.crossref.org' && target.searchParams.get('query') === 'redirect fixture')
        return new Response(null, { status: 302, headers: { Location: 'https://127.0.0.1/' } })
      if (target.hostname === 'api.crossref.org') return Response.json({ message: { items: [
        { title: ['Distributed evidence aggregation fixture'], DOI: '10.9000/combined', issued: { 'date-parts': [[2025]] }, 'container-title': ['Fixture Journal'] },
        { title: ['Older independent fixture paper'], DOI: '10.9000/independent', issued: { 'date-parts': [[2023]] } }
      ] } })
      if (target.hostname === 'api.openalex.org') return Response.json({ results: [
        { display_name: 'Distributed evidence aggregation fixture', doi: 'https://doi.org/10.9000/combined', id: 'https://openalex.org/W900001', publication_year: 2025 }
      ] })
      return original(url, options)
    }
    net.fetch = mock(net.fetch.bind(net))
    session.defaultSession.fetch = mock(session.defaultSession.fetch.bind(session.defaultSession))
    session.fromPartition('persist:cspaper-web').fetch = mock(session.fromPartition('persist:cspaper-web').fetch.bind(session.fromPartition('persist:cspaper-web')))
  })
  for (const label of ['Semantic Scholar', 'arXiv', 'PubMed']) await page.getByRole('checkbox', { name: label, exact: true }).uncheck()
  await page.locator('.ws-search-input').fill('aggregation fixture')
  await page.getByRole('button', { name: '聚合检索' }).click()
  await page.locator('.ws-result, .ws-search-status[open]').first().waitFor({ timeout: 15000 })
  assert.ok(await page.locator('.ws-result').count(), await page.locator('.ws-search-status').first().textContent().catch(() => '未呈现检索结果'))
  assert.equal(await page.locator('.ws-result').count(), 2)
  const merged = page.locator('.ws-result').filter({ hasText: 'Distributed evidence aggregation fixture' })
  assert.equal(await merged.locator('.ws-result-sources .ws-src').count(), 2)
  await page.getByLabel('筛选结果年份').selectOption('2023')
  assert.equal(await page.locator('.ws-result').count(), 1)
  await page.getByRole('checkbox', { name: '选择当前结果' }).check()
  await page.getByRole('button', { name: '批量入库' }).click()
  await page.locator('.ws-collection-status').filter({ hasText: '已入库 1 篇' }).waitFor()
  await shot('academic-results')
  console.log('PASS 学术来源选择、同 DOI 合并保留来源、年份筛选与批量入库')
  const networkBoundary = await page.evaluate(async () => ({
    redirected: await window.api.academicSearch({ query: 'redirect fixture', providers: ['crossref'] }),
    genericBlocked: await window.api.webFetch({ url: 'https://127.0.0.1/' }).then(() => false, () => true)
  }))
  assert.equal(networkBoundary.redirected.hits.length, 0)
  assert.match(networkBoundary.redirected.errors[0]?.message ?? '', /重定向/)
  assert.equal(networkBoundary.genericBlocked, true)
  console.log('PASS 固定学术接口禁用凭据和重定向，通用网页保留内网拦截')
  console.log('CAPTURES=' + isolated)
} finally {
  await app.close().catch(() => {})
}
