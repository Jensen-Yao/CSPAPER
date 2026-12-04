// 读取 Zotero 数据目录，按一致的 SQLite 快照迁移元数据、PDF、分类、笔记和标注。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import { getSettings, scanLibraryAsync, type Paper } from './db'
import { sanitizeCategoryName, findCategoryDir, nextCategoryDir } from './import'
import { normalizePath, parseFrontmatter, patchFrontmatter, readPaperMarkdown } from './paper-files'

export interface ZoteroPaper {
  key: string
  itemType: string
  title: string
  authors: string
  year: number | null
  venue: string
  collections: string[]
  abstract: string
  tags: string[]
  notes: string[] // Zotero 子笔记（已去 HTML 标签）
  pdf: string // PDF 附件绝对路径
  doi?: string
  scope?: string
  annotations?: Array<{key:string;page:number|null;text:string;comment:string}>
}

export interface ZoteroDetectResult {
  dataDir: string | null
  candidates: string[]
}

export interface ZoteroPreviewResult {
  dataDir: string
  items: ZoteroPaper[]
  error?: string
}

export interface ZoteroImportItem {
  key: string
  // 目标分类：空 = 用条目在 Zotero 里的第一个分类；'inbox' = 未分类
  category?: string
  scope?: string
}

export interface ZoteroOutcome {
  key: string
  title: string
  ok: boolean
  category?: string
  skipped?: boolean // 库里已有同 key 文献，跳过避免重复导入
  error?: string
  scope?: string
}

// 排除的技术性条目类型：其余一切有标题的条目（期刊/会议/书籍/网页/报告/专利/报纸/标准…）都可导入
const SKIP_TYPES = new Set(['attachment', 'note', 'annotation'])

function eqName(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

// ---------- 数据目录探测 ----------
// 1) 各平台 Zotero profile 的 prefs.js 里 extensions.zotero.dataDir；2) 常见默认路径
export function detectZoteroDataDir(): ZoteroDetectResult {
  const home = os.homedir()
  const candidates: string[] = []
  const profileRoots: string[] = []
  if (process.platform === 'win32') {
    profileRoots.push(path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Zotero', 'Zotero', 'Profiles'))
  } else if (process.platform === 'darwin') {
    profileRoots.push(path.join(home, 'Library', 'Application Support', 'Zotero', 'Profiles'))
  } else {
    profileRoots.push(path.join(home, '.zotero', 'Profiles'))
  }
  for (const root of profileRoots) {
    try {
      for (const p of fs.readdirSync(root)) {
        const prefs = path.join(root, p, 'prefs.js')
        if (!fs.existsSync(prefs)) continue
        const m = fs.readFileSync(prefs, 'utf8').match(/user_pref\("extensions\.zotero\.dataDir",\s*"((?:[^"\\]|\\.)*)"\)/)
        if (m) candidates.push(m[1].replace(/\\(.)/g, '$1'))
      }
    } catch {
      /* 无 profile 目录 */
    }
  }
  candidates.push(path.join(home, 'Zotero'), path.join(home, 'Documents', 'Zotero'))
  const dataDir = candidates.find((c) => c && fs.existsSync(path.join(c, 'zotero.sqlite'))) ?? null
  return { dataDir, candidates }
}

// ---------- 预览：读取副本库，列出可导入条目 ----------
interface ZoteroRow {
  itemID: number
  key: string
  typeName: string
  libraryID:number
}

export function previewZotero(dataDirRaw?: string): ZoteroPreviewResult {
  const detected = dataDirRaw?.trim() || detectZoteroDataDir().dataDir
  if (!detected) return { dataDir: '', items: [], error: '未找到 Zotero 数据目录（可手动选择）' }
  const dataDir = detected
  const sqlite = path.join(dataDir, 'zotero.sqlite')
  if (!fs.existsSync(sqlite)) return { dataDir, items: [], error: '该目录下没有 zotero.sqlite' }

  // 只读连接在事务中读取一致视图。只有没有活跃 WAL 时才使用主文件副本。
  let db: Database.Database | null = null
  let tmp: string | null = null
  let lastErr = ''
  for (let attempt = 0; attempt < 5 && !db; attempt++) {
    try {
      db = new Database(sqlite, { readonly: true, fileMustExist: true })
      break
    } catch (e1) {
      lastErr = String(e1)
    }
    try {
      const wal=sqlite+'-wal'
      if(fs.existsSync(wal)&&fs.statSync(wal).size>0){
        lastErr='存在尚未合并的 Zotero 写入，请关闭 Zotero 后重试'
        break
      }
      const stamp=fs.statSync(sqlite).mtimeMs
      tmp = path.join(os.tmpdir(), 'cspaper-zotero-' + randomUUID() + '.sqlite')
      fs.copyFileSync(sqlite, tmp, fs.constants.COPYFILE_EXCL)
      db = new Database(tmp, { readonly: true })
      const qc = (db.prepare('PRAGMA quick_check').get() as { quick_check?: string }).quick_check
      if (qc !== 'ok' || fs.statSync(sqlite).mtimeMs!==stamp || (fs.existsSync(wal)&&fs.statSync(wal).size>0))
        throw new Error('Zotero 文件在复制期间已变化，请重新预览')
      break
    } catch (e2) {
      lastErr = String(e2)
      try { db?.close() } catch { /* 已关闭 */ }
      db = null
      try { if (tmp) fs.rmSync(tmp, { force: true }) } catch { /* 忽略 */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)
    }
  }
  if (!db) return { dataDir, items: [], error: `无法读取 zotero.sqlite：${lastErr}（Zotero 可能正在写入，已重试 5 次）` }

  try {
    db.exec('BEGIN')
    const tables=new Set((db.prepare('SELECT name FROM sqlite_master WHERE type=?').all('table') as Array<{name:string}>).map(row=>row.name))
    const hasLibrary=(db.prepare('PRAGMA table_info(items)').all() as Array<{name:string}>).some(c=>c.name==='libraryID')
    const localScope='local:'+createHash('sha256').update(normalizePath(dataDir)).digest('hex').slice(0,16)
    const account=tables.has('settings')?db.prepare("SELECT value FROM settings WHERE setting='account' AND key='userID'").get() as {value:string|number}|undefined:undefined
    const userId=String(account?.value??'').replace(/^"|"$/g,'')
    const groups=tables.has('groups')?new Map((db.prepare('SELECT libraryID,groupID FROM groups').all() as Array<{libraryID:number;groupID:number}>).map(row=>[row.libraryID,row.groupID])):new Map<number,number>()
    const rows = db
      .prepare(
        `SELECT i.itemID AS itemID, i.key AS key, it.typeName AS typeName, ${hasLibrary?'i.libraryID':'0'} AS libraryID
         FROM items i JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
         WHERE it.typeName NOT IN (${[...SKIP_TYPES].map(() => '?').join(',')})
           AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID = i.itemID)`
      )
      .all(...SKIP_TYPES) as ZoteroRow[]

    const fieldStmt = db.prepare(
      `SELECT f.fieldName AS name, v.value AS value
       FROM itemData d JOIN fields f ON f.fieldID = d.fieldID JOIN itemDataValues v ON v.valueID = d.valueID
       WHERE d.itemID = ?`
    )
    const creatorStmt = db.prepare(
      `SELECT c.firstName AS firstName, c.lastName AS lastName
       FROM itemCreators ic JOIN creators c ON c.creatorID = ic.creatorID
       WHERE ic.itemID = ? ORDER BY ic.orderIndex`
    )
    const attStmt = db.prepare(
      `SELECT a.itemID AS itemID, a.linkMode AS linkMode, a.path AS path, i.key AS key
       FROM itemAttachments a JOIN items i ON i.itemID = a.itemID
       WHERE a.parentItemID = ? AND a.contentType = 'application/pdf'
         AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID = a.itemID)`
    )
    const collStmt = db.prepare(
      `SELECT c.collectionName AS name FROM collectionItems ci JOIN collections c ON c.collectionID = ci.collectionID
       WHERE ci.itemID = ? ORDER BY c.collectionName`
    )
    const tagsStmt = db.prepare(
      `SELECT t.name AS name FROM itemTags it JOIN tags t ON t.tagID = it.tagID WHERE it.itemID = ? ORDER BY t.name`
    )
    const noteStmt = db.prepare(
      `SELECT n.note AS note FROM itemNotes n JOIN items i2 ON i2.itemID = n.itemID
       WHERE n.parentItemID = ? AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID = i2.itemID)`
    )
    const annotationStmt=tables.has('itemAnnotations')?db.prepare(
      `SELECT i.key AS key, a.text AS text, a.comment AS comment, a.position AS position
       FROM itemAnnotations a JOIN items i ON i.itemID=a.itemID
       WHERE a.parentItemID=? AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID=a.itemID)
       ORDER BY a.sortIndex, i.key`
    ):null
    const stripHtml = (html: string): string =>
      html
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|h\d|li)>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()

    const items: ZoteroPaper[] = []
    for (const row of rows) {
      const fields: Record<string, string> = {}
      for (const f of fieldStmt.all(row.itemID) as Array<{ name: string; value: string }>) fields[f.name] = f.value
      const title = (fields.title || fields.bookTitle || fields.caseName || '').replace(/\s+/g, ' ').trim()
      if (!title) continue

      // PDF 附件：imported_file（storage:<文件名>，文件在 storage/<附件key>/ 下）或 linked_file（绝对路径）
      let pdf = ''
      const attachments=attStmt.all(row.itemID) as Array<{ itemID: number; linkMode: number; path: string; key: string }>
      for (const att of attachments) {
        let p = ''
        if ((att.linkMode === 0 || att.linkMode === 1) && att.path?.startsWith('storage:')) {
          const file=att.path.slice('storage:'.length)
          if(/^[A-Z0-9]{8}$/i.test(att.key)&&file&&file!=='.'&&file!=='..'&&!/[\\/:]/.test(file))
            p = path.join(dataDir, 'storage', att.key, file)
        } else if (att.linkMode === 2 && att.path && path.isAbsolute(att.path)) {
          p = att.path
        }
        if (p && fs.existsSync(p)) {
          pdf = p
          break
        }
      }
      // 没有 PDF 附件的条目也纳入导入（生成题录占位页）——只迁带 PDF 的会丢掉大半个库

      const authors = (creatorStmt.all(row.itemID) as Array<{ firstName: string|null; lastName: string|null }>)
        .map((c) => `${c.firstName??''} ${c.lastName??''}`.trim())
        .filter(Boolean)
        .join(', ')
      const year = parseInt((fields.date ?? '').match(/(19|20)\d{2}/)?.[0] ?? '', 10) || null
      const venue = fields.publicationTitle || fields.proceedingsTitle || fields.bookTitle || fields.publisher || ''
      const collections = (collStmt.all(row.itemID) as Array<{ name: string }>).map((c) => c.name)
      const abstract = stripHtml(fields.abstractNote ?? '')
      const tags = (tagsStmt.all(row.itemID) as Array<{ name: string }>).map((t) => t.name.trim()).filter(Boolean)
      const notes = (noteStmt.all(row.itemID) as Array<{ note: string|null }>)
        .map((n) => stripHtml(n.note??''))
        .filter(Boolean)

      const annotations=attachments.flatMap(attachment=>(annotationStmt?.all(attachment.itemID)??[]) as Array<{key:string;text:string|null;comment:string|null;position:string|null}>).flatMap(mark=>{
        const text=stripHtml(mark.text??''),comment=stripHtml(mark.comment??'')
        if(!text&&!comment)return []
        let page:number|null=null
        try{const parsed=JSON.parse(mark.position??'{}');if(Number.isInteger(parsed.pageIndex)&&parsed.pageIndex>=0)page=parsed.pageIndex+1}catch{}
        return [{key:mark.key,page,text,comment}]
      })
      const groupId=groups.get(row.libraryID)
      const scope=groupId?'group:'+groupId:userId?'user:'+userId:localScope
      items.push({ key: row.key,scope,doi:fields.DOI??'',itemType: row.typeName, title, authors, year, venue, collections, abstract, tags, notes, pdf,annotations })
    }
    items.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title))
    return { dataDir, items }
  } catch (err) {
    return { dataDir, items: [], error: `解析 Zotero 库失败：${String(err)}` }
  } finally {
    if(db.inTransaction)db.exec('ROLLBACK')
    db.close()
    if (tmp) fs.rmSync(tmp, { force: true })
  }
}

// ---------- 导入 ----------
interface ZoteroBinding {
  folder: string
  scope: string
  doi: string
  title: string
  version: number
  isRecord: boolean
}

/** Snapshot the identifying fields once per operation. Do not retain note bodies across writes. */
export function indexZoteroBindings(libraryPapers: string) {
  const byKey = new Map<string, Map<string, ZoteroBinding>>()
  const remember = (folder: string, metadata: Record<string, string>): void => {
    const name = path.basename(folder)
    const oldKey = metadata['zotero-version'] !== undefined && name.includes('-') ? name.split('-').at(-1) : ''
    const key = (metadata.zotero ?? oldKey ?? '').toLowerCase()
    if (!key) return
    const entries = byKey.get(key) ?? new Map<string, ZoteroBinding>()
    entries.set(folder, {
      folder,
      scope: metadata['zotero-scope'] ?? '',
      doi: metadata.doi ?? '',
      title: metadata.title ?? '',
      version: parseInt(metadata['zotero-version'] ?? '', 10) || 0,
      isRecord: metadata.source_kind === 'record'
    })
    byKey.set(key, entries)
  }
  if (fs.existsSync(libraryPapers)) {
    for (const category of fs.readdirSync(libraryPapers, { withFileTypes: true })) {
      if (!category.isDirectory()) continue
      const directory = path.join(libraryPapers, category.name)
      for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!item.isDirectory() || item.name.startsWith('.')) continue
        const folder = path.join(directory, item.name)
        try {
          const doc = readPaperMarkdown(path.join(folder, 'paper.pdf'), item.name)
          remember(folder, parseFrontmatter(doc.raw))
        } catch { /* Unreadable companion files cannot identify this item. */ }
      }
    }
  }
  const find = (key: string, scope?: string, identity?: { title?: string; doi?: string }): ZoteroBinding | undefined => {
    for (const entry of byKey.get(key.toLowerCase())?.values() ?? []) {
      if (!scope || !entry.scope || entry.scope === scope) return entry
      if (!(entry.scope.startsWith('local:') || scope.startsWith('local:'))) continue
      const exactDoi = identity?.doi && entry.doi && entry.doi.trim().toLowerCase() === identity.doi.trim().toLowerCase()
      const exactTitle = identity?.title && entry.title && entry.title.trim().toLowerCase() === identity.title.trim().toLowerCase()
      if (exactDoi || (!identity?.doi || !entry.doi) && exactTitle) return entry
    }
  }
  return { find, remember }
}

function noteMd(p: ZoteroPaper, hasPdf:boolean): string {
  let s = patchFrontmatter('# '+p.title+'\n',{
    title:p.title,authors:p.authors,year:p.year,venue:p.venue,abstract:p.abstract,doi:p.doi??'',zotero:p.key,
    'zotero-scope':p.scope??'',source_kind:hasPdf?'pdf':'record',tags:p.tags,status:'unread'
  })
  if (p.abstract) s += `\n## 摘要\n\n${p.abstract}\n`
  if (p.tags.length) s += `\n## Zotero 标签\n\n${p.tags.map((t) => `- ${t}`).join('\n')}\n`
  for (const n of p.notes) s += `\n## Zotero 笔记\n\n${n}\n`
  if(p.annotations?.length)s+='\n## Zotero 标注\n\n'+p.annotations.map(mark=>
    '> '+(mark.page?'第 '+mark.page+' 页 · ':'')+mark.text+(mark.comment?'\n\n备注： '+mark.comment:'')
  ).join('\n\n')+'\n'
  return s
}

export async function importFromZotero(
  selected: ZoteroImportItem[],
  send: (ev: string, payload: unknown) => void
): Promise<ZoteroOutcome[]> {
  const cache = lastPreview
  if (!cache || cache.items.length === 0) throw new Error('请先完成 Zotero 库预览再导入')
  const s = getSettings()
  if(cache.workspace!==normalizePath(s.libraryPath))throw new Error('工作区已切换，请重新预览 Zotero 库')
  const libPapers = path.join(s.libraryPath, 'papers')
  fs.mkdirSync(libPapers, { recursive: true })
  const bindings = indexZoteroBindings(libPapers)
  const previewByKey = new Map<string, ZoteroPaper[]>()
  for (const item of cache.items) {
    const candidates = previewByKey.get(item.key) ?? []
    candidates.push(item)
    previewByKey.set(item.key, candidates)
  }

  const outcomes: ZoteroOutcome[] = []
  for (let i = 0; i < selected.length; i++) {
    const sel = selected[i]
    const candidates=(previewByKey.get(sel.key) ?? []).filter(it=>!sel.scope||sel.scope===it.scope)
    const item = candidates.length===1?candidates[0]:undefined
    const title = item?.title ?? sel.key
    send('zotero:progress', { done: i, total: selected.length, current: title })
    const oc: ZoteroOutcome = { key: sel.key, scope:item?.scope??sel.scope, title, ok: false }
    try {
      if (!item) throw new Error('预览数据过期，请重新预览')
      const existing = bindings.find(item.key,item.scope,item)
      if (existing) {
        oc.ok = true
        oc.skipped = true
        oc.category = path.basename(path.dirname(existing.folder)).replace(/^\d+-/, '')
        outcomes.push(oc)
        send('zotero:file', oc)
        continue
      }
      // 目标分类：用户明确选择（含「未分类」）优先；未选择时沿用 Zotero 的第一个分类；分类名保留中文
      const manual = sanitizeCategoryName(sel.category ?? '')
      const catName = manual ? (manual === 'inbox' ? 'inbox' : manual) : sanitizeCategoryName(item.collections[0] ?? '') || 'inbox'
      let dir = catName === 'inbox' ? path.join(libPapers, '99-inbox') : findCategoryDir(libPapers, catName)
      if (!dir) dir = nextCategoryDir(libPapers, catName)
      fs.mkdirSync(dir, { recursive: true })
      const baseSlug = `${item.year ?? 'nd'}-${item.key.toLowerCase()}`
      const slug=fs.existsSync(path.join(dir,baseSlug))?
        baseSlug+'-'+createHash('sha256').update(item.scope??item.key).digest('hex').slice(0,8):baseSlug
      const dest = path.join(dir, slug)
      const staging=fs.mkdtempSync(path.join(dir,'.zotero-import-'))
      try{
        const hasPdf=!!item.pdf&&fs.existsSync(item.pdf)
        if(hasPdf)fs.copyFileSync(item.pdf,path.join(staging,'paper.pdf'))
        else{
          const { createPlaceholderPdf } = await import('./records')
          fs.writeFileSync(path.join(staging,'paper.pdf'),await createPlaceholderPdf({title:item.title,authors:item.authors,year:item.year,venue:item.venue,abstract:item.abstract,doi:item.doi}))
        }
        if(normalizePath(getSettings().libraryPath)!==cache.workspace)throw new Error('工作区已切换')
        const md = noteMd(item,hasPdf)
        fs.writeFileSync(path.join(staging,slug+'.md'),md)
        fs.renameSync(staging,dest)
        bindings.remember(dest, parseFrontmatter(md))
      }finally{fs.rmSync(staging,{recursive:true,force:true})}
      oc.ok = true
      oc.category = path.basename(dir).replace(/^\d+-/, '')
    } catch (err) {
      oc.error = String(err)
    }
    outcomes.push(oc)
    send('zotero:file', oc)
  }
  send('zotero:progress', { done: selected.length, total: selected.length, current: '' })
  await scanLibraryAsync(s.libraryPath)
  return outcomes
}

// 预览结果缓存：导入按 key 取条目；预览数据过期（数据目录被移动等）时报错提示重新预览
let lastPreview: (ZoteroPreviewResult & {workspace:string}) | null = null

// IPC 预览入口：缓存完整结果供导入使用，并返回给界面展示
export function previewZoteroForUi(dataDir?: string): ZoteroPreviewResult {
  lastPreview = {...previewZotero(dataDir),workspace:normalizePath(getSettings().libraryPath)}
  return lastPreview
}

export function exportZoteroRis(papers:Paper[]):string {
  const types:Record<string,string>={'article-journal':'JOUR',journalArticle:'JOUR','paper-conference':'CPAPER',conferencePaper:'CPAPER',
    book:'BOOK',chapter:'CHAP',bookSection:'CHAP',report:'RPRT',thesis:'THES',webpage:'ELEC',article:'UNPB'}
  const escaped=(value:unknown)=>String(value??'').replace(/[\r\n]+/g,' ').trim()
  return papers.map(paper=>{
    let source:Record<string,unknown>={}
    try {source=JSON.parse(paper.csl||'{}')||{}} catch { /* Optional citation metadata. */ }
    const values:Array<[string,unknown]>=[
      ['TY',types[paper.item_type??'']??'GEN'],['TI',paper.title],
      ...String(paper.authors??'').split(/[,;，；]/).map((author):[string,string]=>['AU',author]),
      ['PY',paper.year],['T2',paper.venue],['DO',paper.doi],['AB',paper.abstract],
      ['VL',source.volume],['IS',source.issue],['PB',source.publisher],['UR',source.URL],
      ...(paper.tags??[]).map((tag):[string,string]=>['KW',tag])
    ]
    return values.filter(([,value])=>escaped(value)).map(([field,value])=>field+'  - '+escaped(value)).join('\r\n')+'\r\nER  - \r\n'
  }).join('\r\n')
}
