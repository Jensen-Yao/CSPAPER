import { DockLayout } from './DockLayout'
// 内置学术搜索引擎（v0.7.1）：
// 起始页 = 大搜索框 +「聚合检索」（免 Key 学术 API 原生结果列表，可一键入库）+ 站点直达检索（关键词拼进各站搜索 URL）；
// web 模式 = <webview>（persist:cspaper-web 分区，主进程已装 CSPAPER Connector 扩展 + PDF 下载自动入库）。
import { useEffect, useMemo, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import { academicPartition, academicSiteForUrl } from '../../shared/academic-sites'
import { ACADEMIC_SOURCES, type AcademicHit, type AcademicSource } from '../../shared/web'
import type { ResearchProject } from '../../shared/projects'
import './websearch.css'
import * as Icon from './Icon'
import BrandIcon from './BrandIcon'
import AcademicSiteCards from './AcademicSiteCards'
import { dispatchWorkspaceAction } from './workspace-actions'

// <webview> 的 JSX 属性由 @types/react（WebViewHTMLAttributes）内置提供，无需自行声明

const HINT_KEY = 'ws.hintHidden'
const RECENT_KEY = 'ws.recent'

function webVersion(url:string,title:string,snippet:string):string {
  let hash=0x811c9dc5
  for(const text of [url,title,snippet]) for(let i=0;i<text.length;i++){hash^=text.charCodeAt(i);hash=Math.imul(hash,0x01000193)>>>0}
  return `web:${hash.toString(16)}:${snippet.length}`
}

const SOURCE_NAMES: Record<AcademicSource, string> = {
  crossref: 'Crossref', openalex: 'OpenAlex', semantic_scholar: 'Semantic Scholar', arxiv: 'arXiv', pubmed: 'PubMed'
}

// 地址栏输入 → 可导航 URL：已有协议原样，否则自动补 https://；像搜索词（含空格/中文且无点号）返回空交给搜索引擎
function normalizeUrl(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) {
    try {
      const url = new URL(s)
      return !url.username && !url.password ? url.href : ''
    } catch { return '' }
  }
  if (/^[\w.-]+\.[a-z]{2,}(\/|$|:\d)/i.test(s)) return 'https://' + s
  return '' // 不是 URL，是搜索词
}

type SaveState = { kind: 'idle' | 'busy' | 'ok' | 'err'; text: string; tip?: string }

export default function WebSearchView({ visible }: { visible: boolean }): JSX.Element | null {
  const webRef = useRef<WebviewTag | null>(null)
  const [mode, setMode] = useState<'home' | 'web'>('home')
  const [addr, setAddr] = useState('') // 地址栏内容（编辑中即草稿，导航事件后回写真实 URL）
  const [pageUrl, setPageUrl] = useState('') // 当前页真实 URL（保存/复制用它）
  const [pageTitle, setPageTitle] = useState('')
  const [loading, setLoading] = useState(false)
  const [canBack, setCanBack] = useState(false)
  const [canFwd, setCanFwd] = useState(false)
  const [save, setSave] = useState<SaveState>({ kind: 'idle', text: '保存此页' })
  const [copied, setCopied] = useState(false)
  const [toast, setToast] = useState('')
  const [hintOn, setHintOn] = useState(() => localStorage.getItem(HINT_KEY) !== '1')
  const [browserTarget, setBrowserTarget] = useState({ partition: 'persist:cspaper-web', url: 'about:blank' })
  const navigation = useRef(0)

  // 聚合检索状态
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const [hits, setHits] = useState<AcademicHit[] | null>(null)
  const [searchErr, setSearchErr] = useState('')
  const [searchErrors, setSearchErrors] = useState<Array<{ source: string; message: string }>>([])
  const [providers, setProviders] = useState<AcademicSource[]>([...ACADEMIC_SOURCES])
  const [sourceFilter, setSourceFilter] = useState('')
  const [yearFilter, setYearFilter] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [imported, setImported] = useState<Record<string, number>>({})
  const [importing, setImporting] = useState(false)
  const [collectionStatus, setCollectionStatus] = useState('')
  const [projectId, setProjectId] = useState('')
  const [projects, setProjects] = useState<ResearchProject[]>([])
  const searchGeneration = useRef(0)
  const [recent, setRecent] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]
    } catch {
      return []
    }
  })
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showToast = (text: string): void => {
    setToast(text)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2200)
  }

  // webview 事件不能用 React 合成事件，挂载后手动绑定（StrictMode 下依赖清理配对）
  useEffect(() => {
    const wv = webRef.current
    if (!wv) return
    const syncNav = (url?: string): void => {
      const u = url ?? wv.getURL()
      setAddr(u)
      setPageUrl(u)
      setCanBack(wv.canGoBack())
      setCanFwd(wv.canGoForward())
    }
    const onStart = (): void => setLoading(true)
    const onStop = (): void => {
      setLoading(false)
      syncNav()
    }
    const onNav = (e: Electron.DidNavigateEvent): void => syncNav(e.url)
    const onNavInPage = (e: Electron.DidNavigateInPageEvent): void => {
      if (e.isMainFrame) syncNav(e.url)
    }
    const onTitle = (e: Electron.PageTitleUpdatedEvent): void => setPageTitle(e.title)
    const onFail = (event: Electron.DidFailLoadEvent): void => {
      if (event.isMainFrame && event.errorCode !== -3) showToast('页面未能打开，请检查网络或重试。')
    }
    // 旧式弹窗事件：拦截外部新窗（allowpopups 未开时本就不弹），仅提示
    const onNewWindow = (e: Event): void => {
      e.preventDefault()
      showToast('已拦截弹窗')
    }
    wv.addEventListener('did-start-loading', onStart)
    wv.addEventListener('did-stop-loading', onStop)
    wv.addEventListener('did-navigate', onNav)
    wv.addEventListener('did-navigate-in-page', onNavInPage)
    wv.addEventListener('page-title-updated', onTitle)
    wv.addEventListener('did-fail-load', onFail)
    wv.addEventListener('new-window', onNewWindow as EventListener)
    return () => {
      wv.removeEventListener('did-start-loading', onStart)
      wv.removeEventListener('did-stop-loading', onStop)
      wv.removeEventListener('did-navigate', onNav)
      wv.removeEventListener('did-navigate-in-page', onNavInPage)
      wv.removeEventListener('page-title-updated', onTitle)
      wv.removeEventListener('did-fail-load', onFail)
      wv.removeEventListener('new-window', onNewWindow as EventListener)
    }
  }, [browserTarget.partition])

  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      if (toastTimer.current) clearTimeout(toastTimer.current)
    },
    []
  )

  const nav = async (raw: string): Promise<void> => {
    const url = normalizeUrl(raw)
    if (!url) return
    const generation = ++navigation.current
    const site = academicSiteForUrl(url)
    const partition = site ? academicPartition(site.id) : 'persist:cspaper-web'
    try {
      if (site) await window.api.webSiteSession({ siteId: site.id, action: 'open' })
      else if ((await window.api.getSettings()).webEnabled === false) throw new Error('联网已在设置中关闭')
      if (generation !== navigation.current) return
      setMode('web')
      setAddr(url)
      setPageUrl(url)
      setPageTitle('')
      setSave({ kind: 'idle', text: '保存此页' })
      if (browserTarget.partition === partition) await webRef.current?.loadURL(url)
      else setBrowserTarget({ partition, url })
    } catch (cause) {
      if (generation === navigation.current) showToast(String(cause).replace(/^Error:\\s*/, ''))
    }
  }

  const runAgg = (query: string): void => {
    const term = query.trim()
    if (!term || !providers.length || importing) return
    const generation = ++searchGeneration.current
    setMode('home')
    setQ(term)
    setSearching(true)
    setHits(null)
    setSearchErr('')
    setSearchErrors([])
    setSelected(new Set())
    setImported({})
    setCollectionStatus('')
    setSourceFilter('')
    setYearFilter('')
    const next = [term, ...recent.filter(item => item !== term)].slice(0, 8)
    setRecent(next)
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
    void window.api.academicSearch({ query: term, providers }).then(result => {
      if (generation !== searchGeneration.current) return
      setHits(result.hits)
      setSearchErrors(result.errors)
    }).catch(cause => {
      if (generation === searchGeneration.current) setSearchErr(String(cause).replace(/^Error:\\s*/, ''))
    }).finally(() => {
      if (generation === searchGeneration.current) setSearching(false)
    })
  }

  const addrGo = (): void => {
    const url = normalizeUrl(addr)
    if (url) void nav(url)
    else runAgg(addr)
  }

  const filteredHits = useMemo(() => (hits ?? []).filter(hit =>
    (!sourceFilter || hit.providers.includes(sourceFilter as AcademicSource)) && (!yearFilter || String(hit.year ?? '') === yearFilter)
  ), [hits, sourceFilter, yearFilter])
  const errorsByMessage = useMemo(() => {
    const groups = new Map<string, string[]>()
    for (const error of searchErrors) {
      const sources = groups.get(error.message) ?? []
      if (error.source !== 'policy') sources.push(SOURCE_NAMES[error.source as AcademicSource] ?? error.source)
      groups.set(error.message, sources)
    }
    return [...groups]
  }, [searchErrors])

  const collect = async (rows: AcademicHit[], project?: number): Promise<void> => {
    if (!rows.length || importing) return
    setImporting(true)
    setCollectionStatus('正在保存 ' + rows.length + ' 篇题录…')
    try {
      const outcomes = await window.api.academicCollect(rows)
      const ids = outcomes.flatMap(outcome => outcome.paperId ? [outcome.paperId] : [])
      const errors = outcomes.filter(item => item.error)
      setImported(value => ({ ...value, ...Object.fromEntries(outcomes.flatMap(outcome => outcome.paperId ? [[outcome.id, outcome.paperId]] : [])) }))
      if (project && ids.length) {
        try {
          await window.api.projectPapersAdd(project, ids)
        } catch (error) {
          setCollectionStatus('文献已入库，加入项目失败：' + String(error).replace(/^Error:\\s*/, ''))
          return
        }
      }
      setSelected(value => new Set([...value].filter(id => !outcomes.some(item => item.id === id && item.paperId))))
      setCollectionStatus((project ? '已加入项目 ' : '已入库 ') + ids.length + ' 篇' + (errors.length ? '，' + errors.length + ' 篇失败：' + errors[0].error : ''))
    } catch (error) {
      setCollectionStatus(String(error).replace(/^Error:\\s*/, ''))
    } finally { setImporting(false) }
  }

  const toggleSelected = (id: string): void => {
    setSelected(value => {
      const next = new Set(value)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  useEffect(() => {
    if (!visible) return
    void window.api.projectsList().then(setProjects).catch(() => setProjects([]))
  }, [visible])

  const [snapshots,setSnapshots]=useState<import('../../shared/web').WebSnapshotInfo[]>([])
  const loadSnapshots=():void=>{void window.api.webSnapshots({limit:8}).then(setSnapshots).catch(()=>setSnapshots([]))}
  useEffect(()=>{if(visible)loadSnapshots()},[visible])
  const openHit = (h: AcademicHit): void => {
    const target = h.url || (h.doi ? `https://doi.org/${h.doi}` : '')
    if (target) void nav(target)
    else showToast('该结果没有可打开的原文链接')
  }

  // 「保存此页」：主进程用抓取脚本抓当前页题录入库（matched=false 表示无脚本命中）
  const savePage = async (): Promise<void> => {
    if (save.kind === 'busy') return
    const url = pageUrl || webRef.current?.getURL() || ''
    if (!/^https?:\/\//i.test(url)) {
      setSave({ kind: 'err', text: '✗ 失败', tip: '当前没有可保存的网页' })
      armSaveReset()
      return
    }
    setSave({ kind: 'busy', text: '保存中…' })
    try {
      // 内置浏览器已渲染的页面（登录后才能访问的站点）直接把 DOM 交给正文抽取；失败再退回通用读取
      let r: { ok: boolean; matched?: boolean; translator?: string; title?: string; error?: string } | null = null
      try {
        const html = await Promise.race([
          (webRef.current as unknown as { executeJavaScript?: (code: string) => Promise<unknown> } | null)?.executeJavaScript?.('document.documentElement.outerHTML') ?? Promise.resolve(''),
          new Promise<string>((resolve) => setTimeout(() => resolve(''), 2500))
        ])
        if (typeof html === 'string' && html.length > 2000) r = await window.api.webImportHtml({ url, html })
      } catch { /* fall back to the generic reader */ }
      if (!r || !r.ok) r = await window.api.webSavePage(url)
      if (r.ok) {
        setSave({ kind: 'ok', text: '✓ 已入库', tip: r.translator ? `已由「${r.translator}」脚本抓取入库` : '已入库' })
      } else {
        setSave({ kind: 'err', text: '✗ 失败', tip: r.error ?? '保存失败' })
      }
    } catch (err) {
      setSave({ kind: 'err', text: '✗ 失败', tip: String(err).slice(0, 120) })
    }
    armSaveReset()
  }
  const armSaveReset = (): void => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => setSave({ kind: 'idle', text: '保存此页' }), 2600)
  }

  // 复制当前链接（代替「在系统浏览器打开」——链接进剪贴板，粘贴即开）
  const copyLink = async (): Promise<void> => {
    const url = pageUrl || webRef.current?.getURL() || ''
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      showToast('复制失败')
    }
  }

  const closeHint = (): void => {
    setHintOn(false)
    localStorage.setItem(HINT_KEY, '1')
  }

  const goHome = (): void => { navigation.current++; setMode('home') }

  return (
    <div className={`ws-host ${visible ? '' : 'ws-hidden'}`}>
      {mode === 'web' && (
        <div className="ws-toolbar">
          <button className="ws-btn" title="后退" disabled={!canBack} onClick={() => webRef.current?.goBack()}>
            ←
          </button>
          <button className="ws-btn" title="前进" disabled={!canFwd} onClick={() => webRef.current?.goForward()}>
            →
          </button>
          <button className="ws-btn" title={loading ? '停止加载' : '刷新'} onClick={() => (loading ? webRef.current?.stop() : webRef.current?.reload())}>
            ⟳
          </button>
          <button className="ws-btn" title="回到学术搜索起始页" onClick={goHome}>
            ⌂
          </button>
          <input
            className="ws-addr"
            value={addr}
            spellCheck={false}
            placeholder="输入网址或搜索词，回车执行（网址自动补 https://）"
            title={pageTitle || pageUrl || undefined}
            onChange={(e) => setAddr(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                addrGo()
                ;(e.target as HTMLInputElement).blur()
              }
              if (e.key === 'Escape') setAddr(pageUrl)
            }}
          />
          <button
            className={`ws-save ${save.kind}`}
            disabled={save.kind === 'busy'}
            title={save.kind === 'err' ? save.tip : save.kind === 'ok' ? save.tip : '用抓取脚本抓取当前页题录并入库（有 PDF 会一并下载）'}
            onClick={() => void savePage()}
          >
            {save.text}
          </button>
          <button className="ws-copy" title="复制当前链接到剪贴板，可在系统浏览器中粘贴打开" onClick={() => void copyLink()}>
            {copied ? '✓ 已复制' : '复制链接'}
          </button>
        </div>
      )}

      {mode === 'home' && (
        <div className="ws-home">
          <div className="ws-discovery">
            <header className="ws-search-head">
              <div className="ws-logo">
                <BrandIcon className="brand-icon-lg ws-logo-mark" />
                <h1 className="ws-logo-text">学术检索</h1>
              </div>
              <form className="ws-search" onSubmit={event => { event.preventDefault(); runAgg(q) }}>
                <input className="ws-search-input" aria-label="检索标题、关键词或 DOI" value={q}
                  spellCheck={false} placeholder="输入标题、关键词或 DOI" onChange={event => setQ(event.target.value)} />
                <button className="ws-search-go" type="submit" disabled={!q.trim() || !providers.length || importing}>聚合检索</button>
              </form>
              <fieldset className="ws-provider-list">
                <legend>检索来源</legend>
                {ACADEMIC_SOURCES.map(provider => <label key={provider}>
                  <input type="checkbox" checked={providers.includes(provider)}
                    onChange={() => setProviders(value => value.includes(provider) ? value.filter(item => item !== provider) : [...value, provider])} />
                  {SOURCE_NAMES[provider]}
                </label>)}
              </fieldset>
            </header>
            <DockLayout group="discovery" className="ws-discovery-body" paired>
              <div data-panel="results" data-label="检索结果" className="ws-discovery-content">
          {recent.length > 0 && hits === null && !searching && (
            <div className="ws-recent">
              <span className="ws-engines-label">最近：</span>
              {recent.map((r) => (
                <button key={r} className="ws-chip ws-recent-chip" onClick={() => runAgg(r)}>
                  {r}
                </button>
              ))}
            </div>
          )}

          {searching && <div className="ws-searching" role="status">正在检索已选来源…</div>}
          {searchErr && <div className="ws-search-err" role="alert">{searchErr}</div>}
          {searchErrors.length > 0 && <details className="ws-search-status" open={!hits?.length}>
            <summary>{searchErrors[0].source === 'policy' ? '无法执行检索' : searchErrors.length + ' 个来源暂未返回结果'}</summary>
            <ul>{errorsByMessage.map(([message, sources]) => <li key={message}>{message}{sources.length > 0 && <small>{sources.join(' · ')}</small>}</li>)}</ul>
            <button className="ws-chip" type="button" disabled={importing || searching} onClick={() => runAgg(q)}>重试检索</button>
          </details>}
          {!searching && hits === null && !recent.length && snapshots.length === 0 && !searchErr && <div className="ws-search-empty">
            <Icon.Search size={20} /><p>检索结果会显示在这里。也可以在右侧选择学术站点。</p>
          </div>}
          {hits && hits.length === 0 && !searchErrors.length && <p className="ws-searching">没有匹配的文献。可以调整关键词、检索来源，或直接打开学术站点。</p>}

          {hits && hits.length > 0 && (
            <section className="ws-results" aria-label="检索结果">
              <div className="ws-results-head">
                <h2>{filteredHits.length} 条结果</h2>
                <label>来源 <select aria-label="筛选结果来源" value={sourceFilter} onChange={event => setSourceFilter(event.target.value)}>
                  <option value="">全部来源</option>
                  {ACADEMIC_SOURCES.filter(provider => hits.some(hit => hit.providers.includes(provider))).map(provider => <option key={provider} value={provider}>{SOURCE_NAMES[provider]}</option>)}
                </select></label>
                <label>年份 <select aria-label="筛选结果年份" value={yearFilter} onChange={event => setYearFilter(event.target.value)}>
                  <option value="">全部年份</option>
                  {[...new Set(hits.flatMap(hit => hit.year ? [hit.year] : []))].sort((a, b) => b - a).map(year => <option key={year}>{year}</option>)}
                </select></label>
                <button className="ws-chip" disabled={importing} onClick={() => runAgg(q)} title="重新检索"><Icon.Refresh size={13} /></button>
              </div>
              <div className="ws-batch">
                <label><input type="checkbox" disabled={!filteredHits.length || importing}
                  checked={filteredHits.length > 0 && filteredHits.every(hit => selected.has(hit.id))}
                  onChange={event => setSelected(value => {
                    const next = new Set(value)
                    for (const hit of filteredHits) { if (event.target.checked) next.add(hit.id); else next.delete(hit.id) }
                    return next
                  })} /> 选择当前结果</label>
                <span>已选 {selected.size} 篇</span>
                <button className="ws-chip" disabled={!selected.size || importing} onClick={() => void collect(hits.filter(hit => selected.has(hit.id)))}>批量入库</button>
                <select value={projectId} aria-label="收藏目标项目" onChange={event => setProjectId(event.target.value)}>
                  <option value="">{projects.length ? '选择项目' : '暂无项目'}</option>
                  {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
                <button className="ws-chip" disabled={!selected.size || !projectId || importing}
                  onClick={() => void collect(hits.filter(hit => selected.has(hit.id)), Number(projectId))}>收藏到项目</button>
              </div>
              {collectionStatus && <div className="ws-collection-status" role="status">{collectionStatus}</div>}
              {!filteredHits.length && <p className="ws-searching">当前筛选条件下暂无结果</p>}
              {filteredHits.map(hit => (
                <article key={hit.id} className={'ws-result' + (imported[hit.id] ? ' done' : '')}>
                  <input type="checkbox" aria-label={'选择 ' + hit.title} checked={selected.has(hit.id)} disabled={importing} onChange={() => toggleSelected(hit.id)} />
                  <div className="ws-result-main">
                    <button type="button" className="ws-result-title" title={hit.title} onClick={() => openHit(hit)}>{hit.title}</button>
                    <div className="ws-result-meta">{[hit.authors, hit.venue, hit.year].filter(Boolean).join(' · ')}</div>
                    {hit.snippet && <div className="ws-result-abs">{hit.snippet.slice(0, 220)}{hit.snippet.length > 220 ? '…' : ''}</div>}
                    <div className="ws-result-sources">{hit.providers.map(provider => <span className="ws-src" key={provider}>{SOURCE_NAMES[provider]}</span>)}</div>
                  </div>
                  <div className="ws-result-side">
                    {imported[hit.id] ? <span className="ws-imported">已入库</span> :
                      <button className="ws-import" disabled={importing} onClick={() => void collect([hit])}>保存题录</button>}
                    <button className="ws-open" title="把这条检索结果作为新对话上下文" onClick={() => {
                      const target = hit.url || (hit.doi ? 'https://doi.org/' + hit.doi : '')
                      if (!target) return
                      const snippet = hit.snippet || hit.title
                      dispatchWorkspaceAction({ kind: 'chat', paperIds: [], web: [{ url: target, title: hit.title, snippet, documentVersion: webVersion(target, hit.title, snippet) }],
                        prompt: '请评估这篇检索结果的相关性和可引用性：' + hit.title, fresh: true })
                    }}>问答</button>
                    <button className="ws-open" title="在内置浏览器打开原文或详情页" onClick={() => openHit(hit)}>原文</button>
                  </div>
                </article>
              ))}
            </section>
          )}
          {snapshots.length>0&&<div className="ws-snapshots">
            <div className="ws-results-head">最近读取的网页 · {snapshots.length}<button className="ws-chip" title="刷新快照列表" onClick={()=>void loadSnapshots()}><Icon.Refresh size={13}/></button></div>
            {snapshots.map(snapshot=><div key={snapshot.id} className="ws-snapshot" onClick={()=>dispatchWorkspaceAction({kind:'web',url:snapshot.finalUrl||snapshot.url})} title={snapshot.finalUrl||snapshot.url}>
              <span className="ws-snapshot-title ellipsis">{snapshot.title||snapshot.url}</span>
              <span className="ws-snapshot-meta">{new URL(snapshot.finalUrl||snapshot.url).hostname} · {snapshot.fetchedAt.slice(0,10)}</span>
            </div>)}
          </div>}
              </div>
              <div data-panel="platforms" data-label="学术站点"><AcademicSiteCards query={q} onOpen={value => void nav(value)} /></div>
            </DockLayout>
          </div>
        </div>
      )}

      <div className={`ws-stage ${mode === 'web' ? '' : 'ws-hidden'}`}>
        <webview key={browserTarget.partition} ref={webRef} src={browserTarget.url} partition={browserTarget.partition} className="ws-frame" />
        {loading && <div className="ws-progress" />}
      </div>

      {toast && <div className="ws-toast" role="status">{toast}</div>}
      {hintOn && mode === 'web' && (
        <div className="ws-hint">
          <span className="ws-hint-text">
            内置浏览器已装载 CSPAPER Connector 扩展：页面点右键可用「保存到 CSPAPER」；带 PDF 链接的点击下载会自动入库
          </span>
          <button className="ws-hint-x" title="不再显示" onClick={closeHint}>
            ✕
          </button>
        </div>
      )}
    </div>
  )
}
