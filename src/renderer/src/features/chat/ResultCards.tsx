import { useEffect, useState, type ReactNode } from 'react'
import type { ArtifactRef } from '../../../../shared/tools'
import { comparisonResultLabels, type CompareTable } from '../../../../shared/comparison'
import type { Paper } from '../../types'
import { dispatchWorkspaceAction } from '../../workspace-actions'
import MarkdownContent from './MarkdownContent'

const labels:Record<string,string>={note:'笔记',comparison:'对比表',synthesis:'综述',paper:'文献',task:'任务',project:'项目',calendar:'日程',file:'导出文件',web:'网页',report:'报告',citation:'引文'}
const PREVIEWABLE=new Set(['comparison','note','synthesis'])

function ComparisonPreview({id}:{id:number}) {
  const [table,setTable]=useState<CompareTable|null>(null)
  const [papers,setPapers]=useState<Paper[]>([])
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(true)
  useEffect(()=>{
    let mounted=true
    const refresh=()=>void Promise.all([window.api.compareGet(id),window.api.listPapers()]).then(([next,rows])=>{
      if(!mounted)return
      setTable(next);setPapers(rows);setError('');setLoading(false)
    }).catch(failure=>{if(mounted){setError(String(failure));setLoading(false)}})
    refresh()
    const off=window.api.onCompareChanged(next=>{if(next.id===id&&mounted)setTable(next)})
    window.addEventListener('focus',refresh)
    return ()=>{mounted=false;off();window.removeEventListener('focus',refresh)}
  },[id])
  if(loading||error||!table)return <div className="chat-result-empty">{error||(loading?'正在载入…':'对比表不存在或已删除')}</div>
  const columns=table.data.columns.filter(column=>column.kind==='analysis'),paperById=new Map(papers.map(paper=>[paper.id,paper]))
  return <div className="chat-result-preview"><table><thead><tr><th scope="col">文献</th>{columns.map(column=><th scope="col" key={column.id}>{column.label}</th>)}</tr></thead>
    <tbody>{table.data.paperIds.slice(0,4).map(paperId=>{
      const paper=paperById.get(paperId)
      return <tr key={paperId}><td title={paper?.title} dir="auto">{paper?.title??`#${paperId}`}</td>{columns.map(column=>{
        const cell=table.data.results[paperId]?.[column.id],first=cell?.findings[0],evidence=first?.evidence[0]
        return <td key={column.id}>{first&&<div dir="auto">{first.text}</div>}
          {cell?.status!=='ready'&&<small>{cell?comparisonResultLabels[cell.status]:'未生成'}</small>}
          {evidence&&paper&&<button type="button" className="cite-chip" title={evidence.quote} onClick={()=>dispatchWorkspaceAction({kind:'citation',
            slug:paper.slug,page:evidence.page,snippet:evidence.quote,documentVersion:evidence.documentVersion})}>{evidence.page} 页</button>}</td>
      })}</tr>
    })}</tbody></table>{table.data.paperIds.length>4&&<div className="chat-result-empty">另有 {table.data.paperIds.length-4} 篇，打开对比表查看。</div>}</div>
}

/** Real artifacts produced by a run: open in place, or preview inline (comparison tables and notes). */
export default function ResultCards({artifacts,onOpen}:{artifacts:ArtifactRef[];onOpen:(artifact:ArtifactRef)=>void}) {
  const [previews,setPreviews]=useState<Record<string,ReactNode|null>>({})
  const [busy,setBusy]=useState('')
  if(!artifacts.length)return null
  const preview=async(artifact:ArtifactRef)=>{
    setBusy(artifact.id)
    try {
      let node:ReactNode=null
      if(artifact.kind==='comparison') {
        node=<ComparisonPreview id={Number(artifact.entityId)}/>
      } else if(artifact.kind==='synthesis') {
        const paper=(await window.api.listPapers()).find(p=>p.slug===artifact.entityId)
        if(!paper)throw new Error('当前文库找不到这份综述')
        node=<div className="chat-result-preview"><MarkdownContent text={await window.api.myNotesGet(paper.id)}/></div>
      } else if(artifact.kind==='note') {
        const standalone=/^standalone-(\d+)$/.exec(artifact.entityId??'')
        const text=standalone?((await window.api.standaloneNotesGet(Number(standalone[1]))) as {body_md?:string}|undefined)?.body_md:await window.api.myNotesGet(Number(artifact.entityId))
        node=<div className="chat-result-preview"><MarkdownContent text={String(text??'').slice(0,3000)} onCitation={()=>{}}/></div>
      }
      setPreviews(current=>({...current,[artifact.id]:node}))
    } catch(error) { setPreviews(current=>({...current,[artifact.id]:<div className="chat-result-empty">{String(error).replace(/^Error: /,'')}</div>})) }
    finally { setBusy('') }
  }
  return <div className="chat-result-cards">{artifacts.map(artifact=>{
    const open=previews[artifact.id]!==undefined
    return <div key={artifact.id} className="chat-result-card">
      <div className="chat-result-head"><button type="button" className="chat-result-open" onClick={()=>onOpen(artifact)}><b>{artifact.title}</b><small>{labels[artifact.kind]??'产物'}</small></button>
        {PREVIEWABLE.has(artifact.kind)&&<button type="button" className="chat-result-preview-btn" disabled={busy===artifact.id} onClick={()=>open?setPreviews(current=>({...current,[artifact.id]:undefined})):void preview(artifact)}>{open?'收起':busy===artifact.id?'加载中…':'预览'}</button>}
      </div>
      {open&&previews[artifact.id]}
    </div>
  })}</div>
}
