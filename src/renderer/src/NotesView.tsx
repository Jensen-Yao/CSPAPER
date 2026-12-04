import { DockLayout } from './DockLayout'
import { persistNote, readNoteDraft, rememberNoteDraft } from './lib/note-storage'
import MarkdownContent from './features/chat/MarkdownContent'
import * as Icon from './Icon'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Highlight, Paper } from './types'
import { useDialog } from './Dialog'
import { dispatchWorkspaceAction, OPEN_NOTE_EVENT } from './workspace-actions'

interface Props {
  papers: Paper[]
  visible: boolean
  onOpenPaper: (paperId: number, page?: number) => void
  onRefresh: () => void
}

type NoteFilter = 'all' | 'note' | 'hl'

/** 每篇文献聚合出的笔记数据：我的笔记（markdown）+ 划词标注 */
interface PaperNotes {
  note: string
  highlights: Highlight[]
}

/** 列表行：文献 + 聚合笔记 */
interface Row {
  paper: Paper
  note: string
  highlights: Highlight[]
}

const PAGE_SIZE = 200 // 首屏只加载前 200 篇，其余走「加载更多」
const BATCH = 12 // 分批拉取，避免几百篇一次打满 IPC

// 高亮颜色名 → 色点（与 PdfViewer 的三色浮条一致；其余值当作 CSS 颜色直接用）
const HL_DOT: Record<string, string> = {
  yellow: '#e7c04a',
  green: '#4cb27e',
  red: '#e06a5a'
}
const hlDotColor = (c?: string): string => (c && HL_DOT[c]) || c || HL_DOT.yellow

// markdown → 纯文本（预览用）：去代码块/链接/标题井号/引用符/加粗斜体标记
function mdToPlain(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\(([^)]*)\)/g, '$1')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(^|\s)[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}($|\s)/g, '$1$2$3')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

// 下载文件名的 Windows 非法字符
const safeFileName = (s: string): string => s.replace(/[\\/:*?"<>|]/g, '_').trim() || 'untitled'

// 该篇是否有任何内容（笔记或标注）——无内容的文献不出现在列表与导出里
// 占位提示（如 Zotero 迁移写入的“在 CSPAPER 中划词高亮或写下笔记。”）与只有标题的笔记不算真实笔记。
export const realNoteText = (note: string): string =>
  note.replace(/<!--[\s\S]*?-->/g, '').replace(/^#+.*$/gm, '').replace(/[*_`>#|-]/g, '').replace(/（在\s*CSPAPER\s*中划词高亮或写下笔记[。.]?）|在 CSPAPER 中划词高亮或写下笔记[。.]?/g, '').trim()
const hasContent = (r: Row): boolean => realNoteText(r.note) !== '' || r.highlights.length > 0

// 单篇文献 → markdown 小节（## 标题 + 笔记正文 + 标注引用块）
function paperSection(r: Row): string[] {
  const lines: string[] = [`## ${r.paper.title}`, '']
  const meta = [r.paper.authors, r.paper.venue, r.paper.year != null ? String(r.paper.year) : '']
    .map((x) => x.trim())
    .filter(Boolean)
    .join(' · ')
  if (meta) lines.push(`*${meta}*`, '')
  const note = r.note.trim()
  if (note) lines.push(note, '')
  if (r.highlights.length) {
    if (note) lines.push('**划词标注**', '')
    for (const h of r.highlights) {lines.push(`> 第 ${h.page} 页：${h.text.replace(/\s*\n\s*/g, ' ')}`, '')
      if(h.comment?.trim()) lines.push(h.comment,'')
    }
  }
  return lines
}

function downloadText(name: string, text: string, mime: string): void {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: mime }))
  a.download = name
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

/**
 * 笔记中心：全库「我的笔记 + 划词标注」聚合工作区。
 * visible 变 true 且有文献时才拉取数据（分批、带缓存），支持搜索 / 类型过滤 /
 * 就地编辑（防抖自动保存）/ 导出 Markdown。
 */
export default function NotesView({ papers, visible, onOpenPaper, onRefresh }: Props): JSX.Element | null {
  const dlg = useDialog()
  const [snotesVer, setSnotesVer] = useState(0)
  const [snotes, setSnotes] = useState<Array<{ id: number; title: string; body_md:string; updated_at: string }>>([])
  const [snEdit, setSnEdit] = useState<number | null>(null)
  const [snBody, setSnBody] = useState('')
  useEffect(() => {
    void window.api.standaloneNotesList().then(setSnotes).catch(() => setSnotes([]))
  }, [snotesVer])
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [entries, setEntries] = useState<Record<number, PaperNotes>>({})
  const [loading, setLoading] = useState(false)
  const [q, setQ] = useState('')
  const [focusPaper,setFocusPaper]=useState<number|null>(null)
  const [filter, setFilter] = useState<NoteFilter>('all')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const [saveHint, setSaveHint] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')

  // 数据缓存 + 加载代次：papers 长度变化（导入/删除）即整体失效重拉
  const cacheRef = useRef<Map<number, PaperNotes>>(new Map())
  const lenRef = useRef(papers.length)
  const runRef = useRef(0)
  // 就地编辑的防抖保存
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<{ id: number; text: string } | null>(null)

  // papers 数量变化或笔记/标签变更 → 缓存失效（此前只按数量，改笔记后视图陈旧）
  useEffect(() => {
    if (lenRef.current !== papers.length) {
      lenRef.current = papers.length
      cacheRef.current = new Map()
      runRef.current += 1
    }
  }, [papers.length])
  useEffect(() => {
    const h = (): void => {
      cacheRef.current = new Map()
      runRef.current += 1
      setSnotesVer((v) => v + 1) // 快速记录 / 独立笔记增删改后同步刷新
    }
    window.addEventListener('cspaper:notes-changed', h)
    return () => window.removeEventListener('cspaper:notes-changed', h)
  }, [])

  // 研究台 / 命令面板 → 打开指定独立笔记并进入编辑，滚动到可见位置
  useEffect(() => {
    const open = (event: Event): void => {
      const detail=(event as CustomEvent<{noteId?:number;paperId?:number}>).detail
      if(detail?.paperId) {
        setFocusPaper(detail.paperId);setFilter('all');setQ('');setLimit(value=>Math.max(value,papers.length));setSnotesVer(v=>v+1)
        cacheRef.current.delete(detail.paperId)
        return
      }
      const noteId=Number(detail?.noteId)
      if (!Number.isInteger(noteId)) return
      setSnotesVer((v) => v + 1)
      void window.api.standaloneNotesGet(noteId).then((note) => { setSnBody(note.body_md); setSnEdit(noteId) }).catch(() => undefined)
    }
    window.addEventListener(OPEN_NOTE_EVENT, open)
    return () => window.removeEventListener(OPEN_NOTE_EVENT, open)
  }, [papers.length])
  useEffect(()=>{
    if(!visible||!focusPaper||!entries[focusPaper])return
    const element=document.getElementById('paper-note-'+focusPaper)
    element?.scrollIntoView({block:'center'});element?.focus({preventScroll:true})
  },[focusPaper,entries,visible])
  useEffect(() => {
    if (snEdit === null) return
    const timer = window.setTimeout(() => document.getElementById(`snote-${snEdit}`)?.scrollIntoView({ block: 'center' }), 80)
    return () => window.clearTimeout(timer)
  }, [snEdit])

  // 分批加载前 limit 篇的笔记与标注（串行分批，逐批上屏）
  useEffect(() => {
    if (!visible || papers.length === 0) return
    const targets = q.trim() || filter!=='all' ? papers : papers.slice(0, limit)
    const missing = targets.filter((p) => !cacheRef.current.has(p.id))
    if (missing.length === 0) return
    const run = ++runRef.current
    setLoading(true)
    void (async () => {
      for (let i = 0; i < missing.length; i += BATCH) {
        if (runRef.current !== run) return
        const chunk = missing.slice(i, i + BATCH)
        const got = await Promise.all(
          chunk.map(async (p): Promise<[number, PaperNotes]> => {
            try {
              const [note, hls] = await Promise.all([window.api.myNotesGet(p.id), window.api.listHighlights(p.id)])
              return [p.id, { note: note ?? '', highlights: hls ?? [] }]
            } catch {
              return [p.id, { note: '', highlights: [] }]
            }
          })
        )
        if (runRef.current !== run) return
        for (const [id, e] of got) cacheRef.current.set(id, e)
        // 从缓存按 papers 顺序重建，保证渲染顺序稳定
        const snap: Record<number, PaperNotes> = {}
        for (const p of targets) {
          const e = cacheRef.current.get(p.id)
          if (e) snap[p.id] = e
        }
        setEntries(snap)
      }
      if (runRef.current === run) setLoading(false)
    })()
  }, [visible, papers, limit, !!q.trim(), filter, snotesVer])

  // 卸载时取消加载、把未落盘的编辑立即保存
  useEffect(() => {
    return () => {
      runRef.current += 1
      if (saveTimer.current) clearTimeout(saveTimer.current)
      const p = pendingRef.current
      pendingRef.current = null
      if (p) void persistNote(p.id,p.text).catch(()=>dlg.toast('笔记保存失败，草稿已保留','error'))
    }
  }, [])

  const doSave = async (id: number, text: string): Promise<void> => {
    try {
      await persistNote(id,text)
      const prev = cacheRef.current.get(id)
      cacheRef.current.set(id, { note: text, highlights: prev?.highlights ?? [] })
      setEntries((m) => ({ ...m, [id]: { note: text, highlights: m[id]?.highlights ?? [] } }))
      setSaveHint('saved')
      window.setTimeout(() => setSaveHint((s) => (s === 'saved' ? 'idle' : s)), 1600)
      onRefresh() // 通知外部笔记有变化（刷新库侧统计等）
    } catch {
      setSaveHint('failed')
      dlg.toast('笔记保存失败，草稿已保留，请重试','error')
    }
  }

  const scheduleSave = (id: number, text: string): void => {
    setDraft(text)
    rememberNoteDraft(id,text)
    pendingRef.current = { id, text }
    setSaveHint('saving')
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null
      const p = pendingRef.current
      pendingRef.current = null
      if (p) void doSave(p.id, p.text)
    }, 800)
  }

  const flushSave = (): void => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    const p = pendingRef.current
    pendingRef.current = null
    if (p) void doSave(p.id, p.text)
  }

  const startEdit = (r: Row): void => {
    flushSave()
    setEditingId(r.paper.id)
    setDraft(readNoteDraft(r.paper.id) ?? r.note)
    setSaveHint('idle')
  }

  const closeEdit = (): void => {
    flushSave()
    setEditingId(null)
  }

  // 过滤 + 统计（基于已加载的前 limit 篇）
  const { rows, all, stats } = useMemo(() => {
    const loaded = q.trim() || filter!=='all' ? papers : papers.slice(0, limit)
    const ql = q.trim().toLowerCase()
    let withNotes = 0
    let hlCount = 0
    const mapped: Row[] = loaded.map((p) => {
      const e = entries[p.id] ?? { note: '', highlights: [] }
      if (e.note.trim()) withNotes += 1
      hlCount += e.highlights.length
      return { paper: p, note: e.note, highlights: e.highlights }
    })
    const match = (r: Row): boolean => {
      const noteHit = r.note.trim() !== ''
      const hlHit = r.highlights.length > 0
      if (filter === 'note' && !noteHit) return false
      if (filter === 'hl' && !hlHit) return false
      if (!hasContent(r)) return false
      if (!ql) return true
      const inTitle = r.paper.title.toLowerCase().includes(ql)
      const inNote = noteHit && r.note.toLowerCase().includes(ql)
      const inHl = hlHit && r.highlights.some((h) => [h.text,h.comment].some(value=>value?.toLowerCase().includes(ql)))
      if (filter === 'note') return inNote || inTitle
      if (filter === 'hl') return inHl
      return inTitle || inNote || inHl
    }
    return { rows: mapped.filter(match), all: mapped, stats: { withNotes, highlights: hlCount } }
  }, [papers, entries, limit, q, filter])

  if (!visible) return null

  const standalone = filter==='hl' ? [] : snotes.filter(n=>[n.title,n.body_md].some(v=>v?.toLowerCase().includes(q.trim().toLowerCase())))
  const exportAll = async ():Promise<void> => {
    try {
      const lines=['# CSPAPER 笔记导出','']
      for (let i=0;i<papers.length;i+=BATCH) {
        const rows=await Promise.all(papers.slice(i,i+BATCH).map(async paper=>{
          const [note,highlights]=await Promise.all([window.api.myNotesGet(paper.id),window.api.listHighlights(paper.id)])
          return {paper,note:readNoteDraft(paper.id) ?? note ?? '',highlights}
        }))
        for(const row of rows.filter(hasContent)) lines.push(...paperSection(row))
      }
      for(const note of await window.api.standaloneNotesList()) lines.push('## '+note.title,'',snEdit===note.id?snBody:note.body_md,'','---','')
      downloadText('CSPAPER-笔记.md',lines.join('\n'),'text/markdown')
    } catch(e) { dlg.toast('导出笔记失败：'+String(e),'error') }
  }

  const filterActive = q.trim() !== '' || filter !== 'all'

  return (
    <div className="notes-view">
      <div className="note-toolbar">
        <input
          className="note-search"
          placeholder="搜索标题 / 笔记内容 / 标注文本…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="note-chips">
          {(
            [
              ['all', '全部'],
              ['note', '我的笔记'],
              ['hl', '划词标注']
            ] as Array<[NoteFilter, string]>
          ).map(([k, label]) => (
            <button key={k} className={`note-chip ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
        </div>
        <span className="note-stats">
          {stats.withNotes} 篇有笔记 / {stats.highlights} 条标注
          {filterActive && ` · 筛出 ${rows.length} 篇`}
        </span>
        <span style={{ flex: 1 }} />
        <button className="btn ghost" onClick={() => {
          void dlg.prompt({ title: '新建独立笔记', placeholder: '标题（如：开题思路、组会记录）' }).then((title) => {
            if (!title) return
            void window.api.standaloneNotesSave(null, title, `# ${title}\n\n`).then(() => setSnotesVer((v) => v + 1))
          })
        }}>＋ 独立笔记</button>
        {' '}<button className="btn ghost note-export" disabled={!papers.length&&!snotes.length} onClick={()=>void exportAll()}>
          导出全部笔记 (Markdown)
        </button>
      </div>

      <DockLayout group="notes" className="dock-notes">
      {standalone.length > 0 && (
        <div data-panel="standalone" data-label="独立笔记" className="standalone-notes">
          <div className="libhome-month" style={{ marginBottom: 6 }}>独立笔记</div>
          {standalone.map((n) => (
            <div key={n.id} id={`snote-${n.id}`} className={`snote-card ${snEdit === n.id ? 'editing' : ''}`}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <b className="ellipsis" style={{ flex: 1, fontSize: 13 }}>{n.title}</b>
                <span className="cat-count">{(n.updated_at || '').slice(5, 16)}</span>
                <button className="cmp-mini" onClick={() => dispatchWorkspaceAction({kind:'chat',paperIds:[],notes:[{noteId:'standalone-'+n.id}],fresh:true,prompt:`请基于独立笔记《${n.title}》整理结论、风险和下一步行动。`})}>问这条笔记</button>
                <button className="cmp-mini" onClick={() => {
                  if (snEdit === n.id) { void window.api.standaloneNotesSave(n.id, n.title, snBody).then(() => setSnotesVer((v) => v + 1)); setSnEdit(null) }
                  else { void window.api.standaloneNotesGet(n.id).then((d) => { setSnBody(d.body_md); setSnEdit(n.id) }) }
                }}>{snEdit === n.id ? '保存' : '编辑'}</button>
                <button className="cmp-mini danger" onClick={() => { void dlg.confirm({ title: `删除独立笔记「${n.title}」？`, okText: '删除', danger: true }).then((ok) => { if (ok) void window.api.standaloneNotesRemove(n.id).then(() => setSnotesVer((v) => v + 1)) }) }}>删除</button>
              </div>
              {snEdit === n.id && (
                <textarea className="pd-note-ta" style={{ marginTop: 6 }} value={snBody} onChange={(e) => setSnBody(e.target.value)} rows={6} placeholder="Markdown…" />
              )}
            </div>
          ))}
        </div>
      )}
      <div data-panel="papers" data-label="论文笔记与标注" className="note-list">
        {loading && all.length === 0 && <div className="note-empty">正在加载全库笔记…</div>}
        {!loading && all.length === 0 && (
          <div className="note-empty">
            {papers.length === 0
              ? '文献库还是空的；先导入几篇 PDF 吧。'
              : '还没有任何笔记或标注。打开文献后划词点「高亮」，或在详情栏写下「我的笔记」，这里就会聚合展示。'}
          </div>
        )}

        {rows.map((r) => (
          <NoteCard
            key={r.paper.id}
            row={r}
            focused={focusPaper===r.paper.id}
            editing={editingId === r.paper.id}
            draft={draft}
            saveHint={saveHint}
            onEdit={() => startEdit(r)}
            onCloseEdit={closeEdit}
            onDraft={(text) => scheduleSave(r.paper.id, text)}
            onOpenPaper={onOpenPaper}
            onAsk={() => dispatchWorkspaceAction({kind:'chat',paperIds:[r.paper.id],notes:[{noteId:'paper-'+r.paper.id,paperId:r.paper.id}],fresh:true,prompt:`请基于《${r.paper.title}》的笔记和标注，梳理研究思路、局限和下一步问题。`})}
            onExportOne={() => {
              const md = paperSection(r).join('\n')
              downloadText(`${safeFileName(r.paper.title)}-笔记.md`, `${md.trim()}\n`, 'text/markdown')
            }}
          />
        ))}

        {rows.length === 0 && all.length > 0 && <div className="note-empty">没有匹配的笔记；换个关键词或切换类型过滤试试。</div>}

        {loading && all.length > 0 && <div className="note-loading-hint">正在加载更多笔记…</div>}
        {papers.length > limit && (
          <div className="note-more-wrap">
            <button className="btn ghost" disabled={loading} onClick={() => setLimit((l) => l + PAGE_SIZE)}>
              加载更多（已加载 {Math.min(limit, papers.length)} / {papers.length} 篇）
            </button>
          </div>
        )}
      </div>
      </DockLayout>
    </div>
  )
}

// ---------- 单篇笔记卡片 ----------
interface CardProps {
  focused:boolean
  row: Row
  editing: boolean
  draft: string
  saveHint: 'idle' | 'saving' | 'saved' | 'failed'
  onEdit: () => void
  onCloseEdit: () => void
  onDraft: (text: string) => void
  onOpenPaper: (paperId: number, page?: number) => void
  onAsk: () => void
  onExportOne: () => void
}

function NoteCard({ row, focused, editing, draft, saveHint, onEdit, onCloseEdit, onDraft, onOpenPaper, onAsk, onExportOne }: CardProps): JSX.Element {
  const preview = useMemo(() => mdToPlain(row.note), [row.note])
  const [expanded, setExpanded] = useState(false)
  useEffect(()=>{if(focused)setExpanded(true)},[focused])
  const long = preview.length > 300 || row.note.split('\n').length > 8
  return (
    <div id={`paper-note-${row.paper.id}`} tabIndex={-1} className={`note-card ${editing ? 'editing' : ''}`}>
      <div className="note-card-head">
        <button className="note-title" title={`${row.paper.title}（点击打开文献）`} onClick={() => onOpenPaper(row.paper.id)}>
          {row.paper.title}
        </button>
        <div className="note-actions">
          {editing && saveHint !== 'idle' && (
            <span className={`note-save ${saveHint}`}>{saveHint === 'saving' ? '保存中…' : saveHint==='failed'?'保存失败，草稿已保留':'已保存'}</span>
          )}
          {editing ? (
            <button className="cmp-mini" onClick={onCloseEdit} title="保存并收起编辑框（Esc 同效）">
              完成
            </button>
          ) : (
            <button className="note-icon" onClick={onEdit} title="就地编辑我的笔记（自动保存）" aria-label="编辑笔记"><Icon.Edit size={13}/></button>
          )}
          <button className="note-icon" onClick={onAsk} title="把这篇笔记和标注加入统一对话" aria-label="问这篇笔记"><Icon.Chat size={13}/></button>
          <button className="note-icon" onClick={onExportOne} title="导出此笔记为 Markdown 文件" aria-label="导出此笔记"><Icon.Save size={13}/></button>
        </div>
      </div>

      {editing ? (
        <textarea
          className="note-edit-area"
          autoFocus
          value={draft}
          placeholder="用 Markdown 记录这篇文献的笔记…（停顿 0.8 秒自动保存）"
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
            if (e.key === 'Escape') onCloseEdit()
          }}
        />
      ) : (
        <>
          {preview && <div className={`note-preview markdown ${expanded?'':'clipped'}`}><MarkdownContent text={row.note} onCitation={()=>{}}/></div>}
          {preview && long && <button className="note-expand" onClick={()=>setExpanded(v=>!v)}>{expanded?'收起':'展开全文'}</button>}
          {row.highlights.length > 0 && (
            <div className="note-hls">
              {row.highlights.map((h) => (
                <button
                  key={h.id}
                  className="note-hl-item"
                  title="点击跳转到原文位置"
                  onClick={() => onOpenPaper(row.paper.id, h.page)}
                >
                  <i className="note-hl-dot" style={{ background: hlDotColor(h.color) }} />
                  <span className="note-hl-text">{h.text}</span>
                  <span className="note-hl-page">第 {h.page} 页</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
