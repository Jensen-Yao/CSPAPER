import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { buildSync } from 'esbuild'
const root=process.cwd(),temp=fs.mkdtempSync(path.join(os.tmpdir(),'cspaper-real-smoke-build-'))
fs.symlinkSync(path.join(root,'node_modules'),path.join(temp,'node_modules'),'junction')
const flashOnly = process.argv.includes('--deepseek-flash')
if (flashOnly && !process.env.CSPAPER_DEEPSEEK_TEST_KEY) throw new Error('请提供 CSPAPER_DEEPSEEK_TEST_KEY')
if (flashOnly) {
  const output=path.join(temp,'flash.mjs')
  buildSync({entryPoints:[path.join(root,'scripts/real-model-flash.ts')],bundle:true,format:'esm',platform:'node',packages:'external',outfile:output})
  const child=spawn(process.execPath,[output],{cwd:root,stdio:'inherit',windowsHide:true})
  child.on('exit',code=>{fs.rmSync(temp,{recursive:true,force:true});process.exitCode=code??1})
} else {
buildSync({entryPoints:[path.join(root,'scripts/real-model-smoke.ts')],bundle:true,platform:'node',packages:'external',outfile:path.join(temp,'real-model-smoke.cjs')})
const child=spawn(path.join(root,'node_modules/electron/dist/electron.exe'),[path.join(temp,'real-model-smoke.cjs')],{cwd:root,env:{...process.env,CSPAPER_REAL_SETTINGS_DB:path.join(process.env.APPDATA??'','CSPAPER','cspaper.db')},stdio:'inherit',windowsHide:true})
child.on('exit',code=>process.exitCode=code??1)

}
