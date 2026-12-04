import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { _electron as electronDriver } from 'playwright-core'
import assert from 'node:assert/strict'

const root=process.cwd(),electron=path.join(root,'node_modules/electron/dist/electron.exe')
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cspaper-tray-restore-'))
const env={...process.env,CSPAPER_DATA_DIR:temp}
delete env.CSPAPER_E2E_BACKGROUND

async function windowVisible(handle) {
  return await new Promise((resolve,reject)=>{
    const child=spawn('powershell.exe',['-NoProfile','-Command',`Add-Type -Name Native -Namespace Win32 -MemberDefinition '[DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr hWnd);'; if([Win32.Native]::IsWindowVisible([IntPtr]${handle})) { exit 1 } else { exit 0 }`],{stdio:['ignore','ignore','ignore'],windowsHide:true})
    child.on('error',reject);child.on('exit',code=>{if(code===0||code===1)resolve(code===1);else reject(new Error('IsWindowVisible failed '+code))})
  })
}
const instance=await electronDriver.launch({executablePath:electron,args:[root],cwd:root,env})
try {
  const page=await instance.firstWindow()
  await page.waitForFunction(()=>!!window.api?.saveSettings)
  await page.evaluate(()=>window.api.saveSettings({closeToTray:true}))
  const state=()=>instance.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('index.html'))
    if(!win) throw new Error('Missing CSPAPER window')
    return {visible:win.isVisible(),handle:win.getNativeWindowHandle().readUIntLE(0,6)}
  })
  const before=await state()
  assert.ok(before.visible && await windowVisible(before.handle),'main window was not visible before close')
  await instance.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('index.html')).close())
  assert.equal((await state()).visible,false)
  assert.equal(await windowVisible(before.handle),false)
  const activation=instance.evaluate(({app})=>new Promise(resolve=>{
    const done=()=>{ clearTimeout(timer); resolve(true) }
    const timer=setTimeout(()=>{app.off('second-instance',done);resolve(false)},16000)
    app.once('second-instance',done)
  }))
  const second=spawn(electron,[root],{cwd:root,env,stdio:'ignore',windowsHide:true})
  const exit=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{second.kill();reject(new Error('second instance did not exit'))},15000)
    second.once('exit',code=>{clearTimeout(timer);resolve(code)})
  })
  assert.equal(exit,0)
  assert.ok(await activation,'owner did not receive second-instance')
  const after=await state()
  assert.equal(after.handle,before.handle)
  assert.ok(after.visible && await windowVisible(after.handle),'hidden window did not reappear')
  console.log(JSON.stringify({passed:1,preRestoreVisibility:false,postRestoreVisibility:true,secondExit:exit,fixture:temp}))
} finally { await instance.close() }
