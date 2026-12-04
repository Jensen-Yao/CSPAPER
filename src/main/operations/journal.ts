import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type Database from 'better-sqlite3'
import { isWithinDirectory, notesFromMarkdown, writeFilesAtomically, type AtomicFileEdit } from '../paper-files'

export type OperationState='pending'|'committed'|'failed'|'rolled_back'|'needs_review'|'conflict'
export interface OperationRecord { id:string;kind:string;target:string;expected_version:string|null;before_digest_json:string;after_digest_json:string;backup_dir:string;state:OperationState;error:string|null;created_at:string;updated_at:string }
type Edit = AtomicFileEdit

function digest(content:string|Buffer):string {return crypto.createHash('sha256').update(content).digest('hex')}
function editBuffer(edit:Edit):Buffer {
  if(Buffer.isBuffer(edit.content))return edit.content
  if(typeof edit.content==='string')return Buffer.from(edit.content,'utf8')
  if(!edit.sourcePath)throw new Error(`文件编辑缺少内容：${edit.path}`)
  return fs.readFileSync(edit.sourcePath)
}
function digestFile(file:string):string|null {
  try {return digest(fs.readFileSync(file))}catch{return null}
}
function backupRoot(id:string):string {return path.join(app.getPath('userData'),'operation-backups',id)}
function row(record:Record<string,unknown>):OperationRecord {return record as unknown as OperationRecord}

export function beginOperation(db:Database.Database,input:{id:string;kind:string;target:string;expectedVersion?:string;edits:Edit[]}):OperationRecord {
  const now=new Date().toISOString(),backupDir=backupRoot(input.id)
  if(db.prepare('SELECT id FROM operation_journal WHERE id=?').get(input.id))throw new Error('操作 ID 已存在，不能重复开始')
  fs.mkdirSync(backupDir,{recursive:true})
  input.edits.forEach((edit,index)=>{
    if(fs.existsSync(edit.path))fs.copyFileSync(edit.path,path.join(backupDir,`before-${index}.tmp`))
    else fs.writeFileSync(path.join(backupDir,`before-${index}.missing`),'')
    fs.writeFileSync(path.join(backupDir,`after-${index}.tmp`),editBuffer(edit))
  })
  const before=JSON.stringify(input.edits.map(edit=>({path:edit.path,sha256:digestFile(edit.path)})))
  const after=JSON.stringify(input.edits.map(edit=>({path:edit.path,sha256:digest(editBuffer(edit))})))
  db.prepare('INSERT INTO operation_journal(id,kind,target,expected_version,before_digest_json,after_digest_json,backup_dir,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(input.id,input.kind,input.target,input.expectedVersion??null,before,after,backupDir,'pending',now,now)
  return row(db.prepare('SELECT * FROM operation_journal WHERE id=?').get(input.id) as Record<string,unknown>)
}

export function finishOperation(db:Database.Database,id:string,state:Exclude<OperationState,'pending'>,error?:string):OperationRecord {
  db.prepare('UPDATE operation_journal SET state=?,error=?,updated_at=? WHERE id=? AND state=?').run(state,error??null,new Date().toISOString(),id,'pending')
  return row(db.prepare('SELECT * FROM operation_journal WHERE id=?').get(id) as Record<string,unknown>)
}

/** Files are journaled before replacement; a failed DB commit leaves a preserved backup and a failed record. */
export function runFileOperation(db:Database.Database,input:{id:string;kind:string;target:string;expectedVersion?:string;edits:Edit[];commit:()=>void}):OperationRecord {
  const record=beginOperation(db,input)
  try {
    writeFilesAtomically(input.edits,input.commit)
    return finishOperation(db,input.id,'committed')
  } catch(error) {
    return finishOperation(db,input.id,'failed',String(error).slice(0,1000))
  }
}

/** Startup triage never claims success. It compares both recorded sides with disk and preserves evidence. */
export function recoverOperations(db:Database.Database):OperationRecord[] {
  const out:OperationRecord[]=[]
  for(const pending of db.prepare("SELECT * FROM operation_journal WHERE state='pending' ORDER BY created_at").all() as Record<string,unknown>[]) {
    const record=row(pending),before=JSON.parse(record.before_digest_json) as Array<{path:string;sha256:string|null}>,after=JSON.parse(record.after_digest_json) as Array<{path:string;sha256:string}>
    const beforeMatch=before.every(entry=>digestFile(entry.path)===entry.sha256)
    const afterMatch=after.every(entry=>digestFile(entry.path)===entry.sha256)
    let state:OperationState='conflict',error='进程中断：文件内容与操作前后快照均不一致，已保留备份'
    if(afterMatch){state='needs_review';error='进程中断：文件已写入，数据库/业务提交状态需要人工或上层恢复确认'}
    else if(beforeMatch){state='rolled_back';error='进程中断：文件保持在操作前状态'}
    db.prepare('UPDATE operation_journal SET state=?,error=?,updated_at=? WHERE id=?').run(state,error,new Date().toISOString(),record.id)
    out.push(row(db.prepare('SELECT * FROM operation_journal WHERE id=?').get(record.id) as Record<string,unknown>))
  }
  return out
}


export interface RecoveryItem { id:string; title:string; kind:string; note:boolean; state:string; error:string|null }
function recoveryRows(db:Database.Database,workspaceId:string):Array<OperationRecord & {title:string;root:string}> {
  return db.prepare(`SELECT j.*,COALESCE(p.title,j.kind) title,w.normalized_root root FROM operation_journal j
    JOIN workspaces w ON w.id=? LEFT JOIN papers p ON j.target=('paper:'||p.id) AND p.library_root=w.normalized_root
    WHERE (p.id IS NOT NULL OR j.target=w.id) AND j.state IN ('failed','needs_review','conflict','rolled_back')
    AND j.error IS NOT NULL ORDER BY j.updated_at DESC`).all(workspaceId) as Array<OperationRecord & {title:string;root:string}>
}
export function listRecoveryItems(db:Database.Database,workspaceId:string):RecoveryItem[] {
  return recoveryRows(db,workspaceId).map(({id,title,kind,state,error})=>({id,title,kind,state,error,note:kind==='note.save'||kind==='note.append'}))
}
export function recoveryBackupDir(db:Database.Database,workspaceId:string,id:string):string {
  const record=recoveryRows(db,workspaceId).find(item=>item.id===id)
  if(!record||!isWithinDirectory(record.backup_dir,path.join(app.getPath('userData'),'operation-backups'))) throw new Error('找不到当前工作区的备份')
  return record.backup_dir
}
export function recoverNote(db:Database.Database,workspaceId:string,id:string):string {
  const record=recoveryRows(db,workspaceId).find(item=>item.id===id)
  if(!record||!['note.save','note.append'].includes(record.kind))throw new Error('待恢复的笔记不存在')
  const before=JSON.parse(record.before_digest_json) as Array<{path:string;sha256:string|null}>
  const after=JSON.parse(record.after_digest_json) as Array<{path:string;sha256:string}>
  const target=after[0]?.path
  if(before.length!==1||after.length!==1||target!==before[0].path||!isWithinDirectory(target,record.root))throw new Error('备份目标与原文库不匹配')
  const snapshot=fs.readFileSync(path.join(recoveryBackupDir(db,workspaceId,id),'after-0.tmp'))
  if(digest(snapshot)!==after[0].sha256)throw new Error('备份校验失败，已保留文件')
  const commit=()=>db.prepare("UPDATE operation_journal SET state='committed',error=NULL,updated_at=? WHERE id=?").run(new Date().toISOString(),id)
  const current=digestFile(target)
  if(current===after[0].sha256){commit();return '已确认原笔记写入完成'}
  if(current===before[0].sha256){writeFilesAtomically([{path:target,content:snapshot}],commit);return '已恢复原笔记'}
  db.transaction(()=>{
    db.prepare('INSERT INTO standalone_notes(title,body_md,library_root) VALUES(?,?,?)').run(record.title+' · 恢复草稿',notesFromMarkdown(snapshot.toString('utf8')),record.root)
    db.prepare("UPDATE operation_journal SET state='rolled_back',error=NULL,updated_at=? WHERE id=?").run(new Date().toISOString(),id)
  })()
  return '原笔记已有修改，备份已另存为独立笔记'
}
