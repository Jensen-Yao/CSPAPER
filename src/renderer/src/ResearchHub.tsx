import { DockLayout } from './DockLayout'
// 研究台（v0.22）：Paper 模式首页。一屏回答「今天做什么、读什么、记什么」，
// 数据全部来自当前工作区（阅读记录 / 专注 / 日历 / 任务 / 笔记 / 会话），不展示假数据。
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Paper } from './types'
import type { CalendarEvent } from '../../shared/calendar'
import type { ResearchTask } from '../../shared/projects'
import type { Conversation } from '../../shared/chat'
import * as Icon from './Icon'
import { statusMeta } from './LibraryPane'
import { recentItems, openWorkspaceArtifact, TASKS_CHANGED_EVENT } from './workspace-actions'
import PaperThumbnail from './PaperThumbnail'
import sampleManifest from '../../../resources/samples/samples.json'
import sampleEvidence from './reading-assets/2024-evidence-synthesis.webp?url'
import sampleFocus from './reading-assets/2023-reading-focus.webp?url'
import sampleWeb from './reading-assets/2025-web-evidence.webp?url'
import glassNormals from './reading-assets/glass-normal.png?url'
import ReadingCarousel from './ReadingCarousel'

interface Props {
  workspaceKey?:string
  papers: Paper[]
  visible: boolean
  onOpenPaper: (paper: Paper) => void
  onOpenLibrary: () => void
  onPaperStatus: (id: number, status: string) => void
  onOpenNotes: () => void
  onOpenNote: (noteId: number) => void
  onOpenChat: () => void
  onOpenConversation: (key: string) => void
  onOpenCompare: () => void
  onZotero:()=>void
  onSample:(slug:string)=>void
  onCollection:(id:number)=>void
  onImport: () => void
  onQuickCapture: () => void
  onOpenWork: () => void
  onOpenProjects: (projectId?: number) => void
}

interface NoteRow { id: number; title: string; body_md: string; updated_at: string }

const dayText = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const eventKind: Record<CalendarEvent['kind'], string> = { task: '任务', deadline: '截止', meeting: '会议', milestone: '里程碑' }
const priorityLabel: Record<ResearchTask['priority'], string> = { low: '低', medium: '中', high: '高' }
const samplePapers:Paper[]=sampleManifest.map((sample,index)=>({
  ...sample,id:-(index+1),category:'内置示例',path:'',status:'unread',n_pages:3,indexed:0,source_kind:'pdf',added_at:''
}))
const sampleImages:Record<string,string>={'2024-evidence-synthesis':sampleEvidence,'2023-reading-focus':sampleFocus,'2025-web-evidence':sampleWeb}
const sampleCovers=Object.fromEntries(samplePapers.map(p=>[p.id,sampleImages[p.slug]]))

function trackReflection(event:React.PointerEvent<HTMLElement>):void {
  if(event.pointerType!=='mouse'||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
  const card=(event.target as Element).closest<HTMLElement>('.reading-sheet,.reading-side-card')
  if(!card)return
  const r=card.getBoundingClientRect()
  card.style.setProperty('--lens-x',Math.round((event.clientX-r.left)/Math.max(1,r.width)*100)+'%')
  card.style.setProperty('--lens-y',Math.round((event.clientY-r.top)/Math.max(1,r.height)*100)+'%')
}

const QUEUE_STATUSES = ['todo', 'unread', 'reading']

/** sqlite datetime('now') 是 UTC 无时区后缀，补 Z 再解析；超过两天显示日期。 */
const relTime = (value?: string | null): string => {
  if (!value) return ''
  const time = new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z').getTime()
  if (!Number.isFinite(time)) return ''
  const diff = (Date.now() - time) / 1000
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  if (diff < 172800) return '昨天'
  return value.slice(0, 10)
}

export default function ResearchHub({ workspaceKey, papers, visible, onZotero, onSample, onCollection, onOpenPaper, onOpenLibrary, onPaperStatus, onOpenNotes, onOpenNote, onOpenChat, onOpenConversation, onOpenCompare, onImport, onQuickCapture, onOpenWork, onOpenProjects }: Props): JSX.Element {
  const today = dayText(new Date())
  const [collections,setCollections]=useState<Awaited<ReturnType<typeof window.api.collectionsList>>>([])
  const [comparisons,setComparisons]=useState<Awaited<ReturnType<typeof window.api.compareList>>>([])
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [notes, setNotes] = useState<NoteRow[]>([])
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [tasks, setTasks] = useState<ResearchTask[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const latest = useRef(0)
  const refresh = async (): Promise<void> => {
    const request = ++latest.current
    try {
      const until = dayText(new Date(Date.now() + 7 * 86400000))
      const [eventRows, noteRows, page, taskRows, collectionRows, tableRows] = await Promise.all([
        window.api.calendarList(today, until),
        window.api.standaloneNotesList(),
        window.api.chat.listConversations({ limit: 24 }),
        window.api.tasksList(), window.api.collectionsList(),window.api.compareList()
      ])
      if(request!==latest.current) return
      const byRecency=<T extends {id:number},>(items:T[],kind:'collection'|'comparison')=>{
        const recents=new Map(recentItems(workspaceKey,kind).map((id,i)=>[id,i]))
        return [...items].sort((a,b)=>(recents.get(a.id)??Infinity)-(recents.get(b.id)??Infinity))
      }
      setCollections(byRecency(collectionRows,'collection'));setComparisons(byRecency(tableRows,'comparison'));setEvents(eventRows); setNotes(noteRows.slice(0, 4)); setConversations(page.items.filter(item=>item.activeLeafMessageId).slice(0, 4)); setTasks(taskRows)
      setError('')
    } catch (error) {
      if(request===latest.current) setError(String(error).replace(/^Error: /, ''))
    } finally {
      if(request===latest.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (!visible) return
    void refresh()
    const handler = (): void => { void refresh() }
    window.addEventListener('cspaper:notes-changed', handler)
    window.addEventListener(TASKS_CHANGED_EVENT, handler)
    return () => { latest.current++; window.removeEventListener('cspaper:notes-changed', handler); window.removeEventListener(TASKS_CHANGED_EVENT, handler) }
  }, [visible,workspaceKey,today])

  const continueReading = useMemo(() => papers
    .filter(paper => paper.source_kind === 'pdf' && paper.opened_at)
    .sort((a, b) => (b.opened_at ?? '').localeCompare(a.opened_at ?? ''))
    .slice(0, 4), [papers])
  const queue = useMemo(() => papers
    .filter(paper => paper.source_kind === 'pdf' && QUEUE_STATUSES.includes(paper.status))
    .sort((a, b) => (QUEUE_STATUSES.indexOf(b.status) - QUEUE_STATUSES.indexOf(a.status)) || (a.added_at ?? '').localeCompare(b.added_at ?? '')), [papers])
  const dueTasks = useMemo(() => tasks
    .filter(task => !!task.dueDate && task.dueDate <= today && task.status !== 'done')
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '')), [tasks, today])
  const todayEvents = events.filter(event => event.occurrenceDate === today)
  const recentIds=new Set(continueReading.map(item=>item.id))
  const feature=[...continueReading,...queue.filter(item=>!recentIds.has(item.id))].slice(0,4)
  const hasPdf=papers.some(p=>p.source_kind==='pdf')
  if(!feature.length&&hasPdf) feature.push(...papers.filter(p=>p.source_kind==='pdf').slice(0,4))
  const pdfCount = papers.filter(paper => paper.source_kind === 'pdf').length
  const hint = loading ? <p className="rh-loading">正在读取当前工作区…</p> : null

  return <div className="research-hub">
    <svg className="glass-filter-defs" aria-hidden="true" focusable="false">
      <defs><filter id="cspaper-glass-edge" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feImage href={glassNormals} x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="edge"/>
        <feDisplacementMap in="SourceGraphic" in2="edge" scale="21" xChannelSelector="R" yChannelSelector="G"/>
      </filter></defs>
    </svg>
    <div className="rh-scroll">
      <div className="rh-inner">
        <header className="rh-hero">
          <div className="rh-hero-text">
            <h1>文献研究台</h1>
            <p className="desk-library-count"><strong>{papers.length}</strong> 篇文献 <i/> <strong>{pdfCount}</strong> 篇原文 <i/> <strong>{queue.length}</strong> 篇在阅读队列</p>
          </div>
          <div className="rh-actions">
            <button className="rh-btn" onClick={onZotero}><Icon.Link size={15}/> Zotero 互通</button>
            <button className="rh-btn desk-import" onClick={onImport}><Icon.Plus size={15}/> 导入 PDF</button>
          </div>
        </header>

        {error && <div className="rh-error" role="alert"><Icon.Warning size={14}/><span>部分数据读取失败：{error}</span><button className="rh-mini" onClick={() => void refresh()}>重试</button></div>}

        <DockLayout group="paper-home" wideFirst="resume" className="rh-layout" lanes={['rh-main','rh-side']}>
            <section data-panel="resume" data-lane={0} className="rh-card" aria-label="继续阅读" onPointerMoveCapture={trackReflection}>
              <header><h2>{continueReading.length?'继续阅读':feature.length?'开始阅读':'试读文献'}</h2><button onClick={onOpenLibrary}>全部文献 <Icon.ChevronR size={12}/></button></header>
              {hint}
              {!loading&&<ReadingCarousel key={hasPdf?'papers':'samples'} papers={feature.length?feature:samplePapers}
                storageKey={`cspaper.continueReading:${workspaceKey??''}:${hasPdf?'papers':'samples'}`}
                sampleCovers={feature.length?undefined:sampleCovers} onOpen={paper=>paper.id<0?onSample(paper.slug):onOpenPaper(paper)} relativeTime={relTime}/>}
            </section>

            <section data-panel="queue" data-lane={0} className="rh-card" aria-label="阅读队列">
              <header><h2>阅读队列 <small className="desk-count">{queue.length}</small></h2><button onClick={onOpenLibrary}>文献库 <Icon.ChevronR size={12}/></button></header>
              {hint}
              {!loading && (queue.length ? queue.slice(0,6).map(paper => {
                const meta = statusMeta(paper.status)
                return <div key={paper.id} className="rh-queue-row">
                  <button className="desk-queue-thumb" tabIndex={-1} aria-hidden="true" onClick={()=>onOpenPaper(paper)}><PaperThumbnail paper={paper}/></button>
                  <button className="rh-queue-title" title={paper.title} onClick={() => onOpenPaper(paper)}><strong dir="auto">{paper.title}</strong><small>{[paper.authors,paper.year,paper.venue].filter(Boolean).join(' · ')}</small></button>
                  <span className="rh-status"><i style={{background:meta.color}}/>{meta.label}</span>
                  <details className="desk-queue-menu" onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))event.currentTarget.open=false}}>
                    <summary title="阅读操作" aria-label={'调整《'+paper.title+'》阅读状态'}><Icon.More size={16}/></summary>
                    <div>{paper.status !== 'reading' && <button onClick={event=>{event.currentTarget.closest('details')!.open=false;onPaperStatus(paper.id, 'reading');onOpenPaper(paper)}}>开始阅读</button>}
                    <button onClick={()=>onPaperStatus(paper.id, 'read')}>标记为已读</button>
                    {paper.status !== 'todo'&&<button onClick={event=>{event.currentTarget.closest('details')!.open=false;onPaperStatus(paper.id,'todo')}}>移到稍后读</button>}</div>
                  </details>
                </div>
              }) : <div className="rh-empty"><span>在文献库把论文标为「待读」或「稍后读」，即可加入队列。</span></div>)}
            </section>
            <section data-panel="collections" data-lane={1} className="rh-card" aria-label="集合与对比表">
              <header><h2>集合与对比表</h2><button onClick={onOpenCompare}>全部对比</button></header>
              {collections.slice(0,4).map(c=><button key={c.id} className="rh-row desk-index-row" onClick={()=>onCollection(c.id)}><Icon.Folder size={19}/><strong>{c.name}</strong><small>{c.n} 篇</small></button>)}
              {comparisons.slice(0,4).map(t=><button key={t.id} className="rh-row desk-index-row" onClick={()=>openWorkspaceArtifact({id:String(t.id),entityId:String(t.id),kind:'comparison',title:t.title})}><Icon.Compare size={19}/><strong>{t.title}</strong><small>对比表</small></button>)}
              {!collections.length&&!comparisons.length&&<div className="rh-empty compact"><span>把相近主题的论文收成一个集合，或选中多篇文献建立对比表。</span><button className="desk-action" onClick={onOpenLibrary}>选择文献 <Icon.ChevronR size={12}/></button></div>}
            </section>

            <section data-panel="notes" data-lane={1} className="rh-card" aria-label="最近笔记">
              <header><h2>最近笔记</h2><button onClick={onOpenNotes}>全部笔记 <Icon.ChevronR size={12}/></button></header>
              {hint}
              {!loading && (notes.length ? notes.map((note,index) => <button key={note.id} className="rh-row desk-note" onClick={() => onOpenNote(note.id)}>
                <strong>{note.title}</strong>
                {index===0&&note.body_md&&<span className="desk-note-excerpt">{note.body_md.replace(/^[>#*\s-]+/gm,'').slice(0,170)}</span>}
                <small>{relTime(note.updated_at)}</small>
              </button>) : <div className="rh-empty compact"><span>把刚读到的论据、疑问或下一步写在这里。</span></div>)}
              <div className="desk-note-actions"><button className="desk-action" title="Ctrl / Cmd + Shift + N" onClick={onQuickCapture}><Icon.Edit size={14}/> 快速记录</button><button className="desk-action" onClick={onOpenChat}><Icon.Chat size={14}/>问文献库</button></div>
            </section>

            {conversations.length > 0 && <section data-panel="conversations" data-lane={1} className="rh-card" aria-label="最近会话">
              <header><div><h2>最近会话</h2><small>继续之前的追问</small></div><button onClick={onOpenChat}>新对话</button></header>
              {conversations.map(conversation => <button key={conversation.id} className="rh-row clickable" onClick={() => onOpenConversation(conversation.entry === 'work' ? `work:${conversation.id}` : conversation.id)}>
                <small>{conversation.entry === 'work' ? 'Work 会话' : '文献问答'} · {relTime(conversation.updatedAt)}</small>
                <strong>{conversation.title}</strong>
              </button>)}
            </section>}
            {todayEvents.length > 0 && <section data-panel="calendar" data-lane={1} className="rh-card" aria-label="今日安排">
              <header><div><h2>今日安排</h2><small>日程与截止</small></div><button onClick={onOpenWork}>科研日历</button></header>
              {todayEvents.map(event => <div key={`${event.id}-${event.occurrenceDate}`} className={`rh-row ${event.completed ? 'done' : ''}`}>
                <small>{event.startTime || '全天'} · {eventKind[event.kind]}</small>
                <strong>{event.title}</strong>
              </div>)}
            </section>}

            {dueTasks.length > 0 && <section data-panel="tasks" data-lane={1} className="rh-card" aria-label="今日任务">
              <header><div><h2>今日任务</h2><small>今天到期与逾期</small></div><button onClick={() => onOpenProjects()}>项目</button></header>
              {dueTasks.slice(0, 5).map(task => <button key={task.id} className={`rh-row clickable ${task.dueDate && task.dueDate < today ? 'overdue' : ''}`} onClick={() => onOpenProjects(task.projectId)}>
                <small>{task.projectName} · {priorityLabel[task.priority]}优先级{task.dueDate && task.dueDate < today ? ' · 已逾期' : ''}</small>
                <strong>{task.title}</strong>
              </button>)}
            </section>}

        </DockLayout>
      </div>
    </div>

  </div>
}
