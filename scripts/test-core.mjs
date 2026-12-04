import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { buildSync } from 'esbuild'

const root=process.cwd(),temp=fs.mkdtempSync(path.join(os.tmpdir(),'cspaper-test-build-'))
fs.symlinkSync(path.join(root,'node_modules'),path.join(temp,'node_modules'),'junction')
for(const [input,output] of [['scripts/core-regression.ts','core-regression.cjs'],['src/main/library-worker.ts','library-worker.js']])
  buildSync({entryPoints:[input],bundle:true,platform:'node',packages:'external',outfile:path.join(temp,output)})
const child=spawn(path.join(root,'node_modules/electron/dist/electron.exe'),[path.join(temp,'core-regression.cjs')],{cwd:root,stdio:['ignore','pipe','pipe'],windowsHide:true})
const timeout=setTimeout(()=>{child.kill();process.exitCode=1},120000)
let output=''
child.stdout.on('data',chunk=>{output+=chunk})
child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr)
child.on('close',code=>{
  clearTimeout(timeout)
  const finished=/^\{"passed":\d+,"failed":0,"fixture":/m.test(output)
  if(!code&&!finished)console.error('Core regression exited before reporting successful test totals')
  process.exitCode=code||(!finished?1:0)
})
