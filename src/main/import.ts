import { ensureWorkspace } from './workspaces'
import { paperFiles, ownsPaperDirectory, isWithinDirectory, normalizePath } from './paper-files'
import { excludePaperPath, updatePaperMetadata } from './paper-service'
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { shell } from 'electron'
import { getDb, getSettings, scanLibraryAsync, setExtraCats, getExtraCats } from './db'
import { extractPages } from './ingest'
import { modelJobText } from './chat/jobs'
import { parseModelJsonObject } from './chat/planning'
import { enqueueSummaries } from './insight'
import { renameWithRetry } from './fs-retry'

export interface ImportOutcome {
  file: string
  // 源文件完整路径（弹窗按它精确匹配队列行，避免不同目录同名文件错位）
  path?: string
  ok: boolean
  slug?: string
  title?: string
  category?: string
  classified: boolean
  skipped?: boolean
  error?: string
}

// 内容指纹：首 256KB 哈希 + 文件大小（导入去重，避免同一 PDF 重复入库）
export function fingerprintFile(p: string): string {
  const fd = fs.openSync(p, 'r')
  try {
    const buf = Buffer.alloc(256 * 1024)
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0)
    const size = fs.fstatSync(fd).size
    return crypto.createHash('sha1').update(buf.subarray(0, bytes)).update(String(size)).digest('hex')
  } finally {
    fs.closeSync(fd)
  }
}

function titleFromFilename(p: string): { base: string; year: number | null } {
  const base = path.basename(p, path.extname(p))
  const ym = base.match(/(19|20)\d{2}/)
  return { base, year: ym ? parseInt(ym[0]) : null }
}

function slugify(s: string): string {
  // 保留 CJK（中文论文标题也能生成可读 slug），仅替换文件系统不安全字符
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\u3400-\u4dbf]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'paper'
  )
}


// ---------- Crossref 免 Key 元数据：从正文里的 DOI 拉权威题录 ----------
export async function crossrefMeta(doi: string): Promise<{ title: string; authors: string; year: number | null; venue: string } | null> {
  try {
    const r = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, { signal: AbortSignal.timeout(12000) })
    if (!r.ok) return null
    const j = (await r.json()) as { message?: Record<string, unknown> }
    const m = j.message ?? {}
    const title = Array.isArray(m.title) ? String(m.title[0] ?? '') : String(m.title ?? '')
    if (!title) return null
    const authors = ((m.author ?? []) as Array<{ given?: string; family?: string; name?: string }>)
      .map((a) => [a.given, a.family].filter(Boolean).join(' ').trim() || a.name || '')
      .filter(Boolean)
      .join(', ')
    const dp = (m.issued ?? {}) as { 'date-parts'?: number[][] }
    const year = dp['date-parts']?.[0]?.[0] ?? null
    const ct = (m['container-title'] ?? []) as string[]
    return { title: String(title), authors, year: typeof year === 'number' ? year : null, venue: String(ct[0] ?? '') }
  } catch {
    return null
  }
}

async function classify(firstPages: string,root:string): Promise<{
  title: string
  authors: string
  year: number | null
  venue: string
  categorySlug: string
  paperSlug: string
} | null> {
  const db = getDb()
  const cats = [...new Set((db.prepare('SELECT DISTINCT category FROM papers WHERE library_root=?').all(normalizePath(root)) as Array<{ category: string }>).map((r) => r.category))]
  const prompt =
    `你是文献管理助手。根据论文首页文本，把它归入最合适的分类。` +
    `现有分类（可直接使用，去掉编号前缀）：${cats.join('、')}。` +
    `如果都不合适，提议一个新的英文短分类（kebab-case，不超过 4 个单词）。` +
    `只输出 JSON，格式：{"title":"英文标题","authors":"A, B, C et al.","year":2024,"venue":"期刊/会议或arXiv","category_slug":"tsfm-foundations","paper_slug":"2024-短名-kebab"}。` +
    `paper_slug 以年份开头，不超过 5 个单词。不要输出任何其他内容。`
  const out = await modelJobText([
    { role: 'system', content: prompt },
    { role: 'user', content: firstPages.slice(0, 4000) }
  ], { kind: 'metadata', title: '导入题录识别', workspaceId:ensureWorkspace(db,root).id })
  try {
    const json = parseModelJsonObject(out) as Record<string, unknown>
    if (!json.title || !json.category_slug) return null
    return {
      title: String(json.title),
      authors: String(json.authors ?? ''),
      year: parseInt(String(json.year ?? '')) || null,
      venue: String(json.venue ?? ''),
      categorySlug: slugify(String(json.category_slug)),
      paperSlug: String(json.paper_slug ?? '')
    }
  } catch {
    return null
  }
}

// 分类名只做文件系统安全清洗（保留中文），不像 slug 那样限制为 a-z0-9-
export function sanitizeCategoryName(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+/, '')
      .slice(0, 40)
  )
}

const eqName = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

export function nextCategoryDir(libPapers: string, name: string): string {
  const nums = fs
    .readdirSync(libPapers)
    .map((d) => parseInt(d.match(/^(\d+)-/)?.[1] ?? '0'))
    .filter((n) => !isNaN(n))
  const next = (nums.length ? Math.max(...nums) : 0) + 1
  return path.join(libPapers, `${String(next).padStart(2, '0')}-${name}`)
}

// 分类目录名 = NN-<分类名>；按去掉编号前缀后的名字匹配（大小写不敏感，兼容历史英文 slug）
export function findCategoryDir(libPapers: string, name: string): string | null {
  const hit = fs
    .readdirSync(libPapers)
    .filter((d) => !d.startsWith('.') && fs.statSync(path.join(libPapers, d)).isDirectory())
    .find((d) => eqName(d.replace(/^\d+-/, ''), name))
  return hit ? path.join(libPapers, hit) : null
}

// 展开导入路径里的目录（递归收集 PDF），并剔除文献库自身（把库拖进来等于自我复制）
function expandFiles(paths: string[], libraryPath: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const under = (p: string): boolean => {
    const a = path.resolve(p).toLowerCase()
    const l = path.resolve(libraryPath).toLowerCase()
    return a === l || a.startsWith(l + path.sep)
  }
  const walk = (p: string, depth: number): void => {
    if (out.length >= 800) return
    const st = fs.statSync(p)
    if (st.isFile()) {
      if (p.toLowerCase().endsWith('.pdf') && !under(p)) {
        const key = path.resolve(p).toLowerCase()
        if (!seen.has(key)) {
          seen.add(key)
          out.push(p)
        }
      }
      return
    }
    if (!st.isDirectory() || depth > 3 || under(p)) return
    for (const e of fs.readdirSync(p)) walk(path.join(p, e), depth + 1)
  }
  for (const p of paths) {
    try {
      walk(p, 0)
    } catch {
      /* 单路径失败跳过 */
    }
  }
  return out
}

// ---------- 导入预检：先逐篇识别推荐分类，用户确认/调整后再导入 ----------
// 识别结果缓存（按 mtime 失效）：预检跑过的文件导入时直接复用，不重复调 AI
interface ClassifyInfo {
  title: string
  authors: string
  year: number | null
  venue: string
  categorySlug: string
  paperSlug: string
  mtime: number
}
const classifyCache = new Map<string, ClassifyInfo>()

async function classifyCached(src: string,root:string): Promise<ClassifyInfo | null> {
  let mtime = 0
  try {
    mtime = fs.statSync(src).mtimeMs
  } catch {
    /* 读取失败让 extractPages 报具体错误 */
  }
  const key=JSON.stringify([root,src])
  const hit = classifyCache.get(key)
  if (hit && hit.mtime === mtime) return hit
  const pages = await extractPages(src, 2)
  const info = await classify(pages.slice(0, 2).join('\n'),root)
  if (!info) return null
  const full = { ...info, mtime }
  classifyCache.set(key, full)
  return full
}

export interface PreviewItem {
  file: string
  path: string
  ok: boolean
  category?: string
  title?: string
  error?: string
}

// 与导入共用串行链：预检没跑完时导入排在其后，缓存结果直接复用
export function previewImport(paths: string[], send: (ev: string, p: unknown) => void): Promise<PreviewItem[]> {
  const run = importChain.catch(() => undefined).then(() => previewImportInternal(paths, send))
  importChain = run.catch(() => undefined)
  return run
}

async function previewImportInternal(paths: string[], send: (ev: string, p: unknown) => void): Promise<PreviewItem[]> {
  const s = getSettings()
  const files = expandFiles(paths, s.libraryPath)
  const out: PreviewItem[] = []
  for (let i = 0; i < files.length; i++) {
    const src = files[i]
    send('preview:progress', { done: i, total: files.length, current: path.basename(src) })
    let item: PreviewItem
    if (!s.apiKey) {
      item = { file: path.basename(src), path: src, ok: true, category: 'inbox' }
    } else {
      try {
        const info = await classifyCached(src,s.libraryPath)
        item = info
          ? { file: path.basename(src), path: src, ok: true, category: info.categorySlug, title: info.title }
          : { file: path.basename(src), path: src, ok: false, error: 'AI 未返回有效结果，导入时将放入未分类' }
      } catch (err) {
        item = { file: path.basename(src), path: src, ok: false, error: String(err) }
      }
    }
    out.push(item)
    send('preview:file', item)
  }
  send('preview:progress', { done: files.length, total: files.length, current: '' })
  return out
}

export interface ImportItem {
  path: string
  // 逐篇目标分类：'' = AI 自动推荐；'inbox' = 未分类；其余为分类名
  category?: string
  // 已知元数据（浏览器插件/题录导入）：提供时跳过 AI 识别直接采用
  meta?: { title: string; authors?: string; year?: number | null; venue?: string }
}

function normalizeItems(items: Array<string | ImportItem>): ImportItem[] {
  return items.map((x) => (typeof x === 'string' ? { path: x } : x))
}

// 导入串行化：窗口拖入/弹窗/文件夹导入可能并发触发，链式排队避免 copy+scan 互相踩
let importChain: Promise<unknown> = Promise.resolve()
export function importPapers(items: Array<string | ImportItem>, send: (ev: string, p: unknown) => void): Promise<ImportOutcome[]> {
  const settings=getSettings()
  const run = importChain.catch(() => undefined).then(() => importPapersInternal(normalizeItems(items), send,settings))
  importChain = run.catch(() => undefined)
  return run
}

async function importPapersInternal(items: ImportItem[], send: (ev: string, p: unknown) => void,s:ReturnType<typeof getSettings>): Promise<ImportOutcome[]> {
  const root=normalizePath(s.libraryPath)
  const libPapers = path.join(s.libraryPath, 'papers')
  fs.mkdirSync(libPapers, { recursive: true })
  // 每个文件的目标分类：该项路径（含文件夹展开出的文件）继承其选择；空串 = AI 自动
  const fileCat = new Map<string, string>()
  const metaByFile = new Map<string, NonNullable<ImportItem['meta']>>()
  const files: string[] = []
  const seen = new Set<string>()
  for (const it of items) {
    for (const f of expandFiles([it.path], s.libraryPath)) {
      const key = path.resolve(f).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      fileCat.set(f, it.category ?? '')
      if (it.meta) metaByFile.set(f, it.meta)
      files.push(f)
    }
  }
  const outcomes: ImportOutcome[] = []
  const importedPaths:string[]=[]
  const db = getDb()
  const fpHas=db.prepare('SELECT path FROM import_files WHERE library_root=? AND fp=?')
  const fpIns=db.prepare('INSERT OR REPLACE INTO import_files(library_root,fp,path) VALUES(?,?,?)')
  const legacy=db.prepare('SELECT 1 FROM import_fp WHERE fp=?')
  const libraryPdfs=db.prepare("SELECT path FROM papers WHERE library_root=? AND source_kind='pdf' AND deleted_at IS NULL AND missing_at IS NULL")
  for (let i = 0; i < files.length; i++) {
    const src = files[i]
    send('import:progress', { done: i, total: files.length, current: path.basename(src) })
    // 内容去重：同一 PDF（含桥接/题录导入）只入一次库
    let fp = ''
    let fpChecked = false
    try {
      fp = fingerprintFile(src)
      let existing=(fpHas.get(root,fp) as {path:string}|undefined)?.path
      if (!existing && legacy.get(fp)) {
        const size=fs.statSync(src).size
        for(const row of libraryPdfs.iterate(root) as Iterable<{path:string}>) {
          if(fs.statSync(row.path,{throwIfNoEntry:false})?.size===size && fingerprintFile(row.path)===fp) {
            existing=row.path; fpIns.run(root,fp,existing); break
          }
        }
      }
      if (existing && fs.existsSync(existing)) {
        const found=db.prepare('SELECT slug,title FROM papers WHERE library_root=? AND path=? AND deleted_at IS NULL').get(root,existing) as {slug:string;title:string}|undefined
        const oc: ImportOutcome = { ...found,file: path.basename(src), path: src, ok: true, skipped: true, classified: false }
        outcomes.push(oc)
        send('import:file', oc)
        continue
      }
      fpChecked = true // 先查重；插入推迟到导入成功（失败文件不得永久判重）
    } catch { /* 指纹失败不阻断导入 */ }
    const fb = titleFromFilename(src)
    let title = fb.base
    let authors = ''
    let year = fb.year
    let venue = ''
    let categorySlug = 'inbox'
    let paperSlug = slugify(fb.base)
    let classified = false
    let aiCat: string | null = null
    try {
      const meta = metaByFile.get(src)
      if (meta?.title) {
        // 外部已带元数据（浏览器插件保存/题录导入）：直接采用，不调 AI
        title = meta.title
        authors = meta.authors || ''
        year = meta.year ?? year
        venue = meta.venue || ''
        paperSlug = slugify(`${year ?? ''}-${title}`)
      } else if (s.apiKey) {
        // 预检过则直接命中缓存；没预检过（拖入即导、AI 中途断开重试）现场识别
        const info = await classifyCached(src,s.libraryPath)
        if (info) {
          title = info.title
          authors = info.authors
          year = info.year ?? year
          venue = info.venue
          categorySlug = info.categorySlug
          paperSlug = info.paperSlug ? slugify(info.paperSlug) : slugify(`${year ?? ''}-${info.title}`)
          aiCat = info.categorySlug
        }
      }
      // 用户在队列里选了分类就以其为准（与 AI 推荐一致时仍算 AI 归类）
      // 免 Key 补充：识别正文 DOI → Crossref 元数据（有 Key 时 AI 已处理）
      if (!meta && !s.apiKey && title === fb.base) {
        try {
          const pages = await extractPages(src, 1)
          const doi = (pages[0] ?? '').match(/10\.\d{4,9}\/[^\s"）)]+/i)?.[0]
          if (doi) {
            const m = await crossrefMeta(doi)
            if (m?.title) {
              title = m.title
              authors = m.authors
              year = m.year ?? year
              venue = m.venue
              paperSlug = slugify(`${m.year ?? ''}-${m.title}`)
            }
          }
        } catch { /* 离线环境跳过 */ }
      }

      // 导入重命名模板（W9，对标 ZotFile）：{author}_{year}_{title} 占位符，只影响落盘文件夹名
      const tpl = (s.renameTemplate || '{title}').slice(0, 120)
      if (tpl.trim() && tpl !== '{title}') {
        const filled = tpl
          .replace(/\{author\}/gi, authors.split(/[,;，；]/)[0]?.trim() || '')
          .replace(/\{year\}/gi, String(year ?? ''))
          .replace(/\{title\}/gi, title)
        const tslug = slugify(filled)
        if (tslug && tslug !== 'paper') paperSlug = tslug
      }


      const manualCat = sanitizeCategoryName(fileCat.get(src) ?? '')
      if (manualCat && manualCat !== 'inbox') {
        categorySlug = manualCat
        classified = manualCat === aiCat
      } else if (manualCat === 'inbox') {
        categorySlug = 'inbox'
      } else if (aiCat) {
        classified = true
      }
      // 目标文件夹：已有分类复用，新分类建 NN-<名称>
      let dir = categorySlug === 'inbox' ? path.join(libPapers, '99-inbox') : findCategoryDir(libPapers, categorySlug)
      if (!dir) dir = nextCategoryDir(libPapers, categorySlug)
      let slug = paperSlug
      let dest = path.join(dir, slug)
      let k = 2
      while (fs.existsSync(dest)) slug = `${paperSlug}-${k++}`, dest = path.join(dir, slug)
      fs.mkdirSync(dir,{recursive:true})
      const staging=fs.mkdtempSync(path.join(s.libraryPath,'.cspaper-import-'))
      try {
        fs.copyFileSync(src,path.join(staging,'paper.pdf'))
      const note = `---\ntitle: "${title.replace(/"/g, "'")}"\nauthors: "${authors.replace(/"/g, "'")}"\nyear: ${year ?? 'null'}\nvenue: "${venue.replace(/"/g, "'")}"\ntags: [status/unread]\nstatus: unread\n---\n\n# ${title}\n\n- **作者:** ${authors || '（作者见原文）'}\n- **发表:** ${venue || `${year ?? ''}（待核实）`}\n- **来源:** 本地导入（${path.basename(src)}）${classified ? '，AI 自动归类' : ''}\n\n## 速览\n\n（导入时未生成摘要。）\n\n## 阅读状态\n\n- ${new Date().getFullYear()} 通过应用内导入入库，未精读。\n`
        fs.writeFileSync(path.join(staging,slug+'.md'),note)
        fs.renameSync(staging,dest)
        importedPaths.push(path.join(dest,'paper.pdf'))
      } finally {
        if (fs.existsSync(staging)) fs.rmSync(staging,{recursive:true})
      }
      // 导入成功才落指纹（此前先落库：失败的文件重试会被误判重复，永远导不进来）
      if (fpChecked && fp) {
        try {
          fpIns.run(root,fp,path.join(dest,'paper.pdf'))
        } catch { /* 指纹失败不阻断 */ }
      }
      const oc: ImportOutcome = { file: path.basename(src), path: src, ok: true, slug, title, category: path.basename(dir).replace(/^\d+-/, ''), classified }
      outcomes.push(oc)
      send('import:file', oc)
    } catch (err) {
      const oc: ImportOutcome = { file: path.basename(src), path: src, ok: false, classified: false, error: String(err) }
      outcomes.push(oc)
      send('import:file', oc)
    }
  }
  send('import:progress', { done: files.length, total: files.length, current: '' })
  await scanLibraryAsync(s.libraryPath,{fresh:true})
  // 导入即分析：配置了 API Key 时，后台排队为新文献生成 AI 小结
  if (s.apiKey) {
    const lookup=db.prepare('SELECT id FROM papers WHERE library_root=? AND path=?')
    const ids=importedPaths.flatMap(file=>{const row=lookup.get(root,file) as {id:number}|undefined;return row?[row.id]:[]})
    if (ids.length) enqueueSummaries(ids, send,s)
  }
  return outcomes
}

// ---------- 手动归类：把论文文件夹移到目标分类（保留行身份，不触发重新嵌入） ----------
export function movePaperToCategory(
  paperId: number,
  categoryName: string,
  libPapers: string
): { category: string; path: string; moved: boolean } | null {
  const db = getDb()
  const p = db.prepare('SELECT id, slug, path FROM papers WHERE id=?').get(paperId) as
    | { id: number; slug: string; path: string }
    | undefined
  if (!p) return null
  const name = sanitizeCategoryName(categoryName)
  if (!name) throw new Error('分类名无效')
  fs.mkdirSync(libPapers,{recursive:true})
  let destDir = findCategoryDir(libPapers, name)
  if (!destDir) destDir = nextCategoryDir(libPapers, name)
  const dest = path.join(destDir, p.slug)
  if (path.resolve(dest) === path.resolve(path.dirname(p.path))) {
    return { category: path.basename(destDir).replace(/^\d+-/, ''), path: p.path, moved: false }
  }
  fs.mkdirSync(destDir, { recursive: true })
  const moves:Array<{from:string;to:string}>=[]
  const library=getSettings().libraryPath
  if(ownsPaperDirectory(p.path,library)) moves.push({from:path.dirname(p.path),to:dest})
  else {
    if(fs.existsSync(dest)) throw new Error('目标分类已有同名文献目录')
    fs.mkdirSync(dest,{recursive:true})
    const files=paperFiles(p.path,p.slug)
    for(const file of [p.path,files.md,files.csl]) if(fs.existsSync(file)) moves.push({from:file,to:path.join(dest,path.basename(file))})
  }
  const moved:typeof moves=[]
  const newPath=path.join(dest,path.basename(p.path))
  try {
    for(const move of moves) {renameWithRetry(move.from,move.to);moved.push(move)}
    db.prepare('UPDATE papers SET path=?,category=?,source_stamp=NULL WHERE id=?').run(newPath,name,paperId)
  } catch(error) {
    for(const move of moved.reverse()) fs.renameSync(move.to,move.from)
    if(fs.existsSync(dest)&&fs.readdirSync(dest).length===0) fs.rmdirSync(dest)
    throw error
  }
  return { category:name,path:newPath,moved:true }
}

// 新建空分类：建目录 + 记入 extra_cats（空目录扫描不可见，靠它出现在侧栏与移动菜单里）
export function createCategory(rawName: string, libPapers: string): { name: string; dir: string } {
  const name = sanitizeCategoryName(rawName)
  if (!name) throw new Error('分类名无效（不能为空）')
  let dir = findCategoryDir(libPapers, name)
  if (!dir) {
    dir = nextCategoryDir(libPapers, name)
    fs.mkdirSync(dir, { recursive: true })
  }
  const cats = getExtraCats()
  if (!cats.some((c) => eqName(c, name))) {
    cats.push(name)
    setExtraCats(cats)
  }
  return { name: path.basename(dir).replace(/^\d+-/, ''), dir }
}

// 删除空分类：只允许删没有论文的（目录须为空）；从 extra_cats 摘除
export function deleteCategory(name: string, libPapers: string): boolean {
  const db = getDb()
  const n = (db.prepare('SELECT COUNT(*) AS n FROM papers WHERE category=?').get(name) as { n: number }).n
  if (n > 0) throw new Error(`分类「${name}」还有 ${n} 篇论文，先移走再删除`)
  const dir = findCategoryDir(libPapers, name)
  if (dir) {
    const rest = fs.readdirSync(dir).filter((f) => !f.startsWith('.'))
    if (rest.length > 0) throw new Error(`分类目录不为空（${rest.length} 个文件）`)
    fs.rmdirSync(dir)
  }
  setExtraCats(getExtraCats().filter((c) => !eqName(c, name)))
  return true
}

// ---------- 删除 / 重命名文献 ----------
// 删除：默认论文文件夹移入系统废纸篓（可找回），DB 行 + 块/向量/FTS/高亮一并清理。
// keepFiles=true 时仅移出库（磁盘文件原地保留，W9 精细删除选项）。
// 外键级联默认关闭且 FTS rowid 与 chunks.id 对齐，全部手动删，避免残留孤儿块污染检索
export async function deletePaper(paperId: number, opts?: { keepFiles?: boolean }): Promise<void> {
  const db = getDb()
  const p = db.prepare('SELECT id, path FROM papers WHERE id=?').get(paperId) as { id: number; path: string } | undefined
  if (!p) throw new Error('论文不存在（可能已被删除）')
  // 清指纹墓碑：否则删除后重拖同一 PDF 会被 import_fp 判重、永远导不回来
  try {
    db.prepare('DELETE FROM import_files WHERE path=?').run(p.path)
  } catch { /* 指纹失败不阻断删除 */ }
  if (!opts?.keepFiles) {
    const dir = path.dirname(p.path)
    try {
      const library=getSettings().libraryPath
      if(!isWithinDirectory(p.path,library)) throw new Error('文献文件不在当前库中')
      await shell.trashItem(ownsPaperDirectory(p.path,library)?dir:p.path)
    } catch {
      throw new Error('无法移入系统废纸篓，文件已保留，请稍后重试')
    }
  }
  const chunkIds = (db.prepare('SELECT id FROM chunks WHERE paper_id=?').all(paperId) as Array<{ id: number }>).map((r) => r.id)
  const tx = db.transaction(() => {
    const delFts = db.prepare('DELETE FROM chunks_fts WHERE rowid=?')
    for (const id of chunkIds) delFts.run(id)
    db.prepare('DELETE FROM chunks WHERE paper_id=?').run(paperId)
    db.prepare('DELETE FROM papers_fts WHERE rowid=?').run(paperId)
    db.prepare('DELETE FROM highlights WHERE paper_id=?').run(paperId)
    if(opts?.keepFiles) excludePaperPath(p.path,'removed')
    db.prepare('DELETE FROM paper_related WHERE paper_id=? OR related_id=?').run(paperId,paperId)
    db.prepare('DELETE FROM read_log WHERE paper_id=?').run(paperId)
    db.prepare('DELETE FROM papers WHERE id=?').run(paperId)
  })
  tx()
}

// 重命名：只改标题（md 笔记 + DB + 标题索引），不动文件夹名/slug——
// 扫描 upsert 会用 md 里的 title 覆盖 DB，所以 md 必须同步改（缺失就补建），否则下次扫描会还原
export function renamePaper(paperId: number, rawTitle: string): { title:string } {
  const title=rawTitle.replace(/\s+/g,' ').trim().slice(0,300)
  updatePaperMetadata(paperId,{title})
  return {title}
}
