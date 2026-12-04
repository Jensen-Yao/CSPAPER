import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app } from 'electron'
import type Database from 'better-sqlite3'
import type { EvidencePdf } from '../shared/sources'

// New locators use mtime:size. Older releases appended the path or page after the time.
function matches(stamp:string,stat:{mtimeMs:number;size:number}):boolean {
  const [time,size]=stamp.split(':')
  return Math.round(Number(time))===Math.round(stat.mtimeMs) && (!/^\d+$/.test(size??'') || Number(size)===stat.size)
}
function archivedFile(workspace:string,id:number,stamp:string):string {
  const key=crypto.createHash('sha256').update(JSON.stringify([workspace,id,stamp])).digest('hex')
  return path.join(app.getPath('userData'),'evidence',key.slice(0,2),key+'.pdf')
}
const pending=new Map<string,Promise<void>>()
export function retainEvidencePdf(workspace:string,id:number,stamp:string,file:string):Promise<void> {
  const dest=archivedFile(workspace,id,stamp)
  const existing=pending.get(dest)
  if(existing)return existing
  const copy=(async()=>{
    if(await fs.stat(dest).then(()=>true,()=>false))return
    const before=await fs.stat(file)
    if(!matches(stamp,before))throw new Error('引文对应的 PDF 已发生变化')
    await fs.mkdir(path.dirname(dest),{recursive:true})
    const temp=dest+'.'+crypto.randomUUID()
    try {
      await fs.copyFile(file,temp,constants.COPYFILE_FICLONE)
      const after=await fs.stat(file)
      if(before.mtimeMs!==after.mtimeMs || before.size!==after.size)throw new Error('保存引文时原文已变更')
      await fs.rename(temp,dest)
    } finally { await fs.rm(temp,{force:true}) }
  })().finally(()=>pending.delete(dest))
  pending.set(dest,copy)
  return copy
}
export async function readEvidencePdf(db:Database.Database,workspace:string,id:number,stamp:string):Promise<EvidencePdf> {
  const p=db.prepare('SELECT path FROM papers WHERE library_root=(SELECT normalized_root FROM workspaces WHERE id=?) AND id=? AND deleted_at IS NULL').get(workspace,id) as {path:string}|undefined
  if(!p)throw new Error('文献不在当前工作区')
  const dest=archivedFile(workspace,id,stamp)
  await pending.get(dest)?.catch(()=>undefined)
  const current=await fs.stat(p.path).catch(error=>{
    if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error
    return null
  })
  const currentVersion=current?`${Math.round(current.mtimeMs)}:${current.size}`:'missing'
  const versionChanged=!current||!matches(stamp,current)
  try {
    return {bytes:await fs.readFile(dest),currentVersion,versionChanged,fromArchive:true}
  } catch(error) {
    if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error
  }
  if(versionChanged)throw new Error('旧版原文未留存，可核对已保存的引文摘句。')
  const file=await fs.open(p.path,'r')
  try {
    const before=await file.stat()
    if(!matches(stamp,before))throw new Error('原文已变更，可核对已保存的引文摘句。')
    const bytes=await file.readFile(),after=await file.stat()
    if(before.mtimeMs!==after.mtimeMs||before.size!==after.size)throw new Error('原文读取期间发生变化，请重新打开引文。')
    return {bytes,currentVersion,versionChanged:false,fromArchive:false}
  } finally {await file.close()}
}
