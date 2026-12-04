import { useEffect, useMemo, useRef, useState } from 'react'
import type { CitationGraphResult, CitationNeighbor, CitationNode, CitationRelation } from '../../shared/citation-graph'
import { dispatchWorkspaceAction } from './workspace-actions'
import type { Paper } from './types'
import StarChart, { type StarLink, type StarPoint } from './StarChart'

const RELATIONS: Array<{ id: CitationRelation; label: string; description: string }> = [
  { id: 'references', label: '参考文献', description: '这篇论文引用了哪些研究' },
  { id: 'citedBy', label: '引证文献', description: '哪些研究引用了这篇论文' },
  { id: 'sharedReferences', label: '共引文献', description: '与中心论文有共同参考文献' },
  { id: 'coCited', label: '同被引文献', description: '与中心论文被另一篇论文一同引用' },
  { id: 'secondReferences', label: '二级参考文献', description: '参考文献继续引用的研究' },
  { id: 'secondCitedBy', label: '二级引证文献', description: '进一步引用引证文献的研究' }
]
type RelationFilter = CitationRelation | 'all'
const ALL: { id: RelationFilter; label: string; description: string } = {
  id: 'all', label: '全部关系', description: '当前中心文献的已知关系'
}
const FILTERS = [ALL, ...RELATIONS]
const neighborKey = (row: CitationNeighbor): string => `${row.relation}:${row.node.key}`
const relationOrder = new Map(RELATIONS.map((item, index) => [item.id, index]))

const SEED_STATUS = {
  parsed: '',
  unavailable: '未能读取中心论文的 PDF。',
  unrecognized: '中心论文未识别出参考文献条目。',
  record: '中心论文仅有题录，可查看已知关系或通过 OpenAlex 补充。'
}

interface Props {
  papers: Paper[]
  seed?: { paperId: number }
}

export default function CitationGraphView({ papers, seed }: Props): JSX.Element {
  const [paperId, setPaperId] = useState<number | null>(seed?.paperId ?? papers.find(paper=>paper.source_kind==='pdf')?.id ?? null)
  const [history, setHistory] = useState<number[]>([])
  const [query, setQuery] = useState('')
  const [relation, setRelation] = useState<RelationFilter>('all')
  const [selected, setSelected] = useState<string | null>(null)
  const [match, setMatch] = useState('')
  const [limit, setLimit] = useState(12)
  const [data, setData] = useState<CitationGraphResult | null>(null)
  const [busy, setBusy] = useState<'scan' | 'online' | 'load' | null>(null)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState<{ node: string; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const generation = useRef(0)
  const source = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!seed) return
    setPaperId(seed.paperId)
    setQuery('')
  }, [seed])

  const load = async (id: number, kind: 'scan' | 'online' | 'load'): Promise<void> => {
    const index = ++generation.current
    setBusy(kind)
    setError('')
    try {
      const result = await window.api.graphCitations({ paperId: id, scan: kind === 'scan', online: kind === 'online' })
      if (index !== generation.current) return
      setData(result)
    } catch (cause) {
      if (index === generation.current) setError(String(cause).replace(/^Error:\s*/, ''))
    } finally {
      if (index === generation.current) setBusy(null)
    }
  }

  useEffect(() => {
    setData(null)
    setSelected(null)
    setFeedback(null)
    setRelation('all')
    setMatch('')
    setLimit(12)
    if (paperId !== null) void load(paperId, 'load')
    else setBusy(null)
    return () => { generation.current++ }
  }, [paperId])

  const choose = (id: number): void => {
    if (paperId !== null && paperId !== id) setHistory(value => [...value, paperId])
    setQuery('')
    setPaperId(id)
  }
  const goBack = (): void => {
    setPaperId(history.at(-1) ?? null)
    setHistory(value => value.slice(0, -1))
  }

  const candidates = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return papers.filter(paper => !normalized || [paper.title, paper.authors, paper.doi].some(value => value?.toLowerCase().includes(normalized))).slice(0, 8)
  }, [papers, query])

  const changeRelation = (next: RelationFilter): void => {
    setRelation(next)
    setSelected(null)
    setLimit(12)
    setMatch('')
  }
  const count = (id: RelationFilter): number => data?.neighbors.filter(value => id === 'all' || value.relation === id).length ?? 0
  const text = match.trim().toLowerCase()
  const rows = (data?.neighbors.filter(value => (relation === 'all' || value.relation === relation) && value.node.title.toLowerCase().includes(text)) ?? [])
    .sort((a,b)=>(relationOrder.get(a.relation)??0)-(relationOrder.get(b.relation)??0))
  const active = rows.find(row => neighborKey(row) === selected)
  const notice = active?.node.key === feedback?.node ? feedback?.text : undefined

  const selectNode = (row: CitationNeighbor): void => {
    setSelected(neighborKey(row))
    setFeedback(null)
    const index = rows.indexOf(row)
    if (index >= limit) setLimit(index + 1)
  }

  const byNode = new Map<string, CitationNeighbor[]>()
  for (const row of rows) {
    const group = byNode.get(row.node.key)
    if (group) group.push(row)
    else byNode.set(row.node.key, [row])
  }
  const distinct = [...byNode.values()].map(group=>group[0])
  const plotted=distinct.slice(0,10)
  if(active&&!plotted.some(row=>row.node.key===active.node.key))plotted[plotted.length-1]=active
  const center:StarPoint|undefined=data?{id:data.seed.key,title:data.seed.title,detail:data.seed.year?`中心文献 · ${data.seed.year}`:'中心文献',x:.5,y:.43,center:true}:undefined
  const points:StarPoint[]=center?[center,...plotted.map((row,index)=>{
    const angle=Math.PI+index*Math.PI*2/plotted.length
    return {id:row.node.key,title:row.node.title,detail:row.node.year?String(row.node.year):row.node.paperId?'文献库':'题录',
      x:.5+Math.cos(angle)*.34,y:.43+Math.sin(angle)*.30,weight:row.evidence.length}
  })]:[]
  const links:StarLink[]=center?plotted.flatMap(row=>{
    const routes=byNode.get(row.node.key)??[]
    const direct:StarLink[]=[]
    if(routes.some(item=>item.relation==='references'))direct.push({from:center.id,to:row.node.key,kind:'direct'})
    if(routes.some(item=>item.relation==='citedBy'))direct.push({from:row.node.key,to:center.id,kind:'direct'})
    return direct.length?direct:[{from:center.id,to:row.node.key,kind:'related'}]
  }):[]

  const saveRecord = async (node: CitationNode): Promise<void> => {
    const current = generation.current
    setSaving(true)
    setFeedback(null)
    try {
      const [result] = await window.api.academicCollect([{ id: node.key, title: node.title, doi: node.doi, year: node.year, url: node.url }])
      if (!result?.paperId) throw new Error(result?.error ?? '导入失败')
      const paperId = result.paperId
      const sourceKind = result.existing ? (await window.api.listPapers().catch(() => [])).find(paper => paper.id === paperId)?.source_kind ?? 'record' : 'record'
      if (current !== generation.current) return
      setData(graph => graph && ({ ...graph, neighbors: graph.neighbors.map(row => row.node.key === node.key
        ? { ...row, node: { ...row.node, paperId, sourceKind } } : row) }))
      setFeedback({ node:node.key, text:'已保存到文献库' })
    } catch (cause) {
      if (current === generation.current) setFeedback({ node:node.key, text:String(cause).replace(/^Error:\s*/, '') })
    } finally { setSaving(false) }
  }

  return <div className="cg-view">
    <header className="cg-head">
      <div><h2>引文关系</h2>
        <p>{data ? '本地扫描 ' + data.scanned + ' / ' + data.total + ' 篇 PDF' + (data.unreadable ? ' · ' + data.unreadable + ' 篇未识别或不可用' : '') : '选择一篇文献作为关系图中心'}</p>
      </div>
      <div className="cg-actions">
        {history.length > 0 && <button className="btn ghost" onClick={goBack}>返回上一中心</button>}
        {busy === 'scan' ? <button className="btn ghost" onClick={() => void window.api.graphCancel()}>停止扫描</button> :
          data && <button className="btn ghost" disabled={busy !== null} onClick={() => void load(data.seed.paperId!, 'scan')}>扫描文库引文</button>}
        {(data?.seed.doi || data?.seed.url?.startsWith('https://openalex.org/W')) && <button className="btn ghost" disabled={busy !== null} onClick={() => void load(data.seed.paperId!, 'online')}>从 OpenAlex 补充</button>}
      </div>
    </header>
    <div className="cg-search">
      <input value={query} aria-label="查找中心文献" placeholder="搜索标题、作者或 DOI" onChange={event => setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && candidates[0]) choose(candidates[0].id) }} />
      {(!paperId || query.trim()) && <div className="cg-seeds" aria-label="可选中心文献">
        {candidates.length ? candidates.map(paper => <button type="button" key={paper.id} onClick={() => choose(paper.id)}>
          <span>{paper.title}</span><small>{paper.year ?? '年份未知'} · {paper.source_kind === 'record' ? '题录' : 'PDF'}</small>
        </button>) : <span>{papers.length ? '没有匹配的文献' : '导入文献后即可查看关系'}</span>}
      </div>}
    </div>
    {busy && <p className="cg-status" role="status">{busy === 'scan' ? '正在扫描文库 PDF…' : busy === 'online' ? '正在补充 OpenAlex 引文…' : '正在读取引文关系…'}</p>}
    {error && <div className="cg-status" role="alert">{error} {paperId && <button className="btn ghost" onClick={() => void load(paperId, 'load')}>重试</button>}</div>}
    {data && <>
      {(data.onlineCoverage || data.onlineError || SEED_STATUS[data.seedStatus]) && <div className="cg-status" role="status">
        {[SEED_STATUS[data.seedStatus], data.onlineCoverage, data.onlineError].filter(Boolean).join(' · ')}
      </div>}
      <div className="cg-filters" aria-label="关系类型">
        {FILTERS.map(item => <button className="kv-chip" type="button" key={item.id}
          aria-pressed={relation === item.id} onClick={() => changeRelation(item.id)}>{item.label} <small>{count(item.id)}</small></button>)}
      </div>
      <div className="cg-workspace">
        <div className="cg-map-wrap">
          <div className="cg-selection"><small>当前中心文献</small><strong>{data.seed.title}</strong></div>
          <StarChart key={`${data.seed.key}:${relation}`} points={points} links={links} selected={active?.node.key??data.seed.key}
            label="引文星图，支持方向键平移与加减键缩放" onSelect={id=>{
              if(id===data.seed.key){setSelected(null);setFeedback(null);return}
              if(id===active?.node.key)return
              const row=plotted.find(item=>item.node.key===id)
              if(row)selectNode(row)
            }}/>
          <p className="cg-map-key">
            {relation==='all'?'实线箭头指向被引文献，虚线表示间接关联。':relation==='references'||relation==='citedBy'?'箭头从引用者指向被引文献。':'虚线表示间接关联，选择节点可检查关系路径。'}
            {distinct.length>plotted.length&&` 图中显示 ${plotted.length} / ${distinct.length} 篇，其余可在关系列表选择。`}
          </p>
          {active&&<button type="button" className="btn ghost cg-jump-evidence" onClick={()=>source.current?.focus()}>核查所选关系证据</button>}
        </div>
        <div className="cg-results" aria-label="可访问的引文关系列表与证据">
        <div className="cg-list">
          <div className="cg-list-head">
            <span>{FILTERS.find(item => item.id === relation)?.description}</span>
            <input value={match} aria-label="筛选关系结果" placeholder="筛选结果" onChange={event => { setMatch(event.target.value); setLimit(12) }} />
          </div>
          {rows.slice(0, limit).map(row => <button type="button" key={neighborKey(row)} onClick={() => selectNode(row)} aria-pressed={neighborKey(row) === selected}>
            <strong>{row.node.title}</strong><small>{[relation==='all'?RELATIONS.find(item=>item.id===row.relation)?.label:null, row.node.year, row.node.paperId ? '已入库' : row.node.doi || row.node.url ? '外部题录' : '参考条目', row.witnesses.length ? row.witnesses.length + ' 篇见证文献' : ''].filter(Boolean).join(' · ')}</small>
          </button>)}
          {!rows.length && <p className="cg-status">{match ? '没有符合筛选的结果' : '已知来源中暂无这类关系。可扫描文库，或对已识别的文献从 OpenAlex 补充。'}</p>}
          {rows.length > limit && <button type="button" className="btn ghost" onClick={() => setLimit(value => value + 12)}>显示更多（{Math.min(limit, rows.length)} / {rows.length}）</button>}
        </div>
        {active && <div ref={source} tabIndex={-1} className="cg-detail" aria-label="关系证据">
          <h3>{active.node.title}</h3>
          <div className="cg-actions">
            {active.node.sourceKind === 'pdf' && <button className="btn ghost" onClick={() => dispatchWorkspaceAction({ kind: 'paper', paperId: active.node.paperId! })}>打开阅读</button>}
            {active.node.paperId && <button className="btn ghost" onClick={() => choose(active.node.paperId!)}>设为中心</button>}
            {active.node.url && <button className="btn ghost" onClick={() => dispatchWorkspaceAction({ kind: 'web', url: active.node.url! })}>查看题录来源</button>}
            {!active.node.paperId && <button className="btn ghost" disabled={saving} onClick={() => void saveRecord(active.node)}>保存题录</button>}
          </div>
          {notice && <p role="status">{notice}</p>}
          {!!active.witnesses.length && <p>见证文献 · {active.witnesses.map(item => item.title).join('、')}</p>}
          <ol className="cg-evidence">
            {active.evidence.map((item, index) => <li key={index}>
              <strong>{item.from.title} → {item.to.title}</strong>
              {item.raw && <p>{item.raw}</p>}
              {item.page && item.from.paperId ? <button className="btn ghost" onClick={() => {
                const from=papers.find(paper=>paper.id===item.from.paperId)
                if(from)dispatchWorkspaceAction({kind:'citation',paperId:from.id,slug:from.slug,page:item.page!,snippet:item.raw,documentVersion:item.version})
              }}>核验 PDF 第 {item.page} 页</button> :
                item.url ? <button className="btn ghost" onClick={() => dispatchWorkspaceAction({ kind: 'web', url: item.url! })}>查看 {item.source} 来源</button> : <small>{item.source}</small>}
            </li>)}
          </ol>
        </div>}
        </div>
      </div>
    </>}
  </div>
}
