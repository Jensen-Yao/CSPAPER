import { useEffect, useMemo, useRef, useState } from 'react'
import type { DeepHit, Paper, TagRow } from './types'
import { STATUS_META } from './types'
import * as Icon from './Icon'
import { useDialog } from './Dialog'

interface Props {
  papers: Paper[]
  cats: string[]
  activeId: number | null
  q: string
  onSetQ: (q: string) => void
  onOpen: (p: Paper) => void
  onOpenHit?: (p: Paper, hit: DeepHit) => void
  onCycleStatus: (p: Paper) => void
  onAddPapers: () => void
  onNewChat: () => void
  onMovePaper: (id: number, cat: string) => void
  onReindex: () => void
  onBack: () => void
  onFwd: () => void
  canBack: boolean
  canFwd: boolean
  onOpenPalette: () => void
  mode: 'read' | 'chat' | 'compare' | 'overview' | 'notes' | 'web'
  onModeChange: (m: 'read' | 'chat' | 'compare' | 'overview' | 'notes' | 'web') => void
  width: number
  onPapersChanged: () => void
  // v0.6 标签筛选：组件内部自持状态；若上层传入 activeTag 则受控，
  // 筛选变化通过 onTagFilter 通知（App 侧可据此联动纵览/卡片墙）
  activeTag?: string | null
  onTagFilter?: (tag: string | null) => void
  /** Shared library scope: the tree drives the main grid instead of keeping a duplicate list. */
  scope?: { view: 'all' | 'recent'; category: string | null; collectionId: number | null; tag: string | null }
  onScopeChange?: (patch: Partial<{ view: 'all' | 'recent'; category: string | null; collectionId: number | null; tag: string | null }>) => void
  /** Hide the pane's own paper list (the main grid shows the papers); keep the tree, collections and tags as filters. */
  hideList?: boolean
}

// 标签预设色板（8 色，暖墨优先，与纵览分类配色一致）
export const TAG_COLORS = ['#5b4a3a', '#1558c0', '#1c7a2e', '#b06a00', '#6b21a8', '#0e7490', '#be185d', '#4d7c0f']

// 阅读状态五态元数据（历史数据里有旧三态 'done'，兜底映射到 'read'）
export const statusMeta = (s: string): { label: string; icon: string; color: string } =>
  STATUS_META[s] ?? (s === 'done' ? STATUS_META.read : STATUS_META.unread)

// #rrggbb → rgba(...,a)，用于状态角标/胶囊的透明底；非十六进制输入原样返回
export const withAlpha = (hex: string, a: number): string => {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) return hex
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}

// sqlite datetime('now') 是 UTC 无时区后缀，补 Z 再解析
const relTime = (s?: string | null): string => {
  if (!s) return ''
  const d = new Date(s.replace(' ', 'T') + 'Z')
  if (isNaN(d.getTime())) return ''
  const diff = (Date.now() - d.getTime()) / 1000
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  if (diff < 172800) return '昨天'
  if (diff < 2592000) return `${Math.floor(diff / 86400)} 天前`
  return d.toISOString().slice(0, 10)
}

// 分类显示名：inbox 是「未分类」的内部目录名，界面上统一显示中文
export const catLabel = (c: string): string => (c === 'inbox' ? '未分类' : c)

export default function LibraryPane({
  papers,
  cats,
  activeId,
  q,
  onSetQ,
  onOpen,
  onOpenHit,
  onCycleStatus,
  onAddPapers,
  onNewChat,
  onMovePaper,
  onBack,
  onFwd,
  canBack,
  canFwd,
  onOpenPalette,
  mode,
  onModeChange,
  width,
  onPapersChanged,
  activeTag,
  onTagFilter,
  scope,
  onScopeChange,
  hideList = false
}: Props): JSX.Element {
  // ---------- 标签系统（v0.6） ----------
  const dlg = useDialog()
  const [tags, setTags] = useState<TagRow[]>([])
  const [tagsVer, setTagsVer] = useState(0) // 增删改标签后手动递增触发重拉
  useEffect(() => {
    let on = true
    window.api
      .tagsList()
      .then((t) => {
        if (on) setTags(t)
      })
      .catch(() => {})
    return () => {
      on = false
    }
  }, [papers, tagsVer])
  const bumpTags = (): void => setTagsVer((v) => v + 1)

  // 选中标签：activeTag 传入时受控，否则内部自持；变化经 onTagFilter 通知上层
  const [innerTag, setInnerTag] = useState<string | null>(null)
  const selectedTag = activeTag !== undefined ? activeTag : innerTag
  const applyTagFilter = (t: string | null): void => {
    setInnerTag(t)
    onTagFilter?.(t)
    onScopeChange?.({ tag: t })
  }

  // 按标签过滤后的视图（最近 / 分类树 / 搜索结果共用）
  const papersView = useMemo(
    () => (selectedTag ? papers.filter((p) => (p.tags ?? []).includes(selectedTag)) : papers),
    [papers, selectedTag]
  )

  // 标签右键菜单（简易浮层：重命名 / 改色 / 删除）
  const [tagMenu, setTagMenu] = useState<{ x: number; y: number; tag: TagRow } | null>(null)

  const onCreateTag = async (): Promise<void> => {
    const name = await dlg.prompt({ title: '新建标签', placeholder: '标签名称' })
    if (name == null) return
    try {
      await window.api.tagsCreate(name)
      bumpTags()
      window.dispatchEvent(new CustomEvent('cspaper:tags-changed'))
    } catch (e) {
      dlg.toast(String(e).replace(/^Error: /, '').slice(0, 120), 'error')
    }
  }
  const doRenameTag = async (): Promise<void> => {
    if (!tagMenu) return
    const { tag } = tagMenu
    const n = await dlg.prompt({ title: `重命名标签「${tag.name}」`, defaultValue: tag.name })
    if (n == null || n === tag.name) {
      setTagMenu(null)
      return
    }
    try {
      await window.api.tagsRename(tag.id, n)
      if (selectedTag === tag.name) applyTagFilter(n)
      setTagMenu(null)
      bumpTags()
      onPapersChanged() // 文献上的 tags 字段含旧名，需刷新
      window.dispatchEvent(new CustomEvent('cspaper:tags-changed'))
    } catch (e) {
      dlg.toast(String(e).replace(/^Error: /, '').slice(0, 120), 'error')
    }
  }
  const doSetTagColor = async (color: string): Promise<void> => {
    if (!tagMenu) return
    try {
      await window.api.tagsSetColor(tagMenu.tag.id, color)
      setTagMenu(null)
      bumpTags()
      window.dispatchEvent(new CustomEvent('cspaper:tags-changed'))
    } catch (e) {
      dlg.toast(String(e).replace(/^Error: /, '').slice(0, 120), 'error')
    }
  }
  const doDeleteTag = async (): Promise<void> => {
    if (!tagMenu) return
    const { tag } = tagMenu
    if (!(await dlg.confirm({ title: `删除标签「${tag.name}」？`, message: '将从所有文献上移除该标签。', okText: '删除', danger: true }))) {
      setTagMenu(null)
      return
    }
    try {
      await window.api.tagsDelete(tag.id)
      if (selectedTag === tag.name) applyTagFilter(null)
      setTagMenu(null)
      bumpTags()
      onPapersChanged()
      window.dispatchEvent(new CustomEvent('cspaper:tags-changed'))
    } catch (e) {
      dlg.toast(String(e).replace(/^Error: /, '').slice(0, 120), 'error')
    }
  }

  const tree = useMemo(() => {
    // 分类树 = 数据库分类列表（含空分类）+ 兜底（行里有但列表漏掉的）
    const m = new Map<string, Paper[]>(cats.map((c) => [c, []]))
    for (const p of papersView) {
      if (!m.has(p.category)) m.set(p.category, [])
      m.get(p.category)!.push(p)
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [papersView, cats])

  // 最近：最近打开优先，没打开过的按导入时间（上限 5 条——把侧栏主位还给分类/标签，
  // 想看全量用纵览表格或搜索）
  const recent = useMemo(
    () =>
      [...papersView]
        .sort((a, b) => (b.opened_at ?? b.added_at).localeCompare(a.opened_at ?? a.added_at))
        .slice(0, 5),
    [papersView]
  )

  const allPapers = useMemo(
    () => [...papersView].sort((a, b) => (b.opened_at ?? b.added_at).localeCompare(a.opened_at ?? a.added_at)),
    [papersView]
  )
  const [view, setView] = useState<'all' | 'recent' | 'cats'>('all')
  // v0.16：集合（多分类挂接）与回收站
  const [colls, setColls] = useState<Array<{ id: number; name: string; parent_id: number | null; n: number }>>([])
  const [selColl, setSelColl] = useState<number | null>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  const [trashed, setTrashed] = useState<Array<{ id: number; title: string; deleted_at: string }>>([])
  const refreshColls = (): void => {
    void window.api.collectionsList().then(setColls).catch(() => setColls([]))
  }
  const [collPapersCache, setCollPapersCache] = useState<Map<number, Paper[]>>(new Map())
  useEffect(() => {
    if (selColl == null) return
    void window.api.collectionsPapers(selColl).then((ids) => {
      const m = new Map<number, Paper>()
      for (const p of papers) m.set(p.id, p)
      setCollPapersCache((c) => new Map(c).set(selColl, ids.map((id) => m.get(id)).filter((x): x is Paper => !!x)))
    })
  }, [selColl, papers])
  useEffect(refreshColls, [papers])
  // 挂接变化即时失效（详情面板 toggle / 合并等派发自定义事件）
  useEffect(() => {
    const h = (): void => {
      refreshColls()
      setCollPapersCache(new Map())
    }
    window.addEventListener('cspaper:collections-changed', h)
    return () => window.removeEventListener('cspaper:collections-changed', h)
  }, [])
  const openTrash = (): void => {
    setTrashOpen(true)
    void window.api.papersTrashed().then(setTrashed).catch(() => setTrashed([]))
  }
  // 分类默认收起；用户显式展开的分类才保存状态。
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('pl.category-expanded') ?? '[]') as unknown
      return new Set(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string') : [])
    } catch { return new Set() }
  })
  useEffect(() => {
    localStorage.setItem('pl.category-expanded', JSON.stringify([...expanded]))
  }, [expanded])
  const toggle = (c: string): void =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(c)) next.delete(c)
      else next.add(c)
      return next
    })
  // 点击分类标题 = 筛选主区并展开其内联清单；只有箭头负责单独收起 / 展开
  const expandOnly = (c: string): void => setExpanded((current) => (current.has(c) ? current : new Set([...current, c])))
  const allCollapsed = tree.length > 0 && tree.every(([category]) => !expanded.has(category))
  const setAllCategories = (expand: boolean): void =>
    setExpanded(expand ? new Set(tree.map(([category]) => category)) : new Set())
  // 集合 / 标签是附属筛选区，默认收起，把主空间留给文献列表。
  const [closedSections, setClosedSections] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('pl.library-sections-open') ?? '[]') as unknown
      const open = new Set(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string') : [])
      return new Set(['collections', 'tags'].filter(item => !open.has(item)))
    } catch { return new Set(['collections', 'tags']) }
  })
  useEffect(() => {
    const open = ['collections', 'tags'].filter(item => !closedSections.has(item))
    localStorage.setItem('pl.library-sections-open', JSON.stringify(open))
  }, [closedSections])
  const toggleSection = (section: string): void =>
    setClosedSections(current => {
      const next = new Set(current)
      if (next.has(section)) next.delete(section)
      else next.add(section)
      return next
    })

  const kw = q.trim().toLowerCase()
  const match = (p: Paper): boolean => !kw || p.title.toLowerCase().includes(kw) || p.authors.toLowerCase().includes(kw) || p.slug.includes(kw)
  const searching = kw.length > 0

  // 深度搜索：标题命中之外，再搜正文与划词笔记，展示命中片段
  // 注意：依赖只留关键词——papers 数组在后台索引时会频繁换新，挂进依赖会不断重置防抖
  const [deep, setDeep] = useState<DeepHit[]>([])
  useEffect(() => {
    if (!searching || kw.length < 2) {
      setDeep([])
      return
    }
    const t = setTimeout(() => {
      void window.api
        .deepSearch(kw)
        .then(setDeep)
        .catch(() => setDeep([]))
    }, 350)
    return () => clearTimeout(t)
  }, [kw, searching])
  const deepMap = useMemo(() => new Map(deep.map((h) => [h.id, h])), [deep])
  const extraDeep = deep.filter((h) => !papersView.some((p) => p.id === h.id && match(p)))

  // 拖拽移动文献：拖到分类头放下
  const [dragCat, setDragCat] = useState<string | null>(null)
  const onRowDragStart = (e: React.DragEvent, p: Paper): void => {
    e.dataTransfer.setData('text/plain', `paper:${p.id}`)
    e.dataTransfer.effectAllowed = 'move'
  }
  const onCatDrop = (e: React.DragEvent, c: string): void => {
    e.preventDefault()
    e.stopPropagation()
    setDragCat(null)
    const raw = e.dataTransfer.getData('text/plain')
    const id = raw.startsWith('paper:') ? parseInt(raw.slice(6)) : NaN
    if (!isNaN(id)) onMovePaper(id, c)
  }

  // ---------- 弹窗：重命名 / 新建分类 / 移入新分类 / 重命名文献 ----------
  const [renameCat, setRenameCat] = useState<string | null>(null)
  const [renameVal, setRenameVal] = useState('')
  const [renaming, setRenaming] = useState(false)
  useEffect(() => window.api.onCategoryRenameRequest((cat) => {
    setRenameCat(cat)
    setRenameVal(cat)
  }), [])

  const [renamePaper, setRenamePaper] = useState<{ id: number; title: string } | null>(null)
  const [renamePaperVal, setRenamePaperVal] = useState('')
  const [renamingPaper, setRenamingPaper] = useState(false)
  useEffect(() => window.api.onPapersRenameRequest(({ id, title }) => {
    setRenamePaper({ id, title })
    setRenamePaperVal(title)
  }), [])

  const doRenamePaper = async (): Promise<void> => {
    if (!renamePaper || !renamePaperVal.trim() || renamingPaper) return
    setRenamingPaper(true)
    try {
      await window.api.renamePaper(renamePaper.id, renamePaperVal.trim())
      setRenamePaper(null)
      onPapersChanged()
    } catch (e) {
      dlg.toast(`重命名失败：${String(e).replace(/^Error: /, '').slice(0, 100)}`, 'error')
    } finally {
      setRenamingPaper(false)
    }
  }

  const [newCat, setNewCat] = useState<null | { paper?: Paper }>(null) // paper 存在 = 移动这篇并新建
  const [newCatVal, setNewCatVal] = useState('')
  const [creating, setCreating] = useState(false)
  useEffect(() => window.api.onCategoryCreateRequest(() => {
    setNewCat({})
    setNewCatVal('')
  }), [])
  useEffect(() => window.api.onMoveNewRequest(({ id }) => {
    const p = papers.find((x) => x.id === id)
    setNewCat({ paper: p })
    setNewCatVal('')
  }), [papers])

  const doRename = async (): Promise<void> => {
    if (!renameCat || !renameVal.trim() || renaming) return
    setRenaming(true)
    try {
      await window.api.renameCategory(renameCat, renameVal.trim())
      setRenameCat(null)
      onPapersChanged()
    } catch (e) {
      dlg.toast(`分类重命名失败：${String(e).replace(/^Error: /, '').slice(0, 100)}`, 'error')
    } finally {
      setRenaming(false)
    }
  }
  const doCreateCat = async (): Promise<void> => {
    const name = newCatVal.trim()
    if (!newCat || !name || creating) return
    setCreating(true)
    try {
      if (newCat.paper) await window.api.movePaper(newCat.paper.id, name)
      else await window.api.createCategory(name)
      setNewCat(null)
      onPapersChanged()
    } catch (e) {
      dlg.toast(`新建分类失败：${String(e).replace(/^Error: /, '').slice(0, 100)}`, 'error')
    } finally {
      setCreating(false)
    }
  }

  const navBtn = (dir: 'back' | 'fwd'): JSX.Element => (
    <button className="icon-btn" disabled={dir === 'back' ? !canBack : !canFwd} title={dir === 'back' ? '上一篇' : '下一篇'} onClick={dir === 'back' ? onBack : onFwd}>
      {dir === 'back' ? (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 18l6-6-6-6" />
        </svg>
      )}
    </button>
  )

  const paperRow = (p: Paper, extra?: React.ReactNode, snippet?: DeepHit): JSX.Element => (
    <div
      key={p.id}
      className={`paper-item ${p.id === activeId ? 'active' : ''}`}
      role="button"
      tabIndex={0}
      draggable
      aria-label={`${p.title}，${p.source_kind === 'record' ? '题录' : 'PDF 原文'}，${statusMeta(p.status).label}`}
      onDragStart={(e) => onRowDragStart(e, p)}
      onClick={() => (snippet ? onOpenHit?.(p, snippet) : onOpen(p))}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          if (snippet) onOpenHit?.(p, snippet)
          else onOpen(p)
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        window.api.paperMenu(p.id, e.clientX, e.clientY)
      }}
      title="拖到分类上可移动；Enter 打开；右键更多操作"
    >
      <div className="t">{p.title}</div>
      <div className="m">
        <span className={`paper-kind ${p.source_kind === 'record' ? 'record' : 'pdf'}`} title={p.source_kind === 'record' ? 'Zotero 题录条目：尚未导入 PDF 全文' : 'PDF 全文'}>{p.source_kind === 'record' ? '题录' : 'PDF'}</span>
        <button
          type="button"
          className="paper-status"
          style={{ color: statusMeta(p.status).color, borderColor: withAlpha(statusMeta(p.status).color, 0.28), background: withAlpha(statusMeta(p.status).color, 0.10) }}
          title={`${statusMeta(p.status).label}（点击切换）`}
          aria-label={`阅读状态：${statusMeta(p.status).label}，点击切换`}
          onClick={(e) => {
            e.stopPropagation()
            onCycleStatus(p)
          }}
        >
          <i style={{ background: statusMeta(p.status).color }} />
          {statusMeta(p.status).label}
        </button>
        <span className="paper-year">{p.year ?? '—'}</span>
        {extra ?? <span className="cat">{catLabel(p.category)}</span>}
      </div>
      {snippet && (
        <div className="deep-snip">
          {snippet.from === 'note' ? <Icon.Highlight size={11} /> : <Icon.Doc size={11} />} {snippet.page ? `p.${snippet.page} · ` : ''}
          {snippet.snippet}
        </div>
      )}
    </div>
  )

  return (
    <div className="library" style={{ width }}>
      <div className="lib-func">
        <div className="nav-row">
          {navBtn('back')}
          {navBtn('fwd')}
          <span className="nav-label">文献</span>
          <span style={{ flex: 1 }} />
          <span className="cat-count">{papersView.length}</span>
        </div>
        {!hideList && <>        <button className="add-btn" onClick={onAddPapers} title="导入 PDF，AI 自动归类；也可拖入窗口">
          <Icon.Plus size={13} />
          添加 PDF
        </button>
        <div className="search-wrap">
          <input className="searchbox" placeholder="搜索标题 / 正文 / 笔记…" value={q} onChange={(e) => onSetQ(e.target.value)} />
          <button className="kbd-hint" title="命令面板（搜索文献 / 执行命令）" onClick={onOpenPalette}>
            命令
          </button>
        </div>
        </>}
        {/* 重建索引入口收敛到 文件菜单 / 命令面板 / 设置（侧栏不再常驻，减少堆叠） */}
      </div>
      <div className="lib-files">
        {/* 文件区子标签：不透明背景，滚动内容不会从后面穿过去 */}
        {!searching && (
          <>
            <div className="lib-view-toggle" role="tablist" aria-label="文献浏览方式">
              <div className="lib-view-seg">
                <button className={view === 'all' ? 'on' : ''} onClick={() => { setView('all'); onScopeChange?.({ view: 'all' }) }} title="全部文献（主区按当前分类 / 集合 / 标签筛选）">
                  全部文献
                </button>
                <button className={view === 'recent' ? 'on' : ''} onClick={() => { setView('recent'); onScopeChange?.({ view: 'recent' }) }} title="最近导入 / 最近打开">
                  最近
                </button>
                <button className={view === 'cats' ? 'on' : ''} onClick={() => { setView('cats'); onScopeChange?.({ view: 'all' }) }} title="按分类浏览，点分类即筛选主区">
                  分类
                </button>
              </div>
            </div>
            {(view === 'cats' || hideList) && (
              <div className="lib-tree-tools">
                <button
                  type="button"
                  className="lib-tree-fold"
                  onClick={() => setAllCategories(allCollapsed)}
                  disabled={tree.length === 0}
                >
                  {allCollapsed ? '全部展开' : '全部收起'}
                </button>
                <span style={{ flex: 1 }} />
                <button className="lib-newcat" title="新建分类" onClick={() => { setNewCat({}); setNewCatVal('') }}>
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
                    <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                  新建分类
                </button>
              </div>
            )}
          </>
        )}
        {(searching || selectedTag) && (
          <div className="lib-filter-banner">
            {searching ? `搜索「${kw}」` : `标签「${selectedTag}」`} · 显示 {papersView.length} 篇（全库 {papers.length}）
            <button
              onClick={() => {
                if (searching) onSetQ('')
                if (selectedTag) applyTagFilter(null)
              }}
            >
              清除筛选
            </button>
          </div>
        )}
        <div
          className="lib-files-scroll"
          onContextMenu={(e) => {
            e.preventDefault()
            window.api.blankMenu(e.clientX, e.clientY)
          }}
        >
          {searching && hideList && extraDeep.length > 0 && (
            <>
              <div className="lib-section">正文 / 笔记匹配 · {extraDeep.length}</div>
              {extraDeep.map((h) => {
                const p = papers.find((x) => x.id === h.id)
                return (
                  <div key={`${h.id}-${h.page}-${h.from}`} className="paper-item deep" onClick={() => p && onOpen(p)} title={h.snippet}>
                    <div className="t">{p?.title ?? h.title}</div>
                    <div className="deep-snip">{h.from === 'note' ? <Icon.Highlight size={11} /> : <Icon.Doc size={11} />} {h.page ? `p.${h.page} · ` : ''}{h.snippet}</div>
                  </div>
                )
              })}
            </>
          )}
          {searching && !hideList ? (
            <>
              <div className="lib-section">搜索结果 · {papersView.filter(match).length}</div>
              {papersView.filter(match).map((p) => paperRow(p, undefined, deepMap.get(p.id)))}
              {extraDeep.length > 0 && (
                <>
                  <div className="lib-section">正文 / 笔记匹配 · {extraDeep.length}</div>
                  {extraDeep.map((h) => {
                    const p = papers.find((x) => x.id === h.id)
                    return (
                      <div
                        key={`${h.id}-${h.page}-${h.from}`}
                        className="paper-item deep"
                        onClick={() => p && onOpen(p)}
                        title={h.snippet}
                      >
                        <div className="t">{p?.title ?? h.title}</div>
                        <div className="deep-snip">
                          {h.from === 'note' ? <Icon.Highlight size={11} /> : <Icon.Doc size={11} />} {h.page ? `p.${h.page} · ` : ''}
                          {h.snippet}
                        </div>
                      </div>
                    )
                  })}
                </>
              )}
            </>
          ) : view === 'all' && !hideList ? (
            <>
              <div className="lib-section">全部文献 · {allPapers.length}</div>
              {allPapers.map((p) =>
                paperRow(
                  p,
                  <>
                    <span className="cat">{catLabel(p.category)}</span>
                    <span title={`导入 ${p.added_at.slice(0, 10)}${p.opened_at ? ` · 打开 ${p.opened_at.slice(0, 10)}` : ''}`}>
                      {p.opened_at ? relTime(p.opened_at) : relTime(p.added_at)}
                    </span>
                  </>
                )
              )}
            </>
          ) : view === 'recent' && !hideList ? (
            <>
              <div className="lib-section">最近导入 / 打开</div>
              {recent.map((p) =>
                paperRow(
                  p,
                  <>
                    <span className="cat">{catLabel(p.category)}</span>
                    <span title={`导入 ${p.added_at.slice(0, 10)}${p.opened_at ? ` · 打开 ${p.opened_at.slice(0, 10)}` : ''}`}>
                      {p.opened_at ? relTime(p.opened_at) : relTime(p.added_at)}
                    </span>
                  </>
                )
              )}
            </>
          ) : (
            tree.map(([c, list]) => (
              <div key={c}>
                <button
                  type="button"
                  className={`cat-item ${dragCat === c ? 'drop-on' : ''} ${scope?.category === c ? 'scope-on' : ''}`}
                  aria-expanded={expanded.has(c)}
                  aria-label={`${c} · ${catLabel(c)}，${list.length} 篇文献`}
                  onClick={() => { expandOnly(c); onScopeChange?.({ category: scope?.category === c ? null : c }) }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    window.api.categoryMenu(c, e.clientX, e.clientY)
                  }}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('text/plain')) {
                      e.preventDefault()
                      e.stopPropagation()
                      setDragCat(c)
                    }
                  }}
                  onDragLeave={() => setDragCat((d) => (d === c ? null : d))}
                  onDrop={(e) => onCatDrop(e, c)}
                  title="点击展开 / 收起；右键重命名、导出；拖文献到此移动"
                >
                  <span aria-hidden className={`cat-chevron ${expanded.has(c) ? 'open' : ''}`} title="展开 / 收起该分类的文献清单" onClick={(e) => { e.stopPropagation(); toggle(c) }}><Icon.ChevronR size={13} /></span>
                  <span className="ellipsis cat-title">{catLabel(c)}</span>
                  <span className="cat-count">{list.length}{expanded.has(c) ? ' 篇' : ''}</span>
                </button>
                {expanded.has(c) && (
                  <div className="tree-papers">
                    {list.map((p) => paperRow(p))}
                    {list.length === 0 && <div className="tree-empty">空分类，右键可删除；拖文献进来或导入时 AI 归类</div>}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
        {/* 集合区：可收起的逻辑分组，不挤占文献主列表 */}
        <section className={`tag-section accessory ${closedSections.has('collections') ? 'closed' : ''}`}>
          <div className="tag-section-head">
            <button
              type="button"
              className="tag-section-toggle"
              aria-expanded={!closedSections.has('collections')}
              onClick={() => toggleSection('collections')}
              title="展开或收起集合"
            >
              <span aria-hidden className={`cat-chevron ${closedSections.has('collections') ? '' : 'open'}`}><Icon.ChevronR size={12} /></span>
              <span className="tag-section-title">集合{selColl != null ? ` · ${colls.find((c) => c.id === selColl)?.name ?? ''}` : ''}</span>
              <span className="cat-count">{colls.length}</span>
            </button>
            <button
              className="tag-add-btn"
              title="新建集合（逻辑分组，不动文件目录）"
              onClick={() => {
                void dlg.prompt({ title: '新建集合', placeholder: '集合名称（如：导师书单）' }).then((name) => {
                  if (name) void window.api.collectionsCreate(name).then(refreshColls)
                })
              }}
            >
              ＋
            </button>
          </div>
          {!closedSections.has('collections') && (
            <div className="tag-section-body">
              {colls.length === 0 && <div className="tag-empty" title="集合是跨分类的逻辑分组（如「导师书单」「综述素材」），一篇文献可同时挂多个">还没有集合，点右上角 ＋ 新建</div>}
              {colls.filter((c) => c.parent_id == null).map((c) => (
                <div key={c.id}>
                  <button
                    type="button"
                    className={`cat-item collection ${selColl === c.id ? 'drop-on' : ''}`}
                    aria-pressed={selColl === c.id}
                    onClick={() => { const next = selColl === c.id ? null : c.id; setSelColl(next); onScopeChange?.({ collectionId: next }) }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      void dlg.confirm({ title: `删除集合「${c.name}」？`, message: '只解除挂接，不动文献与文件。', okText: '删除', danger: true }).then((ok) => {
                        if (ok) {
                          void window.api.collectionsRemove(c.id).then(() => {
                            if (selColl === c.id) { setSelColl(null); onScopeChange?.({ collectionId: null }) }
                            refreshColls()
                          })
                        }
                      })
                    }}
                    title="点击查看集合内文献；右键删除集合（文献不受影响）"
                  >
                    <span className="ellipsis cat-title">{c.name}</span>
                    <span className="cat-count">{c.n}</span>
                  </button>
                  {selColl === c.id && (
                    <div className="tree-papers">
                      {(collPapersCache.get(c.id) ?? []).map((p) => paperRow(p))}
                      {(collPapersCache.get(c.id) ?? []).length === 0 && <div className="tree-empty">空集合——在文献详情右键「加入集合」，或在纵览勾选后批量挂接</div>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
        {/* 回收站（软删除，可恢复） */}
        <div className="tag-section">
          <button className="lib-trash-btn" onClick={openTrash}>
            回收站
          </button>
        </div>
        {trashOpen && (
          <div className="modal-mask" onMouseDown={() => setTrashOpen(false)}>
            <div className="modal modal-pad" style={{ width: 560 }} onMouseDown={(e) => e.stopPropagation()}>
              <div className="modal-head">
                <h2>回收站（{trashed.length}）</h2>
                <button className="modal-x" onClick={() => setTrashOpen(false)}>✕</button>
              </div>
              <div className="modal-scroll">
                {trashed.length === 0 && <div className="tag-empty" style={{ padding: 18 }}>回收站是空的。</div>}
                {trashed.map((t) => (
                  <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, padding: '6px 0' }}>
                    <span className="ellipsis" style={{ flex: 1 }}>{t.title}</span>
                    <span className="cat-count">{(t.deleted_at || '').slice(0, 10)}</span>
                    <button
                      className="cmp-mini"
                      onClick={() => {
                        void window.api.papersRestore(t.id).then(() => {
                          setTrashed((ts) => ts.filter((x) => x.id !== t.id))
                          onPapersChanged()
                        })
                      }}
                    >
                      恢复
                    </button>
                    <button
                      className="cmp-mini danger"
                      title="彻底删除（不可恢复）"
                      onClick={() => {
                        void dlg.confirm({ title: `彻底删除《${t.title.slice(0, 40)}》？`, message: '将从数据库移除（磁盘文件保留）。不可恢复。', okText: '彻底删除', danger: true }).then((ok) => {
                          if (!ok) return
                          void window.api.papersPurge(t.id).then(() => {
                            setTrashed((ts) => ts.filter((x) => x.id !== t.id))
                          })
                        })
                      }}
                    >
                      彻底删除
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        {/* 标签区：可收起的附属筛选 */}
        <section className={`tag-section accessory ${closedSections.has('tags') ? 'closed' : ''}`}>
          <div className="tag-section-head">
            <button
              type="button"
              className="tag-section-toggle"
              aria-expanded={!closedSections.has('tags')}
              onClick={() => toggleSection('tags')}
              title="展开或收起标签"
            >
              <span aria-hidden className={`cat-chevron ${closedSections.has('tags') ? '' : 'open'}`}><Icon.ChevronR size={12} /></span>
              <span className="tag-section-title">标签{selectedTag ? ` · ${selectedTag}` : ''}</span>
              <span className="cat-count">{tags.length}</span>
            </button>
            <button className="tag-add-btn" title="新建标签" onClick={() => void onCreateTag()}>
              ＋
            </button>
          </div>
          {!closedSections.has('tags') && (
            <div className="tag-section-body">
              <div className="tag-list">
                {tags.length === 0 ? (
                  <div className="tag-empty">暂无标签</div>
                ) : (
                  tags.map((t) => (
                    <div
                      key={t.id}
                      className={`tag-row ${selectedTag === t.name ? 'active' : ''}`}
                      onClick={() => applyTagFilter(selectedTag === t.name ? null : t.name)}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        setTagMenu({ x: e.clientX, y: e.clientY, tag: t })
                      }}
                      title="点击按标签筛选（再点取消）；右键重命名 / 改色 / 删除"
                    >
                      <i className="tag-dot" style={{ background: t.color }} />
                      <span className="tag-name">{t.name}</span>
                      <span className="tag-count">{t.count}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {renameCat && (
        <div className="modal-mask" onMouseDown={() => setRenameCat(null)}>
          <div className="modal modal-pad" style={{ width: 440 }} onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>重命名分类</h2>
              <button className="modal-x" title="取消" onClick={() => setRenameCat(null)}>
                ✕
              </button>
            </div>
            <div className="field">
              <label>新名称（小写字母 / 数字 / 连字符）</label>
              <input
                autoFocus
                value={renameVal}
                onChange={(e) => setRenameVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void doRename()
                }}
              />
              <div className="hint">分类文件夹将改名并入，论文的阅读状态与高亮保持不变。</div>
            </div>
            <div className="modal-actions">
              <span style={{ flex: 1 }} />
              <button className="btn ghost" onClick={() => setRenameCat(null)}>
                取消
              </button>
              <button className="btn" onClick={() => void doRename()} disabled={renaming}>
                确认重命名
              </button>
            </div>
          </div>
        </div>
      )}

      {renamePaper && (
        <div className="modal-mask" onMouseDown={() => setRenamePaper(null)}>
          <div className="modal modal-pad" style={{ width: 460 }} onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>重命名文献</h2>
              <button className="modal-x" title="取消" onClick={() => setRenamePaper(null)}>
                ✕
              </button>
            </div>
            <div className="field">
              <label>标题</label>
              <input
                autoFocus
                value={renamePaperVal}
                onChange={(e) => setRenamePaperVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void doRenamePaper()
                }}
              />
              <div className="hint">只改显示标题与检索信息，PDF 文件与阅读进度、高亮不受影响。</div>
            </div>
            <div className="modal-actions">
              <span style={{ flex: 1 }} />
              <button className="btn ghost" onClick={() => setRenamePaper(null)}>
                取消
              </button>
              <button className="btn" onClick={() => void doRenamePaper()} disabled={renamingPaper || !renamePaperVal.trim()}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {newCat && (
        <div className="modal-mask" onMouseDown={() => setNewCat(null)}>
          <div className="modal modal-pad" style={{ width: 440 }} onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>{newCat.paper ? '新建分类并移入' : '新建分类'}</h2>
              <button className="modal-x" title="取消" onClick={() => setNewCat(null)}>
                ✕
              </button>
            </div>
            <div className="field">
              <label>{newCat.paper ? `分类名（将把《${newCat.paper.title.slice(0, 40)}…》移入）` : '分类名（可用中文）'}</label>
              <input
                autoFocus
                value={newCatVal}
                onChange={(e) => setNewCatVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void doCreateCat()
                }}
              />
              <div className="hint">新建后可在导入归类、右键移动与拖拽中使用；空分类可右键删除。</div>
            </div>
            <div className="modal-actions">
              <span style={{ flex: 1 }} />
              <button className="btn ghost" onClick={() => setNewCat(null)}>
                取消
              </button>
              <button className="btn" onClick={() => void doCreateCat()} disabled={creating || !newCatVal.trim()}>
                {newCat.paper ? '移入' : '创建'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 标签右键菜单：重命名 / 改色（8 色小色板）/ 删除 */}
      {tagMenu && (
        <>
          <div
            className="tag-menu-mask"
            onMouseDown={() => setTagMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault()
              setTagMenu(null)
            }}
          />
          <div
            className="tag-menu"
            style={{
              left: Math.max(6, Math.min(tagMenu.x, window.innerWidth - 210)),
              top: Math.max(6, Math.min(tagMenu.y, window.innerHeight - 140))
            }}
          >
            <div className="tag-menu-head">
              <i className="tag-dot" style={{ background: tagMenu.tag.color }} />
              <span className="ellipsis">{tagMenu.tag.name}</span>
            </div>
            <button className="tag-menu-item" onClick={() => void doRenameTag()}>
              重命名
            </button>
            <div className="tag-menu-item colors">
              <span>改色</span>
              <span className="tag-swatches">
                {TAG_COLORS.map((c) => (
                  <i
                    key={c}
                    className={`tag-swatch ${tagMenu.tag.color.toLowerCase() === c.toLowerCase() ? 'on' : ''}`}
                    style={{ background: c }}
                    title={c}
                    onClick={() => void doSetTagColor(c)}
                  />
                ))}
              </span>
            </div>
            <button className="tag-menu-item danger" onClick={() => void doDeleteTag()}>
              删除…
            </button>
          </div>
        </>
      )}
    </div>
  )
}
