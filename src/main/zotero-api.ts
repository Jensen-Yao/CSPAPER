import { normalizePath, notesFromMarkdown, parseFrontmatter, patchFrontmatter, readPaperMarkdown, writeFilesAtomically } from './paper-files'
// Zotero Web API v3 同步（v0.9）：userId + apiKey 直连 api.zotero.org。
// 分页（limit=100 + Total-Results）、429 退避、Last-Modified-Version → since= 增量游标（存 meta 表）。
// 采集：条目 + 分类映射 + 标签 + 子笔记 + **PDF 标注**（children 端点）+ CSL-JSON + stored PDF 附件下载（限速）。
// 落地复用导入管线（分类/eqKey 去重/noteMd 增强 +doi 与「Zotero 标注」段/无 PDF 题录占位页）。
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { app } from 'electron'
import { getDb, getSettings, getMeta, setMeta, scanLibraryAsync } from './db'
import { sanitizeCategoryName, findCategoryDir, nextCategoryDir } from './import'
import { createPlaceholderPdf } from './records'
import { runFileOperation } from './operations/journal'
import { indexZoteroBindings } from './zotero'

const API = 'https://api.zotero.org'
const API_VERSION = '3'
function syncKey(s:ReturnType<typeof getSettings>):string { return 'zotero.syncVersion:'+s.zoteroUserId+':'+normalizePath(s.libraryPath) }
function lastSyncKey(s:ReturnType<typeof getSettings>):string { return 'zotero.lastSyncAt:'+s.zoteroUserId+':'+normalizePath(s.libraryPath) }

export interface ZoteroApiStatus {
  configured: boolean
  lastSyncVersion: number | null
  lastSyncAt: string | null
}

export function apiStatus(): ZoteroApiStatus {
  const s = getSettings()
  return {
    configured: !!s.zoteroUserId && !!s.zoteroApiKey,
    lastSyncVersion: getMeta(syncKey(s)) ? parseInt(getMeta(syncKey(s))!) : null,
    lastSyncAt: getMeta(lastSyncKey(s)) ?? getMeta('zotero.lastSyncAt')
  }
}

// ---------- HTTP ----------
async function zotFetch(userId: string, apiKey: string, sub: string, params: URLSearchParams = new URLSearchParams()): Promise<{ json: unknown; headers: Headers }> {
  const url = `${API}/users/${encodeURIComponent(userId)}/${sub}`
  const u = new URL(url)
  for (const [k, v] of params) u.searchParams.set(k, v)
  let attempt = 0
  for (;;) {
    attempt++
    const resp = await fetch(u, {
      headers: { 'Zotero-API-Version': API_VERSION, Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(30000)
    })
    const retryAfter=resp.headers.get('retry-after')?.trim()??''
    if ((resp.status===429||(resp.status===503&&retryAfter))&&attempt<=5) {
      const delay=/^\d+$/.test(retryAfter)?Number(retryAfter)*1000:Date.parse(retryAfter)-Date.now()
      const wait=Number.isFinite(delay)?Math.max(0,delay):Math.min(30000,1500*2**attempt)
      if(wait>60000)throw new Error('Zotero 限流，请在 '+Math.ceil(wait/1000)+' 秒后重试')
      await new Promise(resolve=>setTimeout(resolve,wait))
      continue
    }
    if (resp.status === 304) return { json: [], headers: resp.headers }
    if (!resp.ok) {
      const body = await resp.text().catch(() => '')
      if (resp.status === 403 || resp.status === 401) throw new Error(`鉴权失败（${resp.status}）：请检查 userId / apiKey 是否匹配`)
      throw new Error(`Zotero API ${resp.status}：${body.slice(0, 160)}`)
    }
    return { json: await resp.json(), headers: resp.headers }
  }
}

export async function verifyApi(userId: string, apiKey: string): Promise<{ ok: boolean; error?: string; items?: number }> {
  try {
    const { json, headers } = await zotFetch(userId, apiKey, 'items', new URLSearchParams({ limit: '1' }))
    const total = parseInt(headers.get('total-results') ?? '0', 10)
    void json
    return { ok: true, items: total }
  } catch (err) {
    return { ok: false, error: String(err).slice(0, 200) }
  }
}

// ---------- API 条目 → 内部形状 ----------
interface ApiChild {
  key: string
  version?: number
  data: { itemType: string; note?: string; tags?: Array<{tag:string}>; annotationType?: string; annotationText?: string; annotationComment?: string; annotationPosition?: string; contentType?: string; linkMode?: string; filename?: string }
}
interface ApiItem {
  key: string
  version?: number
  data: {
    itemType: string
    title?: string
    abstractNote?: string
    date?: string
    publicationTitle?: string
    proceedingsTitle?: string
    bookTitle?: string
    publisher?: string
    DOI?: string
    url?: string
    language?: string
    tags?: Array<{ tag: string }>
    collections?: string[]
    creators?: Array<{ creatorType: string; firstName?: string; lastName?: string; name?: string }>
    [k: string]: unknown
  }
}

function stripHtml(html: string): string {
  return html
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
}

async function readChildren(userId:string,apiKey:string,key:string):Promise<ApiChild[]> {
  const children:ApiChild[]=[]
  for(let start=0;;start+=100){
    const response=await zotFetch(userId,apiKey,`items/${key}/children`,new URLSearchParams({limit:'100',start:String(start)}))
    if(!Array.isArray(response.json))throw new Error('Zotero 子条目响应格式错误')
    const page=response.json as ApiChild[]
    children.push(...page)
    if(page.length<100)return children
  }
}

// 解析 annotationPosition 里的页码（JSON：{"pageIndex":0,"pageIndexes":[0]} → 用 pageIndex+1）
function pageOf(pos: string | undefined): number | null {
  try {
    const j = JSON.parse(pos ?? '{}') as { pageIndex?: number }
    return typeof j.pageIndex === 'number' ? j.pageIndex + 1 : null
  } catch {
    return null
  }
}

// ---------- 同步 ----------
export interface SyncOptions {
  mode: 'full' | 'incremental'
  downloadPdf?: boolean // 默认 true：stored 附件下载到条目目录
  onProgress?: (p: { done: number; total: number; current: string }) => void
}

export interface SyncResult {
  ok: boolean
  error?: string
  errors?: string[]
  fetched: number
  imported: number
  skipped: number
  updated?: number
  preserved?: number
  failed: number
  version: number | null
}

function* chunk<T>(values: T[], size: number): Generator<T[]> {
  for (let i = 0; i < values.length; i += size) yield values.slice(i, i + size)
}

const runningSyncs=new Map<string,Promise<SyncResult>>()
export function syncZotero(opts:SyncOptions):Promise<SyncResult> {
  const identity=syncKey(getSettings())
  const existing=runningSyncs.get(identity)
  if(existing)return existing
  const run=runZoteroSync(opts).finally(()=>runningSyncs.delete(identity))
  runningSyncs.set(identity,run)
  return run
}

async function runZoteroSync(opts: SyncOptions): Promise<SyncResult> {
  const s = getSettings()
  const userId = s.zoteroUserId?.trim()
  const apiKey = s.zoteroApiKey?.trim()
  const res: SyncResult = { ok: false, fetched: 0, imported: 0, skipped: 0, failed: 0, version: null, errors: [] }
  if (!userId || !apiKey) {
    res.error = '请先在设置里填写 Zotero userId 与 apiKey'
    return res
  }
  const downloadPdf = opts.downloadPdf !== false
  const libPapers = path.join(s.libraryPath, 'papers')
  const scope='user:'+userId
  fs.mkdirSync(libPapers, { recursive: true })

  // 1) 分类映射
  let collections: Array<{ key: string; data: { name: string } }> = []
  try {
    for(let start=0;;start+=100){
      const r=await zotFetch(userId,apiKey,'collections',new URLSearchParams({limit:'100',start:String(start)}))
      const collectionPage=r.json as typeof collections
      if(!Array.isArray(collectionPage))throw new Error('Zotero 分类响应格式错误')
      collections.push(...collectionPage)
      if(collectionPage.length<100)break
    }
  } catch (err) {
    res.error = String(err).slice(0, 200)
    return res
  }
  const collName = new Map(collections.map((c) => [c.key, sanitizeCategoryName(c.data.name) || 'inbox']))

  // 2) 顶层条目（增量/全量）
  const params = new URLSearchParams({ limit: '100', format: 'json', itemType: '-attachment' })
  const since = opts.mode === 'incremental' ? getMeta(syncKey(s)) : null
  if (since) params.set('since', since)
  let start = 0
  let version: number | null = null
  const observeVersion=(headers:Headers):void=>{
    const next=Number(headers.get('last-modified-version'))
    if(Number.isInteger(next)&&next>0)version=version===null?next:Math.min(version,next)
  }
  const items: ApiItem[] = []
  for (;;) {
    params.set('start', String(start))
    let headers: Headers
    let page: ApiItem[]
    try {
      const r = await zotFetch(userId, apiKey, 'items', params)
      headers = r.headers
      page = r.json as ApiItem[]
    } catch (err) {
      res.error = String(err).slice(0, 200)
      return res
    }
    observeVersion(headers)
    items.push(...page)
    opts.onProgress?.({ done: items.length, total: Math.max(items.length, parseInt(headers.get('total-results') ?? '0', 10)), current: '拉取条目' })
    if (page.length < 100) break
    start += 100
  }
  // 增量同步时，新增/更新附件不一定改变父条目版本；单独拉取变更附件并补拉其父条目，
  // 否则“远端后来补 PDF”会被 since= 过滤，本地题录永远无法升级。
  const forcedPdfParents = new Set<string>()
  const forcedNoteParents = new Set<string>()
  if (since) {
    const nested=new Set<string>()
    for(const item of items){
      if(typeof item.data.parentItem!=='string')continue
      if(item.data.itemType==='note')forcedNoteParents.add(item.data.parentItem)
      if(item.data.itemType==='annotation')nested.add(item.data.parentItem)
    }
    const attachmentParams = new URLSearchParams({ limit: '100', format: 'json', itemType: 'attachment', since })
    let attachmentStart = 0
    for (;;) {
      attachmentParams.set('start', String(attachmentStart))
      let attachmentPage: ApiItem[]
      try {
        const attachmentResponse = await zotFetch(userId, apiKey, 'items', attachmentParams)
        attachmentPage = attachmentResponse.json as ApiItem[]
        observeVersion(attachmentResponse.headers)
      } catch (err) {
        res.error = String(err).slice(0, 200)
        return res
      }
      for (const attachment of attachmentPage) {
        const parent = attachment.data.parentItem
        if (
          typeof parent === 'string' &&
          attachment.data.itemType === 'attachment' &&
          attachment.data.contentType === 'application/pdf' &&
          attachment.data.linkMode === 'imported_file'
        ) {
          forcedPdfParents.add(parent)
          if(nested.delete(attachment.key))forcedNoteParents.add(parent)
        }
      }
      if (attachmentPage.length < 100) break
      attachmentStart += 100
    }
    for(const keys of chunk([...nested],50)){
      try{
        const requested=new Set(keys)
        const response=await zotFetch(userId,apiKey,'items',new URLSearchParams({limit:'50',format:'json',itemKey:keys.join(',')}))
        observeVersion(response.headers)
        for(const attachment of response.json as ApiItem[]){
          if(requested.has(attachment.key)&&attachment.data.itemType==='attachment'&&typeof attachment.data.parentItem==='string')forcedNoteParents.add(attachment.data.parentItem)
        }
      }catch(error){res.error=String(error).slice(0,200);return res}
    }
    for (const keys of chunk([...new Set([...forcedPdfParents,...forcedNoteParents])],50)) {
      const requested=new Set(keys)
      const parentParams = new URLSearchParams({ limit: '50', format: 'json', itemKey: keys.join(',') })
      try {
        const parentResponse = await zotFetch(userId, apiKey, 'items', parentParams)
        const parents = parentResponse.json as ApiItem[]
        observeVersion(parentResponse.headers)
        for (const parent of parents) {
          if (requested.has(parent.key)&&parent.data.itemType !== 'attachment' && !items.some((item) => item.key === parent.key)) items.push(parent)
        }
      } catch (err) {
        res.error = String(err).slice(0, 200)
        return res
      }
    }
  }
  const papers=items.filter(item=>!['attachment','note','annotation'].includes(item.data.itemType))
  res.fetched = papers.length

  const upsertDir = (catName: string): string => {
    const dir = catName === 'inbox' ? path.join(libPapers, '99-inbox') : findCategoryDir(libPapers, catName)
    const d = dir ?? nextCategoryDir(libPapers, catName)
    fs.mkdirSync(d, { recursive: true })
    return d
  }

  // 3) 逐条落地。只在有文献可写时读取工作区索引。
  let bindingIndex: ReturnType<typeof indexZoteroBindings> | undefined
  for (let i = 0; i < papers.length; i++) {
    const it = papers[i]
    const title = (it.data.title || it.data.bookTitle || '').replace(/\s+/g, ' ').trim()
    opts.onProgress?.({ done: i + 1, total: papers.length, current: title })
    if (!title) continue
    try {
      const collectionsOf = (it.data.collections ?? []).map((k) => collName.get(k)).filter(Boolean) as string[]
      const catName = collectionsOf[0] || 'inbox'
      const bindings = bindingIndex ??= indexZoteroBindings(libPapers)
      const binding = bindings.find(it.key,scope,{title,doi:it.data.DOI})
      const existing = binding?.folder
      const dir = existing?path.dirname(existing):upsertDir(catName)
      const existingRecord = binding?.isRecord ?? false
      if (binding) {
        // upsert：远端版本更新则重写 md。题录条目需要额外检查子附件，
        // 因为 Zotero 新增 PDF 附件不一定改变父条目 version。
        const remoteNewer = (it.version ?? 0) > binding.version
        const inspectRecordPdf = existingRecord && (opts.mode === 'full' || forcedPdfParents.has(it.key))
        if (!remoteNewer && !inspectRecordPdf && !forcedNoteParents.has(it.key) && opts.mode!=='full') {
          res.skipped++
          continue
        }
      }
      const year = parseInt((it.data.date ?? '').match(/(19|20)\d{2}/)?.[0] ?? '', 10) || null
      const venue = it.data.publicationTitle || it.data.proceedingsTitle || it.data.bookTitle || it.data.publisher || ''
      const authors = (it.data.creators ?? [])
        .map((c) => c.name || `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim())
        .filter(Boolean)
        .join(', ')
      const tags = (it.data.tags ?? []).map((t) => t.tag.trim()).filter(Boolean)
      const doi = it.data.DOI || ''
      const abstract = stripHtml(it.data.abstractNote ?? '')

      // 3a) children：子笔记 + 标注 + 附件
      const notes: string[] = []
      const annotations = new Map<string,{ page: number | null; text: string; comment: string }>()
      let pdfKey: string | null = null
      try {
        const children=await readChildren(userId,apiKey,it.key)
        const take=(ch:ApiChild):void=>{
          const d = ch.data
          if(d.itemType==='note'&&d.note){
            if(d.tags?.some(tag=>tag.tag==='CSPAPER-reading-'+it.key)){
              let remembered:{hash?:string}={}
              try{remembered=JSON.parse(getMeta('zotero.pushedNote:'+userId+':'+it.key)??'{}')}catch{}
              if(remembered.hash===hashNote(d.note))return
            }
            notes.push(stripHtml(d.note))
          }
          if(d.itemType==='annotation'&&(d.annotationText||d.annotationComment))
            annotations.set(ch.key,{page:pageOf(d.annotationPosition),text:stripHtml(d.annotationText??''),comment:stripHtml(d.annotationComment??'')})
        }
        for(const child of children){
          take(child)
          if(child.data.itemType==='attachment'&&child.data.contentType==='application/pdf'){
            if(!pdfKey&&child.data.linkMode==='imported_file')pdfKey=child.key
            for(const nested of await readChildren(userId,apiKey,child.key))take(nested)
          }
        }
      } catch(error) { throw new Error('Zotero 子条目未完整获取：'+String(error)) }

      // 全量检查题录或附件变更指向题录时，只有远端确实有 stored PDF 才算更新；
      // 没有原文的合法题录在全量重复同步时仍按 skipped 处理。

      // 3b) 目录 + slug + 去重后落地
      const baseSlug=`${year ?? 'nd'}-${it.key.toLowerCase()}`
      const slug=existing?path.basename(existing):fs.existsSync(path.join(dir,baseSlug))
        ?baseSlug+'-'+createHash('sha256').update(scope).digest('hex').slice(0,8):baseSlug
      const dest = existing ?? path.join(dir, slug)
      if(!existing)fs.mkdirSync(dest, { recursive: true })

      // PDF：远端有 stored 附件且本地缺失/仍为题录时下载；已有真实原文不重复下载。
      const pdfPath = path.join(dest, 'paper.pdf')
      let hasPdf = false
      let downloadedPdf: Buffer | null = null
      if (fs.existsSync(pdfPath) && !(existing && existingRecord)) hasPdf = true
      const shouldDownloadPdf = downloadPdf && !!pdfKey && (!existing || existingRecord || !fs.existsSync(pdfPath))
      if (shouldDownloadPdf) {
        const u = `${API}/users/${encodeURIComponent(userId)}/items/${pdfKey}/file`
        let buf: Buffer
        try {
          const resp = await fetch(u, { headers: { 'Zotero-API-Version': API_VERSION, Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(60000) })
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          buf = Buffer.from(await resp.arrayBuffer())
          if (buf.length <= 512 || buf.subarray(0, 4).toString('latin1') !== '%PDF') throw new Error('附件内容不是有效 PDF')
        } catch (error) {
          // 不能把瞬时下载失败伪装成题录并推进 since 游标；保留游标后重试才能避免永久漏原文。
          throw new Error(`Zotero PDF 附件未下载：${String(error).slice(0, 120)}`)
        }
        downloadedPdf = buf
        hasPdf = true
        await new Promise((resolve) => setTimeout(resolve, 300)) // 附件下载限速
      }
      if (!hasPdf) {
        try {
          fs.writeFileSync(
            path.join(dest, 'paper.pdf'),
            await createPlaceholderPdf({ title, authors, year, venue, doi, abstract })
          )
        } catch { /* 占位失败也不阻断 md */ }
      }

      // 3c) md（含 doi 与「Zotero 标注」段）
      const doc=readPaperMarkdown(path.join(dest,'paper.pdf'),slug)
      if(existing&&!doc.raw)throw new Error('同步期间文献笔记已移动或清空，请重试')
      const previousKey='zotero.pull:'+normalizePath(s.libraryPath)+':'+userId+':'+it.key
      let previous:{fields?:Record<string,unknown>;digest?:string}={}
      try{previous=JSON.parse(getMeta(previousKey)??'{}')}catch{}
      const remoteFields={title,authors,year,venue,doi,abstract,tags,volume:it.data.volume??'',issue:it.data.issue??'',
        pages:it.data.pages??'',publisher:it.data.publisher??'',language:it.data.language??''}
      const localFields=parseFrontmatter(doc.raw)
      const patch:Record<string,unknown>={'zotero-version':Math.max(Number(localFields['zotero-version'])||0,it.version??0),
        zotero:it.key,'zotero-scope':scope,source_kind:hasPdf?'pdf':'record'}
      if(!existing)patch.status='unread'
      let preserved=false
      for(const [field,value] of Object.entries(remoteFields)){
        const local=localFields[field],before=previous.fields?.[field]
        const label=(input:unknown)=>Array.isArray(input)?JSON.stringify(input):String(input??'').trim()
        if(!existing||local===undefined||label(local)===label(before))patch[field]=value
        else if(label(local)!==label(value))preserved=true
      }
      const startMarker='<!-- cspaper:zotero:start -->',endMarker='<!-- cspaper:zotero:end -->'
      const section=[`## Zotero 来源：${title}`,doi?'DOI：'+doi:'',abstract?'### 摘要\n\n'+abstract:'',
        tags.length?'### 标签\n\n'+tags.map(tag=>'- '+tag).join('\n'):'',notes.length?'### 笔记\n\n'+notes.join('\n\n'):'',
        annotations.size?'### PDF 标注\n\n'+[...annotations.values()].map(a=>'> '+(a.page?'第 '+a.page+' 页 · ':'')+a.text+
          (a.comment?'\n\n备注：'+a.comment:'')).join('\n\n'):''].filter(Boolean).join('\n\n')
      const block=startMarker+'\n'+section+'\n'+endMarker
      const digest=(value:string)=>createHash('sha256').update(value.replace(/\r\n/g,'\n')).digest('hex')
      let md=doc.raw||'# '+title+'\n'
      const start=md.indexOf(startMarker),end=md.indexOf(endMarker)
      let savedDigest=previous.digest
      if(start<0&&end<0){md=md.trimEnd()+'\n\n'+block+'\n';savedDigest=digest(block)}
      else if(start>=0&&end>start&&digest(md.slice(start,end+endMarker.length))===previous.digest){
        md=md.slice(0,start)+block+md.slice(end+endMarker.length);savedDigest=digest(block)
      }else if(!md.includes(block))preserved=true
      md=patchFrontmatter(md,patch)
      const current=getSettings()
      if(normalizePath(current.libraryPath)!==normalizePath(s.libraryPath)||current.zoteroUserId?.trim()!==userId)
        throw new Error('工作区或 Zotero 账户已切换，停止同步')
      if(existing&&md===doc.raw&&!downloadedPdf){
        if(preserved)res.preserved=(res.preserved??0)+1
        res.skipped++
        continue
      }
      if (downloadedPdf && existing) {
        // 远端后来补 PDF 时，不能直接覆盖本地占位页；操作日志保留替换前 PDF/Markdown 备份。
        const db = getDb()
        const digest = createHash('sha256').update(downloadedPdf).digest('hex')
        const binding = createHash('sha256').update(scope+'\n'+normalizePath(pdfPath)).digest('hex').slice(0,16)
        const operationId = `zotero-sync-pdf-${binding}-${it.key}-${it.version ?? 0}-${digest}`
        const operation = runFileOperation(db, {
          id: operationId,
          kind: 'zotero.sync_pdf',
          target: `paper:${it.key}`,
          expectedVersion: String(it.version ?? 0),
          edits: [
            { path: pdfPath, content: downloadedPdf },
            { path: doc.path, content: md }
          ],
          commit: () => {
            db.prepare(`UPDATE papers SET source_kind='pdf',source_stamp=NULL,file_mtime=?,file_size=?,indexed=0,pvec=NULL,missing_at=NULL WHERE path=?`)
              .run(Date.now(), downloadedPdf.length, pdfPath)
          }
        })
        if (operation.state === 'failed') throw new Error(operation.error || 'Zotero PDF 替换失败')
      } else {
        if (downloadedPdf) fs.writeFileSync(pdfPath, downloadedPdf)
        writeFilesAtomically([{ path: doc.path, content: md }])
      }

      const merged = parseFrontmatter(md)
      bindings.remember(dest, merged)
      // 侧车使用合并后的元数据，引用与文献详情读取同一版本。
      try {
        const field=(name:string)=>String(merged[name]??'')
        const mergedYear=Number(merged.year)||null
        const cslTypes:Record<string,string>={journalArticle:'article-journal',conferencePaper:'paper-conference',book:'book',
          bookSection:'chapter',report:'report',thesis:'thesis',webpage:'webpage',preprint:'article'}
        const csl = {
          id: it.key,
          type: cslTypes[it.data.itemType]??'article-journal',
          title:field('title')||title,
          author: field('authors')===authors?(it.data.creators??[]).map(c=>c.name?{literal:c.name}:{family:c.lastName??'',given:c.firstName??''})
            :field('authors').split(/[,;，；]/).map(name=>name.trim()).filter(Boolean).map(literal=>({literal})),
          ...(mergedYear ? { issued: { 'date-parts': [[mergedYear]] } } : {}),
          ...(field('venue') ? { 'container-title': field('venue') } : {}),
          ...(field('doi') ? { DOI: field('doi') } : {}),
          ...(it.data.url ? { URL: it.data.url } : {}),
          abstract:field('abstract'),volume:field('volume'),issue:field('issue'),page:field('pages'),publisher:field('publisher'),language:field('language')
        }
        fs.writeFileSync(path.join(dest, `${slug}.csl.json`), JSON.stringify(csl, null, 2))
      } catch { /* 侧车失败不影响条目 */ }

      setMeta(previousKey,JSON.stringify({fields:remoteFields,digest:savedDigest}))
      if(preserved)res.preserved=(res.preserved??0)+1
      if(existing)res.updated=(res.updated??0)+1
      res.imported++
    } catch (error) {
      res.failed++
      res.errors?.push(`${title || it.key}: ${String(error).slice(0, 180)}`)
    }
  }

  // 有失败项不推进增量游标：失败条目 version ≤ 新游标后 since= 增量永远漏拉
  await scanLibraryAsync(s.libraryPath,{fresh:true})
  if (version && res.failed === 0) setMeta(syncKey(s),String(version))
  setMeta(lastSyncKey(s), new Date().toLocaleString('zh-CN'))
  res.ok = res.failed === 0
  if(res.failed) res.error=`有 ${res.failed} 条文献未同步，已保留游标；${(res.errors ?? []).slice(0,3).join('；')}`
  res.version = version
  return res
}

export function zoteroDataDirHint(): string {
  return path.join(app.getPath('appData'), 'Zotero')
}


export interface ZoteroPushResult {
  status:'created'|'updated'|'unchanged'|'conflict'|'no_content'
  pushed:number
  itemKey:string
  noteKey?:string
  message:string
}
const pushes=new Set<string>()
const zoteroItemKey=/^[A-Z0-9]{8}$/
const htmlEscape=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!))
const hashNote=(html:string)=>createHash('sha256').update(html.replace(/\r\n/g,'\n')).digest('hex')
const sameText=(value:unknown)=>String(value??'').trim().replace(/\s+/g,' ').toLowerCase()
const doiIdentity=(value:unknown)=>sameText(value).replace(/^https?:\/\/(?:dx\.)?doi\.org\//,'')

async function writeReadingNote(userId:string,apiKey:string,subpath:string,body:unknown,options:{key?:string;version?:number;token?:string}):Promise<{key:string;note?:string}> {
  const headers:Record<string,string>={'Zotero-API-Version':API_VERSION,'Zotero-API-Key':apiKey,'Content-Type':'application/json'}
  if(options.version!==undefined)headers['If-Unmodified-Since-Version']=String(options.version)
  if(options.token)headers['Zotero-Write-Token']=options.token
  const response=await fetch(API+'/users/'+encodeURIComponent(userId)+'/'+subpath,{
    method:options.key?'PATCH':'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(30000),redirect:'error'
  })
  if(response.status===409||response.status===412)throw new Error('Zotero 笔记刚被修改，请重新读取后再决定')
  if(response.status===403||response.status===401)throw new Error('请配置具有 Zotero 文献库写入权限的 API Key')
  if(!response.ok)throw new Error('Zotero 未保存阅读笔记（HTTP '+response.status+'）')
  if(options.key){
    const version=response.headers.get('last-modified-version')
    if(version){
      try{
        const current=(await zotFetch(userId,apiKey,subpath)).json as ApiChild
        if(current.key===options.key&&String(current.version)===version)return {key:options.key,note:current.data.note}
      }catch{ /* The write succeeded. Fall back to comparing the submitted HTML. */ }
    }
    return {key:options.key}
  }
  const result=await response.json() as {successful?:Record<string,{key?:string;data?:{key?:string;note?:string}}> ;success?:Record<string,string>;failed?:Record<string,{code?:number}>}
  const created=result.successful?.['0']?.key??result.successful?.['0']?.data?.key??result.success?.['0']
  if(!created||!zoteroItemKey.test(created)){
    const failure=result.failed?.['0']?.code
    throw new Error(failure?'Zotero 拒绝创建笔记（'+failure+'）':'尚未确认 Zotero 已保存笔记，可重新检查后重试')
  }
  return {key:created,note:result.successful?.['0']?.data?.note}
}

/** Export one ordinary Zotero child note, preserving local annotations and manually edited remote notes. */
export async function pushHighlightsToZotero(paperId:number):Promise<ZoteroPushResult> {
  const db=getDb(),settings=getSettings()
  const userId=settings.zoteroUserId?.trim(),apiKey=settings.zoteroApiKey?.trim()
  if(!userId||!apiKey)throw new Error('请先在「设置 → Zotero 同步」配置用户 ID 和有写入权限的 API Key')
  const row=db.prepare('SELECT id,path,slug,title,doi FROM active_papers WHERE id=?').get(paperId) as {id:number;path:string;slug:string;title:string;doi:string|null}|undefined
  if(!row)throw new Error('当前工作区找不到这篇文献')
  const local=readPaperMarkdown(row.path,row.slug)
  const metadata=parseFrontmatter(local.raw)
  const key=String(metadata.zotero??'').trim().toUpperCase()
  const scope=String(metadata['zotero-scope']??'')
  if(!zoteroItemKey.test(key))throw new Error('这篇文献没有关联 Zotero 条目，可以先导出 RIS 题录')
  if(scope&&scope.startsWith('group:'))throw new Error('这篇文献属于 Zotero 群组库，当前支持个人库写回')
  if(scope&&scope.startsWith('user:')&&scope!=='user:'+userId)throw new Error('这篇文献关联了另一 Zotero 账号')
  const token=userId+':'+key
  if(pushes.has(token))throw new Error('该文献正在写回 Zotero')
  pushes.add(token)
  try{
    const notes=notesFromMarkdown(local.raw)
    const marks=db.prepare("SELECT page,text,COALESCE(comment,'') AS comment FROM highlights WHERE paper_id=? AND trim(text)<>'' ORDER BY page,id").all(row.id) as Array<{page:number;text:string;comment:string}>
    if(!notes&&!marks.length)return {status:'no_content',pushed:0,itemKey:key,message:'这篇文献没有可写回的笔记或标注'}
    const parent=(await zotFetch(userId,apiKey,'items/'+key)).json as ApiItem
    const remoteDoi=doiIdentity(parent.data?.DOI),localDoi=doiIdentity(row.doi??metadata.doi)
    if(parent.key!==key||!parent.data||['note','annotation','attachment'].includes(parent.data.itemType)
        ||(scope!=='user:'+userId&&(remoteDoi&&localDoi?remoteDoi!==localDoi:sameText(parent.data.title)!==sameText(row.title)))){
      throw new Error('Zotero 中的目标条目与本地记录不匹配，请核对账号和条目')
    }
    const marker='CSPAPER-reading-'+key
    const children=await readChildren(userId,apiKey,key)
    const matches=children.filter(item=>item.data?.itemType==='note'&&item.data.tags?.some(tag=>tag.tag===marker))
    const conflict=(message:string,noteKey?:string):ZoteroPushResult=>({status:'conflict',pushed:0,itemKey:key,noteKey,message})
    if(matches.length>1)return conflict('Zotero 中有多份同源阅读笔记，请人工选定后再写回')
    const found=matches[0]
    const attachment=children.find(child=>child.data?.itemType==='attachment'&&child.data.contentType==='application/pdf'&&zoteroItemKey.test(child.key))
    let html='<div data-schema-version="9"><h1>CSPAPER 阅读笔记</h1><p>'+htmlEscape(row.title)+'</p>'
    if(notes)html+='<h2>笔记</h2><p>'+htmlEscape(notes).replace(/\r?\n/g,'<br>')+'</p>'
    if(marks.length)html+='<h2>摘录</h2>'+marks.map(mark=>{
      const page=Number.isInteger(mark.page)&&mark.page>0?'第 '+mark.page+' 页':'摘录'
      const link=attachment&&mark.page>0?'<a href="zotero://open-pdf/library/items/'+attachment.key+'?page='+mark.page+'">'+page+'</a>':page
      return '<p><strong>'+link+'</strong> '+htmlEscape(mark.text)+'</p>'+(mark.comment?'<p>备注：'+htmlEscape(mark.comment)+'</p>':'')
    }).join('')
    html+='</div>'
    const nextHash=hashNote(html),stateKey='zotero.pushedNote:'+token
    const currentHash=found&&hashNote(found.data.note??'')
    let previous:{key?:string;hash?:string;sourceHash?:string}={}
    try{previous=JSON.parse(getMeta(stateKey)??'{}')}catch{}
    if(found&&(currentHash===nextHash||(found.key===previous.key&&currentHash===previous.hash&&nextHash===previous.sourceHash))){
      setMeta(stateKey,JSON.stringify({key:found.key,hash:currentHash,sourceHash:nextHash}))
      return {status:'unchanged',pushed:0,itemKey:key,noteKey:found.key,message:'Zotero 已有相同的阅读笔记'}
    }
    if(found&&(found.key!==previous.key||currentHash!==previous.hash||!Number.isInteger(found.version))){
      return conflict('远端阅读笔记已更改，保留 Zotero 内容与本地记录',found.key)
    }
    if(!found&&previous.key)return conflict('已写回的 Zotero 笔记被删除或离开该条目，请在 Zotero 核对')
    if(normalizePath(getSettings().libraryPath)!==normalizePath(settings.libraryPath)||(getSettings().zoteroUserId??'').trim()!==userId)
      throw new Error('工作区或 Zotero 账户已切换，请重试')
    const saved=found
      ?await writeReadingNote(userId,apiKey,'items/'+found.key,{note:html},{key:found.key,version:found.version})
      :await writeReadingNote(userId,apiKey,'items',[{itemType:'note',parentItem:key,note:html,tags:[{tag:marker}]}],
        {token:createHash('sha256').update(token+':'+nextHash).digest('hex').slice(0,32)})
    setMeta(stateKey,JSON.stringify({key:saved.key,hash:hashNote(saved.note??html),sourceHash:nextHash}))
    return {status:found?'updated':'created',pushed:marks.length,itemKey:key,noteKey:saved.key,message:found?'Zotero 阅读笔记已更新':'已在 Zotero 创建阅读笔记'}
  }finally{pushes.delete(token)}
}
