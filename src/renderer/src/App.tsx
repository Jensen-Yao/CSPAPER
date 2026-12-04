import { DockProvider,DockLayout,LayoutToolbar,useDockController } from './DockLayout'
import WorkspaceNavigation from './WorkspaceNavigation'
import { rememberItem, dispatchWorkspaceAction, WORKSPACE_ACTION, OPEN_NOTE_EVENT, OPEN_CONVERSATION_EVENT, OPEN_WORK_CONVERSATION_EVENT, type WorkspaceAction } from './workspace-actions'
import ResearchHub from './ResearchHub'
import QuickCaptureDialog from './QuickCaptureDialog'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import LibraryPane from './LibraryPane'
import PdfViewer, { type ViewerHandle } from './PdfViewer'
import SidePanel, { type SideControl } from './SidePanel'
import SettingsDialog from './SettingsDialog'
import CommandPalette from './CommandPalette'
import ResizeHandle from './ResizeHandle'
import BrandIcon from './BrandIcon'
import TopBar from './TopBar'
import ChatView from './ChatView'
import RefViewer from './RefViewer'
import ImportDialog from './ImportDialog'
import ZoteroImportDialog from './ZoteroImportDialog'
import RecordsDialog from './RecordsDialog'
import LibraryHome from './LibraryHome'
import CompareView from './CompareView'
import OverviewView from './OverviewView'
import NotesView from './NotesView'
import OnlineAddDialog from './OnlineAddDialog'
import WebSearchView from './WebSearchView'
import WebReaderView from './WebReaderView'
import WorkbenchView from './WorkbenchView'
import * as Icon from './Icon'
import { useDialog } from './Dialog'
import { presetCaps } from './model-caps-presets'
import { STATUS_KEYS } from './types'
import type { ChatScope } from './ChatControls'
import type { Paper, Settings, SourceRef } from './types'

export interface Tab {
  paper: Paper
}


type MenuItem = { label: string; hint?: string; action?: () => void; sep?: boolean }


const PROVIDER_LABEL: Record<string, string> = {
  zhipu: '智谱',
  deepseek: 'DeepSeek',
  qwen: '通义',
  moonshot: 'Kimi',
  openai: 'OpenAI',
  custom: '自定义'
}

export default function App(): JSX.Element {
  const [generation,setGeneration]=useState(0)
  useEffect(()=>{
    const changed=()=>setGeneration(value=>value+1)
    window.addEventListener('cspaper:library-switched',changed)
    return ()=>window.removeEventListener('cspaper:library-switched',changed)
  },[])
  return <WorkspaceShell key={generation}/>
}

function WorkspaceShell(): JSX.Element {
  const dlg = useDialog()
  const [papers, setPapers] = useState<Paper[]>([])
  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeId, setActiveId] = useState<number | null>(null)
  const [hist, setHist] = useState<number[]>([])
  const [hIdx, setHIdx] = useState(-1)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [showLib, setShowLib] = useState(true)
  const [showSide,setShowSide]=useState(false)
  const [showLibraryHome,setShowLibraryHome]=useState(true)
  // 专注模式：收起文献栏与助手栏、隐藏导航，只留 PDF（Esc 退出）
  const [focusMode,setFocusMode]=useState(false)
  const [indexInfo, setIndexInfo] = useState<{ done: number; total: number; phase: string } | null>(null)
  const [importInfo, setImportInfo] = useState('')
  const [cats, setCats] = useState<string[]>([])
  const [importFiles, setImportFiles] = useState<string[] | null>(null)
  const [zoteroOpen, setZoteroOpen] = useState(false)
  const [zoteroSettingsOpen, setZoteroSettingsOpen] = useState(false)
  const [recordsOpen, setRecordsOpen] = useState(false)
  const [importSeq, setImportSeq] = useState(0)
  const [importBusy, setImportBusy] = useState(false)
  const importBusyRef = useRef(false)
  const [chatReset, setChatReset] = useState(0)
  const [indexedCount, setIndexedCount] = useState({ papers: 0, indexed: 0, chunks: 0, recordOnly: 0, fulltext: 0 })
  const [pendingJump, setPendingJump] = useState<{ slug: string; page: number; snippet?: string; probe?: string } | null>(null)
  const [pageCtx, setPageCtx] = useState('')
  const [floatBar, setFloatBar] = useState<{ x: number; y: number; text: string; page:number; paper:Paper } | null>(null)
  const [q, setQ] = useState('')
  const [llmChip, setLlmChip] = useState('')
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false)
  const [webReaderUrl, setWebReaderUrl] = useState<string|null>(null)
  // 文献库合一：左栏的分类 / 集合 / 标签 / 最近决定主区显示什么
  const [libraryScope, setLibraryScope] = useState<{ view: 'all' | 'recent'; category: string | null; collectionId: number | null; tag: string | null }>({ view: 'all', category: null, collectionId: null, tag: null })
  const [mode, setMode] = useState<'home' | 'read' | 'chat' | 'compare' | 'overview' | 'notes' | 'web'>('home')
  const [topMode, setTopMode] = useState<'work' | 'paper'>('paper')
  const [overviewTab, setOverviewTab] = useState<'table' | 'graph' | 'stats'>('table')
  const [onlineOpen, setOnlineOpen] = useState(false)
  const [findSignal, setFindSignal] = useState(0)
  const [sideTab, setSideTab] = useState<'chat' | 'translate' | 'full' | 'notes' | 'refs' | 'info'>('chat')
  const [pageNo, setPageNo] = useState(1)
  const [appStatus, setAppStatus] = useState<Awaited<ReturnType<typeof window.api.appStatus>> | null>(null)
  const isMac = /Mac/.test(navigator.platform)

  const [sessionKey, setSessionKey] = useState('')
  useEffect(()=>{
    if(mode==='read'&&showLibraryHome&&libraryScope.collectionId)rememberItem(settings?.libraryPath,'collection',libraryScope.collectionId)
  },[settings?.libraryPath,mode,showLibraryHome,libraryScope.collectionId])

  useEffect(() => {
    if (!sessionKey) return
    localStorage.setItem(sessionKey, JSON.stringify({ topMode, mode, overviewTab, libraryScope, q, showSide, showLib, showLibraryHome, activeId, tabIds: tabs.map(t => t.paper.id) }))
  }, [sessionKey, topMode, mode, overviewTab, libraryScope, q, showSide, showLib, showLibraryHome, activeId, tabs])

  // 命令面板：Ctrl/Cmd + K 全局唤起；Ctrl+F 分流——阅读模式进 PDF 内查找，其他模式聚焦侧栏搜索
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Esc 关闭最上层弹窗：各弹窗的遮罩点击即关闭，这里向遮罩派发同样的 mousedown
      if (e.key === 'Escape') {
        setFocusMode(false)
        const masks = Array.from(document.querySelectorAll<HTMLElement>('.modal-mask'))
        const top = masks.at(-1)
        if (top) top.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      }
      // Ctrl/Cmd + Shift + N：随时快速记录一条想法
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        setQuickCaptureOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        if (topMode === 'paper' && mode === 'read' && !showLibraryHome && activeId !== null) {
          setFindSignal((n) => n + 1)
        } else {
          const surface = topMode === 'work' ? '.wb-host' : '.paper-workspace'
          const field = [...document.querySelectorAll<HTMLInputElement>(surface + ' input')].find(el => el.offsetWidth && /搜|筛选|查找/.test(el.placeholder + el.ariaLabel))
          field?.focus()
        }
        return
      }
      // Alt+1~5 快捷改当前论文阅读状态（W2，对标 Reading List 插件）
      if (topMode==='paper' && mode==='read' && !showLibraryHome && e.altKey && !e.ctrlKey && !e.metaKey && /^[1-5]$/.test(e.key)) {
        const p = tabs.find((t) => t.paper.id === activeId)?.paper
        if (!p) return
        e.preventDefault()
        const next = STATUS_KEYS[parseInt(e.key, 10) - 1]
        void window.api.setStatus(p.id, next)
        setPapers((ps) => ps.map((x) => (x.id === p.id ? { ...x, status: next } : x)))
        setTabs((ts) => ts.map((t) => (t.paper.id === p.id ? { ...t, paper: { ...t.paper, status: next } } : t)))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [topMode, mode, showLibraryHome, activeId, tabs])

  const viewerRef = useRef<ViewerHandle>(null)
  const sideControl = useRef<SideControl>(null)
  const pageCtxRef = useRef('')

  const activePaper = tabs.find((t) => t.paper.id === activeId)?.paper ?? null

  useEffect(() => {
    if (!settings) return
    if (isMac) document.documentElement.classList.add('mac')
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const apply = () => {
      const t = settings.theme === 'system' ? (mq.matches ? 'light' : 'dark') : settings.theme
      document.documentElement.dataset.theme = t
      window.api.syncTheme(t)
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [settings?.theme])

  // 刷新文献与分类列表；同时把打开的标签页/引用面板里的旧 paper 对象换成最新数据
  //（手动移动/重命名后 path 变了，不同步的话下次打开会读到失效路径）；已删除的论文同步关掉标签页/引用面板
  const refreshPapers = useCallback(async (): Promise<Paper[]> => {
    const [ps, cs] = await Promise.all([window.api.listPapers(), window.api.listCategories()])
    setPapers(ps)
    setCats(cs)
    setTabs((ts) => {
      const next: Tab[] = []
      for (const t of ts) {
        const fresh = ps.find((p) => p.id === t.paper.id)
        if (fresh) next.push({ paper: fresh })
      }
      return next
    })
    setRefView((rv) => {
      if (!rv) return rv
      const fresh = ps.find((p) => p.id === rv.paper.id)
      return fresh ? { ...rv, paper: fresh } : null
    })
    return ps
  }, [])

  // 被删除论文的标签页收起后，激活标签落到列表末位（无标签则清空）
  useEffect(() => {
    if (activeId !== null && !tabs.some((t) => t.paper.id === activeId)) {
      setActiveId(tabs.length ? tabs[tabs.length - 1].paper.id : null)
    }
  }, [tabs, activeId])

  // 回到研究台时重新读取文献：阅读位置（last_page）在关闭标签时才落库，否则首页会显示旧进度
  useEffect(() => {
    if (topMode === 'paper' && mode === 'home') void refreshPapers().catch(() => undefined)
  }, [topMode, mode, refreshPapers])

  // 阅读状态变更（研究台队列操作）：写入后同步本地列表与已开标签页
  const setPaperStatus = useCallback(async (id: number, status: string): Promise<void> => {
    try {
      await window.api.setStatus(id, status)
      setPapers((ps) => ps.map((x) => (x.id === id ? { ...x, status } : x)))
      setTabs((ts) => ts.map((t) => (t.paper.id === id ? { ...t, paper: { ...t.paper, status } } : t)))
    } catch (e) {
      dlg.toast('阅读状态更新失败：' + String(e).replace(/^Error: /, '').slice(0, 120), 'error')
    }
  }, [])

  const refreshLlmChip = useCallback(async () => {
    if (!settings?.apiKey) {
      setLlmChip('未连接')
      return
    }
    const r = await window.api.testLLM()
    if (r.ok) {
      const bal = r.balance ? ` · ${r.balance.currency === 'CNY' ? '¥' : r.balance.currency + ' '}${r.balance.amount}` : ''
      setLlmChip(`${r.model} · ${r.latencyMs}ms${bal}`)
    } else {
      setLlmChip('连接失败')
    }
  }, [settings?.apiKey, settings?.model, settings?.apiBase])

  useEffect(() => {
    void (async () => {
      const prefs = await window.api.getSettings()
      const loaded = await refreshPapers()
      const key = 'cspaper:paper-session:' + (await window.api.chat.workspace()).workspaceId
      try {
        const saved = JSON.parse(localStorage.getItem(key) || 'null')
        if (saved) {
          const byId = new Map(loaded.map(p => [p.id, p]))
          const reopened: Tab[] = []
          for (const id of Array.isArray(saved.tabIds) ? saved.tabIds : []) {
            const paper = byId.get(id)
            if (paper) reopened.push({paper})
          }
          setTabs(reopened)
          setActiveId(reopened.find(t => t.paper.id === saved.activeId)?.paper.id ?? reopened.at(-1)?.paper.id ?? null)
          if (saved.topMode === 'work') setTopMode('work')
          if (['home','read','chat','compare','overview','notes','web'].includes(saved.mode)) setMode(saved.mode)
          if (['table','graph','stats'].includes(saved.overviewTab)) setOverviewTab(saved.overviewTab)
          if (saved.libraryScope && ['all','recent'].includes(saved.libraryScope.view)) setLibraryScope(saved.libraryScope)
          setQ(typeof saved.q === 'string' ? saved.q : '')
          setShowLib(saved.showLib !== false)
          setShowSide(saved.showSide === true)
          setShowLibraryHome(!reopened.length || saved.showLibraryHome !== false)
        }
      } catch { /* A damaged view preference falls back to the research hub. */ }
      setSettings(prefs)
      setSessionKey(key)
      setIndexedCount(await window.api.indexStatus())
    })().catch(error=>dlg.toast('加载文献库失败：'+String(error),'error'))
    const off = window.api.onIndexProgress((p) => {
      setIndexInfo(p)
      if (p.phase === 'done') {
        setIndexInfo(null)
        void window.api.indexStatus().then(setIndexedCount)
      }
    })
    // 导入进度（状态栏）：弹窗关闭时也能看到后台导入到哪了
    const offImp = window.api.onImportProgress((p) => {
      if (p.total > 0 && p.done < p.total) setImportInfo(`导入中 ${p.done}/${p.total}`)
      else setImportInfo('')
    })
    // 主进程菜单触发的变更（右键移动/删除空分类）与导入入口
    const offChg = window.api.onPapersChanged(() => void refreshPapers())
    const offIdxErr = window.api.onIndexError((err) => {
      setIndexInfo(null)
      dlg.toast(`索引失败：${err.slice(0, 120)}`, 'error')
    })
    const offReq = window.api.onImportRequest(() => {
      if (!importBusyRef.current) {
        setImportFiles([])
        setImportSeq((s) => s + 1)
      }
    })
    // 浏览器插件通过本地桥接服务保存文献成功后的提示
    const offNotice = window.api.onAppNotice(({ title, detail }) => {
      setImportInfo(`${title}：${detail}`)
      setTimeout(() => setImportInfo(''), 6000)
      void refreshPapers()
    })
    const timer = setInterval(() => {
      void window.api.indexStatus().then(setIndexedCount)
      void window.api.appStatus().then(setAppStatus).catch(() => setAppStatus(null))
    }, 8000)
    void window.api.appStatus().then(setAppStatus).catch(() => {})
    return () => {
      off()
      offImp()
      offChg()
      offIdxErr()
      offReq()
      offNotice()
      clearInterval(timer)
    }
  }, [refreshPapers])

  useEffect(() => {
    void refreshLlmChip()
  }, [refreshLlmChip])

  // 打开论文并记录历史（前进/后退切换）；probe = 问题+回答上下文，引用跳转的关键词定位用
  const openPaper = useCallback(
    (p: Paper, jumpPage?: number, snippet?: string, probe?: string) => {
      setTabs((ts) => (ts.some((t) => t.paper.id === p.id) ? ts : [...ts, { paper: p }]))
      setActiveId(p.id)
      setShowLibraryHome(false)
      // 打开 PDF 时自动收起文献栏，把宽度让给正文（可用顶栏按钮重新展开）
      if(window.innerWidth<1500)setShowLib(false)
      setPendingJump(jumpPage ? { slug: p.slug, page: jumpPage, snippet, probe } : null)
      // 「最近」视图排序依据：与 sqlite datetime('now') 同格式（UTC）
      void window.api.markOpened(p.id)
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ')
      setPapers((ps) => ps.map((x) => (x.id === p.id ? { ...x, opened_at: now } : x)))
      setHist((h) => {
        const cut = h.slice(0, hIdx + 1)
        if (cut[cut.length - 1] === p.id) return cut
        cut.push(p.id)
        setHIdx(cut.length - 1)
        return cut
      })
    },
    [hIdx]
  )


  const closeTab = useCallback(
    (id: number) => {
      const idx = tabs.findIndex((t) => t.paper.id === id)
      const next = tabs.filter((t) => t.paper.id !== id)
      setTabs(next)
      if (id === activeId) setActiveId(next.length ? next[Math.min(idx, next.length - 1)].paper.id : null)
    },
    [tabs, activeId]
  )

  // 五态循环：待读 → 在读 → 已读 → 稍后读 → 暂不读 → 待读（W2）
  const cycleStatus = useCallback(async (p: Paper) => {
    const cur = STATUS_KEYS.includes(p.status) ? STATUS_KEYS.indexOf(p.status) : 1
    const next = STATUS_KEYS[(cur + 1) % STATUS_KEYS.length]
    await window.api.setStatus(p.id, next)
    setPapers((ps) => ps.map((x) => (x.id === p.id ? { ...x, status: next } : x)))
    setTabs((ts) => ts.map((t) => (t.paper.id === p.id ? { ...t, paper: { ...t.paper, status: next } } : t)))
  }, [])

  const activePaperRef = useRef<Paper | null>(null)
  activePaperRef.current = papers.find((item) => item.id === activeId) ?? null
  const onSelect = useCallback((text: string, x: number, y: number,page:number) => {
    const paper=activePaperRef.current
    if(paper)setFloatBar({ x, y, text,page,paper })
  }, [])
  const doHighlight = useCallback((color?: string) => {
    setFloatBar(null)
    void viewerRef.current?.highlightSelection(color)
  }, [])
  const doTranslate = useCallback((text: string) => {
    setFloatBar(null)
    setShowSide(true)
    sideControl.current?.translate(text, pageCtxRef.current)
  }, [])
  useEffect(()=>{
    const handler=(event:Event)=>{
      const detail=(event as CustomEvent<{text:string;context?:string}>).detail
      if(!detail?.text)return
      setShowSide(true)
      sideControl.current?.translate(detail.text,detail.context??pageCtxRef.current)
    }
    window.addEventListener('cspaper:translate-request',handler)
    return ()=>window.removeEventListener('cspaper:translate-request',handler)
  },[])
  const doExplain = useCallback((text: string) => {
    setFloatBar(null)
    setShowSide(true)
    sideControl.current?.explain(text, pageCtxRef.current)
  }, [])
  const sendSelectionToWork = (): void => {
    if (!floatBar) return
    const {paper,page,text}=floatBar
    dispatchWorkspaceAction({kind:'work-draft',paperIds:[paper.id],selections:[{
      paperId:paper.id, page, text:text.slice(0,4000), origin:'pdf',
      documentVersion:String(Math.round(paper.file_mtime??0))+':'+(paper.file_size??0)
    }]})
    setFloatBar(null)
  }
  const onEditHighlight = useCallback((hid: number, patch: { color?: string; comment?: string }) => {
    viewerRef.current?.patchHighlightLocal(hid, patch) // 正文划线即时变色
    void window.api.updateHighlight(hid, patch)
  }, [])
  const onDeleteHighlight = useCallback((hid: number) => {
    void window.api.deleteHighlight(hid)
    viewerRef.current?.removeHighlightLocal(hid)
  }, [])

  // 导入走弹窗（拖入窗口 = 直接带着文件打开并自动开始；导入进行中忽略新的窗口拖入）
  const addPapers = useCallback(() => {
    setImportFiles([])
    setImportSeq((s) => s + 1)
  }, [])

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setFloatBar(null)
      // 看板拖拽等内部拖放会冒泡到这里：没有文件列表时直接忽略
      const files = e.dataTransfer?.files
      if (!files || importBusyRef.current) return
      const paths = [...files]
        .map((f) => window.api.pathForFile(f))
        .filter(Boolean)
        .filter((p) => p.toLowerCase().endsWith('.pdf'))
      if (paths.length > 0) {
        setImportFiles(paths)
        setImportSeq((s) => s + 1)
      }
    },
    [importBusy]
  )

  // 引用跳转 / 侧栏点开论文：都回到阅读模式
  const jumpTo = useCallback(
    (slug: string, page: number, snippet?: string, probe?: string, source?: SourceRef) => {
      const p = papers.find((x) => x.slug === slug)
      if (p) {
        setMode('read')
        openPaper(p, page, snippet, probe)
      }
    },
    [papers, openPaper]
  )

  const openPaperFromTree = useCallback(
    (p: Paper) => {
      setMode('read')
      openPaper(p)
    },
    [openPaper]
  )

  // 导入完成后刷新并自动在阅读区打开第一篇成功导入的论文
  const importDone = useCallback(
    async (outcomes: { ok: boolean; slug?: string }[]) => {
      const ps = await refreshPapers()
      const first = outcomes.find((o) => o.ok && o.slug)
      if (first?.slug) {
        const p = ps.find((x) => x.slug === first.slug)
        if (p) openPaperFromTree(p)
      }
      setImportBusy(false)
    },
    [refreshPapers, openPaperFromTree]
  )

  // 新建对话：切到对话模式并清空当前会话
  const newChat = useCallback(() => {
    setMode('chat')
    setChatReset((k) => k + 1)
  }, [])

  // 手动归类（拖拽 / 弹窗）：移动文件夹 + 刷新
  const movePaper = useCallback(
    async (id: number, cat: string) => {
      try {
        await window.api.movePaper(id, cat)
        await refreshPapers()
      } catch (e) {
        dlg.toast(String(e).replace(/^Error: /, '').slice(0, 140), 'error')
      }
    },
    [refreshPapers]
  )

// 相对当前论文在排序列表中前后移动（而非浏览历史）
  const navBack = useCallback(() => {
    const idx = papers.findIndex((p) => p.id === activeId)
    if (idx > 0) openPaperFromTree(papers[idx - 1])
  }, [papers, activeId, openPaperFromTree])
  const navFwd = useCallback(() => {
    const idx = papers.findIndex((p) => p.id === activeId)
    if (idx >= 0 && idx < papers.length - 1) openPaperFromTree(papers[idx + 1])
  }, [papers, activeId, openPaperFromTree])

  const saveSettings = useCallback(async (patch: Partial<Settings>) => {
    try {
      const s = await window.api.saveSettings(patch)
      if (patch.libraryPath && settings?.libraryPath !== s.libraryPath) {
        window.dispatchEvent(new Event('cspaper:library-switched'))
      } else setSettings(s)
      return s
    } catch (error) {
      dlg.toast(`设置保存失败：${String(error).replace(/^Error: /, '').slice(0, 120)}`, 'error')
      throw error
    }
  }, [dlg,settings?.libraryPath])

  const profiles = settings?.profiles ?? []
  const models = profiles.length ? profiles.flatMap((p) => p.models) : settings?.models?.length ? settings.models : settings?.model ? [settings.model] : []
  const model = settings?.model ?? ''
  const thinking = settings?.thinkingLevel ?? 'default'

  // 对话模式：检索范围与引用面板
  const [chatScope, setChatScope] = useState<ChatScope>({ type: 'all', cat: '' })
  const [refView, setRefView] = useState<{ paper: Paper; page: number; snippet?: string; probe?: string; documentVersion?: string } | null>(null)
  const [refWidth, setRefWidth] = useState(() => Number(localStorage.getItem('pl.refW')) || 460)

  // 对话字号（问答/翻译/对话三处共用），CSS 变量 --chat-fs 驱动，localStorage 记忆
  const [chatFs, setChatFs] = useState(() => Math.max(11, Math.min(19, Number(localStorage.getItem('pl.chatFs')) || 15)))
  useEffect(() => {
    document.documentElement.style.setProperty('--chat-fs', `${chatFs}px`)
  }, [chatFs])
  const changeFs = useCallback((d: number) => {
    setChatFs((f) => {
      const n = Math.max(11, Math.min(19, f + d))
      localStorage.setItem('pl.chatFs', String(n))
      return n
    })
  }, [])
  const resetFs = useCallback(() => {
    localStorage.setItem('pl.chatFs', '15')
    setChatFs(15)
  }, [])

  const catCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of papers) m.set(p.category, (m.get(p.category) ?? 0) + 1)
    return m
  }, [papers])
  // Chat 模式点引用：在右侧引用面板打开，不离开对话
  const openCite = useCallback(
    (slug: string, page: number, snippet?: string, probe?: string, source?: SourceRef) => {
      const p = source?.paperId ? papers.find(x=>x.id===source.paperId) : papers.find((x) => x.slug === slug)
      if (p) {
        setTopMode('paper')
        // RefViewer 挂在对话容器内：不在 chat 模式时先切过去，否则跳转不可见
        if (mode !== 'chat') setMode('chat')
        setRefView({ paper: p, page, snippet, probe, documentVersion:source?.documentVersion })
      }
    },
    [papers, mode]
  )
  useEffect(()=>{
    const handle=(event:Event)=>{
      const action=(event as CustomEvent<WorkspaceAction>).detail
      if(action.kind==='artifact') {
        setTopMode('paper')
        if(action.artifact.kind==='comparison')setMode('compare')
        else if(action.artifact.kind==='note'||action.artifact.kind==='synthesis') {
          setMode('notes')
          const entity=String(action.artifact.entityId??'')
          const standalone=/^standalone-(\d+)$/.exec(entity)
          if(standalone)window.dispatchEvent(new CustomEvent(OPEN_NOTE_EVENT,{detail:{noteId:Number(standalone[1])}}))
          else void refreshPapers().then(rows=>{
            const paper=rows.find(p=>action.artifact.kind==='synthesis'?p.slug===entity:p.id===Number(entity))
            if(!paper)throw new Error('当前文库找不到这份产物')
            window.dispatchEvent(new CustomEvent(OPEN_NOTE_EVENT,{detail:{paperId:paper.id}}))
          }).catch(error=>dlg.toast(String(error),'error'))
        } else if(action.artifact.kind==='paper') {
          void refreshPapers().then(rows=>{
            const paper=rows.find(p=>p.slug===action.artifact.entityId||p.id===Number(action.artifact.entityId))
            if(paper){setMode('read');openPaper(paper)}
            else dlg.toast('当前文库找不到这篇论文','error')
          })
        }
      } else if(action.kind==='graph') { setTopMode('paper'); setMode('overview'); setOverviewTab('graph') }
      else if(action.kind==='work-draft') { setTopMode('work'); setFocusMode(false) }
      else if(action.kind==='chat') { setTopMode('paper');setMode('chat');if(action.fresh)setRefView(null) }
      else if(action.kind==='web') setWebReaderUrl(action.url)
      else if(action.kind==='citation')openCite(action.slug,action.page,action.snippet,action.probe,{documentVersion:action.documentVersion,paperId:action.paperId} as SourceRef)
      else if(action.kind==='paper') {
        const paper=papers.find(item=>item.id===action.paperId)
        if(paper){setTopMode('paper');setMode('read');openPaper(paper,action.page)}
      }
    }
    window.addEventListener(WORKSPACE_ACTION,handle)
    return ()=>window.removeEventListener(WORKSPACE_ACTION,handle)
  },[papers,openPaper,openCite,refreshPapers,dlg])
  const activeProfile = profiles.find(p=>p.id===settings?.modelBindingId?.split(':')[0]&&p.models.includes(model))??profiles.find(p=>p.models.includes(model))
  const thinkingLevels = activeProfile?.modelCaps?.[model]?.reasoningLevels ?? presetCaps(model)?.reasoningLevels ?? []
  const changeModel = useCallback(
    (m: string) => {
      // 跨供应商：该模型属于哪个配置，就同步切换到那个供应商
      const pf = activeProfile?.models.includes(m)?activeProfile:profiles.find(p=>p.models.includes(m))
      if (pf) {
        const levels=pf.modelCaps?.[m]?.reasoningLevels ?? presetCaps(m)?.reasoningLevels ?? []
        void saveSettings({
          model: m,
          modelBindingId:pf.id+':'+m, apiFormat:pf.apiFormat,
          provider: pf.provider,
          apiBase: pf.apiBase,
          apiKey: pf.apiKey,
          ...(levels.length&&!levels.includes(thinking)?{thinkingLevel:'default'}:{})
        })
      } else void saveSettings({ model: m })
    },
    [activeProfile, profiles, saveSettings, thinking]
  )
  const addThinkingLevel = useCallback(
    async (level: string) => {
      if(!settings||!activeProfile||!model) return
      const current=activeProfile.modelCaps?.[model] ?? presetCaps(model)
      const levels=current?.reasoningLevels ?? []
      if(levels.includes(level)) { await saveSettings({thinkingLevel:level}); return }
      const modelCaps={...(activeProfile.modelCaps??{}),[model]:{...current,reasoningLevels:[...levels,level]}}
      await saveSettings({profiles:(settings.profiles??[]).map(profile=>profile.id===activeProfile.id?{...profile,modelCaps}:profile),thinkingLevel:level})
    },
    [activeProfile,model,saveSettings,settings]
  )
  const changeThinking = useCallback(
    (l: string) => {
      void saveSettings({ thinkingLevel: l as Settings['thinkingLevel'] })
    },
    [saveSettings]
  )

  // 侧栏无级拖宽（宽度记忆在 localStorage）
  const [libWidth, setLibWidth] = useState(() => Math.max(240, Math.min(560, Number(localStorage.getItem('pl.libW')) || 304)))
  const [sideWidth,setSideWidth]=useState(()=>Math.max(320,Math.min(440,Number(localStorage.getItem('pl.sideW'))||360)))
  const dock=useDockController(sessionKey,()=>{
    for(const key of ['pl.libW','pl.sideW','pl.refW'])localStorage.removeItem(key)
    setLibWidth(304);setSideWidth(360);setRefWidth(460)
    window.dispatchEvent(new Event('cspaper:layout-reset'))
  })
  // 文件菜单 / 空库引导：直接选库文件夹并扫描（与设置页同效）
  const pickLibraryNow = useCallback(async () => {
    const p = await window.api.pickLibrary()
    if (!p) return
    const s = await saveSettings({ libraryPath: p })
    await window.api.scanLibrary(s.libraryPath)
    await refreshPapers()
  }, [saveSettings, refreshPapers])

  const statusLeft = importInfo || (indexInfo ? `正在索引 ${indexInfo.done}/${indexInfo.total}` : `已索引 ${indexedCount.indexed}/${indexedCount.papers} 篇 · 原文 ${indexedCount.fulltext} · 题录 ${indexedCount.recordOnly} · ${indexedCount.chunks} 块`)
  const curIdx = papers.findIndex((p) => p.id === activeId)
  const canBack = curIdx > 0
  const canFwd = curIdx >= 0 && curIdx < papers.length - 1

  const menus = [
    {
      name: '文件',
      items: [
        { label: '导入 PDF 文献…', hint: '拖入窗口也可以', action: addPapers },
        { label: '在线添加…', hint: 'DOI / arXiv / 链接 / 关键词', action: () => setOnlineOpen(true) },
        { label: '从 Zotero 导入…', hint: '迁移文献库', action: () => setZoteroOpen(true) },
        { label: '导入题录文件…', hint: 'RIS / CNKI 导出', action: () => setRecordsOpen(true) },
        { label: '导出移动端数据包…', hint: '手机端阅读', action: () => void window.api.exportMobilePack().then(result => {
          if (result) dlg.toast(`已导出 ${result.papers} 篇${result.omitted ? `，${result.omitted} 篇未打包，可在设置中按分类导出` : ''}`)
        }).catch(error => dlg.toast(String(error), 'error')) },
        { label: '从手机合并阅读数据…', action: () => void window.api.mergeMobileNotes().then(result => {
          if (result) dlg.toast(result.conflicts.length ? `已合并可用数据，保留桌面版本 ${result.conflicts.length} 项` : '已合并手机阅读数据')
        }).catch(error => dlg.toast(String(error), 'error')) },
        { label: '选择文献库文件夹…', action: () => void pickLibraryNow() },
        { label: '重建全库索引', action: () => void window.api.rebuildIndex() },
        { sep: true, label: '' },
        { label: '设置…', action: () => setShowSettings(true) },
        { label: '退出', action: () => void window.api.appQuit() }
      ] as MenuItem[]
    },
    {
      name: '视图',
      items: [
        { label: dock.editing?'完成布局调整':'调整工作区布局', action:()=>dock.setEditing(!dock.editing) },
        { label:'恢复默认布局',action:dock.reset },
        { label: '研究台', hint: 'Paper 首页', action: () => setMode('home') },
        { label: '命令面板…', hint: isMac ? '⌘K' : 'Ctrl+K', action: () => setPaletteOpen(true) },
        { label: '快速记录…', hint: isMac ? '⇧⌘N' : 'Ctrl+Shift+N', action: () => setQuickCaptureOpen(true) },
        { sep: true, label: '' },
        { label: showLib ? '隐藏文献侧栏' : '显示文献侧栏', action: () => setShowLib((v) => !v) },
        { label: showSide ? '隐藏问答面板' : '显示问答面板', action: () => setShowSide((v) => !v) },
        { sep: true, label: '' },
        { label: '放大', hint: isMac ? '⌘ +' : 'Ctrl +', action: () => viewerRef.current?.zoomBy(0.15) },
        { label: '缩小', hint: isMac ? '⌘ -' : 'Ctrl -', action: () => viewerRef.current?.zoomBy(-0.15) },
        { label: '适应宽度', hint: isMac ? '⌘ 0' : 'Ctrl 0', action: () => viewerRef.current?.zoomReset() },
        { sep: true, label: '' },
        { label: '增大对话字号', hint: '问答/翻译/对话', action: () => changeFs(1) },
        { label: '减小对话字号', hint: '问答/翻译/对话', action: () => changeFs(-1) },
        { label: '重置对话字号', hint: '13px', action: resetFs },
        { sep: true, label: '' },
        { label: '重新加载', hint: isMac ? '⌘ R' : 'Ctrl R', action: () => location.reload() }
      ] as MenuItem[]
    },
    {
      name: '纵览',
      items: [
        { label: '文献表格', hint: 'Zotero 式总表', action: () => { setMode('overview'); setOverviewTab('table') } },
        { label: '知识网络', hint: '关联图谱', action: () => { setMode('overview'); setOverviewTab('graph') } },
        { label: '统计仪表盘', hint: '时长/时间线/词云', action: () => { setMode('overview'); setOverviewTab('stats') } },
        { sep: true, label: '' },
        { label: '笔记中心', hint: '全库笔记与标注', action: () => setMode('notes') },
        { label: '文献浏览器', hint: '知网/arXiv 等站点直达', action: () => setMode('web') }
      ] as MenuItem[]
    },
    {
      name: '帮助',
      items: [
        { label: '命令面板…', hint: isMac ? '⌘K' : 'Ctrl+K', action: () => setPaletteOpen(true) },
        { label: '引文助手（Word / WPS 插引文）', action: () => window.api.openExternal('http://127.0.0.1:24517/cite-ui') },
        { label: '浏览器插件说明', action: () => window.api.openExternal('https://github.com/Jensen-Yao/CSPAPER#-浏览器插件') },
        { label: 'GitHub 仓库', action: () => window.api.openExternal('https://github.com/Jensen-Yao/CSPAPER') }
      ] as MenuItem[]
    }
  ]

  return (
    <DockProvider value={dock}><div
      className={`shell ${showSide?'with-assistant':''} ${focusMode?'focus-mode':''}`}
      onMouseDown={() => {
        setFloatBar(null)
        setOpenMenu(null)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      <TopBar
        isMac={isMac} menus={menus} openMenu={openMenu} setOpenMenu={setOpenMenu}
        topMode={topMode} onTopMode={setTopMode} mode={mode} showLib={showLib} onToggleLib={() => setShowLib((v) => !v)}
        showSide={showSide} onToggleSide={() => setShowSide((v) => !v)} showLibraryHome={showLibraryHome} tabsCount={tabs.length}
        focusMode={focusMode} onToggleFocus={() => setFocusMode((v) => !v)} onOpenSettings={() => setShowSettings(true)}
      />
      <LayoutToolbar/>
      {focusMode && <button className="focus-exit" onClick={() => setFocusMode(false)} title="退出专注模式（Esc）"><Icon.Exit size={13}/> 退出专注</button>}

      {topMode==='paper'&&!focusMode&&<WorkspaceNavigation mode={mode} libraryVisible={mode!=='home'&&(showLibraryHome||tabs.length===0)} openCount={tabs.length}
        onHome={()=>{setMode('home');setFloatBar(null);setShowSide(false)}}
        onLibrary={()=>{setMode('read');setShowLibraryHome(true);setShowLib(true);setFloatBar(null)}}
        onResume={()=>{setMode('read');setShowLibraryHome(false);setFloatBar(null)}}
        onNavigate={next=>{setMode(next);setFloatBar(null)}}/>}
      <div className="body3">
        <div className={topMode === 'work' ? '' : 'pane-hidden'} style={{ display: 'flex', flex: 1, minWidth: 0 }}>
          {sessionKey && <WorkbenchView key={sessionKey} sessionKey={sessionKey + ':work'}
            visible={topMode === 'work'}
            papers={papers}
            models={models}
            profiles={profiles}
            onOpenPaper={(p) => {
              setTopMode('paper')
              openPaperFromTree(p)
            }}
            onOpenCompare={() => {
              setTopMode('paper')
              setMode('compare')
            }}
            onOpenNotes={() => {
              setTopMode('paper')
              setMode('notes')
            }}
            onOpenSettings={() => setShowSettings(true)}
            activePaperId={activeId}
          />}
        </div>
        <DockLayout group="paper-library" paired className={`paper-workspace ${topMode==='paper'?'':'pane-hidden'}`} divider={<ResizeHandle id="library" label="文献栏宽度" width={libWidth} min={240} max={560} defaultWidth={304} storageKey="pl.libW" edge="right" onWidthChange={setLibWidth} />}>
        {/* 文献栏只在阅读 / 文献库模式出现：问答、纵览、笔记、对比有自己的筛选与列表 */}
        {showLib && !focusMode && mode === 'read' && (
          <div data-panel="library" data-label="文库边栏" className="dock-lib">
            <LibraryPane
              width={libWidth}
              papers={papers}
              cats={cats}
              activeId={activeId}
              q={q}
              onSetQ={setQ}
              onOpen={openPaperFromTree}
              onOpenHit={(p, h) => jumpTo(p.slug, h.page ?? 1, h.snippet)}
              onCycleStatus={cycleStatus}
              onAddPapers={addPapers}
              onNewChat={newChat}
              onMovePaper={(id, cat) => void movePaper(id, cat)}
              onReindex={() => {
                void window.api.rebuildIndex()
              }}
              onBack={navBack}
              onFwd={navFwd}
              canBack={canBack}
              canFwd={canFwd}
              onOpenPalette={() => setPaletteOpen(true)}
              mode={mode}
              onModeChange={setMode}
              onPapersChanged={refreshPapers}
              scope={libraryScope}
              onScopeChange={patch => setLibraryScope(current => ({ ...current, ...patch }))}
              hideList={showLibraryHome && mode === 'read'}
            />

          </div>
        )}
        <div data-panel="workspace" data-label="文献工作区" className="workspace">
          {/* 研究台：今天做什么、读什么、记什么；数据全部来自当前工作区 */}
          <div className={`ov-host rh-host ${mode === 'home' ? '' : 'pane-hidden'}`}>
            <ResearchHub key={settings?.libraryPath} workspaceKey={settings?.libraryPath}
              papers={papers}
              visible={topMode==='paper' && mode==='home'}
              onOpenPaper={openPaperFromTree}
              onOpenLibrary={()=>{setMode('read');setShowLibraryHome(true);setShowLib(true)}}
              onPaperStatus={setPaperStatus}
              onOpenNotes={()=>setMode('notes')}
              onOpenNote={(noteId)=>{setMode('notes');window.dispatchEvent(new CustomEvent(OPEN_NOTE_EVENT,{detail:{noteId}}))}}
              onOpenChat={()=>setMode('chat')}
              onOpenConversation={(conversationId)=>{
                if(conversationId.startsWith('work:')){setTopMode('work');window.dispatchEvent(new CustomEvent(OPEN_WORK_CONVERSATION_EVENT,{detail:{conversationId:conversationId.slice(5)}}))}
                else{setMode('chat');window.dispatchEvent(new CustomEvent(OPEN_CONVERSATION_EVENT,{detail:{conversationId}}))}
              }}
              onOpenCompare={()=>setMode('compare')}
              onImport={addPapers}
              onQuickCapture={()=>setQuickCaptureOpen(true)}
              onOpenWork={()=>{setTopMode('work');window.dispatchEvent(new Event('cspaper:open-calendar'))}}
              onZotero={()=>setZoteroOpen(true)}
              onSample={slug=>void window.api.loadSamples(slug).then(async result=>{
                const papers=await refreshPapers()
                const item=result.outcomes.find(o=>o.ok&&o.slug)
                const paper=papers.find(p=>p.source_kind==='pdf'&&p.slug===item?.slug)
                if(paper) openPaperFromTree(paper)
                else dlg.toast(result.outcomes.find(o=>o.error)?.error || '没有可读的示例','error')
              }).catch(e=>dlg.toast(String(e),'error'))}
              onCollection={collectionId=>{setLibraryScope({view:'all',category:null,tag:null,collectionId});setMode('read');setShowLibraryHome(true)}}
              onOpenProjects={projectId=>{setTopMode('work');window.dispatchEvent(new CustomEvent('cspaper:work-open-projects',{detail:{projectId}}))}}
            />
          </div>
          {/* 阅读区：模式切换只隐藏不卸载，保留标签页与滚动状态 */}
          <DockLayout group="reader" paired className={`main-win ${mode === 'read' ? '' : 'pane-hidden'}`} enabled={!focusMode&&showSide&&!showLibraryHome&&tabs.length>0} divider={!focusMode && showSide && !showLibraryHome && tabs.length>0 ? <ResizeHandle id="assistant" label="助手栏宽度" width={sideWidth} min={300} max={700} defaultWidth={380} storageKey="pl.sideW" edge="left" onWidthChange={setSideWidth} /> : null}>
            <div data-panel="document" data-label="正文" className="dock-reading-stage">
            <div className={`library-surface ${showLibraryHome || tabs.length===0?'':'pane-hidden'}`}><LibraryHome
                papers={papers}
                activeId={activeId}
                scope={libraryScope}
                onScopeChange={patch => setLibraryScope(current => ({ ...current, ...patch }))}
                query={q}
                onQueryChange={setQ}
                onOpen={openPaperFromTree}
                onAddPapers={addPapers}
                onOpenRecords={() => setRecordsOpen(true)}
                onOpenOnline={() => setOnlineOpen(true)}
                onOpenZotero={()=>setZoteroOpen(true)}
                onPapersChanged={refreshPapers}
              /></div>
            <div className={`reader-surface ${!showLibraryHome&&tabs.length>0?'':'pane-hidden'}`}><PdfViewer
                ref={viewerRef}
                tabs={tabs}
                activeId={activeId}
                findSignal={findSignal}
                onMoveTab={(source,target)=>setTabs(items=>{
                  const from=items.findIndex(item=>item.paper.id===source),to=items.findIndex(item=>item.paper.id===target)
                  if(from<0||to<0||from===to)return items
                  const next=[...items];next.splice(to,0,next.splice(from,1)[0]);return next
                })}
                onActivate={setActiveId}
                onCloseTab={closeTab}
                pendingJump={pendingJump}
                onJumped={() => setPendingJump(null)}
                onPageContext={(t) => {
                  pageCtxRef.current = t
                  setPageCtx(t)
                }}
                onSelect={onSelect}
                onDeleteHighlight={onDeleteHighlight}
                onEditHighlight={onEditHighlight}
                visible={topMode==='paper' && mode==='read' && !showLibraryHome}
                onPageChange={setPageNo}
                onOpenFulltext={() => sideControl.current?.openFulltext()}
                suppressNavi={showSide && !showLibraryHome}
              /></div>

            </div>
            {/* 问答面板常驻 + 右缘功能竖轨：面板收起时轨道仍可点击展开 */}
            <div data-panel="assistant" data-label="阅读助手" className="side-wrap">
              <SidePanel
                ref={sideControl}
                width={sideWidth}
                paper={activePaper}
                pageContext={pageCtx}
                pageNum={pageNo}
                onJump={jumpTo}
                onDeleteHighlight={onDeleteHighlight}
                onPapersChanged={refreshPapers}
                collapsed={focusMode || !showSide || showLibraryHome || tabs.length===0}
                onTabChange={setSideTab}
                models={models}
                profiles={profiles}
                model={model}
                thinking={thinking}
                thinkingLevels={thinkingLevels}
                onChangeModel={changeModel}
                onChangeThinking={changeThinking}
                onAddThinkingLevel={addThinkingLevel}
                fs={chatFs}
                onFs={changeFs}
                onOpenSettings={() => setShowSettings(true)}
              />
              
            </div>
          </DockLayout>
          {/* 对话区：同样常驻，保留对话历史 */}
          <DockLayout group="paper-citations" paired className={`chat-wrap ${mode === 'chat' ? '' : 'pane-hidden'}`} divider={refView?<ResizeHandle id="citation" label="引用原文栏宽度" width={refWidth} min={320} max={900} defaultWidth={460} storageKey="pl.refW" edge="left" onWidthChange={setRefWidth} />:null}>
            <div className="dock-chat-body" data-panel="chat" data-label="文献问答">
            <ChatView
              papers={papers}
              paperCount={papers.length}
              cats={cats}
              catCounts={catCounts}
              scope={chatScope}
              onScopeChange={setChatScope}
              models={models}
              profiles={profiles}
              model={model}
              thinking={thinking}
              thinkingLevels={thinkingLevels}
              onChangeModel={changeModel}
              onChangeThinking={changeThinking}
              onAddThinkingLevel={addThinkingLevel}
              onJump={openCite}
              resetKey={chatReset}
              fs={chatFs}
              onFs={changeFs}
              onOpenSettings={() => setShowSettings(true)}
          />
            </div>
            {refView && (
              <div className="dock-ref" data-panel="reference" data-label="引用原文">
                <RefViewer paper={refView.paper} page={refView.page} snippet={refView.snippet} probe={refView.probe} documentVersion={refView.documentVersion} width={refWidth} onClose={() => setRefView(null)} />
              </div>
            )}
          </DockLayout>
          {/* 对比区：AI 多文献横向对比表格 */}
          <div className={`cmp-host ${mode === 'compare' ? '' : 'pane-hidden'}`}>
            <CompareView workspaceKey={settings?.libraryPath} visible={mode==='compare'&&topMode==='paper'} papers={papers} onJump={openCite} />
          </div>
          {/* 纵览区：文献总表 + 知识网络 + 统计 */}
          <div className={`ov-host ${mode === 'overview' ? '' : 'pane-hidden'}`}>
            <OverviewView papers={papers} visible={topMode==='paper' && mode==='overview'} tab={overviewTab} onTabChange={setOverviewTab} onOpen={openPaperFromTree} onRefresh={refreshPapers} focusCategory={libraryScope.category} />
          </div>
          {/* 笔记中心：全库我的笔记 + 划词标注聚合（W3） */}
          <div className={`ov-host ${mode === 'notes' ? '' : 'pane-hidden'}`}>
            <NotesView papers={papers} visible={topMode==='paper' && mode==='notes'} onOpenPaper={(id, page) => { const p = papers.find((x) => x.id === id); if (p) { setTopMode('paper'); setMode('read'); openPaper(p, page) } }} onRefresh={refreshPapers} />
          </div>
          {/* 内置文献浏览器：站点快捷入口 + Connector 扩展 + 一键保存入库 */}
          <WebSearchView visible={topMode==='paper' && mode==='web'} />
        </div>
        </DockLayout>
      </div>

      <div className="statusbar">
        <span className="chip"><Icon.Library size={12} /> {appStatus ? `${appStatus.papers} 篇 · ${appStatus.categories} 类` : ''}</span>
        <span className="chip ellipsis" style={{ maxWidth: 420 }}><Icon.Zap size={12} /> {statusLeft}</span>
        <span style={{ flex: 1 }} />
        <span
          className={`chip bridge-chip ${appStatus?.bridge.running ? 'on' : 'off'}`}
          title={appStatus?.bridge.running ? `本地服务运行中（端口 ${appStatus.bridge.port}）——浏览器/Word 插件可连接` : '本地服务未运行'}
          onClick={() => void window.api.appStatus()}
        >
          <i className={`dot ${appStatus?.bridge.running ? 'ok' : ''}`} />
          {appStatus?.bridge.running ? '服务就绪' : '服务离线'}
        </span>
        <span className="chip" title={llmChip} onClick={() => void refreshLlmChip()}>
          <Icon.Gear size={12} /> {llmChip || `${settings?.model ?? ''}${settings ? ` · ${PROVIDER_LABEL[settings.provider] ?? ''}` : ''}`}
        </span>
      </div>

      {floatBar && topMode==='paper' && mode==='read' && !showLibraryHome && floatBar.paper.id===activeId && (
        <div
          className="float-bar"
          style={{ left: Math.min(floatBar.x, window.innerWidth - 260), top: Math.min(floatBar.y + 24, window.innerHeight - 50) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <span className="fbdots">
            <button className="fbdot yellow" title="高亮 · 重要" onClick={() => doHighlight('yellow')} />
            <button className="fbdot blue" title="高亮 · 方法" onClick={() => doHighlight('blue')} />
            <button className="fbdot green" title="高亮 · 结论" onClick={() => doHighlight('green')} />
            <button className="fbdot red" title="高亮 · 疑问" onClick={() => doHighlight('red')} />
          </span>
          <button onClick={() => doTranslate(floatBar.text)}>翻译</button>
          <button onClick={() => doExplain(floatBar.text)}>解释</button>
          <button title="携带原文、页码和文档版本创建任务草稿" onClick={() => sendSelectionToWork()}>交给 Work</button>
        </div>
      )}
      {(showSettings || zoteroSettingsOpen) && settings && (
        <SettingsDialog settings={settings} indexed={indexedCount} indexInfo={indexInfo} onSave={saveSettings} onRescanned={refreshPapers}
          initialSection={zoteroSettingsOpen ? 'zoterosync' : undefined} onClose={() => { setShowSettings(false); setZoteroSettingsOpen(false) }} />
      )}
      {importFiles !== null && settings && (
        <ImportDialog
          key={importSeq}
          initialFiles={importFiles}
          initialCats={cats}
          hasApiKey={!!settings.apiKey}
          onBusyChange={(b) => { importBusyRef.current = b; setImportBusy(b) }}
          onClose={() => setImportFiles(null)}
          onFinished={(outcomes) => void importDone(outcomes)}
        />
      )}
      {quickCaptureOpen && <QuickCaptureDialog open onClose={() => setQuickCaptureOpen(false)} />}
      {webReaderUrl && <WebReaderView url={webReaderUrl} onClose={() => setWebReaderUrl(null)} />}
      {zoteroOpen && <ZoteroImportDialog initialCats={cats} onClose={() => setZoteroOpen(false)} onFinished={() => void refreshPapers()}
        onOpenSync={() => { setZoteroOpen(false); setZoteroSettingsOpen(true) }} />}
      {recordsOpen && <RecordsDialog initialCats={cats} onClose={() => setRecordsOpen(false)} onFinished={() => void refreshPapers()} />}
      <OnlineAddDialog open={onlineOpen} cats={cats} onClose={() => setOnlineOpen(false)} onDone={() => void refreshPapers()} />
      {paletteOpen && (
        <CommandPalette
          papers={papers}
          onClose={() => setPaletteOpen(false)}
          onOpenPaper={openPaperFromTree}
          onOpenNote={(noteId)=>{setTopMode('paper');setMode('notes');window.dispatchEvent(new CustomEvent(OPEN_NOTE_EVENT,{detail:{noteId}}))}}
          onOpenConversation={(conversationId)=>{
            if(conversationId.startsWith('work:')){setTopMode('work');window.dispatchEvent(new CustomEvent(OPEN_WORK_CONVERSATION_EVENT,{detail:{conversationId:conversationId.slice(5)}}))}
            else{setTopMode('paper');setMode('chat');window.dispatchEvent(new CustomEvent(OPEN_CONVERSATION_EVENT,{detail:{conversationId}}))}
          }}
          commands={[
            { id: 'home', label: '打开研究台', hint: '视图', run: () => setMode('home') },
            { id: 'capture', label: '快速记录…', hint: isMac ? '⇧⌘N' : 'Ctrl+Shift+N', run: () => setQuickCaptureOpen(true) },
            { id: 'add', label: '导入 PDF 文献…', hint: '文件', run: addPapers },
            { id: 'online', label: '在线添加文献…', hint: 'DOI / arXiv / 链接 / 关键词', run: () => setOnlineOpen(true) },
            { id: 'notes', label: '打开笔记中心', hint: '视图', run: () => { setTopMode('paper'); setMode('notes') } },
            { id: 'web', label: '打开文献浏览器', hint: '知网 / arXiv 等站点', run: () => { setTopMode('paper'); setMode('web') } },
            { id: 'projects', label: '打开 Work 项目与任务', hint: 'Work', run: () => { setTopMode('work'); window.dispatchEvent(new CustomEvent('cspaper:work-open-projects')) } },
            { id: 'stats', label: '打开统计仪表盘', hint: '视图', run: () => { setTopMode('paper'); setMode('overview'); setOverviewTab('stats') } },
            { id: 'zotero', label: '从 Zotero 导入…', hint: '文件', run: () => setZoteroOpen(true) },
            { id: 'picklib', label: '选择文献库文件夹…', hint: '文件', run: () => void pickLibraryNow() },
            { id: 'reindex', label: '重建全库索引', hint: '文件', run: () => void window.api.rebuildIndex() },
            { id: 'settings', label: '打开设置…', hint: '界面', run: () => setShowSettings(true) },
            { id: 'theme', label: '切换 深色/浅色 主题', hint: '界面', run: () => void saveSettings({ theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' }) },
            { id: 'sidebar', label: showLib ? '隐藏文献侧栏' : '显示文献侧栏', hint: '视图', run: () => setShowLib((v) => !v) },
            { id: 'samples', label: '载入示例文献', hint: '首次使用：3 篇示例 PDF', run: () => { setTopMode('paper'); setMode('read'); setShowLibraryHome(true); void window.api.loadSamples().then(r => dlg.toast(r.outcomes.filter(o => o.ok).length ? `已载入 ${r.outcomes.filter(o => o.ok).length} 篇示例文献` : (r.outcomes[0]?.error ?? '载入失败'))).then(() => refreshPapers()).catch(error => dlg.toast(String(error).replace(/^Error: /, '').slice(0, 140), 'error')) } },
            { id:'layout',label:'调整工作区布局',hint:'拖动面板，按方向键调整',run:()=>dock.setEditing(true) },
            { id: 'panel', label: showSide ? '隐藏问答面板' : '显示问答面板', hint: '视图', run: () => setShowSide((v) => !v) },
            { id: 'reload', label: '重新加载窗口', hint: '视图', run: () => location.reload() }
          ]}
        />
      )}
    </div></DockProvider>
  )
}
