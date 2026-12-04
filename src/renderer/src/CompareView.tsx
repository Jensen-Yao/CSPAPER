import { DockLayout } from './DockLayout'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { analysisColumns, comparisonLanguages, comparisonResultLabels, metadataColumns, type AnalysisColumn,
  type CompareTable, type ComparisonColumn, type ComparisonConfig, type ComparisonEvidence, type ComparisonLanguage,
  type ComparisonResult, type ComparisonSelection, type ComparisonTarget } from '../../shared/comparison'
import type { Paper, SourceRef } from './types'
import { useDialog } from './Dialog'
import FormDialog from './FormDialog'
import RefViewer from './RefViewer'
import * as Icon from './Icon'
import { recentItems, rememberItem, WORKSPACE_ACTION, type WorkspaceAction } from './workspace-actions'
import './compare.css'

interface Props {
  papers: Paper[]
  workspaceKey?: string
  visible?: boolean
  onJump: (slug: string, page: number, snippet?: string, probe?: string, source?: SourceRef) => void
}

const blankColumn: Pick<AnalysisColumn,'label'|'criteria'|'valueKind'> = { label:'', criteria:'', valueKind:'text' }
const message = (error: unknown): string => String(error).replace(/^Error: /,'').replace(/^Error invoking remote method '[^']+': Error: /,'')

function columnConfig(table: CompareTable): ComparisonConfig {
  return { title:table.title, paperIds:table.data.paperIds, columns:table.data.columns, language:table.data.language }
}

function CellStatus({result, missing}: {result?: ComparisonResult; missing?: boolean}) {
  const label = missing ? '无可读正文' : result ? comparisonResultLabels[result.status] : '未生成'
  return <span className="cmp-status" data-state={missing?'unavailable':result?.status??'empty'}>{label}{result?.locked?' · 已锁定':''}</span>
}

export default function CompareView({papers,workspaceKey,visible=true,onJump}:Props): JSX.Element {
  const dlg = useDialog()
  const [tables,setTables] = useState<CompareTable[]>([])
  const [activeId,setActiveId] = useState<number | null>(null)
  const [loaded,setLoaded] = useState(false)
  const [error,setError] = useState('')
  const [busy,setBusy] = useState<{id:number;kind:'generate'|'analyze'}|null>(null)
  const [saving,setSaving] = useState(false)
  const [dialog,setDialog] = useState<'papers'|'columns'|null>(null)
  const [draft,setDraft] = useState<ComparisonConfig|null>(null)
  const [custom,setCustom] = useState(blankColumn)
  const [editingColumn,setEditingColumn] = useState<string|null>(null)
  const [query,setQuery] = useState('')
  const [category,setCategory] = useState('')
  const [expanded,setExpanded] = useState<ComparisonTarget|null>(null)
  const [reference,setReference] = useState<{paper:Paper;page:number;quote?:string;documentVersion?:string}|null>(null)
  const [note,setNote] = useState('')
  const [view,setView] = useState<'matrix'|'differences'>('matrix')
  const [showMetadata,setShowMetadata] = useState(true)
  const scroll = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x:number;y:number;left:number;top:number }|null>(null)

  const active = tables.find(table=>table.id===activeId)
  const paperById = useMemo(()=>new Map(papers.map(paper=>[paper.id,paper])),[papers])
  const saveTable = useCallback((table:CompareTable)=>setTables(items=>{
    const existing=items.find(item=>item.id===table.id)
    if(existing&&existing.revision>table.revision)return items
    return existing ? items.map(item=>item.id===table.id?table:item) : [table,...items]
  }),[])

  useEffect(()=>{
    setTables([]);setActiveId(null);setExpanded(null);setReference(null);setError('');setLoaded(false)
  },[workspaceKey])
  useEffect(()=>{
    if(!visible)return
    let valid=true
    void window.api.compareList().then(items=>{
      if(!valid)return
      setTables(items);setActiveId(id=>items.some(item=>item.id===id)?id:recentItems(workspaceKey,'comparison').find(value=>items.some(item=>item.id===value))??items[0]?.id??null);setLoaded(true)
    }).catch(failure=>{if(valid){setError(message(failure));setLoaded(true)}})
    const off=window.api.onCompareChanged(table=>{if(valid)saveTable(table)})
    return ()=>{valid=false;off()}
  },[visible,workspaceKey,saveTable])
  useEffect(()=>{
    const listener=(event:Event):void=>{
      const action=(event as CustomEvent<WorkspaceAction>).detail
      if(action.kind!=='artifact'||action.artifact.kind!=='comparison')return
      const id=Number(action.artifact.entityId)
      void window.api.compareGet(id).then(table=>{
        if(!table)throw new Error('对比表已删除或在其他工作区')
        saveTable(table);setActiveId(id);setExpanded(null);setReference(null);setView('matrix')
      }).catch(failure=>setError(message(failure)))
    }
    window.addEventListener(WORKSPACE_ACTION,listener)
    return ()=>window.removeEventListener(WORKSPACE_ACTION,listener)
  },[saveTable])

  useEffect(()=>{
    if(!visible||!activeId||!workspaceKey||!loaded)return
    rememberItem(workspaceKey,'comparison',activeId)
    const host=scroll.current
    if(!host)return
    const key='cspaper:matrix:'+workspaceKey+':'+activeId
    try {
      const [x,y]=JSON.parse(localStorage.getItem(key)||'[0,0]')
      if(Number.isFinite(x)&&Number.isFinite(y))host.scrollTo(x,y)
    } catch { /* 旧版没有视口记录 */ }
    const save=()=>localStorage.setItem(key,JSON.stringify([host.scrollLeft,host.scrollTop]))
    host.addEventListener('scroll',save,{passive:true})
    return ()=>host.removeEventListener('scroll',save)
  },[activeId,visible,workspaceKey,loaded,view])

  const pending = active?.data.paperIds.reduce((count,paperId)=>count+active.data.columns.filter(column=>{
    if(column.kind!=='analysis')return false
    const cell=active.data.results[paperId]?.[column.id]
    return !cell?.locked&&!['ready','not_mentioned','unavailable','manual','running'].includes(cell?.status??'')
  }).length,0)??0
  const unitResults = active ? Object.values(active.data.results).flatMap(Object.values) : []
  const running = unitResults.filter(cell=>cell.status==='running').length
  const canEdit = !!active?.workspaceId && !running && busy?.id!==active.id && !saving
  const available = papers.filter(paper=>(!category||paper.category===category)&&
    [paper.title,paper.authors,paper.venue,paper.year,paper.doi,...(paper.tags??[])].join(' ').normalize('NFKC').toLocaleLowerCase().includes(query.trim().normalize('NFKC').toLocaleLowerCase()))
  const categories = [...new Set(papers.map(paper=>paper.category))].filter(Boolean)
  const shownColumns = active?.data.columns.filter(column=>showMetadata||column.kind==='analysis')??[]
  const expandedColumn = active?.data.columns.find(column=>column.id===expanded?.columnId)
  const expandedPaper = expanded ? paperById.get(expanded.paperId) : undefined
  const expandedResult = expanded&&active ? active.data.results[expanded.paperId]?.[expanded.columnId] : undefined

  const openEvidence = (paper:Paper,source:ComparisonEvidence):void=>setReference({paper,...source})

  const newTable = async ():Promise<void>=>{
    setSaving(true);setError('')
    try{const table=await window.api.compareCreate();saveTable(table);setActiveId(table.id);setExpanded(null);setReference(null);setView('matrix')}
    catch(failure){setError(message(failure))}finally{setSaving(false)}
  }
  const configure=async (config:ComparisonConfig):Promise<void>=>{
    if(!active||!canEdit)return
    setSaving(true);setError('')
    try{saveTable(await window.api.compareConfigure(active.id,active.revision,config));setDialog(null);setDraft(null);setExpanded(null)}
    catch(failure){setError(message(failure))}finally{setSaving(false)}
  }
  const removeTable=async ():Promise<void>=>{
    if(!active||!canEdit||!(await dlg.confirm({title:'删除对比表',message:`${active.title} 中的对比结果将被删除。`,okText:'删除',danger:true})))return
    try{
      if(!await window.api.compareDelete(active.id,active.revision))throw new Error('对比表已更新，请重新打开后操作')
      setTables(items=>items.filter(table=>table.id!==active.id));setActiveId(tables.find(table=>table.id!==active.id)?.id??null);setExpanded(null)
    }catch(failure){setError(message(failure))}
  }
  const run=async (kind:'generate'|'analyze',selection:ComparisonSelection={mode:'missing'}):Promise<void>=>{
    if(!active||!canEdit)return
    setBusy({id:active.id,kind});setError('')
    if(kind==='analyze')setView('differences')
    try{saveTable(await (kind==='analyze'?window.api.compareAnalyze(active.id):window.api.compareGenerate(active.id,selection)))}
    catch(failure){if(!/已停止/.test(message(failure)))setError(message(failure))}finally{setBusy(null)}
  }
  const editCell=async (locked:boolean,text?:string):Promise<void>=>{
    if(!active||!expanded||!canEdit)return
    setSaving(true);setError('')
    try{saveTable(await window.api.compareEditCell(active.id,active.revision,expanded.paperId,expanded.columnId,{text,locked}));setNote('')}
    catch(failure){setError(message(failure))}finally{setSaving(false)}
  }
  const exportTable=async (format:'md'|'csv'):Promise<void>=>{
    if(!active)return
    try{if(await window.api.compareExport(active.id,format))dlg.toast('已导出对比表','ok')}
    catch(failure){setError(message(failure))}
  }
  const openDialog=(next:'papers'|'columns'):void=>{
    if(!active||!canEdit)return
    setError('');setDraft(columnConfig(active));setDialog(next);setCustom(blankColumn);setEditingColumn(null);setQuery('');setCategory('')
  }
  const setColumns=(columns:ComparisonColumn[])=>setDraft(current=>current?{...current,columns}:current)
  const moveColumn=(index:number,by:number):void=>{
    if(!draft||index+by<0||index+by>=draft.columns.length)return
    const columns=[...draft.columns];[columns[index],columns[index+by]]=[columns[index+by],columns[index]];setColumns(columns)
  }
  const updateCustom=():void=>{
    if(!draft||!custom.label.trim())return
    const column:AnalysisColumn={kind:'analysis',id:editingColumn??`custom-${crypto.randomUUID()}`,...custom,label:custom.label.trim()}
    setColumns(editingColumn?draft.columns.map(item=>item.id===editingColumn?column:item):[...draft.columns,column])
    setCustom(blankColumn);setEditingColumn(null)
  }

  return <section className="cmp-wrap cmp-v2" aria-label="文献对比">
    <div className="tabbar cmp-tabs" aria-label="对比表">
      {tables.map(table=><button key={table.id} type="button" className={`tab ${table.id===activeId?'active':''}`} aria-pressed={table.id===activeId} title={table.title}
        onClick={()=>{setActiveId(table.id);setExpanded(null);setReference(null);setError('');setView('matrix')}}>{table.title}</button>)}
      <button type="button" className="tab cmp-add-tab" aria-label="新建对比表" title="新建对比表" disabled={saving} onClick={()=>void newTable()}><Icon.Plus size={15}/></button>
    </div>
    {error&&<div className="cmp-err" role="alert">{error}</div>}
    {!active?<div className="empty-viewer"><div className="big"><Icon.Compare size={34}/></div><div className="headline">文献对比</div>
      <div className="tip">{loaded?'在同一张表里核对研究方法、实验条件与结论。':'正在加载对比表…'}</div>
      {loaded&&<button type="button" className="btn" disabled={saving} onClick={()=>void newTable()}>新建对比表</button>}</div>:<>
      <div className="cmp-toolbar">
        <button type="button" className="cmp-btn" disabled={!canEdit} onClick={()=>openDialog('papers')}><Icon.Plus size={14}/>添加文献</button>
        <button type="button" className="cmp-btn" disabled={!canEdit} onClick={()=>openDialog('columns')}><Icon.Filter size={14}/>表格与维度</button>
        <button type="button" className="cmp-btn primary" disabled={!canEdit||!pending} onClick={()=>void run('generate')}><Icon.Sparkle size={14}/>补齐待处理{pending?` (${pending})`:''}</button>
        {(running>0||busy?.id===active.id)&&<button type="button" className="cmp-btn" onClick={()=>void window.api.compareCancel(active.id).catch(failure=>setError(message(failure)))}><Icon.Stop size={14}/>停止</button>}
        <div className="cmp-toolbar-spacer"/>
        <button type="button" className="cmp-btn" disabled={!active.data.paperIds.length} onClick={()=>void exportTable('md')}>Markdown</button>
        <button type="button" className="cmp-btn" disabled={!active.data.paperIds.length} onClick={()=>void exportTable('csv')}>CSV</button>
        <button type="button" className="cmp-btn" disabled={!canEdit} onClick={()=>void removeTable()}>删除表</button>
      </div>
      {active.workspaceId===null&&<div className="cmp-legacy">旧表的归属待确认。<button type="button" className="cmp-btn" onClick={()=>void window.api.compareClaim(active.id).then(saveTable).catch(failure=>setError(message(failure)))}>归入当前工作区</button></div>}
      <div className="cmp-meta-bar">
        <button type="button" className="cmp-view-choice" aria-pressed={view==='matrix'} onClick={()=>setView('matrix')}>对比矩阵</button>
        <button type="button" className="cmp-view-choice" aria-pressed={view==='differences'} onClick={()=>setView('differences')}>差异分析</button>
        <span className="cmp-count">{active.data.paperIds.length} 篇 · {active.data.columns.filter(column=>column.kind==='analysis').length} 个分析维度 · {comparisonLanguages[active.data.language]}</span>
        {running>0&&<span role="status">正在处理 {running} 个单元格</span>}
        {view==='matrix'&&<label className="cmp-show-fields"><input type="checkbox" checked={showMetadata} onChange={event=>setShowMetadata(event.target.checked)}/> 题录列</label>}
      </div>
      {view==='differences'?<div className="cmp-differences">
        <div className="cmp-diff-head"><h2>跨论文差异</h2><button type="button" className="cmp-btn primary" disabled={!canEdit||active.data.paperIds.length<2} onClick={()=>void run('analyze')}>
          {busy?.kind==='analyze'&&busy.id===active.id?'正在分析…':'生成差异分析'}</button></div>
        {!active.data.differences.length&&<p className="cmp-empty">分析仅使用至少两篇论文的已核验证据。先生成表格要点，再归纳差异。</p>}
        {active.data.differences.map((difference,index)=><article key={index}>
          <h3>{active.data.columns.find(column=>column.id===difference.columnId)?.label??'分析'}</h3><p dir="auto">{difference.text}</p>
          {difference.translation&&<p lang="en" className="cmp-translation">{difference.translation}</p>}
          <div className="cmp-citations">{difference.references.map(({paperId,findingIndex},position)=>{
            const evidence=active.data.results[paperId]?.[difference.columnId]?.findings[findingIndex]?.evidence[0],paper=paperById.get(paperId)
            return evidence&&paper&&<button key={position} type="button" className="cite-chip" onClick={()=>openEvidence(paper,evidence)} title={evidence.quote}>{paper.title} · {evidence.page} 页</button>
          })}</div>
        </article>)}
      </div>:active.data.paperIds.length===0?<div className="empty-viewer"><div className="big"><Icon.Table size={34}/></div><div className="headline">添加要比较的文献</div>
        <div className="tip">题录字段即刻可比，原文要点按选定维度生成。</div>{canEdit&&<button type="button" className="btn" onClick={()=>openDialog('papers')}>选择文献</button>}</div>:<DockLayout group="comparison" className="cmp-matrix" paired>
        <div ref={scroll} data-panel="matrix" data-label="对比矩阵" className="cmp-scroll" tabIndex={0} role="region" aria-label="对比表内容：可拖动上下左右滚动"
          onPointerDown={event=>{
            if(event.button!==0||event.pointerType==='touch'||(event.target as HTMLElement).closest('button,input,label,p,span'))return
            const host=scroll.current;if(!host||host.scrollWidth<=host.clientWidth+2&&host.scrollHeight<=host.clientHeight+2)return
            drag.current={x:event.clientX,y:event.clientY,left:host.scrollLeft,top:host.scrollTop}
          }} onPointerMove={event=>{
            const point=drag.current,host=scroll.current;if(!point||!host)return
            if(!event.buttons){drag.current=null;return}
            const dx=event.clientX-point.x,dy=event.clientY-point.y
            if(Math.abs(dx)+Math.abs(dy)<5)return
            if(!host.hasPointerCapture(event.pointerId))host.setPointerCapture(event.pointerId)
            host.scrollLeft=point.left-dx;host.scrollTop=point.top-dy
          }} onPointerUp={()=>{drag.current=null}} onPointerCancel={()=>{drag.current=null}}>
          <table className="cmp-table"><thead><tr><th className="cmp-idx" scope="col">#</th><th className="cmp-title" scope="col">文献</th>
            {shownColumns.map(column=><th key={column.id} scope="col" title={column.kind==='analysis'?column.criteria:undefined}>{column.label}</th>)}</tr></thead>
            <tbody>{active.data.paperIds.map((paperId,index)=>{
              const paper=paperById.get(paperId)
              return <tr key={paperId}><td className="cmp-idx">{index+1}</td><td className="cmp-title">
                {paper?<button type="button" className="cmp-title-text" dir="auto" onClick={()=>onJump(paper.slug,1)}>{paper.title}</button>:<span className="cmp-missing">#{paperId} · 文献不可用</span>}
                <div className="cmp-title-actions"><button type="button" className="cmp-mini" disabled={!canEdit||paper?.source_kind!=='pdf'} onClick={()=>void run('generate',{mode:'selected',targets:shownColumns.filter(column=>column.kind==='analysis').map(column=>({paperId,columnId:column.id}))})}>生成本行</button>
                  <button type="button" className="cmp-mini" disabled={!canEdit} onClick={()=>void configure({...columnConfig(active),paperIds:active.data.paperIds.filter(id=>id!==paperId)})}>移除</button></div></td>
                {shownColumns.map(column=>{
                  if(column.kind==='metadata')return <td key={column.id} className="cmp-meta" dir="auto">{paper?.[column.field]||'—'}</td>
                  const result=active.data.results[paperId]?.[column.id], first=result?.findings[0]
                  return <td key={column.id} className="cmp-cell"><button type="button" className="cmp-cell-open" aria-label={`查看${paper?.title??paperId}的${column.label}`}
                    aria-pressed={expanded?.paperId===paperId&&expanded.columnId===column.id} onClick={()=>{setExpanded({paperId,columnId:column.id});setNote('')}}>
                    <CellStatus result={result} missing={!paper||paper.source_kind==='record'}/>
                    {first&&<span className="cmp-cell-preview" dir="auto">{first.text}</span>}
                    {(result?.findings.length??0)>1&&<span className="cmp-cell-more">另有 {(result?.findings.length??1)-1} 条</span>}
                  </button>
                    {first?.evidence[0]&&paper&&<button type="button" className="cite-chip" title={first.evidence[0].quote} onClick={()=>openEvidence(paper,first.evidence[0])}>{first.evidence[0].page} 页</button>}
                  </td>
                })}</tr>
            })}</tbody></table>
        </div>
        {expanded&&expandedColumn&&<aside data-panel="evidence" className="cmp-cell-panel" aria-label="单元格证据">
          <div className="cmp-panel-head"><h2>{expandedColumn.label}</h2><button type="button" className="cmp-btn" aria-label="关闭单元格核验区" onClick={()=>setExpanded(null)}><Icon.X size={15}/></button></div>
          <p className="cmp-panel-paper" dir="auto">{expandedPaper?.title??`#${expanded.paperId} · 文献不可用`}</p>
          {expandedColumn.kind==='analysis'&&expandedColumn.criteria&&<p className="cmp-panel-criteria">{expandedColumn.criteria}</p>}
          <CellStatus result={expandedResult} missing={!expandedPaper||expandedPaper.source_kind==='record'}/>
          {expandedResult?.error&&<p className="cmp-panel-criteria">{expandedResult.error}</p>}
          <ol className="cmp-findings">{expandedResult?.findings.map((finding,index)=><li key={index}>
            <p dir="auto">{finding.text}</p>{finding.translation&&<p className="cmp-translation" lang="en">{finding.translation}</p>}
            {finding.metric&&<dl>{Object.entries(finding.metric).filter(([,value])=>value).map(([key,value])=><div key={key}><dt>{{name:'指标',value:'数值',unit:'单位',dataset:'数据集',split:'划分',baseline:'基线',conditions:'条件'}[key]}</dt><dd dir="auto">{value}</dd></div>)}</dl>}
            {finding.evidence.map((source,position)=><blockquote key={position}><p dir="auto">{source.quote}</p>{expandedPaper&&
              <button type="button" className="cite-chip" onClick={()=>openEvidence(expandedPaper,source)}>核验 PDF 第 {source.page} 页{expandedResult?.status==='stale'?' · 文档有更新':''}</button>}</blockquote>)}
            {finding.historicalPage&&expandedPaper&&<button type="button" className="cite-chip" onClick={()=>setReference({paper:expandedPaper,page:finding.historicalPage!})}>历史页码 {finding.historicalPage} · 待核验</button>}
          </li>)}</ol>
          {canEdit&&<><div className="cmp-panel-actions"><button type="button" className="cmp-btn" disabled={expandedResult?.locked||expandedPaper?.source_kind!=='pdf'} onClick={()=>void run('generate',{mode:'selected',targets:[expanded]})}>重新生成</button>
            {expandedResult&&<button type="button" className="cmp-btn" onClick={()=>void editCell(!expandedResult.locked)}>{expandedResult.locked?'解除锁定':'锁定结果'}</button>}</div>
          <label className="cmp-manual">手工补充（保存后锁定）<textarea className="set-input" maxLength={2500} value={note} placeholder={expandedResult?.findings.find(finding=>finding.manual)?.text} onChange={event=>setNote(event.target.value)}/></label>
            <button type="button" className="cmp-btn" disabled={!note.trim()} onClick={()=>void editCell(true,note)}>保存手工结果</button></>}
        </aside>}
      </DockLayout>}
    </>}
    {reference&&<aside className="cmp-reference" aria-label="PDF 引文核验"><RefViewer paper={reference.paper} page={reference.page} snippet={reference.quote}
      documentVersion={reference.documentVersion} width={Math.min(460,Math.max(285,window.innerWidth-40))} onClose={()=>setReference(null)}/></aside>}
    {dialog&&draft&&<FormDialog title={dialog==='papers'?'添加文献到对比表':'表格与维度'} saveLabel={dialog==='papers'?'确认选择':'保存设置'}
      wide saving={saving} error={error} disabled={dialog==='columns'&&(!draft.title.trim()||!!editingColumn)}
      onClose={()=>{setDialog(null);setDraft(null);setError('')}} onSave={()=>void configure(draft)}>
      {dialog==='papers'?<><div className="cmp-picker-filters"><input className="set-input" aria-label="搜索要添加的文献" placeholder="搜索标题、作者、DOI 或标签" value={query} onChange={event=>setQuery(event.target.value)} autoFocus/>
        <select className="set-input" aria-label="按分类筛选" value={category} onChange={event=>setCategory(event.target.value)}><option value="">全部分类</option>{categories.map(cat=><option key={cat}>{cat}</option>)}</select></div>
        <div className="cmp-picker-list" aria-label="候选文献">{available.map(paper=><label key={paper.id} className="cmp-pick-row"><input type="checkbox"
          checked={draft.paperIds.includes(paper.id)} disabled={draft.paperIds.length>=50&&!draft.paperIds.includes(paper.id)} onChange={event=>setDraft({...draft,paperIds:event.target.checked?[...draft.paperIds,paper.id]:draft.paperIds.filter(id=>id!==paper.id)})}/>
          <span><strong dir="auto">{paper.title}</strong><small>{[paper.authors,paper.year,paper.source_kind==='record'?'仅题录':paper.category].filter(Boolean).join(' · ')}</small></span></label>)}
          {!available.length&&<div className="cmp-empty">未找到匹配的文献。</div>}</div><small>已选 {draft.paperIds.length} / 50 篇</small></>:<>
        <div className="cmp-config-head"><label>表名<input className="set-input" maxLength={180} value={draft.title} onChange={event=>setDraft({...draft,title:event.target.value})}/></label>
          <label>输出语言<select className="set-input" value={draft.language} onChange={event=>setDraft({...draft,language:event.target.value as ComparisonLanguage})}>
            {Object.entries(comparisonLanguages).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label></div>
        <div className="cmp-column-list">{draft.columns.map((column,index)=><div key={column.id} className="cmp-column-row">
          <span><strong>{column.label}</strong><small>{column.kind==='analysis'?column.criteria||'由 AI 从原文提取':'题录字段'}</small></span>
          <button type="button" className="cmp-mini" aria-label={`${column.label}上移`} disabled={index===0} onClick={()=>moveColumn(index,-1)}><Icon.ChevronU size={13}/></button>
          <button type="button" className="cmp-mini" aria-label={`${column.label}下移`} disabled={index===draft.columns.length-1} onClick={()=>moveColumn(index,1)}><Icon.ChevronD size={13}/></button>
          {column.kind==='analysis'&&<button type="button" className="cmp-mini" onClick={()=>{setEditingColumn(column.id);setCustom({label:column.label,criteria:column.criteria,valueKind:column.valueKind})}}>编辑</button>}
          <button type="button" className="cmp-mini" aria-label={`删除维度 ${column.label}`} onClick={()=>{setColumns(draft.columns.filter(item=>item.id!==column.id));if(editingColumn===column.id){setEditingColumn(null);setCustom(blankColumn)}}}>移除</button>
        </div>)}</div>
        <div className="cmp-presets">{[...metadataColumns,...analysisColumns].filter(column=>!draft.columns.some(item=>item.id===column.id||item.label===column.label)).map(column=>
          <button key={column.id} type="button" className="cmp-btn" disabled={column.kind==='analysis'&&draft.columns.filter(item=>item.kind==='analysis').length>=12} onClick={()=>setColumns([...draft.columns,column])}><Icon.Plus size={12}/>{column.label}</button>)}</div>
        <fieldset className="cmp-custom"><legend>{editingColumn?'编辑分析维度':'自定义维度'}</legend>
          <label>维度名称<input className="set-input" value={custom.label} maxLength={100} onChange={event=>setCustom({...custom,label:event.target.value})}/></label>
          <label>提取口径<textarea className="set-input" value={custom.criteria} maxLength={1500} onChange={event=>setCustom({...custom,criteria:event.target.value})}/></label>
          <label>内容类型<select className="set-input" value={custom.valueKind} onChange={event=>setCustom({...custom,valueKind:event.target.value==='metric'?'metric':'text'})}><option value="text">学术要点</option><option value="metric">指标与实验条件</option></select></label>
          <button type="button" className="cmp-btn" disabled={!custom.label.trim()||!editingColumn&&draft.columns.filter(item=>item.kind==='analysis').length>=12} onClick={updateCustom}>{editingColumn?'应用编辑':'添加维度'}</button>
          {editingColumn&&<button type="button" className="cmp-btn" onClick={()=>{setEditingColumn(null);setCustom(blankColumn)}}>取消编辑</button>}
        </fieldset>
      </>}
    </FormDialog>}
  </section>
}
