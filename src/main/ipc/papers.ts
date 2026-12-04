import { readEvidencePdf } from '../evidence-files'
import { ensureWorkspace } from '../workspaces'
import { renameLibraryCategory } from '../library-files'
import { updatePaperMetadata, mergePapers, duplicatePapers } from '../paper-service'
import { collectionPapers, createCollection, listCollections, removeCollection, setPaperInCollection } from '../collection-service'
// 文献库域 IPC：库扫描/导入/移动/删除/右键菜单/分类/高亮/PDF 读取/索引/标签/阅读进度
import { listRelated, setRelated, removeRelated, refreshAutoRelated } from '../related'
import { app, ipcMain, dialog, shell, Menu, clipboard } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import fsp from 'node:fs/promises'
import * as dbmod from '../db'
import { buildIndex, clearActiveLibraryIndex, isIndexRunning, indexNeedsRebuild } from '../ingest'
import { logReadTime } from '../stats'
import {
  importPapers,
  previewImport,
  movePaperToCategory,
  createCategory,
  deleteCategory,
  deletePaper,
  renamePaper,
  sanitizeCategoryName
} from '../import'
import type { IpcCtx } from './context'

export function registerPapersIpc(ctx: IpcCtx): void {
  const { send, getWin } = ctx

  ipcMain.handle('library:pick', async () => {
    const r = await dialog.showOpenDialog(getWin()!, { properties: ['openDirectory'], message: '选择工作区文件夹（论文存储结构由应用自动管理）' })
    return r.canceled ? null : r.filePaths[0]
  })

  ipcMain.handle('library:scan', async (_e, libPath?: string) => {
    const p = libPath ?? dbmod.getSettings().libraryPath
    if (libPath) dbmod.saveSettings({ libraryPath: libPath })
    const r = await dbmod.scanLibraryAsync(p)
    const pending = indexNeedsRebuild()
    if (pending && !isIndexRunning()) void buildIndex(send).catch((e) => console.error('[index]', e))
    return { ...r, indexing: pending }
  })

  ipcMain.handle('papers:list', () => dbmod.listPapers())
  ipcMain.handle('categories:list', () => dbmod.listCategoryNames())
  ipcMain.handle('papers:status', (_e, id: number, status: string) => dbmod.setStatus(id, status))

  // 阅读进度记忆与时长统计（W2/W7）：日表供统计仪表盘按月聚合
  ipcMain.on('papers:lastpage', (_e, id: number, page: number) => dbmod.setLastPage(id, page))
  ipcMain.on('papers:readtime', (_e, id: number, seconds: number) => {
    dbmod.addReadSeconds(id, seconds)
    try {
      logReadTime(id, seconds)
    } catch {
      /* 日表失败不影响主计数 */
    }
  })

  // ---------- 标签系统（W1） ----------
  ipcMain.handle('tags:list', () => dbmod.listTags())
  ipcMain.handle('tags:create', (_e, name: string, color?: string) => dbmod.createTag(String(name), color))
  ipcMain.handle('tags:rename', (_e, id: number, name: string) => dbmod.renameTag(id, String(name)))
  ipcMain.handle('tags:delete', (_e, id: number) => {
    dbmod.deleteTag(id)
    return true
  })
  ipcMain.handle('tags:set-color', (_e, id: number, color: string) => {
    dbmod.setTagColor(id, String(color))
    return true
  })
  ipcMain.handle('papers:tag-add', (_e, id: number, name: string, color?: string) => dbmod.addPaperTag(id, String(name), color))
  ipcMain.handle('papers:tag-remove', (_e, id: number, tagId: number) => {
    dbmod.removePaperTag(id, tagId)
    return true
  })
  ipcMain.handle('papers:tags-of', (_e, id: number) => dbmod.paperTags(id))

  // 添加文献（AI 自动归类）
  ipcMain.handle('papers:pick-import', async () => {
    const r = await dialog.showOpenDialog(getWin()!, {
      title: '选择要导入的 PDF 论文',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
      properties: ['openFile', 'multiSelections']
    })
    return r.canceled ? [] : r.filePaths
  })
  ipcMain.handle('papers:pick-import-folder', async () => {
    const r = await dialog.showOpenDialog(getWin()!, {
      title: '选择文件夹（导入其中所有 PDF）',
      properties: ['openDirectory']
    })
    return r.canceled ? null : r.filePaths[0]
  })
  // 导入预检：逐篇 AI 识别推荐分类/标题（不落盘），弹窗展示给用户确认调整
  ipcMain.handle('papers:preview-import', (_e, paths: string[]) => previewImport(paths, send))
  // 首次使用：一键载入随包附带的 3 篇示例文献（复制到临时目录后走正常导入管线，分类「示例文献」）
  ipcMain.handle('library:load-samples', async (_event, slug?: string) => {
    const root = app.isPackaged ? path.join(process.resourcesPath, 'samples') : path.join(app.getAppPath(), 'resources', 'samples')
    const manifestPath = path.join(root, 'samples.json')
    if (!fs.existsSync(manifestPath)) throw new Error('示例文献缺失：安装包未包含 resources/samples')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{ slug: string; title: string; authors: string; year: number; venue: string; doi: string }>
    const selected=slug===undefined?manifest:manifest.filter(item=>item.slug===slug)
    if(!selected.length)throw new Error('找不到这篇内置示例')
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cspaper-samples-'))
    const library = dbmod.getSettings().libraryPath
    try {
      const items = selected.map((item) => {
        const target = path.join(temp, `${item.slug}.pdf`)
        fs.copyFileSync(path.join(root, item.slug, 'paper.pdf'), target)
        return { path: target, category: '01-示例文献', meta: { title: item.title, authors: item.authors, year: item.year, venue: item.venue } }
      })
      const outcomes = await importPapers(items, send)
      const scan = await dbmod.scanLibraryAsync(library)
      if (indexNeedsRebuild() && !isIndexRunning()) void buildIndex(send).catch(() => {})
      send('papers:changed', { ids: outcomes.filter((o) => o.ok).map((o) => o.slug) })
      return { outcomes, scan }
    } finally { fs.rmSync(temp,{force:true,recursive:true}) }
  })
  ipcMain.handle('papers:import', async (_e, items: Array<{ path: string; category?: string }>) => {
    const outcomes = await importPapers(items, send)
    const r = await dbmod.scanLibraryAsync(dbmod.getSettings().libraryPath)
    if (indexNeedsRebuild() && !isIndexRunning()) void buildIndex(send).catch(() => {})
    send('papers:changed', { ids: outcomes.filter((o) => o.ok).map((o) => o.slug) }) // 兜底同步界面（弹窗收尾之外的路径）
    return { outcomes, scan: r }
  })
  ipcMain.handle('papers:rename', (_e, id: number, title: string) => {
    const r = renamePaper(id, String(title))
    // pvec 被清空 → 触发增量补嵌（只重嵌这一篇的整篇向量）
    if (indexNeedsRebuild() && !isIndexRunning()) void buildIndex(send).catch(() => {})
    send('papers:changed', { ids: [id] })
    return r
  })

  // 手动归类：右键菜单 / 拖拽都走这里（移动文件夹 + 原地改写 DB，保留行身份）
  ipcMain.handle('papers:move', (_e, id: number, category: string) => {
    const libPapers = path.join(dbmod.getSettings().libraryPath, 'papers')
    const r = movePaperToCategory(id, String(category), libPapers)
    send('papers:changed', { ids: [id] })
    return r ? { ok: true, ...r } : { ok: false }
  })

  ipcMain.handle('category:create', (_e, name: string) => {
    const libPapers = path.join(dbmod.getSettings().libraryPath, 'papers')
    return createCategory(String(name), libPapers)
  })
  ipcMain.handle('category:delete', (_e, name: string) => {
    const libPapers = path.join(dbmod.getSettings().libraryPath, 'papers')
    return deleteCategory(String(name), libPapers)
  })

  // 最近打开时间（「最近」视图排序用）
  ipcMain.on('papers:opened', (_e, id: number) => dbmod.markOpened(id))

  // 右键菜单：导出 / 分享 / 移动归类
  ipcMain.on('papers:menu', (_e, id: number, x: number, y: number) => {
    const p = dbmod.getDb().prepare('SELECT id, slug, title, authors, year, venue, path, category FROM papers WHERE id=?').get(id) as
      | { id: number; slug: string; title: string; authors: string; year: number | null; venue: string; path: string; category: string }
      | undefined
    const win = getWin()
    if (!p || !win) return
    const libPapers = path.join(dbmod.getSettings().libraryPath, 'papers')
    const cats = dbmod.listCategoryNames().filter((c) => c !== p.category)
    const menu = Menu.buildFromTemplate([
      {
        label: '导出 PDF…',
        click: () => {
          void dialog
            .showSaveDialog(win, { defaultPath: `${p.title.slice(0, 60) || p.slug}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
            .then((r) => {
              if (r.canceled || !r.filePath) return
              try {
                fs.copyFileSync(p.path, r.filePath)
              } catch (err) {
                dialog.showMessageBox(win, { message: `导出失败：${String(err)}` })
              }
            })
        }
      },
      { label: process.platform === 'win32' ? '在文件资源管理器中显示' : '在访达中显示', click: () => shell.showItemInFolder(p.path) },
      { label: '复制标题', click: () => clipboard.writeText(p.title) },
      {
        label: '复制引用',
        click: () => clipboard.writeText(`${p.title} (${p.year ?? 'n.d.'})`)
      },
      { type: 'separator' },
      {
        label: '导出标注笔记 (Markdown)…',
        click: () => void exportNotes(p, 'md')
      },
      {
        label: '导出标注笔记 (Word)…',
        click: () => void exportNotes(p, 'doc')
      },
      { type: 'separator' },
      {
        label: '重命名…',
        click: () => win.webContents.send('papers:rename-request', { id, title: p.title })
      },
      {
        label: '移动到分类',
        submenu: [
          ...cats.map((c) => ({
            label: c,
            click: () => {
              try {
                movePaperToCategory(id, c, libPapers)
                send('papers:changed', { ids: [id] })
              } catch (err) {
                dialog.showMessageBox(win, { message: `移动失败：${String(err)}` })
              }
            }
          })),
          ...(cats.length ? [{ type: 'separator' as const }] : []),
          {
            label: '新建分类并移入…',
            click: () => win.webContents.send('papers:move-new-request', { id, title: p.title })
          }
        ]
      },
      {
        label: '移入回收站…',
        click: () => {
          // v0.19：默认软删除（左栏回收站可恢复）；此前直接物理删除且 trash IPC 从未被调用
          dbmod.getDb().prepare("UPDATE papers SET deleted_at=datetime('now','localtime') WHERE id=?").run(id)
          send('papers:changed', { ids: [] })
        }
      },
      {
        label: '彻底删除…',
        click: () => {
          const ok = dialog.showMessageBoxSync(win, {
            type: 'warning',
            title: '彻底删除文献',
            message: `彻底删除《${p.title.slice(0, 80) || p.slug}》？`,
            detail: '「移入废纸篓」同时删除磁盘文件（可从系统废纸篓找回）；「仅移出库」保留磁盘文件。此操作不可在应用内撤销。',
            buttons: ['移入废纸篓', '仅移出库（保留文件）', '取消'],
            defaultId: 0,
            cancelId: 2,
            noLink: true
          })
          if (ok === 2) return
          deletePaper(id, { keepFiles: ok === 1 })
            .then(() => send('papers:changed', { ids: [] }))
            .catch((err) => dialog.showMessageBox(win, { message: `删除失败：${String(err)}` }))
        }
      }
    ])
    menu.popup({ window: win, x: Math.round(x), y: Math.round(y) })
  })

  // 文件区空白处右键：导入 / 新建分类
  ipcMain.on('library:blank-menu', (_e, x: number, y: number) => {
    const win = getWin()
    if (!win) return
    const menu = Menu.buildFromTemplate([
      { label: '导入 PDF 文献…', click: () => win.webContents.send('app:import-request', null) },
      { label: '新建分类…', click: () => win.webContents.send('category:create-request', null) }
    ])
    menu.popup({ window: win, x: Math.round(x), y: Math.round(y) })
  })

  // 划词高亮持久化
  ipcMain.handle(
    'highlights:add',
    (_e, paperId: number, page: number, rects: Array<{ x: number; y: number; w: number; h: number }>, text: string, color?: string) => {
      const r = dbmod
        .getDb()
        .prepare('INSERT INTO highlights(paper_id,page,rects,text,color) VALUES(?,?,?,?,?)')
        .run(paperId, page, JSON.stringify(rects), text.slice(0, 500), color || 'yellow')
      return Number(r.lastInsertRowid)
    }
  )
  ipcMain.handle('highlights:list', (_e, paperId: number) =>
    (dbmod.getDb().prepare('SELECT id, page, rects, text, color, comment, tag FROM highlights WHERE paper_id=?').all(paperId) as Array<{
      id: number
      page: number
      rects: string
      text: string
      color: string
      comment: string | null
      tag: string | null
    }>).map((h) => ({ ...h, rects: JSON.parse(h.rects) }))
  )
  // v0.13：标注编辑——改色（=语义标签）/备注
  ipcMain.handle('highlights:update', (_e, hid: number, patch: { color?: string; comment?: string }) => {
    const db = dbmod.getDb()
    if (patch.color != null) db.prepare('UPDATE highlights SET color=? WHERE id=?').run(patch.color, hid)
    if (patch.comment != null) db.prepare('UPDATE highlights SET comment=? WHERE id=?').run(patch.comment.slice(0, 600), hid)
    return true
  })
  ipcMain.handle('highlights:delete', (_e, hid: number) => {
    dbmod.getDb().prepare('DELETE FROM highlights WHERE id=?').run(hid)
    return true
  })

  ipcMain.handle('pdf:read-evidence',(_e,id:number,stamp:string)=>{
    const db=dbmod.getDb()
    return readEvidencePdf(db,ensureWorkspace(db,dbmod.getSettings().libraryPath).id,id,stamp)
  })
  ipcMain.handle('pdf:read', async (_e, pdfPath: string) => {
    const libSetting = dbmod.getSettings().libraryPath
    if (!libSetting) throw new Error('文献库未设置，请先在设置中选择工作区文件夹')
    const lib = path.resolve(libSetting)
    const abs = path.resolve(pdfPath)
    // Windows 路径大小写不敏感，统一小写后做前缀比较；分隔符由 resolve 归一化
    const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)
    if (!norm(abs).startsWith(norm(lib) + path.sep) && norm(abs) !== norm(lib)) {
      throw new Error(`文件不在文献库内：${abs}`)
    }
    // 不预检 existsSync：iCloud/网盘占位文件在读取时会按需下载，预检反而拦掉
    try {
      // 异步读：iCloud/网盘占位文件会按需下载（可能数分钟），同步 IO 会冻结整个主进程
      return await fsp.readFile(abs)
    } catch {
      throw new Error(
        `无法读取（文件未同步到本机或已移动）：${abs}\n若是 iCloud / 网盘文献，请在文件管理器中右键对应文件夹选择「始终保留在此设备上」，同步完成后再试。`
      )
    }
  })

  // 渲染端主题变化时同步 Windows 标题栏 overlay 颜色
  ipcMain.on('ui:theme', (_e, theme: string) => {
    ctx.onThemeChanged?.(theme)
  })

  // 分类右键菜单：重命名 / 导出 / 删除（仅空分类）
  ipcMain.on('category:menu', (_e, cat: string, x: number, y: number) => {
    const win = getWin()
    if (!win) return
    const cnt = (dbmod.getDb().prepare('SELECT COUNT(*) AS n FROM papers WHERE category=?').get(cat) as { n: number }).n
    const menu = Menu.buildFromTemplate([
      {
        label: '重命名…',
        click: () => win.webContents.send('category:rename-request', cat)
      },
      {
        label: '导出该分类…',
        click: () => void exportCategory(cat)
      },
      ...(cnt === 0
        ? [
            {
              label: '删除该空分类',
              click: () => {
                const libPapers = path.join(dbmod.getSettings().libraryPath, 'papers')
                try {
                  deleteCategory(cat, libPapers)
                  send('papers:changed', { ids: [] })
                } catch (err) {
                  dialog.showMessageBox(win, { message: String(err) })
                }
              }
            } as Electron.MenuItemConstructorOptions
          ]
        : [])
    ])
    menu.popup({ window: win, x: Math.round(x), y: Math.round(y) })
  })

  ipcMain.handle('category:rename',(_e,from:string,to:string)=>{
    const name=sanitizeCategoryName(String(to)); if(!name) throw new Error('分类名称无效')
    const result=renameLibraryCategory(from,name);send('papers:changed',{ids:[]});return result
  })

  // 导出标注笔记：把划词高亮按页整理成 Markdown 或 Word(.doc，HTML 格式) 文档
  async function exportNotes(
    p: { id: number; title: string; authors: string; year: number | null; venue: string; slug: string },
    format: 'md' | 'doc'
  ): Promise<void> {
    const win = getWin()
    if (!win) return
    const hs = dbmod.getDb().prepare('SELECT page, text, color, comment FROM highlights WHERE paper_id=? ORDER BY page, id').all(p.id) as Array<{
      page: number
      text: string
      color: string | null
      comment: string | null
    }>
    if (hs.length === 0) {
      dialog.showMessageBox(win, {
        message: `《${p.title.slice(0, 60) || p.slug}》还没有划词标注`,
        detail: '先在阅读器里选中文字点「高亮」，再来导出笔记。'
      })
      return
    }
    const base = `${p.title.slice(0, 60) || p.slug}-笔记`
    let savedPath = ''
    if (format === 'md') {
      const r = await dialog.showSaveDialog(win, { defaultPath: `${base}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] })
      if (r.canceled || !r.filePath) return
      savedPath = r.filePath
      const lines: string[] = [
        `# 《${p.title}》阅读笔记`,
        '',
        `- **作者:** ${p.authors || '（见原文）'}`,
        `- **发表:** ${p.venue || p.year || ''}`,
        `- **导出时间:** ${new Date().toLocaleString('zh-CN')}`,
        `- **标注数量:** ${hs.length}`,
        '',
        '## 划词标注',
        ''
      ]
      let page = 0
      for (const h of hs) {
        if (h.page !== page) {
          page = h.page
          lines.push('', `### 第 ${page} 页`, '')
        }
        lines.push(`> ${h.text.replace(/\n/g, '\n> ')}`, '')
      }
      fs.writeFileSync(r.filePath, lines.join('\n'), 'utf8')
    } else {
      const r = await dialog.showSaveDialog(win, { defaultPath: `${base}.doc`, filters: [{ name: 'Word 文档', extensions: ['doc'] }] })
      if (r.canceled || !r.filePath) return
      savedPath = r.filePath
      const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const body: string[] = []
      let page = 0
      for (const h of hs) {
        if (h.page !== page) {
          page = h.page
          body.push(`<h3>第 ${page} 页</h3>`)
        }
        body.push(`<blockquote><p>${esc(h.text).replace(/\n/g, '<br>')}</p></blockquote>`)
      }
      const html =
        `<html><head><meta charset="utf-8"><title>${esc(p.title)}</title>` +
        `<style>body{font-family:"Microsoft YaHei",sans-serif;line-height:1.7}blockquote{border-left:3px solid #4a90d9;margin:8px 0;padding:4px 12px;background:#f5f8fc}</style>` +
        `</head><body><h1>《${esc(p.title)}》阅读笔记</h1>` +
        `<p><b>作者：</b>${esc(p.authors || '（见原文）')}　<b>发表：</b>${esc(p.venue || String(p.year ?? ''))}<br>` +
        `<b>导出时间：</b>${new Date().toLocaleString('zh-CN')}　<b>标注：</b>${hs.length} 条</p>` +
        `<h2>划词标注</h2>${body.join('\n')}</body></html>`
      fs.writeFileSync(r.filePath, html, 'utf8')
    }
    dialog.showMessageBox(win, { message: '标注笔记已导出', detail: savedPath })
  }

  async function exportCategory(cat: string): Promise<void> {
    const db = dbmod.getDb()
    const rows = db.prepare('SELECT path, slug FROM papers WHERE category=?').all(cat) as Array<{ path: string; slug: string }>
    const win = getWin()
    if (!win) return
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], message: `选择导出「${cat}」的目标文件夹` })
    if (r.canceled || !r.filePaths[0]) return
    const destRoot = r.filePaths[0]
    let copied = 0
    for (const row of rows) {
      const srcDir = path.dirname(row.path)
      const destDir = path.join(destRoot, row.slug)
      try {
        fs.mkdirSync(destDir, { recursive: true })
        for (const f of fs.readdirSync(srcDir)) fs.copyFileSync(path.join(srcDir, f), path.join(destDir, f))
        copied++
      } catch (err) {
        console.error('[export]', row.slug, err)
      }
    }
    dialog.showMessageBox(win, { message: `已导出 ${copied}/${rows.length} 篇到 ${destRoot}` })
  }

  // 批量导出所选文献为 BibTeX 文件（v0.9）
  ipcMain.handle('export:bibtex', async (_e, ids: number[]) => {
    const db = dbmod.getDb()
    const rows = (ids ?? [])
      .map((id) => db.prepare('SELECT id, title, authors, year, venue, doi, item_type FROM papers WHERE id=?').get(id))
      .filter(Boolean) as Array<{ id: number; title: string; authors: string; year: number | null; venue: string; doi: string | null; item_type: string | null }>
    if (rows.length === 0) return { ok: false, error: '未选择文献' }
    const { bibtex } = await import('../cite')
    const text = rows
      .map((r) => bibtex({ ...r, itemType: r.item_type || 'journalArticle' } as import('../cite').CiteRecord))
      .join('\n\n')
    const win = getWin()
    if (!win) return { ok: false, error: '窗口不可用' }
    const r = await dialog.showSaveDialog(win, {
      title: '导出 BibTeX',
      defaultPath: `CSPAPER-导出-${rows.length}篇.bib`,
      filters: [{ name: 'BibTeX', extensions: ['bib'] }]
    })
    if (r.canceled || !r.filePath) return { ok: false, error: '已取消' }
    fs.writeFileSync(r.filePath, text, 'utf8')
    return { ok: true, count: rows.length, path: r.filePath }
  })

  ipcMain.handle('index:status', () => {
    const total = dbmod.getDb().prepare('SELECT COUNT(*) AS n FROM active_papers').get() as { n: number }
    const counts = dbmod.getDb().prepare(`SELECT
      SUM(CASE WHEN source_kind='record' THEN 1 ELSE 0 END) AS records,
      SUM(CASE WHEN source_kind='pdf' THEN 1 ELSE 0 END) AS pdfs,
      SUM(CASE WHEN source_kind='record' OR (indexed=1 AND EXISTS(SELECT 1 FROM chunks WHERE paper_id=active_papers.id)) THEN 1 ELSE 0 END) AS done
    FROM active_papers`).get() as { records:number|null;pdfs:number|null;done:number|null }
    const nChunks = dbmod.getDb().prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }
    return { papers: total.n, indexed: counts.done??0, chunks: nChunks.n, recordOnly: counts.records??0, fulltext: counts.pdfs??0, running: isIndexRunning() }
  })
  ipcMain.handle('index:rebuild', async () => {
    clearActiveLibraryIndex(dbmod.getDb())
    if (!isIndexRunning()) void buildIndex(send).catch((e) => send('index:error', String(e)))
    return true
  })
  ipcMain.on('index:start', () => {
    if (!isIndexRunning()) void buildIndex(send).catch((e) => send('index:error', String(e)))
  })
  ipcMain.handle('papers:update-meta',(_e,id:number,patch:Parameters<typeof updatePaperMetadata>[1])=>updatePaperMetadata(id,patch))
  // 保存的搜索（迁出 localStorage，随库迁移）
  ipcMain.handle('searches:list', () =>
    (dbmod.getDb().prepare('SELECT id, name, conditions FROM saved_searches ORDER BY id DESC').all() as Array<{ id: number; name: string; conditions: string }>).map((r) => ({ id: r.id, name: r.name, cond: JSON.parse(r.conditions) }))
  )
  ipcMain.handle('searches:save', (_e, name: string, cond: unknown) => {
    dbmod.getDb().prepare('INSERT INTO saved_searches(name, conditions) VALUES(?,?)').run(name, JSON.stringify(cond))
    return true
  })
  ipcMain.handle('searches:remove', (_e, id: number) => {
    dbmod.getDb().prepare('DELETE FROM saved_searches WHERE id=?').run(id)
    return true
  })
  // 多分类（collections 树 + 挂接）
  ipcMain.handle('collections:list', () => listCollections())
  ipcMain.handle('collections:create', (_e, name: string, parentId?: number) => createCollection(String(name??''),parentId==null?undefined:Number(parentId)).id)
  ipcMain.handle('collections:remove', (_e, id: number) => removeCollection(Number(id)))
  ipcMain.handle('collections:toggle-paper', (_e, paperId: number, collectionId: number, on: boolean) => setPaperInCollection(Number(collectionId),Number(paperId),Boolean(on)))
  ipcMain.handle('collections:for-paper', (_e, paperId: number) =>
    (dbmod.getDb().prepare('SELECT collection_id FROM paper_collections WHERE paper_id=?').all(paperId) as Array<{ collection_id: number }>).map((r) => r.collection_id)
  )
  ipcMain.handle('collections:papers',(_e,collectionId:number)=>collectionPapers(Number(collectionId)))
  ipcMain.handle('papers:duplicates',()=>duplicatePapers())
  ipcMain.handle('papers:merge',(_e,keepId:number,dropIds:number[])=>mergePapers(keepId,dropIds))
  // 独立笔记（库级，不挂某篇文献）
  ipcMain.handle('notes:standalone-list', () =>
    dbmod.getDb().prepare('SELECT id, title, body_md, updated_at FROM active_standalone_notes ORDER BY updated_at DESC').all()
  )
  ipcMain.handle('notes:standalone-get', (_e, id: number) =>
    dbmod.getDb().prepare('SELECT id, title, body_md FROM active_standalone_notes WHERE id=?').get(id)
  )
  ipcMain.handle('notes:standalone-save', (_e, id: number | null, title: string, body: string) => {
    const db = dbmod.getDb()
    if (id != null) {
      if (!db.prepare("UPDATE standalone_notes SET title=?, body_md=?, updated_at=datetime('now','localtime') WHERE id IN (SELECT id FROM active_standalone_notes WHERE id=?)").run(title,body,id).changes) throw new Error('笔记不属于当前文库')
      return id
    }
    const r = db.prepare('INSERT INTO standalone_notes(title, body_md) VALUES(?,?)').run(title, body)
    return Number(r.lastInsertRowid)
  })
  ipcMain.handle('notes:standalone-remove', (_e, id: number) => {
    return !!dbmod.getDb().prepare('DELETE FROM standalone_notes WHERE id IN (SELECT id FROM active_standalone_notes WHERE id=?)').run(id).changes
  })
  // 回收站（软删除）
  ipcMain.handle('papers:trash', (_e, id: number) => {
    dbmod.getDb().prepare("UPDATE papers SET deleted_at=datetime('now','localtime') WHERE id=?").run(id)
    return true
  })
  ipcMain.handle('papers:restore', (_e, id: number) => {
    dbmod.getDb().prepare('UPDATE papers SET deleted_at=NULL WHERE id=?').run(id)
    return true
  })
  ipcMain.handle('papers:purge', async (_e, id: number) => {
    await deletePaper(id, { keepFiles: true })
    return true
  })
  ipcMain.handle('papers:trashed', () =>
    dbmod.getDb().prepare("SELECT id, title, deleted_at FROM papers WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC").all()
  )

  // 条目关联（v0.13）
  ipcMain.handle('papers:related-list', (_e, id: number) => listRelated(id))
  ipcMain.handle('papers:related-set', (_e, a: number, b: number) => {
    setRelated(a, b)
    return listRelated(a)
  })
  ipcMain.handle('papers:related-remove', (_e, a: number, b: number) => {
    removeRelated(a, b)
    return listRelated(a)
  })
  ipcMain.handle('papers:related-refresh', (_e, id: number) => {
    const n = refreshAutoRelated(id)
    return { auto: n, rows: listRelated(id) }
  })

}
