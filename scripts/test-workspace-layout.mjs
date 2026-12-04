// Reorders real rendered panels and reopens a fresh, isolated Electron profile.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { chromium } from 'playwright-core'

const root=process.cwd(), fixture=fs.mkdtempSync(path.join(os.tmpdir(),'cspaper-layout-check-')), lib=path.join(fixture,'library')
const runtime=process.platform==='win32'?path.join(root,'node_modules/electron/dist/electron.exe'):process.platform==='darwin'?path.join(root,'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'):path.join(root,'node_modules/electron/dist/electron')
const appRoot=process.env.CSPAPER_TEST_APP_ROOT??root
const executable=process.env.CSPAPER_TEST_EXECUTABLE??runtime
fs.mkdirSync(path.join(lib,'papers','01-示例'),{recursive:true})
for(const folder of fs.readdirSync('resources/samples',{withFileTypes:true}).filter(x=>x.isDirectory())){
  fs.cpSync(path.join('resources/samples',folder.name),path.join(lib,'papers','01-示例',folder.name),{recursive:true})
}
const seed=path.join(fixture,'seed.cjs')
fs.writeFileSync(seed,fs.readFileSync('scripts/e2e-seed.cjs','utf8').replace("'F:/tmp/cspaper-sample'",JSON.stringify(lib)).replace("apiKey: 'mock-key'","apiKey: ''"))
const seeded=spawnSync(runtime,[seed,fixture],{cwd:root,env:{...process.env,CSPAPER_DATA_DIR:fixture},windowsHide:true,encoding:'utf8'})
assert.equal(seeded.status,0)
const server=http.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r))
const port=server.address().port;await new Promise(r=>server.close(r))
const launch=()=>spawn(executable,[...(executable===runtime?[appRoot]:[]),'--remote-debugging-port='+port],{env:{...process.env,CSPAPER_DATA_DIR:fixture,CSPAPER_E2E_BACKGROUND:'1'},windowsHide:true,stdio:'ignore'})
let app=launch()
const errors=[], endpoint='http://127.0.0.1:'+port
let browser
try {
  for(let i=0;i<120;i++){try{if((await fetch(endpoint+'/json/version')).ok)break}catch{}await new Promise(r=>setTimeout(r,250))}
  browser=await chromium.connectOverCDP(endpoint)
  const context=browser.contexts()[0]
  const page=context.pages().find(page=>page.url().includes('index.html'))??await context.waitForEvent('page')
  await page.waitForURL('**/index.html');page.on('pageerror',error=>errors.push(String(error)))
  await page.evaluate(()=>window.cspaperTest.setContentSize(1440,900))
  const toggle=page.getByRole('button',{name:'调整工作区布局',exact:true}).first()
  const finish=page.getByRole('button',{name:'完成',exact:true}).first()
  const home=page.locator('[data-dock-group="paper-home"]')
  const assertState=async(fn,arg)=>{await page.waitForFunction(fn,arg,{timeout:9000})}
  await toggle.click()
  const grip=home.locator('[data-grip="queue"]'),target=home.locator('[data-panel="collections"]')
  await grip.dragTo(target,{targetPosition:{x:25,y:12}})
  await assertState(()=>document.querySelector('.rh-side > [data-panel]')?.dataset.panel==='queue')
  await home.locator('[data-grip="queue"]').press('ArrowLeft')
  await assertState(()=>document.querySelector('.rh-main > [data-panel="queue"]'))
  await finish.click()
  await page.getByRole('button',{name:'学术检索',exact:true}).click()
  await toggle.click()
  const discovery=page.locator('[data-dock-group="discovery"]')
  await discovery.locator('[data-grip="platforms"]').press('ArrowLeft')
  await assertState(()=>document.querySelector('[data-dock-group="discovery"]')?.firstElementChild?.dataset.panel==='platforms')
  await finish.click()
  await page.reload()
  await discovery.waitFor({state:'visible'})
  await assertState(()=>document.querySelector('[data-dock-group="discovery"]')?.firstElementChild?.dataset.panel==='platforms')
  await page.getByRole('button',{name:'Work',exact:true}).click()
  await toggle.click()
  const work=page.locator('[data-dock-group="work-shell"]')
  await work.locator('[data-grip="execution"]').press('ArrowUp')
  await work.locator('.dock-hsplit').waitFor()
  const split=work.locator('.dock-hsplit')
  await split.press('ArrowDown')
  assert.equal(await split.getAttribute('aria-valuenow'),'55')
  await page.getByRole('button',{name:'恢复默认布局',exact:true}).click()
  await assertState(()=>!document.querySelector('.wb-host.dock-stacked'))
  await finish.click()
  await page.getByRole('button',{name:'Paper',exact:true}).click()
  await page.getByRole('button',{name:'文献库',exact:true}).first().click()
  await page.evaluate(()=>window.cspaperTest.setContentSize(1080,680))
  await page.locator('.libhome:visible').waitFor()
  await toggle.click()
  const library=page.locator('[data-dock-group="paper-library"]')
  await library.locator(':scope > [data-panel="library"] > .dock-grip').press('ArrowRight')
  await assertState(()=>document.querySelector('.paper-workspace')?.firstElementChild?.dataset.panel==='workspace')
  await page.getByRole('button',{name:'恢复默认布局',exact:true}).click()
  await finish.click()
  const geometry=await page.evaluate(()=>({root:document.documentElement.scrollWidth,w:innerWidth,top:document.querySelector('.titlebar')?.getBoundingClientRect().top??0}))
  assert.ok(geometry.root<=geometry.w+1);assert.equal(geometry.top,0)
  assert.deepEqual(errors,[])
  await page.getByRole('button',{name:'学术检索',exact:true}).click()
  await toggle.click();await discovery.locator('[data-grip="platforms"]').press('ArrowLeft');await finish.click()
  const exited=new Promise(resolve=>app.once('exit',resolve))
  await page.evaluate(()=>window.cspaperTest.closeWindow()).catch(()=>{})
  await exited;await browser.close().catch(()=>{})
  app=launch()
  for(let i=0;i<120;i++){try{if((await fetch(endpoint+'/json/version')).ok)break}catch{}await new Promise(r=>setTimeout(r,250))}
  browser=await chromium.connectOverCDP(endpoint)
  let reopened
  for(let i=0;i<120&&!reopened;i++){reopened=browser.contexts()[0]?.pages().find(p=>p.url().includes('index.html'));if(!reopened)await new Promise(r=>setTimeout(r,200))}
  assert.ok(reopened)
  await reopened.locator('[data-dock-group="discovery"]:visible > [data-panel="platforms"]:first-child').waitFor()
  console.log(JSON.stringify({passed:true,mouseDrag:true,keyboard:true,acrossColumns:true,dockedVertically:true,resized:true,persisted:true,restarted:true,reset:true,geometry,fixture}))
  await reopened.evaluate(()=>window.cspaperTest.closeWindow()).catch(()=>{})
} catch(error) {
  console.error('Workspace layout check failed in '+fixture)
  const page=browser?.contexts()[0]?.pages()[0]
  if(page) {try{const b=await page.evaluate(()=>window.cspaperTest.captureWindow());fs.writeFileSync(path.join(fixture,'failure.png'),Buffer.from(b,'base64'))}catch{}}
  throw error
} finally {if(browser)await browser.close().catch(()=>{});if(app.exitCode===null)app.kill()}
