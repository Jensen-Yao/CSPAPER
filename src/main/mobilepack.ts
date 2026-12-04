import crypto from 'node:crypto'
import fs from 'node:fs'
import { z } from 'zod'
import { createZip, type ZipEntry } from './zip'
import { getDb, getSettings } from './db'
import { ensureWorkspace } from './workspaces'
import { notesFromMarkdown, patchFrontmatter, readPaperMarkdown, replaceMarkdownNotes, type AtomicFileEdit } from './paper-files'
import { runFileOperation } from './operations/journal'

const maxPackBytes = 96 * 1024 * 1024
const statusSchema = z.enum(['unread', 'reading', 'read', 'todo', 'paused'])
const rectSchema = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().positive().max(1), h: z.number().positive().max(1) })
const ref = { slug: z.string().min(1).max(512), paperId: z.string().max(80).optional() }
const status = z.object({ ...ref, status: statusSchema, base: statusSchema.optional() })
const summary = z.object({ ...ref, summary: z.string().max(20000), base: z.string().max(20000).optional() })
const note = z.object({ ...ref, text: z.string().max(200000), base: z.string().max(200000).optional() })
const progress = z.object({ ...ref, page: z.number().int().min(1).max(100000), base: z.number().int().min(0).max(100000).optional() })
const timing = z.object({ ...ref, seconds: z.number().int().min(0).max(315360000) })
const highlight = z.object({ ...ref, id: z.string().max(100).optional(), page: progress.shape.page, text: z.string().min(1).max(20000), rects: z.array(rectSchema).max(300).default([]), color: z.enum(['yellow', 'blue', 'green', 'red']).default('yellow') })
const deletion = z.object({ ...ref, id: z.string().min(1).max(100), base: highlight.pick({page:true,text:true,rects:true,color:true}).optional() })
const dataSchema = z.object({
  app: z.literal('CSPAPER-Mobile'),
  format: z.union([z.literal(1), z.literal(2)]).default(1),
  workspaceId: z.string().max(100).optional(),
  deviceId: z.string().min(1).max(100).optional(),
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  highlights: z.array(highlight).max(20000).default([]),
  removedHighlights: z.array(deletion).max(20000).default([]),
  statuses: z.array(status).max(3000).default([]),
  summaries: z.array(summary).max(3000).default([]),
  notes: z.array(note).max(3000).default([]),
  progress: z.array(progress).max(3000).default([]),
  readSeconds: z.array(timing).max(3000).default([])
})
type TransferData = z.infer<typeof dataSchema>
type PaperRef = z.infer<typeof status>
interface PackPaper {
  id: number; slug: string; title: string; authors: string; year: number | null; venue: string
  category: string; path: string; status: PaperRef['status']; summary: string | null; added_at: string
  n_pages: number; last_page: number; opened_at: string | null
}
interface LibraryHighlight { id: number; paper_id: number; page: number; text: string; rects: string; color: string }

export interface MobilePackResult { papers: number; highlights: number; bytes: number; omitted: number }
export interface MobileMergeResult {
  mergedHighlights: number; removedHighlights: number; mergedStatus: number; mergedSummaries: number
  mergedNotes: number; mergedProgress: number; readSeconds: number; skipped: number; conflicts: string[]
}
export interface MobileMergePreview { workspaceId: string; data: TransferData; result: MobileMergeResult }

function activeWorkspace() {
  return ensureWorkspace(getDb(), getSettings().libraryPath)
}

function readNotes(paper: PackPaper) {
  const doc = readPaperMarkdown(paper.path, paper.slug)
  return { ...doc, text: notesFromMarkdown(doc.raw) }
}

export function exportMobilePack(destPath: string, send: (ev: string, payload: unknown) => void, category?: string): MobilePackResult {
  const db = getDb()
  const workspace = activeWorkspace()
  const papers = db.prepare(
    "SELECT id,slug,title,authors,year,venue,category,path,status,summary,n_pages,last_page,added_at,opened_at FROM active_papers WHERE source_kind='pdf' AND (? IS NULL OR category=?) ORDER BY COALESCE(opened_at,added_at) DESC,slug LIMIT 300"
  ).all(category ?? null,category ?? null) as PackPaper[]
  const total = (db.prepare('SELECT COUNT(*) AS n FROM active_papers WHERE ? IS NULL OR category=?').get(category ?? null,category ?? null) as { n: number }).n
  const paperIds = new Set<number>()
  const entries: ZipEntry[] = []
  const packPapers: Array<Omit<PackPaper, 'id' | 'path'> & { id: string; pdf: string; note: string }> = []
  let bytes = 0
  for (const [index, paper] of papers.entries()) {
    send('mobile:progress', { done: index, total: papers.length, current: paper.title })
    const { id, path: pdfPath, ...metadata } = paper
    const entry = 'pdfs/' + paper.slug + '.pdf'
    let pdf: Buffer
    try {
      const size = fs.statSync(pdfPath).size
      if (size + bytes > maxPackBytes - 1024 * 1024) continue
      pdf = fs.readFileSync(pdfPath)
      if (!pdf.subarray(0,1024).includes('%PDF-')) continue
    } catch { continue }
    let noteText = ''
    try { noteText = readNotes(paper).text.slice(0, 200000) } catch { /* PDF can still be exported if its sidecar is unavailable */ }
    entries.push({ name: entry, data: pdf })
    packPapers.push({ ...metadata, id: String(id), pdf: entry, note: noteText })
    paperIds.add(id)
    bytes += pdf.length + Buffer.byteLength(entry) * 2 + 76
  }
  if (!packPapers.length) throw new Error('当前文库没有可导出的 PDF，或文件超过单包 96 MB 上限')
  const mappedHighlights = db.prepare(
    'SELECT highlight_id, mobile_id FROM mobile_highlight_ids WHERE workspace_id=? AND highlight_id IS NOT NULL'
  ).all(workspace.id) as Array<{ highlight_id: number; mobile_id: string }>
  const mobileIds = new Map(mappedHighlights.map(row => [row.highlight_id, row.mobile_id]))
  const slugs = new Map(packPapers.map(paper => [Number(paper.id), paper.slug]))
  const highlights = (db.prepare(
    'SELECT h.id,h.paper_id,h.page,h.text,h.rects,h.color FROM highlights h JOIN active_papers p ON p.id=h.paper_id ORDER BY h.id'
  ).all() as LibraryHighlight[]).filter(h => paperIds.has(h.paper_id)).flatMap(h => {
    try {
      const result = z.array(rectSchema).safeParse(JSON.parse(h.rects))
      return [{ id: mobileIds.get(h.id) ?? 'desktop-' + h.id, slug: slugs.get(h.paper_id), paperId: String(h.paper_id), page: h.page, text: h.text, rects: result.success ? result.data : [], color: h.color }]
    } catch { return [] }
  })
  const manifest = Buffer.from(JSON.stringify({
    format: 2, app: 'CSPAPER', workspaceId: workspace.id, workspaceName: workspace.displayName || undefined,
    exportedAt: new Date().toISOString(), papers: packPapers, highlights
  }), 'utf8')
  if (manifest.length > 8 * 1024 * 1024 || bytes + manifest.length + 120 > maxPackBytes) {
    throw new Error('包内笔记或标注超过移动端数据包大小上限')
  }
  entries.push({ name: 'library.json', data: manifest })
  const archive = createZip(entries)
  const temporary = destPath + '.' + crypto.randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temporary, archive, { flag: 'wx' })
    fs.renameSync(temporary, destPath)
  } finally { fs.rmSync(temporary, { force: true }) }
  send('mobile:progress', { done: papers.length, total: papers.length, current: '' })
  return { papers: packPapers.length, highlights: highlights.length, bytes: archive.length, omitted: total - packPapers.length }
}

function planMerge(data: TransferData, workspaceId: string) {
  const db = getDb()
  const legacy = data.format === 1
  if (!legacy && (data.workspaceId !== workspaceId || !data.deviceId || !data.sequence)) {
    throw new Error('此文件属于其他工作区或缺少会话标识。请切换到导出数据包的工作区后重试。')
  }
  const device = legacy ? 'legacy' : data.deviceId!
  const sequence = legacy ? 0 : data.sequence!
  const papers = db.prepare('SELECT id,slug,title,path,status,summary,last_page,n_pages FROM active_papers').all() as PackPaper[]
  const byId = new Map(papers.map(p => [String(p.id), p]))
  const bySlug = new Map(papers.map(p => [p.slug, p]))
  const existingField = db.prepare('SELECT sequence,value FROM mobile_transfer_state WHERE workspace_id=? AND device_id=? AND paper_id=? AND field=?')
  const upsertField = db.prepare(
    'INSERT INTO mobile_transfer_state(workspace_id,device_id,paper_id,field,sequence,value) VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,device_id,paper_id,field) DO UPDATE SET sequence=excluded.sequence,value=excluded.value'
  )
  const changes: Array<() => void> = []
  const edits = new Map<string,AtomicFileEdit>()
  const result: MobileMergeResult = { mergedHighlights: 0, removedHighlights: 0, mergedStatus: 0, mergedSummaries: 0, mergedNotes: 0, mergedProgress: 0, readSeconds: 0, skipped: 0, conflicts: [] }
  const resolve = (entry: { slug: string; paperId?: string }) => {
    const paper = legacy ? bySlug.get(entry.slug) : byId.get(entry.paperId ?? '')
    if (!paper) result.skipped++
    return paper
  }
  const seenFields = new Set<string>()
  function stageField<T extends string | number>(paper: PackPaper, field: string, next: T, current: T, base: T | undefined, canImportLegacy: boolean, apply: () => void): boolean {
    const key = paper.id + ':' + field
    if (seenFields.has(key)) { result.skipped++; return false }
    seenFields.add(key)
    const previous = existingField.get(workspaceId, device, paper.id, field) as { sequence: number; value: string } | undefined
    if (!legacy && previous && sequence <= previous.sequence) return false
    if (next !== current && !(legacy ? canImportLegacy : current === base || previous?.value === JSON.stringify(current))) {
      result.conflicts.push(paper.title + ' · ' + field)
      return false
    }
    if (!legacy) changes.push(() => { upsertField.run(workspaceId, device, paper.id, field, sequence, JSON.stringify(next)) })
    if (next === current) return false
    changes.push(apply)
    return true
  }
  const putStatus = db.prepare('UPDATE papers SET status=?,source_stamp=NULL WHERE id=?')
  const putSummary = db.prepare('UPDATE papers SET summary=? WHERE id=?')
  const putProgress = db.prepare('UPDATE papers SET last_page=?,furthest_page=max(COALESCE(furthest_page,0),?) WHERE id=?')
  const putTime = db.prepare('UPDATE papers SET read_seconds=COALESCE(read_seconds,0)+? WHERE id=?')
  const logTime = db.prepare("INSERT INTO read_log(day,paper_id,seconds) VALUES(date('now','localtime'),?,?) ON CONFLICT(day,paper_id) DO UPDATE SET seconds=seconds+excluded.seconds")
  for (const entry of data.statuses) {
    const p = resolve(entry)
    if (!p) continue
    try {
      const doc = readPaperMarkdown(p.path,p.slug)
      const content = patchFrontmatter(doc.raw || '# '+p.title+'\n',{ status:entry.status })
      if (stageField(p,'状态',entry.status,p.status,entry.base,p.status === 'unread',()=>{ putStatus.run(entry.status,p.id) })) {
        edits.set(doc.path,{ path:doc.path,content })
        result.mergedStatus++
      }
    } catch { result.conflicts.push(p.title + ' · 状态文件不可用') }
  }
  for (const entry of data.summaries) {
    const p = resolve(entry)
    const current = p?.summary ?? ''
    if (p && stageField(p,'小结',entry.summary,current,entry.base,!current,()=>{ putSummary.run(entry.summary,p.id) })) result.mergedSummaries++
  }
  for (const entry of data.progress) {
    const p = resolve(entry)
    if (!p) continue
    const current = p.last_page ?? 0
    const next = p.n_pages > 0 ? Math.min(entry.page,p.n_pages) : entry.page
    if (stageField(p,'阅读位置',next,current,entry.base,next > current,()=>{ putProgress.run(next,next,p.id) })) result.mergedProgress++
  }
  for (const entry of data.notes) {
    const p = resolve(entry)
    if (!p) continue
    try {
      const doc = readNotes(p)
      const next = entry.text.trim()
      const raw = edits.get(doc.path)?.content as string | undefined
      const content = replaceMarkdownNotes(raw || doc.raw || '# ' + p.title + '\n',next)
      if (stageField(p,'笔记',next,doc.text,entry.base,!doc.text,()=>{})) {
        edits.set(doc.path,{ path: doc.path, content })
        result.mergedNotes++
      }
    } catch { result.conflicts.push(p.title + ' · 笔记文件不可用') }
  }
  for (const entry of data.readSeconds) {
    const p = resolve(entry)
    if (!p || seenFields.has(p.id + ':时间')) continue
    seenFields.add(p.id + ':时间')
    const previous = existingField.get(workspaceId,device,p.id,'时间') as { value: string } | undefined
    const delta = entry.seconds - Number(previous?.value ?? 0)
    if (delta <= 0) continue
    changes.push(() => {
      upsertField.run(workspaceId,device,p.id,'时间',sequence,JSON.stringify(entry.seconds))
      putTime.run(delta,p.id)
      logTime.run(p.id,delta)
    })
    result.readSeconds += delta
  }
  const lookupHighlight = db.prepare('SELECT highlight_id FROM mobile_highlight_ids WHERE workspace_id=? AND mobile_id=? AND paper_id=?')
  const duplicateHighlight = db.prepare('SELECT id FROM highlights WHERE paper_id=? AND page=? AND text=? AND (rects=? OR ?=1) LIMIT 1')
  const addHighlight = db.prepare('INSERT INTO highlights(paper_id,page,rects,text,color) VALUES(?,?,?,?,?)')
  const putHighlight = db.prepare('INSERT INTO mobile_highlight_ids(workspace_id,mobile_id,paper_id,highlight_id) VALUES(?,?,?,?) ON CONFLICT(workspace_id,mobile_id,paper_id) DO UPDATE SET highlight_id=excluded.highlight_id')
  const deleteHighlight = db.prepare('DELETE FROM highlights WHERE id=? AND paper_id=?')
  const linked = new Set<string>()
  for (const entry of legacy ? [] : data.removedHighlights) {
    const p = resolve(entry)
    if (!p || linked.has(p.id + ':' + entry.id)) continue
    linked.add(p.id + ':' + entry.id)
    const existing = lookupHighlight.get(workspaceId,entry.id,p.id) as { highlight_id: number | null } | undefined
    const desktopId = /^desktop-(\d+)$/.exec(entry.id)
    const candidate = existing?.highlight_id ?? (desktopId ? Number(desktopId[1]) : null)
    const current = candidate ? db.prepare('SELECT page,text,rects,color FROM highlights WHERE id=? AND paper_id=?').get(candidate,p.id) as LibraryHighlight | undefined : undefined
    if (current) {
      let stored: unknown
      try { stored=JSON.parse(current.rects || '[]') } catch { stored=null }
      const checked=z.array(rectSchema).safeParse(stored)
      if (!entry.base || current.page!==entry.base.page || current.text!==entry.base.text || (current.color||'yellow')!==entry.base.color
        || !checked.success || JSON.stringify(checked.data)!==JSON.stringify(entry.base.rects)) {
        result.conflicts.push(p.title + ' · 标注已在桌面修改')
        continue
      }
    }
    changes.push(() => {
      if (current) deleteHighlight.run(candidate,p.id)
      putHighlight.run(workspaceId,entry.id,p.id,null)
    })
    if (current) result.removedHighlights++
  }
  for (const entry of data.highlights) {
    const p = resolve(entry)
    if (!p) continue
    if (p.n_pages > 0 && entry.page > p.n_pages) { result.skipped++; continue }
    const rects = JSON.stringify(entry.rects)
    const id = entry.id || 'legacy-' + crypto.createHash('sha256').update(JSON.stringify([entry.page,entry.text,rects])).digest('hex')
    const key = p.id + ':' + id
    if (linked.has(key) || lookupHighlight.get(workspaceId,id,p.id)) continue
    linked.add(key)
    const duplicate = duplicateHighlight.get(p.id,entry.page,entry.text,rects,legacy && entry.rects.length === 0 ? 1 : 0) as { id: number } | undefined
    changes.push(() => {
      const highlightId = duplicate?.id ?? Number(addHighlight.run(p.id,entry.page,rects,entry.text,entry.color).lastInsertRowid)
      putHighlight.run(workspaceId,id,p.id,highlightId)
    })
    if (!duplicate) result.mergedHighlights++
  }
  return { edits:[...edits.values()], changes, result }
}

export function previewMobileNotes(jsonPath: string): MobileMergePreview {
  const size = fs.statSync(jsonPath).size
  if (size > 16 * 1024 * 1024) throw new Error('阅读数据文件超过 16 MB 上限')
  const parsed = dataSchema.safeParse(JSON.parse(fs.readFileSync(jsonPath,'utf8')))
  if (!parsed.success) throw new Error('这不是有效的 CSPAPER 阅读数据文件')
  const workspaceId = activeWorkspace().id
  return { workspaceId, data: parsed.data, result: planMerge(parsed.data,workspaceId).result }
}

export function mergeMobileNotes(preview: MobileMergePreview): MobileMergeResult {
  if (activeWorkspace().id !== preview.workspaceId) throw new Error('当前工作区已切换，请重新选择并预览阅读数据')
  const db = getDb()
  const { edits, changes, result } = planMerge(preview.data,preview.workspaceId)
  if (JSON.stringify(result) !== JSON.stringify(preview.result)) throw new Error('文库内容在预览后已变化，请重新预览再合并')
  const commit = db.transaction(() => { for (const change of changes) change() })
  if (edits.length) {
    const operation = runFileOperation(db,{ id: crypto.randomUUID(),kind:'mobile-merge',target:preview.workspaceId,edits,commit })
    if (operation.state !== 'committed') throw new Error(operation.error || '保存阅读笔记时发生错误')
  } else commit()
  return result
}
