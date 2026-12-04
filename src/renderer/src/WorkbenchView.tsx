import { DockLayout } from './DockLayout'
import ResizeHandle from './ResizeHandle'
// 科研智能体工作台（v0.12）：布局逐项对标 ZCode ——
// 左栏（新建任务/搜索/自动化/技能/插件 · MCP + 相对时间历史 + 底部用户区），
// 中央文档流（用户消息气泡 + 「已工作 X 分 X 秒」折叠条 + 可展开工具行 + 悬浮回底 + 右下操作排），
// 底部合成器（＋模板 / 权限 / 模型 / 深度 / 发送·停止，执行中输入自动排队）。
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Paper, ProviderProfile } from './types'
import { modelBindingOptions } from '../../shared/settings-models'
import type { Message, RunEvent } from '../../shared/chat'
import * as Icon from './Icon'
import BrandIcon from './BrandIcon'
import { isCommandInput, filterSlash, parseSlash, SLASH_CMDS, TPL_ALIASES, DEEP_ALIAS, type SlashCmd } from './slash'
import { presetCaps } from './model-caps-presets'
import { TOOL_LABEL, toolLabel } from './features/chat/RunPanel'
import { summarizeTaskTitle } from '../../shared/title'
import { friendlyRunError, needsSettings } from './features/chat/errors'
import './wb.css'
import './work-today.css'
import ContextPicker from './features/chat/ContextPicker'
import TaskChatWorkspace from './features/chat/TaskChatWorkspace'
import { conversationStore } from './features/chat/conversation-store'
import { useDialog } from './Dialog'
import CalendarPane from './CalendarPane'
import SkillsPane from './work/SkillsPane'
import AutoPane from './work/AutoPane'
import McpPane from './work/McpPane'
import { relTime } from './work/defs'
import type { SkillChoice } from './work/defs'
import ProjectsPane from './ProjectsPane'
import { WORKSPACE_ACTION, type WorkspaceAction, type WorkspaceChatSelection, OPEN_PROJECTS_EVENT, OPEN_WORK_CONVERSATION_EVENT, TASKS_CHANGED_EVENT, notifyTasksChanged } from './workspace-actions'
import { taskInputOf, type ResearchTask } from '../../shared/projects'
import type { CalendarEvent } from '../../shared/calendar'

interface PlanStep {
  tool: string
  args: Record<string, unknown>
  purpose: string
}
interface AgentEvent {
  t: number
  kind: 'plan' | 'step' | 'text' | 'artifact' | 'done' | 'partial' | 'error' | 'cancelled' | 'status' | 'approval'
  tool?: string
  text?: string
  ok?: boolean
  ms?: number
  sid?: number
  stream?: boolean
  artifact?: { kind: string; title: string; paperId?: number; tableId?: number; slug: string }
  toolCallId?: string
  args?: Record<string, unknown>
  impact?: string
}
interface TaskSummary {
  id: string
  goal: string
  status: 'awaiting-confirm' | 'running' | 'done' | 'partial' | 'error' | 'cancelled'
  createdAt: string
  answer: string
  conversationId?: string | null
  runId?: string | null
}
interface TaskFull extends TaskSummary {
  plan: PlanStep[]
  events: AgentEvent[]
  conversationId?: string
  runId?: string
}

interface Props {
  sessionKey:string
  visible: boolean
  papers: Paper[]
  models: string[]
  profiles: ProviderProfile[]
  onOpenPaper: (p: Paper) => void
  onOpenCompare: () => void
  onOpenNotes: () => void
  onOpenSettings: () => void
  /** Paper currently open in the reader: the composer offers to attach it in one click. */
  activePaperId?: number | null
}

// 模板只描述目标与验收标准，工具名由智能体按可用工具列表自行选择（避免模板引用不存在的工具）。
const TEMPLATES: Array<{ label: string; desc: string; goal: string }> = [
  // 模板即带参数的轻量技能：{{…}} 占位符在应用时询问，再填入本次任务
  { label: '主题调研', desc: '检索 → 筛选导入 → 中文综述', goal: '调研主题：「{{主题}}」。先检索库内与联网题录，筛选最相关的 5-8 篇；未入库的先导入，再用 paper.read 逐篇阅读，最后用 synthesis.create 生成一篇带文献编号引用的中文综述。' },
  { label: '精读论文', desc: '全文阅读 → 结构化精读笔记', goal: '精读库内一篇文献（先用 library.list 找到并告诉我 id）：用 paper.read 读全文，写结构化精读笔记（研究问题/方法/结论/局限/启发，带页码）用 note.append 写入该文献笔记，最后给出 3 个值得追问的问题。' },
  { label: '多文对比', desc: '方法/数据/结论 三维对比表', goal: '对比库内同一分类下的多篇文献：用 comparison.create 生成方法/数据/结论三维度对比表，并写 300 字对比结论。' },
  { label: '文献日报', desc: '检索最新文献 → 当日推荐', goal: '执行「文献日报」流程：用 library.list 提炼库内研究关键词，用 web_search 检索最新文献，相关性排序后产出今日文献日报，用 standalone_note.save 保存。' },
  { label: '深度调研', desc: '检索→逐篇精读→补检索→综述', goal: '深度调研主题：「{{主题}}」。先检索库内与联网题录并导入 5-8 篇；用 paper.read 逐篇深度精读（覆盖方法、实验、结论）；针对精读中发现的信息缺口再补一轮检索；最后用 synthesis.create 生成 1000 字以上、带文献编号引用的中文综述。' }
]

const STATUS_META: Record<string, { label: string; cls: string }> = {
  'awaiting-confirm': { label: '待确认计划', cls: 'pending' },
  running: { label: '执行中', cls: 'running' },
  done: { label: '已完成', cls: 'done' },
  partial: { label: '部分完成', cls: 'pending' },
  error: { label: '出错', cls: 'error' },
  cancelled: { label: '已中止', cls: 'error' }
}

// 推理强度（模型思考等级，与对话一致）
const THINKINGS: Array<{ label: string; value: 'default' | 'low' | 'medium' | 'high' }> = [
  { label: '默认', value: 'default' },
  { label: '低', value: 'low' },
  { label: '中', value: 'medium' },
  { label: '高', value: 'high' }
]

const localDayText=(date:Date):string=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`

function fmtWorked(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分 ${s % 60} 秒`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}
// 计划进度：把 step 事件按顺序匹配到计划步骤
function planProgress(plan: PlanStep[], events: AgentEvent[]): Array<{ step: PlanStep; done: boolean }> {
  const done = plan.map(() => false)
  let pi = 0
  for (const ev of events) {
    if (ev.kind !== 'step' || !ev.tool) continue
    while (pi < plan.length && plan[pi].tool !== ev.tool) pi++
    if (pi < plan.length) {
      done[pi] = true
      pi++
    }
  }
  return plan.map((step, i) => ({ step, done: done[i] }))
}
// 已工作时长：工具步耗时合计 + （执行中时）最近事件到现在的时段
function workedMsOf(task: TaskFull, now: number): number {
  let ms = 0
  for (const ev of task.events) if (ev.kind === 'step' && ev.ms) ms += ev.ms
  if (task.status === 'running' && task.events.length > 0) {
    const lastT = task.events[task.events.length - 1].t
    ms += Math.max(0, now - lastT)
  }
  return ms
}

function dateGroupOf(createdAt: string): string {
  const d = new Date(createdAt.includes('T') ? createdAt : createdAt.replace(' ', 'T') + 'Z')
  const now = new Date()
  const day = 86400000
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (d.getTime() >= startToday) return '今天'
  if (d.getTime() >= startToday - day) return '昨天'
  if (d.getTime() >= startToday - 7 * day) return '近 7 天'
  return '更早'
}
type WorkNav = 'today'|'projects'|'tasks'|'skills'|'auto'|'mcp'|'calendar'
interface WorkSession {
  nav?:WorkNav; project?:number; taskId?:number; conversation?:string
  goal?:string; papers?:number[]; selections?:WorkspaceChatSelection[]; focusProject?:number
}

export default function WorkbenchView({ sessionKey, visible, papers, models, profiles, onOpenPaper, onOpenCompare, onOpenNotes, onOpenSettings, activePaperId }: Props): JSX.Element | null {
  const workWidthKey=sessionKey+':sidebar-width'
  const [workWidth,setWorkWidth]=useState(()=>Number(localStorage.getItem(workWidthKey))||0)
  useEffect(()=>{
    const reset=()=>{setWorkWidth(0);localStorage.removeItem(workWidthKey)}
    window.addEventListener('cspaper:layout-reset',reset)
    return ()=>window.removeEventListener('cspaper:layout-reset',reset)
  },[workWidthKey])
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [saved] = useState<WorkSession>(() => {
    try { return JSON.parse(localStorage.getItem(sessionKey) || '{}') || {} } catch { return {} }
  })
  const [nav, setNav] = useState<WorkNav>(saved.nav ?? 'today')
  const [draftProject,setDraftProject] = useState(saved.project ?? 0)
  const [draftTask,setDraftTask] = useState(saved.taskId ?? 0)
  const [selections,setSelections] = useState<WorkspaceChatSelection[]>(saved.selections ?? [])
  const [projects,setProjects] = useState<import('../../shared/projects').ResearchProject[]>([])
  const [focusProjectId, setFocusProjectId] = useState<number | null>(saved.focusProject ?? null)
  const [tasks, setTasks] = useState<TaskSummary[]>([])
  const [selId, setSelId] = useState<string | null>(null)
  const [task, setTask] = useState<TaskFull | null>(null)
  const chatStore=conversationStore(),chatState=useSyncExternalStore(chatStore.subscribe,chatStore.getSnapshot)
  const dialog=useDialog()
  const chatConversations=useMemo(()=>chatState.conversations.filter(conversation=>conversation.mode==='act'),[chatState.conversations])
  const queuedChatRuns=useMemo(()=>{
    if(!task?.conversationId)return []
    const view=chatState.views[task.conversationId]
    return Object.values(view?.runs??{}).filter(details=>details.run?.status==='queued').map(details=>{
      const message=view?.messages.find(item=>item.id===details.run!.userMessageId)
      const text=message?.parts.filter(part=>part.type==='text').map(part=>part.type==='text'?part.text:'').join('')||'排队任务'
      return {id:details.run!.id,text}
    })
  },[chatState.views[task?.conversationId??''],task?.conversationId])
  const [selectedPaperIds,setSelectedPaperIds]=useState<number[]>(saved.papers ?? [])
  const [skills,setSkills]=useState<SkillChoice[]>([])
  const [selectedSkills,setSelectedSkills]=useState<Array<Pick<SkillChoice,'name'|'source'>>>([])
  const [goal, setGoal] = useState(saved.goal ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [editPlan, setEditPlan] = useState<PlanStep[] | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [filter, setFilter] = useState('')
  // 任务管理：按项目分组 / 状态筛选 / 置顶 / 重命名；项目数据来自研究项目任务表
  const [taskView, setTaskView] = useState<'recent' | 'project' | 'status'>(() => (localStorage.getItem('wb.taskView') as 'recent' | 'project' | 'status') || 'recent')
  const [statusFilter, setStatusFilter] = useState<'all' | 'running' | 'attention' | 'done' | 'failed'>('all')
  const [pins, setPins] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('wb.pins') ?? '[]') as string[] } catch { return [] } })
  const [projectTasks, setProjectTasks] = useState<ResearchTask[]>([])
  const loadProjectTasks = (): void => { void window.api.projectsList().then(setProjects).catch(e=>setErr(String(e))); void window.api.tasksList().then(setProjectTasks).catch(() => setProjectTasks([])) }
  useEffect(() => { loadProjectTasks(); const refresh = (): void => loadProjectTasks(); window.addEventListener(TASKS_CHANGED_EVENT, refresh); return () => window.removeEventListener(TASKS_CHANGED_EVENT, refresh) }, [])
  const togglePin = (id: string): void => { setPins((current) => { const next = current.includes(id) ? current.filter((x) => x !== id) : [id, ...current]; localStorage.setItem('wb.pins', JSON.stringify(next)); return next }) }
  const renameTask = async (id: string, current: string): Promise<void> => { const title = await dialog.prompt({ title: '重命名任务', defaultValue: current }); if (title?.trim()) { await chatStore.renameConversation(id, title.trim()); await chatStore.refreshConversations() } }
  const taskStatusOf = (id: string): 'running' | 'attention' | 'done' | 'failed' | 'idle' => { const status = chatState.views[id]?.run?.status; if (!status) return 'idle'; if (status === 'awaiting_approval') return 'attention'; if (['queued', 'preparing', 'generating', 'executing_tools'].includes(status)) return 'running'; if (status === 'completed' || status === 'partial') return 'done'; return 'failed' }
  const visibleConversations = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    const list = chatConversations.filter((c) => !needle || c.title.toLowerCase().includes(needle)).filter((c) => statusFilter === 'all' || taskStatusOf(c.id) === statusFilter)
    return [...list].sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)) || b.updatedAt.localeCompare(a.updatedAt))
  }, [chatConversations, filter, statusFilter, pins, chatState.views])
  const projectGroups = useMemo(() => {
    const groups = new Map<string, typeof chatConversations>()
    for (const c of visibleConversations) { const name = projectTasks.find((t) => t.conversationId === c.id)?.projectName ?? '未归类'; groups.set(name, [...(groups.get(name) ?? []), c]) }
    return [...groups.entries()]
  }, [visibleConversations, projectTasks])
  const todayDue = useMemo(() => projectTasks.filter((t) => t.status !== 'done' && t.dueDate && t.dueDate <= localDayText(new Date())), [projectTasks])
  const [queue, setQueue] = useState<string[]>([])
  const queueRef = useRef<string[]>([])
  const [perm, setPerm] = useState<'auto' | 'confirm' | 'readonly'>(() => { const saved = localStorage.getItem('wb.perm'); return saved === 'confirm' || saved === 'readonly' ? saved : 'auto' })
  const [thinking, setThinking] = useState<string>('default')
  const [levels, setLevels] = useState<string[]>([])
  const [agentProfileId,setAgentProfileId]=useState('')
  const [agentModel, setAgentModel] = useState<string>('')
  const [pop, setPop] = useState<'' | 'tpl' | 'model' | 'effort' | 'perm' | 'skill' | 'attach'>('')
  // @ 引用：输入 @关键词 时弹出文献选择，选中后转为上下文对象
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null)
  const mentionMatches = useMemo(() => {
    if (!mention) return []
    const needle = mention.query.trim().toLocaleLowerCase()
    return papers.filter((p) => !needle || [p.title, p.authors, p.year, ...(p.tags ?? [])].join(' ').toLocaleLowerCase().includes(needle)).slice(0, 6)
  }, [mention, papers])
  const pickMention = (paperId: number): void => {
    if (!mention) return
    setGoal((g) => g.slice(0, mention.start) + g.slice(mention.start).replace(/@[^s@]*$/, ''))
    setSelectedPaperIds((ids) => (ids.includes(paperId) ? ids : [...ids, paperId]))
    setMention(null)
    inputRef.current?.focus()
  }
  // 上下文用量估算：按页数估算正文，再加技能正文
  const contextChars = useMemo(() => selectedPaperIds.reduce((sum, id) => { const p = papers.find((x) => x.id === id); return sum + (p ? 1200 + (p.n_pages || 0) * 1800 : 0) }, 0) + selectedSkills.reduce((sum, s) => sum + (skills.find((x) => x.name === s.name && x.source === s.source)?.description.length ?? 0) * 4, 0), [selectedPaperIds, selectedSkills, papers, skills])
  const applyTemplate = async (tp: { label: string; goal: string }): Promise<void> => {
    setPop('')
    let text = tp.goal
    for (const name of [...new Set([...text.matchAll(/\{\{([^}]+)\}\}/g)].map((m) => m[1]))]) {
      const value = await dialog.prompt({ title: `${tp.label}：填入「${name}」`, placeholder: name })
      if (value == null) { inputRef.current?.focus(); return }
      text = text.split(`{{${name}}}`).join(value.trim() || name)
    }
    setGoal(text)
    inputRef.current?.focus()
  }
  // 附加 PDF：先导入文献库（inbox），再把新文献加入本任务上下文
  const attachFiles = async (paths: string[]): Promise<void> => {
    const pdfs = paths.filter((p) => /\.pdf$/i.test(p))
    if (!pdfs.length) { flash('只支持附加 PDF 文件'); return }
    setErr('')
    try {
      const { outcomes } = await window.api.importPapers(pdfs.map((path) => ({ path })))
      const slugs = new Set(outcomes.filter((o) => o.ok && o.slug).map((o) => o.slug!))
      const all = await window.api.listPapers()
      const ids = all.filter((p) => slugs.has(p.slug)).map((p) => p.id)
      setSelectedPaperIds((current) => [...new Set([...current, ...ids])])
      flash(ids.length ? `已导入 ${ids.length} 篇并加入上下文` : '导入未产生新文献（可能已在库中）')
    } catch (error) { setErr('附加失败：' + String(error).replace(/^Error: /, '').slice(0, 160)) }
  }
  const [moreOpen,setMoreOpen]=useState(false)
  const [errNeedsSettings,setErrNeedsSettings]=useState(false)
  const [slashSel, setSlashSel] = useState(0)
  const [goalLong, setGoalLong] = useState('')
  const goalSaveRef = useRef<Promise<unknown>>(Promise.resolve())
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  const [wide, setWide] = useState(false)
  const [openStep, setOpenStep] = useState<number | null>(null)
  const [workOpen, setWorkOpen] = useState(true)
  const [atBottom, setAtBottom] = useState(true)
  const [, setTick] = useState(0)
  const taskRef = useRef<TaskFull | null>(null)
  const setTaskBoth = (t: TaskFull | null): void => {
    taskRef.current = t
    setTask(t)
  }
  const setTaskFn = (fn: (cur: TaskFull | null) => TaskFull | null): void => {
    const next = fn(taskRef.current)
    taskRef.current = next
    setTask(next)
  }
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const autoScroll = useRef(true)
  const launchRef = useRef<(g: string) => void>(() => {})

  const refreshTasks = (): void => {
    void window.api.agentTasks().then((ts) => setTasks(ts as unknown as TaskSummary[])).catch(() => {})
  }
  const refreshChatConversations=():void=>{
    void chatStore.refreshConversations().catch(()=>{})
  }
  const refreshSkills=():void=>{void window.api.agentSkills().then(setSkills).catch(error=>setErr(`技能加载失败：${String(error)}`))}
  const toggleSkill=(skill:Pick<SkillChoice,'name'|'source'>):void=>{
    const exists=selectedSkills.some(item=>item.name===skill.name&&item.source===skill.source)
    if(!exists&&selectedSkills.length>=8){setErr('一次最多选择 8 个技能');return}
    setErr('')
    setSelectedSkills(current=>exists?current.filter(item=>item.name!==skill.name||item.source!==skill.source):[...current,{name:skill.name,source:skill.source}])
  }
  const messageText=(message:Message):string=>message.parts.filter(part=>part.type==='text').map(part=>part.type==='text'?part.text:'').join('')
  const mapRunStatus=(status:string):TaskSummary['status']=>status==='completed'?'done':status==='failed'||status==='interrupted'?'error':status==='queued'||status==='preparing'||status==='generating'||status==='executing_tools'||status==='awaiting_approval'?(status==='awaiting_approval'?'awaiting-confirm':'running'):status as TaskSummary['status']
  const applyChatTask=(conversationId:string):void=>{
    const view=chatStore.getSnapshot().views[conversationId],conversation=view?.conversation
    if(!conversation)return
    const loaded={items:view.messages}
    const runId=view.run?.id
    const assistant=loaded.items.find((message:Message)=>message.runId===runId) as Message|undefined
    const bundle=runId?view.runs[runId]:null
    const events:(AgentEvent&{t:number})[]=(bundle?.events??[] as RunEvent[]).map((event:RunEvent)=>({
      t:new Date(event.createdAt).getTime(),
      kind:event.type==='plan.created'?'plan':event.type==='approval.required'?'approval':event.type.startsWith('tool.')?'step':event.type==='message.delta'?'text':event.type==='error'?'error':event.type==='run.completed'?'done':'status',
      toolCallId:(event.payload as any)?.toolCallId,
      args:event.type==='approval.required'||event.type==='tool.started'?(event.payload as any)?.args:undefined,
      impact:event.type==='approval.required'?(event.payload as any)?.impact:undefined,
      tool:(event.payload as any)?.legacy?.tool??(event.type.startsWith('tool.')?(event.payload as any)?.tool??event.type.split('.')[1]:undefined),
      text:(event.payload as any)?.legacy?.text??(event.type==='message.delta'?(event.payload as any)?.delta:(event.payload as any)?.summary),
      ok:event.type!=='tool.failed',
      sid:event.seq,
      artifact:(event.payload as any)?.legacy?.artifact
    }))
    const answer=assistant?messageText(assistant):''
    const planEvent=(bundle?.events??[] as RunEvent[]).find((event:RunEvent)=>event.type==='plan.created')
    const plan=(planEvent?.payload as any)?.steps??[]
    setSelId(conversation.id);setTask({id:conversation.id,goal:loaded.items.find(item=>item.role==='user')?messageText(loaded.items.find(item=>item.role==='user')!):conversation.title,status:mapRunStatus(bundle?.run?.status??'running'),createdAt:conversation.createdAt,answer,plan,events,conversationId:conversation.id,runId:runId??undefined})
    setEditPlan(null)
  }
  const loadChatTask=async(conversationId:string):Promise<void>=>{await chatStore.selectConversation(conversationId);applyChatTask(conversationId)}
  const selectedConversation = useRef(saved.conversation ?? null)
  const openConversation = async (id:string):Promise<void> => {
    setNav('tasks')
    selectedConversation.current=id
    const linked=projectTasks.find(t=>t.conversationId===id)
    setDraftTask(linked?.id??0);setDraftProject(linked?.projectId??0)
    setSelectedPaperIds([]);setSelections([]);setGoal('')
    await loadChatTask(id)
  }
  useEffect(()=>{
    if (saved.conversation) void window.api.chat.getConversation(saved.conversation).then(c=>c?loadChatTask(c.id):undefined).catch(e=>setErr(String(e)))
  }, [])
  useEffect(()=>{
    localStorage.setItem(sessionKey,JSON.stringify({nav,goal,project:draftProject,taskId:draftTask,
      conversation:selId ?? selectedConversation.current,papers:selectedPaperIds,selections,focusProject:focusProjectId}))
  },[sessionKey,nav,goal,draftProject,draftTask,selId,selectedPaperIds,selections,focusProjectId])
  const newDraft = ():void => {
    selectedConversation.current=null
    setSelId(null); setTask(null); setDraftProject(0); setDraftTask(0)
    setSelectedPaperIds([]); setSelections([]); setGoal(''); setNav('tasks')
    setTimeout(()=>inputRef.current?.focus(),30)
  }
  type ApiEvent = Parameters<Parameters<typeof window.api.onAgentEvent>[0]>[0]['event']
  const loadTask = (id: string, ev?: ApiEvent): void => {
    // 流式增量：同 sid 的 text 事件直接原地改本地状态（不重新拉全量，保证流式手感）
    if (ev && ev.stream && ev.sid != null && taskRef.current?.id === id) {
      setTaskFn((cur) => {
        if (!cur) return cur
        const arr = [...cur.events] as AgentEvent[]
        const li = arr.length - 1
        const incoming = ev as unknown as AgentEvent
        if (li >= 0 && arr[li].kind === 'text' && arr[li].sid === incoming.sid) arr[li] = incoming
        else arr.push(incoming)
        return { ...cur, events: arr }
      })
      return
    }
    void window.api
      .agentTask(id)
      .then((t0) => {
        const t = t0 as unknown as TaskFull | null
        setTask(t)
        setEditPlan(t && t.status === 'awaiting-confirm' ? t.plan : null)
      })
      .catch(() => {})
  }

  // 初始化：读设置里的 agent 模型 / 深度
  useEffect(() => {
    if(!visible)return
    refreshChatConversations()
    refreshSkills()
  },[visible])
  useEffect(()=>{if(visible&&selId&&chatState.views[selId])applyChatTask(selId)},[visible,selId,chatState.views[selId??'']])

  useEffect(() => {
    if (!visible) return
    void window.api
      .getSettings()
      .then((s) => {
        const st = s as { agentModelBindingId?:string; modelBindingId?:string; agentModel?: string; agentGoal?: string; thinkingLevel?: string; model?: string; profiles?: Array<{ models: string[]; modelCaps?: Record<string, { reasoningLevels: string[] }> }> }
        const profileId=(st.agentModelBindingId??st.modelBindingId??'').split(':')[0]
        setAgentProfileId(profileId)
        if (st.agentModel||st.model) setAgentModel(st.agentModel||st.model||'')
        if (st.thinkingLevel && st.thinkingLevel !== 'off') setThinking(st.thinkingLevel)
        // 所选模型自带的推理等级档（如 gpt-5: low/high/max）——有则 pill 直接展示这些词
        const cur = st.agentModel || st.model || ''
        const pf = profiles.find(p=>p.id===profileId&&p.models.includes(cur))??profiles.find(p=>p.models.includes(cur))
        const preset = cur ? presetCaps(cur) : undefined
        setLevels(pf?.modelCaps?.[cur]?.reasoningLevels ?? preset?.reasoningLevels ?? [])
        setGoalLong(st.agentGoal ?? '')
      })
      .catch(() => {})
  }, [visible])

  useEffect(() => {
    if (!visible) return
    refreshTasks()
    return window.api.onAgentEvent(({ taskId, event, replace }) => {
      if (taskId === selId && event && replace) loadTask(taskId, event)
      else if (taskId === selId) loadTask(taskId)
      refreshTasks()
      // 排队调度：任一任务终结且队列非空 → 自动启动下一个
      const fin = event && (event.kind === 'done' || event.kind === 'error' || event.kind === 'cancelled')
      if (fin && taskId === selId && queueRef.current.length > 0) {
        const next = queueRef.current[0]
        queueRef.current = queueRef.current.slice(1)
        setQueue(queueRef.current)
        setTimeout(() => launchRef.current(next), 500)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, selId])

  // 执行中每秒刷新「已工作」时长
  useEffect(() => {
    if (task?.status !== 'running') return
    const h = window.setInterval(() => setTick((t) => t + 1), 1000)
    return () => window.clearInterval(h)
  }, [task?.status])

  useEffect(() => {
    const el = scrollRef.current
    if (el && autoScroll.current) el.scrollTop = el.scrollHeight
  }, [task?.events.length, task?.events[task.events.length - 1]?.text])

  // 快捷键：Ctrl/Cmd+N 新任务；Esc 关弹层
  useEffect(() => {
    if (!visible) return
    const h = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        setSelId(null)
        setTask(null)
        setNav('tasks')
        setTimeout(() => inputRef.current?.focus(), 30)
      }
      if (e.key === 'Escape') setPop('')
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [visible])

  const launch = (g: string, options?: {planOnly?: boolean; permission?: 'auto' | 'confirm'}): void => {
    void (async()=>{
      setBusy(true);setErr('');setErrNeedsSettings(false)
      try {
        await goalSaveRef.current
        const activeProfile=profiles.find(profile=>profile.id===agentProfileId&&profile.models.includes(agentModel||models[0]||''))??profiles.find(profile=>profile.models.includes(agentModel||models[0]||''))
        const workspace=await window.api.chat.workspace()
        if (sessionKey !== 'cspaper:paper-session:' + workspace.workspaceId + ':work') throw new Error('文库已切换，请返回任务所属文库')
        const conversation=(task?.conversationId?await window.api.chat.getConversation(task.conversationId):null)??await window.api.chat.createConversation({title:g.slice(0,120),mode:'act',entry:'work'})
        const model=agentModel||models[0]||''
        if(draftProject) {
          const existing = draftTask ? (await window.api.tasksList(draftProject)).find(t=>t.id===draftTask) : null
          if(draftTask && !existing)throw new Error('项目任务已移动或删除，请重新选择')
          const input = existing ? taskInputOf(existing) : {projectId:draftProject,title:g.slice(0,240),notes:'',status:'todo' as const,priority:'medium' as const,dueDate:null,paperId:selectedPaperIds[0]??null}
          await window.api.projectPapersAdd(draftProject,selectedPaperIds)
          const linked=await window.api.tasksSave({...input,conversationId:conversation.id},existing?.id)
          setDraftTask(linked.id); notifyTasksChanged()
        }
        const context:import('../../shared/context').ContextRef[] = [
          ...selectedPaperIds.map(paperId=>({kind:'paper' as const,workspaceId:workspace.workspaceId,paperId})),
          ...selections.map(ref=>({...ref,kind:'selection' as const,workspaceId:workspace.workspaceId}))
        ]
        const submitted=await chatStore.send({conversationId:conversation.id,clientMessageId:'work-'+crypto.randomUUID(),parentMessageId:conversation.activeLeafMessageId,text:g,context,skills:selectedSkills,mode:'act',promptKind:options?.planOnly?'plan':'ask',permission:options?.planOnly?'readonly':options?.permission??perm,modelBindingId:`${activeProfile?.id??'profile-1'}:${model}`,reasoning:thinking})
        setNav('tasks');await loadChatTask(conversation.id);refreshChatConversations()
        if(!submitted?.run?.id)setErr('统一任务启动失败')
        else setGoal(current=>current.trim()===g?'':current)
      } catch(error){setErr(friendlyRunError({message:String(error).replace(/^Error:\s*/,'')}));setErrNeedsSettings(needsSettings({message:String(error)}))}
      finally{setBusy(false)}
    })()
  }
  launchRef.current = launch

  const flash = (msg: string): void => {
    setNotice(msg)
    window.setTimeout(() => setNotice(''), 2600)
  }

  /** 斜杠命令执行：返回 true 表示已消费（不作为任务发送） */
  const execSlash = (raw: string): boolean => {
    const p = parseSlash(raw)
    if (!p) return false
    const { name, args } = p
    if (name === 'plan' || name === 'auto') {
      if (!args) {
        flash('用法：/' + name + ' 目标描述（如 /plan 调研固态电池热管理）')
        return true
      }
      if(name==='auto') { setPerm('auto'); localStorage.setItem('wb.perm','auto') }
      setGoal('')
      launch(args,name==='plan'?{planOnly:true}:{permission:'auto'})
      return true
    }
    if (name === 'goal') {
      if (!args) {
        // 无参清除目标
        goalSaveRef.current=window.api.saveSettings({ agentGoal: '' })
        void goalSaveRef.current.then(()=>flash('已清除研究目标')).catch(error=>{setGoalLong(goalLong);setErr(`目标保存失败：${String(error)}`)})
        setGoalLong('')
        return true
      }
      goalSaveRef.current=window.api.saveSettings({ agentGoal: args })
      void goalSaveRef.current.then(()=>flash('研究目标已保存，并会作为后续 Work 任务的背景')).catch(error=>{setGoalLong(goalLong);setErr(`目标保存失败：${String(error)}`)})
      setGoalLong(args)
      setGoal('')
      return true
    }
    if (name === 'model') {
      const hit = models.find((m) => m.toLowerCase().includes((args || '').toLowerCase()))
      if (!hit) {
        flash(args ? `没有匹配「${args}」的模型，可用：${models.join('、')}` : '用法：/model 关键词（如 /model glm）')
        return true
      }
      setAgentModel(hit)
      flash('本次任务的模型：' + hit)
      setGoal('')
      return true
    }
    if (name === 'deep') {
      const lv = DEEP_ALIAS[(args || '').toLowerCase()]
      if (!lv) {
        flash('用法：/deep low|mid|high|default（模型推理强度）')
        return true
      }
      setThinking(lv)
      flash(`本次任务的推理强度：${lv}`)
      setGoal('')
      return true
    }
    if (name === 'tpl') {
      const label = TPL_ALIASES[args] ?? args
      const tp = TEMPLATES.find((t) => t.label === label)
      if (!tp) {
        flash('可用模板：' + TEMPLATES.map((t) => t.label).join(' / '))
        return true
      }
      setGoal(tp.goal)
      inputRef.current?.focus()
      flash('已套用模板「' + tp.label + '」，补充目标后回车发送')
      return true
    }
    if (name === 'new') {
      setSelId(null)
      setTask(null)
      setNav('tasks')
      setGoal('')
      setTimeout(() => inputRef.current?.focus(), 30)
      return true
    }
    if (name === 'projects') { setNav('projects'); setGoal(''); return true }
    if (name === 'today') { setNav('today'); setGoal(''); return true }
    if (name === 'calendar') { setNav('calendar'); setGoal(''); return true }
    if (name === 'skills') { setNav('skills'); setGoal(''); return true }
    if (name === 'mcp') { setNav('mcp'); setGoal(''); return true }
    if (name === 'cron') { setNav('auto'); setGoal(''); return true }
    if (name === 'help') {
      flash(SLASH_CMDS.map((c) => `/${c.name}${c.args ? ' <' + c.args + '>' : ''}`).join('　'))
      return true
    }
    return false
  }

  // 研究台 / 命令面板发来的打开请求：定位项目，或直接载入某条 Work 会话
  const loadChatTaskRef = useRef(loadChatTask)
  loadChatTaskRef.current = loadChatTask
  useEffect(() => {
    const onProjects = (event: Event): void => {
      const projectId = (event as CustomEvent<{ projectId?: number }>).detail?.projectId
      setFocusProjectId(Number.isInteger(projectId) ? Number(projectId) : null)
      setNav('projects')
    }
    const onConversation = (event: Event): void => {
      const conversationId = (event as CustomEvent<{ conversationId?: string }>).detail?.conversationId
      if (conversationId) { setNav('tasks'); void loadChatTaskRef.current(conversationId) }
    }
    const onCalendar=():void=>setNav('calendar')
    const onDraft=(event:Event):void=>{
      const action=(event as CustomEvent<WorkspaceAction>).detail
      if(action.kind!=='work-draft')return
      selectedConversation.current=null
      setNav('tasks'); setSelId(null); setTask(null); setDraftTask(0)
      if (taskRef.current) {setSelectedPaperIds([]);setSelections([]);setGoal('');setDraftProject(0)}
      setSelectedPaperIds(ids=>[...new Set([...ids,...action.paperIds])])
      setSelections(previous=>[...new Map([...previous,...action.selections??[]].map(ref=>[JSON.stringify(ref),ref])).values()])
      setTimeout(()=>inputRef.current?.focus(),30)
    }
    window.addEventListener('cspaper:open-calendar',onCalendar)
    window.addEventListener(WORKSPACE_ACTION,onDraft)
    window.addEventListener(OPEN_PROJECTS_EVENT, onProjects)
    window.addEventListener(OPEN_WORK_CONVERSATION_EVENT, onConversation)
    return () => { window.removeEventListener('cspaper:open-calendar',onCalendar); window.removeEventListener(WORKSPACE_ACTION,onDraft); window.removeEventListener(OPEN_PROJECTS_EVENT, onProjects); window.removeEventListener(OPEN_WORK_CONVERSATION_EVENT, onConversation) }
  }, [])

  const submit = (): void => {
    const g = goal.trim()
    if (!g || busy) return
    // 斜杠命令：本地执行，不建任务
    if (isCommandInput(g) && execSlash(g)) {
      setPop('')
      return
    }
    setPop('')
    if(task?.status==='running'&&!task.conversationId){
      queueRef.current=[...queueRef.current,g];setQueue(queueRef.current)
      return
    }
    launch(g)
  }
  const runTask = async (): Promise<void> => {
    if (!selId || !editPlan) return
    setBusy(true)
    try {
      await window.api.agentUpdatePlan(selId, editPlan)
      const started=await window.api.agentRun(selId)
      if(started.conversationId)await loadChatTask(started.conversationId)
      else loadTask(selId)
    } finally {
      setBusy(false)
    }
  }
  const cancelTask = async (): Promise<void> => {
    if (!selId) return
    if(task?.runId){await window.api.chat.cancelRun(task.runId);await loadChatTask(selId);return}
    await window.api.agentCancel(selId)
    loadTask(selId)
  }
  const openArtifact = (a: NonNullable<AgentEvent['artifact']>): void => {
    if (a.paperId) {
      const p = papers.find((x) => x.id === a.paperId)
      if (p) return onOpenPaper(p)
    }
    if (a.slug) {
      const p = papers.find((x) => x.slug === a.slug)
      if (p) return onOpenPaper(p)
    }
    if (a.kind === 'table') return onOpenCompare()
    if (a.kind === 'note') return onOpenNotes()
    // 新导入的文献可能还不在旧 papers 里：给可见反馈而不是静默无效
    setNotice('该文献刚导入、列表尚未刷新——切到 Paper 模式即可看到')
    window.setTimeout(() => setNotice(''), 2600)
  }
  const reportMd = (): string => {
    if (!task) return ''
    return [
      '# CSPAPER 任务报告', '',
      `- **目标：** ${task.goal}`,
      `- **状态：** ${STATUS_META[task.status]?.label ?? task.status}`,
      `- **时间：** ${task.createdAt}`, '',
      '## 执行计划',
      ...task.plan.map((p, i) => `${i + 1}. [${p.tool}] ${p.purpose}`), '',
      '## 执行记录',
      ...task.events
        .filter((e) => e.kind === 'step' || e.kind === 'artifact')
        .map((e) => `- ${e.kind === 'artifact' ? '产物' : '工具'} ${e.tool ?? ''} ${e.text ?? ''}${e.ms != null ? `（${e.ms}ms）` : ''}`), '',
      '## 总结',
      task.answer || '（无）'
    ].join('\n')
  }
  const exportReport = (): void => {
    if (!task) return
    const blob = new Blob([reportMd()], { type: 'text/markdown' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `CSPAPER-任务报告-${task.id}.md`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }
  const copyReport = (): void => {
    if (!task) return
    void navigator.clipboard.writeText(task.answer || reportMd())
      .then(() => {
        setCopied(true)
        flash('结果已复制到剪贴板')
        window.setTimeout(() => setCopied(false), 1800)
      })
      .catch(error => flash(`复制失败：${String(error).slice(0,90)}`))
  }
  const removeConversation = async (id: string): Promise<void> => {
    if (task?.conversationId === id && (task.status === 'running' || task.status === 'awaiting-confirm')) {
      flash('任务仍在执行，请先停止再删除会话')
      return
    }
    const ok = await dialog.confirm({
      title: '删除这个会话？',
      message: '将永久删除消息、运行记录、来源、产物记录和关联旧任务；不会删除已写入文献库的笔记、对比表或文献文件。',
      okText: '永久删除',
      danger: true
    })
    if (!ok) return
    try {
      await chatStore.deleteConversation(id)
      refreshTasks()
      if (selId === id) {
        setSelId(null)
        setTaskBoth(null)
        setEditPlan(null)
      }
      flash('会话已删除')
    } catch (error) {
      flash(String(error).replace(/^Error: /, '').slice(0,160))
    }
  }
  const removeLegacyTask = async (id: string): Promise<void> => {
    const summary = tasks.find(item => item.id === id)
    if (!summary) return
    if (summary.status === 'running') {
      flash('任务仍在执行，请先停止再删除')
      return
    }
    const ok = await dialog.confirm({
      title: '删除旧任务记录？',
      message: '将删除这条兼容任务及其计划、事件和总结；不会删除已写入文献库的产物。',
      okText: '删除任务',
      danger: true
    })
    if (!ok) return
    try {
      await window.api.agentTaskDelete(id)
      if (selId === id) {
        setSelId(null)
        setTaskBoth(null)
        setEditPlan(null)
      }
      refreshTasks()
      flash('任务记录已删除')
    } catch (error) {
      flash(String(error).replace(/^Error: /, '').slice(0,160))
    }
  }
  const scrollBottom = (): void => {
    const el = scrollRef.current
    if (el) {
      autoScroll.current = true
      el.scrollTop = el.scrollHeight
    }
  }

  const grouped = useMemo(() => {
    const f = filter.trim().toLowerCase()
    const groups = new Map<string, TaskSummary[]>()
    for (const t of tasks) {
      // 已挂接到统一会话的旧任务只保留会话入口，避免同一任务在左栏出现两份。
      if (t.conversationId) continue
      if (f && !t.goal.toLowerCase().includes(f)) continue
      const g = dateGroupOf(t.createdAt)
      const arr = groups.get(g) ?? []
      arr.push(t)
      groups.set(g, arr)
    }
    return [...groups.entries()]
  }, [tasks, filter])
  const progress = useMemo(() => (task ? planProgress(task.plan, task.events) : []), [task])
  const doneCount = progress.filter((p) => p.done).length
  const running = task?.status === 'running' || (!!task?.conversationId && task.status === 'awaiting-confirm')
  const worked = task ? workedMsOf(task, Date.now()) : 0
  const currentRun=task?.conversationId?chatState.views[task.conversationId]?.run??null:null
  const interrupted=currentRun?.status==='interrupted'
  const continueTask=async():Promise<void>=>{
    if(task?.runId&&interrupted){
      try{
        await window.api.chat.resumeRun(task.runId)
        await loadChatTask(task.conversationId!)
        flash('已从中断处继续执行')
      }catch(error){flash(String(error).replace(/^Error: /,'').slice(0,160))}
      return
    }
    inputRef.current?.focus()
    flash('输入框已聚焦，可直接继续追问')
  }

  // The shell hides this pane while Paper is active, preserving review scroll and selection.

  return (
    <DockLayout group="work-shell" className="wb-host" paired divider={sidebarCollapsed?null:<ResizeHandle id="work-navigation" label="Work 侧栏宽度" width={workWidth||(window.innerWidth<=1180?184:264)} min={158} max={420} defaultWidth={264} storageKey={workWidthKey} edge="right" onWidthChange={setWorkWidth}/>}>
      {/* ---------- 左栏（ZCode 式） ---------- */}
      <aside data-panel="navigation" data-label="Work 导航" style={workWidth&&!sidebarCollapsed?{width:workWidth}:undefined} className={sidebarCollapsed ? 'wb-side wb-side-collapsed' : 'wb-side'} aria-label="Work 侧栏">
        <div className="wb-brand">
          <BrandIcon className="brand-icon-sm wb-brand-mark" />
          <span className="wb-brand-name">CSPAPER</span>
          <button className="wb-icon-btn wb-side-toggle" type="button"
            title={sidebarCollapsed ? '展开 Work 侧栏' : '收起 Work 侧栏'}
            aria-pressed={sidebarCollapsed} onClick={() => setSidebarCollapsed(value => !value)}><Icon.Sidebar size={16} /></button>
        </div>
        <nav className="wb-nav" aria-label="Work 导航">
          <button
            className="wb-nav-item"
            title="新建任务"
            onClick={newDraft}
          >
            <span className="wb-nav-icon">{<Icon.Plus />}</span>
            <span className="wb-nav-label">新建任务</span>
            <span className="wb-nav-hint">Ctrl+N</span>
          </button>
          <button className={`wb-nav-item ${searchOpen ? 'on' : ''}`} title="搜索任务" onClick={() => {
            setSidebarCollapsed(false)
            if (!searchOpen || sidebarCollapsed || nav !== 'tasks') { setNav('tasks'); setSearchOpen(true) }
            else setSearchOpen(false)
          }}>
            <span className="wb-nav-icon">{<Icon.Search />}</span>
            <span className="wb-nav-label">搜索</span>
          </button>
          <button className={`wb-nav-item ${nav === 'today' ? 'on' : ''}`} title="今日" aria-current={nav === 'today' ? 'page' : undefined} onClick={() => setNav('today')}>
            <span className="wb-nav-icon"><Icon.Calendar /></span><span className="wb-nav-label">今日</span>
          </button>
          <button className={`wb-nav-item ${nav === 'projects' ? 'on' : ''}`} title="项目" aria-current={nav === 'projects' ? 'page' : undefined} onClick={() => setNav('projects')}>
            <span className="wb-nav-icon">{<Icon.Folder />}</span><span className="wb-nav-label">项目</span>
          </button>
          <button className={`wb-nav-item ${nav === 'auto' ? 'on' : ''}`} title="自动化" aria-current={nav === 'auto' ? 'page' : undefined} onClick={() => setNav('auto')}>
            <span className="wb-nav-icon">{<Icon.Clock />}</span>
            <span className="wb-nav-label">自动化</span>
          </button>
          <button className={`wb-nav-item ${nav === 'skills' ? 'on' : ''}`} title="技能" aria-current={nav === 'skills' ? 'page' : undefined} onClick={() => setNav('skills')}>
            <span className="wb-nav-icon">{<Icon.Target />}</span>
            <span className="wb-nav-label">技能</span>
          </button>
          <button className={`wb-nav-item ${nav === 'calendar' ? 'on' : ''}`} title="科研日历" aria-current={nav === 'calendar' ? 'page' : undefined} onClick={() => setNav('calendar')}>
            <span className="wb-nav-icon"><Icon.Calendar /></span><span className="wb-nav-label">科研日历</span>
          </button>
          <button className={`wb-nav-item ${nav === 'mcp' ? 'on' : ''}`} title="插件 · MCP" aria-current={nav === 'mcp' ? 'page' : undefined} onClick={() => setNav('mcp')}>
            <span className="wb-nav-icon">{<Icon.Grid />}</span>
            <span className="wb-nav-label">插件 · MCP</span>
          </button>
        </nav>
        {searchOpen && !sidebarCollapsed && (
          <div className="wb-side-search">
            <input
              autoFocus
              value={filter}
              placeholder="搜索任务…"
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setSearchOpen(false)}
            />
          </div>
        )}
        <div className="wb-side-sep" />
        <div className="wb-history">
           {nav==='tasks'&&<div className="wb-task-tools">
             <select aria-label="任务分组方式" value={taskView} onChange={(e)=>{setTaskView(e.target.value as typeof taskView);localStorage.setItem('wb.taskView',e.target.value)}}><option value="recent">最近</option><option value="project">按项目</option><option value="status">按状态</option></select>
             {taskView==='status'&&<select aria-label="状态筛选" value={statusFilter} onChange={(e)=>setStatusFilter(e.target.value as typeof statusFilter)}><option value="all">全部状态</option><option value="running">进行中</option><option value="attention">待确认</option><option value="done">已完成</option><option value="failed">失败</option></select>}
           </div>}
           {nav==='tasks'&&visibleConversations.length>0&&(taskView==='project'?projectGroups:([['最近任务',visibleConversations]] as Array<[string,typeof chatConversations]>)).map(([groupName,list])=>(
             <div key={groupName}>
               <div className="wb-group">{groupName}{taskView==='project'?` · ${list.length}`:''}</div>
               {list.map(conversation=>(
                 <div key={conversation.id} className={`wb-hist-row ${selId===conversation.id?'on':''} ${pins.includes(conversation.id)?'pinned':''}`} data-conversation-id={conversation.id}>
                   <button className="wb-row-action pin" aria-label={`置顶任务：${conversation.title||'科研任务'}`} title={pins.includes(conversation.id)?'取消置顶':'置顶'} aria-pressed={pins.includes(conversation.id)} onClick={()=>togglePin(conversation.id)}><Icon.Pin size={11}/></button>
                   <button className="wb-hist" title={conversation.title} onClick={()=>void openConversation(conversation.id)}>
                     {chatState.views[conversation.id]?.run && !['completed','failed','partial','cancelled','interrupted'].includes(chatState.views[conversation.id].run!.status) && <span className={`wb-hist-dot ${chatState.views[conversation.id].run!.status==='awaiting_approval'?'awaiting-confirm':'running'}`} />}
                     <span className="wb-hist-goal ellipsis">{conversation.title||'科研任务'}</span>
                     <span className="wb-hist-time">{relTime(conversation.createdAt)}</span>
                   </button>
                   <button className="wb-row-action" aria-label={`重命名任务：${conversation.title||'科研任务'}`} title="重命名" onClick={()=>void renameTask(conversation.id,conversation.title||'科研任务')}><Icon.Edit size={11}/></button>
                   <button className="wb-row-action danger" aria-label={`删除会话：${conversation.title||'科研任务'}`} title="永久删除会话" onClick={()=>void removeConversation(conversation.id)}>×</button>
                 </div>
               ))}
             </div>
           ))}          {nav === 'tasks' &&
            grouped.map(([g, list]) => (
              <div key={g}>
                <div className="wb-group">{g}</div>
                {list.map((t) => (
                  <div
                    key={t.id}
                    className={`wb-hist-row ${selId === t.id ? 'on' : ''}`}
                  >
                    <button
                      className="wb-hist"
                      title={t.goal}
                      onClick={() => {
                        setSelId(t.id)
                        loadTask(t.id)
                      }}
                    >
                      <span className={`wb-hist-dot ${t.status}`} />
                      <span className="wb-hist-goal ellipsis">{t.goal}</span>
                      <span className="wb-hist-time">{relTime(t.createdAt)}</span>
                    </button>
                    <button className="wb-row-action danger" aria-label={`删除任务：${t.goal}`} title="删除旧任务记录" onClick={() => void removeLegacyTask(t.id)}>×</button>
                  </div>
                ))}
              </div>
            ))}
          {nav === 'tasks' && grouped.length === 0 && visibleConversations.length === 0 && <div className="wb-dim" style={{ padding: '8px 10px' }}>{filter ? '没有匹配的任务' : '还没有任务，从「新建任务」开始'}</div>}
        </div>
        <div className="wb-side-foot">
          <div className="wb-user">
            <span className="wb-avatar">Z</span>
            <span className="wb-user-name">本地研究者</span>
            <span className="wb-user-badge">本地</span>
            <span style={{ flex: 1 }} />
            <button className="wb-icon-btn" title="设置" onClick={onOpenSettings}>
              {<Icon.Gear />}
            </button>
          </div>
        </div>
      </aside>

      {/* ---------- 中央 ---------- */}
      <div data-panel="execution" data-label="研究工作区" className="wb-center">
        {nav !== 'tasks' ? (
          <div className="wb-pane-full">
            {nav === 'skills' && <SkillsPane skills={skills} selected={selectedSkills} onToggle={toggleSkill} onRefresh={refreshSkills} onUse={()=>{setNav('tasks');setTimeout(()=>inputRef.current?.focus(),30)}} />}
            {nav === 'projects' && <ProjectsPane papers={papers} focusProjectId={focusProjectId} onSelectProject={setFocusProjectId} onOpenPaper={onOpenPaper} onDraftTask={item => { newDraft(); setDraftProject(item.projectId); setDraftTask(item.id); setSelectedPaperIds(item.paperId?[item.paperId]:[]); if (item.conversationId) void loadChatTask(item.conversationId); else { setSelId(null); setTask(null) } setGoal(`请协助处理项目任务「${item.title}」。${item.notes ? ' 说明：' + item.notes : ''}${item.dueDate ? ' 截止：' + item.dueDate : ''}`); setTimeout(() => inputRef.current?.focus(), 30) }} />}
            {nav === 'auto' && <AutoPane />}
            {nav === 'mcp' && <McpPane />}
            {nav === 'today' && <TodayPane onConversation={id=>void openConversation(id)} onOpenCalendar={()=>setNav('calendar')} onNewTask={newDraft} onStartTask={item=>{setNav('tasks');if(item.conversationId)void loadChatTask(item.conversationId);else{setSelId(null);setTask(null)}setGoal(`请协助处理这条科研日程：${item.title}。日期：${item.occurrenceDate}。${item.notes?' 补充说明：'+item.notes:''}`);setTimeout(()=>inputRef.current?.focus(),30)}} onOpenProjects={projectId=>{setFocusProjectId(projectId??null);setNav('projects')}} />}
            {nav === 'calendar' && <CalendarPane conversationId={task?.conversationId??null} onOpenConversation={id=>{setNav('tasks');void loadChatTask(id)}} onStartTask={item=>{setNav('tasks');if(item.conversationId)void loadChatTask(item.conversationId);else{setSelId(null);setTask(null)}setGoal(`请协助处理这条科研日程：${item.title}。日期：${item.date}。${item.notes?' 补充说明：'+item.notes:''}`);setTimeout(()=>inputRef.current?.focus(),30)}}/>}
          </div>
        ) : task ? (
          <div className={`wb-run-view ${wide ? 'wide' : ''}`}>
            <div className="wb-run-head">
              <div className="wb-run-title">
                <span className={`wb-status-pill ${task.status}`}>
                  {running && <i className="wb-spin" />}
                  {STATUS_META[task.status]?.label}
                </span>
                <span className="wb-run-goal ellipsis" title={task.goal}>{summarizeTaskTitle(task.goal,32)}</span>
                <span className="wb-run-elapsed">{running?`已用时 ${fmtWorked(worked)}`:task.status==='error'||task.status==='cancelled'?'未完成':`用时 ${fmtWorked(worked)}`}</span>
              </div>
              <div className="wb-run-actions" aria-label="任务操作">
                <button className="wb-action" title={wide?'恢复标准阅读宽度':'加宽任务正文，适合长表格和代码'} onClick={() => setWide((v) => !v)}>
                  <Icon.Expand size={12} /> {wide?'标准宽度':'宽屏阅读'}
                </button>
                <div className="wb-more">
                  {moreOpen&&<div className="wb-pop-mask" onClick={()=>setMoreOpen(false)}/>}
                  <button className="wb-action" aria-haspopup="menu" aria-expanded={moreOpen} onClick={()=>setMoreOpen(v=>!v)}>更多 <span className="wb-pill-caret">▾</span></button>
                  {moreOpen&&<div className="wb-pop wb-pop-more" role="menu">
                    <button className="wb-pop-item" role="menuitem" onClick={()=>{setMoreOpen(false);copyReport()}}><Icon.Copy size={12}/> 复制结果</button>
                    <button className="wb-pop-item" role="menuitem" onClick={()=>{setMoreOpen(false);exportReport()}}><Icon.Save size={12}/> 导出 Markdown</button>
                    {!running&&<button className="wb-pop-item danger" role="menuitem" onClick={()=>{setMoreOpen(false);void (task.conversationId?removeConversation(task.conversationId):removeLegacyTask(task.id))}}>删除{task.conversationId?'会话':'任务'}</button>}
                  </div>}
                </div>
                {running ? (
                  <button className="wb-mini danger" onClick={() => void cancelTask()}>
                    <Icon.Stop size={12} /> 停止任务
                  </button>
                ) : (
                  <button className="wb-run" title={interrupted?'从保存的工具结果继续执行':'聚焦输入框，继续当前任务'} onClick={() => void continueTask()}>
                    <Icon.Doc size={12} /> {interrupted?'中断续跑':'继续任务'}
                  </button>
                )}
              </div>
            </div>
            {(() => {
              const arts = task.events.filter((e) => e.kind === 'artifact' && e.artifact)
              const seen = new Set<string>()
              const uniq = arts.filter((e) => {
                const k = `${e.artifact!.kind}:${e.artifact!.paperId ?? e.artifact!.tableId ?? e.artifact!.slug}`
                if (seen.has(k)) return false
                seen.add(k)
                return true
              })
              if (uniq.length === 0) return null
              return (
                <div className="wb-arts">
                  <span className="wb-arts-label">产物 {uniq.length}</span>
                  {uniq.map((e, i) => (
                    <button key={i} className="wb-chip on" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }} onClick={() => e.artifact && openArtifact(e.artifact)}>
                      {e.artifact!.kind === 'note' ? '笔记' : e.artifact!.kind === 'table' ? '对比表' : e.artifact!.kind === 'synthesis' ? '综述' : e.artifact!.kind === 'paper' ? '文献' : '产物'} · {e.artifact!.title.slice(0, 22)}
                    </button>
                  ))}
                </div>
              )
            })()}
            {goalLong && <div className="wb-goal-context" title={goalLong}><Icon.Target size={14}/><span>研究目标</span><strong className="ellipsis">{goalLong}</strong><small>作为任务背景</small></div>}
            {task.conversationId ? <TaskChatWorkspace conversationId={task.conversationId}/> : <div
              className="wb-scroll"
              ref={scrollRef}
              onScroll={(e) => {
                const el = e.currentTarget
                const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40
                autoScroll.current = bottom
                setAtBottom(bottom)
              }}
            >
              <div className={`wb-doc ${wide ? 'wide' : ''}`}>
                {/* 用户消息气泡（右对齐，ZCode 式） */}
                <div className="wb-user-msg">{task.goal}</div>

                {/* 「已工作 X 分 X 秒」折叠条 */}
                {(progress.length > 0 || task.events.some((e) => e.kind === 'step')) && (
                  <>
                    <button className="wb-worked" onClick={() => setWorkOpen((v) => !v)}>
                      {running ? <i className="wb-spin-inline" /> : <span className="wb-worked-ck">{doneCount === progress.length && progress.length > 0 ? '✓' : '·'}</span>}
                      已工作 {fmtWorked(worked)}
                      {progress.length > 0 && (
                        <span className="wb-worked-n">
                          {doneCount}/{progress.length} 步
                        </span>
                      )}
                      <span className={`wb-chev ${workOpen ? 'open' : ''}`}>{<Icon.ChevronR />}</span>
                    </button>
                    {workOpen && progress.length > 0 && (
                      <div className="wb-plan-list">
                        {progress.map((p, i) => (
                          <div key={i} className={`wb-plan-step ${p.done ? 'done' : ''}`}>
                            <i>{p.done ? '✓' : i + 1}</i>
                            <span className="ellipsis">{p.step.purpose || p.step.tool}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {/* 待确认计划卡（可编辑每步说明） */}
                {task.status === 'awaiting-confirm' && editPlan && (
                  <div className="wb-confirm-card">
                    <div className="wb-confirm-title">执行计划 · {editPlan.length} 步（说明可编辑）</div>
                    {editPlan.map((p, i) => (
                      <div key={i} className="wb-confirm-row">
                        <span className="wb-tool-chip">{TOOL_LABEL[p.tool] ?? p.tool}</span>
                        <input
                          value={p.purpose}
                          onChange={(e) => {
                            const arr = editPlan.map((x, j) => (j === i ? { ...x, purpose: e.target.value } : x))
                            setEditPlan(arr)
                          }}
                        />
                      </div>
                    ))}
                    <div className="wb-confirm-foot">
                      <button className="wb-run" disabled={busy} onClick={() => void runTask()}>
                        确认并执行
                      </button>
                    </div>
                  </div>
                )}

                {/* 事件文档流 */}
                {task.events
                  .filter((e) => e.kind !== 'plan')
                  .map((ev, i) => {
                    if (ev.kind === 'approval') {
                      return (
                        <div key={i} className="wb-card" style={{margin:'10px 0',padding:'12px'}}>
                          <div className="wb-card-title">需要确认：{TOOL_LABEL[ev.tool ?? ''] ?? ev.tool ?? '工具'}</div>
                          <div className="wb-card-body">{ev.impact || ev.text || '该工具会修改平台数据。'}</div>
                          <div style={{display:'flex',gap:8,marginTop:8}}>
                            <button className="wb-run" onClick={()=>{if(ev.toolCallId)void window.api.chat.approveTool(ev.toolCallId,true)}}>批准执行</button>
                            <button className="wb-mini" title="本任务内后续同类工具不再逐次确认" onClick={()=>{if(ev.toolCallId)void window.api.chat.approveTool(ev.toolCallId,true,true)}}>本任务内允许</button>
                            <button className="wb-mini danger" onClick={()=>{if(ev.toolCallId)void window.api.chat.approveTool(ev.toolCallId,false)}}>拒绝</button>
                          </div>
                        </div>
                      )
                    }
                    if (ev.kind === 'status') {
                      // 过程状态只在执行中显示转圈；任务结束后收起（ZCode 式只留结果不留过程噪音）
                      if (task.status !== 'running') return null
                      return (
                        <div key={i} className="wb-ev-status">
                          <i className="wb-spin-inline" />
                          <span>{ev.text}</span>
                        </div>
                      )
                    }
                    if (ev.kind === 'text') {
                      // 完成后：最后一步的流式文本块与「执行总结」重复，隐藏之（中间步骤的文本块保留）
                      const txt = (ev.text ?? '').trim()
                      if (task.status === 'done' && task.answer && (ev.sid ?? 0) >= 100000 && (task.answer.includes(txt) || txt.includes(task.answer.trim()))) return null
                      return (
                        <div key={i} className="wb-doc-text">
                          {ev.text}
                        </div>
                      )
                    }
                    if (ev.kind === 'artifact') {
                      return (
                        <button key={i} className="wb-artifact" onClick={() => ev.artifact && openArtifact(ev.artifact)}>
                          {<Icon.Package />}
                          {ev.artifact?.title || '产物'} · 在文献库中查看
                          <span className="wb-chev">{<Icon.ChevronR />}</span>
                        </button>
                      )
                    }
                    if (ev.kind === 'step') {
                      const label = TOOL_LABEL[ev.tool ?? ''] ?? ev.tool ?? '工具'
                      const open = openStep === i
                      return (
                        <div key={i} className={`wb-tool-row ${ev.ok === false ? 'fail' : ''}`} onClick={() => setOpenStep(open ? null : i)}>
                          <div className="wb-tool-line">
                            <span className={`wb-tool-state ${ev.ok === false ? 'bad' : ''}`}>{ev.ok === false ? '✕' : '✓'}</span>
                            <span className="wb-tool-chip">{label}</span>
                            <span className="wb-tool-sum ellipsis">{(ev.text ?? '').split(' → ')[0]}</span>
                            {ev.ms != null && <span className="wb-tool-ms">{ev.ms >= 1000 ? `${(ev.ms / 1000).toFixed(1)}s` : `${ev.ms}ms`}</span>}
                            <span className={`wb-chev ${open ? 'open' : ''}`}>{<Icon.ChevronR />}</span>
                          </div>
                          {open && <div className="wb-tool-detail">{ev.args!==undefined&&<pre className="wb-tool-args">{JSON.stringify(ev.args)}</pre>}{ev.text&&<div>{ev.text}</div>}{!ev.text&&<div className="wb-dim">执行中…</div>}</div>}
                        </div>
                      )
                    }
                    if (ev.kind === 'done') return null
                    return (
                      <div key={i} className={`wb-ev-final ${ev.kind}`}>
                        {ev.text || (ev.kind === 'error' ? '任务出错' : '任务已中止')}
                      </div>
                    )
                  })}
                {running && (
                  <div className="wb-ev-status">
                    <i className="wb-spin-inline" />
                    <span>执行中…</span>
                  </div>
                )}

                {/* 执行总结（文档流收尾） */}
                {task.answer && task.status === 'done' && (
                  <div className="wb-final">
                    <div className="wb-final-label"><Icon.Sparkle size={12} /> 执行总结</div>
                    <div className="wb-final-body">{task.answer}</div>
                  </div>
                )}
              </div>
            </div>
            }
            {!task.conversationId && !atBottom && (
              <button className="wb-jump" title="回到底部" onClick={scrollBottom}>
                {<Icon.ArrowD />}
                    </button>
            )}

          </div>
        ) : (
          <div className="wb-center-empty">
            <div className="wb-hero">
              <h1 className="wb-hero-text">新建研究任务</h1>
              <div className="wb-hero-sub">描述目标，再选择需要的文献或研究项目。</div>
              {goalLong && <div className="wb-hero-goal"><Icon.Target size={12} /> 研究目标（作为任务背景）：{goalLong}</div>}
              <div className="wb-suggest">
                {chatConversations[0]&&<button className="wb-suggest-card" onClick={()=>void loadChatTask(chatConversations[0].id)}><b><Icon.History size={12}/> 继续上次</b><span className="ellipsis">{chatConversations[0].title}</span></button>}
                {skills.length>0&&<button className="wb-suggest-card" onClick={()=>{refreshSkills();setPop('skill')}}><b><Icon.Target size={12}/> 常用技能</b><span className="ellipsis">{skills.slice(0,3).map(s=>s.name).join(' · ')}</span></button>}
                {todayDue.length>0&&<button className="wb-suggest-card" onClick={()=>setNav('projects')}><b><Icon.Calendar size={12}/> 今天到期 · {todayDue.length}</b><span className="ellipsis">{todayDue[0].title}</span></button>}
                {activePaperId&&<button className="wb-suggest-card" onClick={()=>{setSelectedPaperIds(ids=>ids.includes(activePaperId)?ids:[...ids,activePaperId]);inputRef.current?.focus()}}><b><Icon.Doc size={12}/> 带入正在阅读的文献</b><span className="ellipsis">{papers.find(p=>p.id===activePaperId)?.title}</span></button>}
              </div>

            </div>
          </div>
        )}

        {/* ---------- 底部合成器（ZCode 式） ---------- */}
        <div className={`wb-composer ${nav !== 'tasks' ? 'ws-hidden' : ''}`}>
          {(queue.length > 0 || queuedChatRuns.length > 0) && (
            <div className="wb-queue">
              {[...queue.map(text=>({id:null as string|null,text})),...queuedChatRuns].map((item,i)=>
                <div key={item.id??`local-${i}-${item.text}`} className="wb-queue-item" title={item.text}>
                  <i className="wb-spin-inline" />
                  <span className="ellipsis">排队：{item.text}</span>
                  <button
                    className="wb-icon-btn"
                    title="取消排队"
                    aria-label="取消排队"
                    onClick={() => {
                      if(item.id) {
                        void window.api.chat.cancelRun(item.id,'用户取消排队').then(()=>loadChatTask(task!.conversationId!)).catch(error=>setErr(String(error)))
                        return
                      }
                      queueRef.current=queueRef.current.filter((_,j)=>j!==i)
                      setQueue(queueRef.current)
                    }}
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>
          )}
          {selections.map((selection,index)=><div className="wb-draft-quote" key={index}><span>第 {selection.page} 页 · {papers.find(p=>p.id===selection.paperId)?.title}</span><q>{selection.text}</q><button className="wb-mini" onClick={()=>setSelections(items=>items.filter((_,i)=>i!==index))}>移除</button></div>)}
          {notice && <div className="wb-notice">{notice}</div>}
          {isCommandInput(goal) && !goal.includes(' ') && filterSlash(goal).length > 0 && (
            <div className="wb-slash">
              {filterSlash(goal).map((c: SlashCmd, i: number) => (
                <button
                  key={c.name}
                  className={`wb-slash-item ${i === Math.min(slashSel, filterSlash(goal).length - 1) ? 'on' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    if (c.args) setGoal('/' + c.name + ' ')
                    else {
                      setGoal('/' + c.name)
                      submit()
                    }
                    inputRef.current?.focus()
                  }}
                >
                  <b>/{c.name}</b>
                  {c.args ? <span className="wb-slash-args">{'<' + c.args + '>'}</span> : null}
                  <span className="wb-slash-desc">{c.desc}</span>
                  <span className="wb-slash-group">{c.group}</span>
                    </button>
              ))}
            </div>
          )}
          <div className="wb-compose-card">
            <textarea
              ref={inputRef}
              className="wb-compose-input"
              value={goal}
              rows={2}
              placeholder={running ? '输入后续要求，将在当前任务结束后执行…' : '描述你的研究任务…'}
              onChange={(e) => {
                setGoal(e.target.value)
                if (e.target.value.startsWith('/')) setSlashSel(0)
                const m = /(^|\s)@([^\s@]*)$/.exec(e.target.value.slice(0, e.target.selectionStart ?? e.target.value.length))
                setMention(m ? { start: e.target.value.lastIndexOf('@'), query: m[2] } : null)
              }}
              onKeyDown={(e) => {
                if(e.nativeEvent.isComposing)return
                if (mention) {
                  if (e.key === 'Escape') { setMention(null); e.preventDefault(); return }
                  if (e.key === 'Enter' && mentionMatches[0]) { e.preventDefault(); pickMention(mentionMatches[0].id); return }
                }
                const menu = isCommandInput(goal) && !goal.includes(' ') ? filterSlash(goal) : null
                if (menu && menu.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setSlashSel((i) => (i + 1) % menu.length)
                    return
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setSlashSel((i) => (i - 1 + menu.length) % menu.length)
                    return
                  }
                  if (e.key === 'Tab') {
                    e.preventDefault()
                    const c = menu[Math.min(slashSel, menu.length - 1)]
                    setGoal('/' + c.name + ' ')
                    return
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    const c = menu[Math.min(slashSel, menu.length - 1)]
                    // 无参命令直接执行；带参命令补全后留在输入框
                    if (c.args) setGoal('/' + c.name + ' ')
                    else {
                      setGoal('/' + c.name)
                      submit()
                    }
                    return
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  submit()
                }
              }}
            />
            {mention && <div className="wb-mention">
              {mentionMatches.length === 0 && <div className="wb-dim">没有匹配的文献</div>}
              {mentionMatches.map((p) => <button type="button" key={p.id} className="wb-pop-item" onClick={() => pickMention(p.id)}><b>{p.title}</b><span>{p.authors?.split(/[,，]/)[0]}{p.year ? ` · ${p.year}` : ''}</span></button>)}
            </div>}
            <div className="wb-compose-bar" onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation() } }} onDrop={(e) => { if (!e.dataTransfer.files?.length) return; e.preventDefault(); e.stopPropagation(); const paths = [...e.dataTransfer.files].map((f) => { try { return window.api.pathForFile(f) } catch { return '' } }).filter(Boolean); void attachFiles(paths) }}>
              <div className="wb-pop-wrap">
                <button type="button" className="wb-pill" title="附加文献 / 导入 PDF / 技能 / 模板" aria-expanded={pop==='attach'} onClick={()=>setPop(pop==='attach'?'':'attach')}><Icon.Plus size={13}/> 附加<span className="wb-pill-caret">▾</span></button>
                {pop==='attach'&&<><div className="wb-pop-mask" onClick={()=>setPop('')}/><div className="wb-pop">
                  {activePaperId&&<button type="button" className="wb-pop-item" onClick={()=>{setSelectedPaperIds(ids=>ids.includes(activePaperId)?ids:[...ids,activePaperId]);setPop('')}}><b>带入正在阅读的文献</b><span>{papers.find(p=>p.id===activePaperId)?.title}</span></button>}
                  <button type="button" className="wb-pop-item" onClick={()=>{setPop('');void window.api.pickImport().then(paths=>paths?.length?attachFiles(paths):null)}}><b>导入 PDF 作为上下文</b><span>先导入文献库，再加入本任务</span></button>
                  <button type="button" className="wb-pop-item" onClick={()=>{refreshSkills();setPop('skill')}}><b>技能</b><span>可复用的研究流程说明</span></button>
                  <button type="button" className="wb-pop-item" onClick={()=>setPop('tpl')}><b>模板</b><span>带参数的任务骨架</span></button>
                </div></>}
              </div>
              <label className="wb-project-choice">项目 <select aria-label="任务所属项目" value={draftProject} disabled={!!draftTask} onChange={e=>setDraftProject(Number(e.target.value))}><option value={0}>独立任务</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
              <ContextPicker papers={papers} selected={selectedPaperIds} onChange={setSelectedPaperIds}/>
              <span className={`wb-ctx-meter ${contextChars>100000?'over':''}`} title="本任务上下文估算（按页数估算正文，全文模式另有 48k 字预算）"><i style={{ width: `${Math.min(100, Math.round(contextChars / 1000))}%` }}/> ≈ {Math.round(contextChars / 1000)}k</span>
              <div className="wb-pop-wrap wb-skill-wrap">
                <button type="button" className={`wb-pill ${pop==='skill'||selectedSkills.length?'on':''}`} title="选择本次任务使用的技能" aria-expanded={pop==='skill'} onClick={()=>{if(pop!=='skill')refreshSkills();setPop(pop==='skill'?'':'skill')}}><Icon.Target size={13}/> 技能{selectedSkills.length?` · ${selectedSkills.length}`:''}<span className="wb-pill-caret">▾</span></button>
                {pop==='skill'&&<><div className="wb-pop-mask" onClick={()=>setPop('')}/><div className="wb-pop wb-skill-pop">
                  <div className="wb-skill-pop-head">选择任务技能 <span>正文会加入本次任务</span></div>
                  {skills.length===0&&<div className="wb-dim">暂无可用技能，可在技能面板打开目录添加。</div>}
                  {skills.map(skill=><button type="button" key={`${skill.source}:${skill.name}`} className="wb-pop-item" aria-pressed={selectedSkills.some(item=>item.name===skill.name&&item.source===skill.source)} onClick={()=>toggleSkill(skill)}><b>{selectedSkills.some(item=>item.name===skill.name&&item.source===skill.source)?'✓ ':''}{skill.name}</b><span>{skill.description||'无描述'}</span></button>)}
                  <button type="button" className="wb-pop-item" onClick={()=>{setPop('');setNav('skills')}}>管理技能…</button>
                </div></>}
              </div>
              {selectedSkills.map(skill=><button type="button" className="chat-context-chip wb-skill-chip" key={`${skill.source}:${skill.name}`} title={`移除技能：${skill.name}`} onClick={()=>toggleSkill(skill)}>{skill.name} ✕</button>)}
              <div className="wb-pop-wrap">
                <button className={`wb-pill ${pop === 'tpl' ? 'on' : ''}`} title="任务模板" aria-label="任务模板" onClick={() => setPop(pop === 'tpl' ? '' : 'tpl')}>
                  {<Icon.Plus />} 模板
                    </button>
                <button
                  className={`wb-pill ${pop === 'perm' ? 'on' : ''}`}
                  title="执行权限（本次任务）：只读 / 自动执行安全操作 / 逐次确认"
                  onClick={() => setPop(pop === 'perm' ? '' : 'perm')}
                >
                  {<Icon.Shield />}
                  {perm === 'auto' ? '自动执行' : perm === 'confirm' ? '逐次确认' : '只读'}
                  <span className="wb-pill-caret">▾</span>
                    </button>
                {pop === 'tpl' && (
                  <>
                    <div className="wb-pop-mask" onClick={() => setPop('')} />
                    <div className="wb-pop wb-pop-tpl">
                      {TEMPLATES.map((tp) => (
                        <button
                          key={tp.label}
                          className="wb-pop-item"
                          onClick={() => { void applyTemplate(tp) }}
                        >
                          <b>{tp.label}</b>
                          <span>{tp.desc}</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {pop === 'perm' && (
                  <>
                    <div className="wb-pop-mask" onClick={() => setPop('')} />
                    <div className="wb-pop">
                      {(
                        [
                          ['readonly', '只读', '只检索与阅读，不写入任何数据'],
                          ['auto', '自动执行安全操作', '读取和可撤销写入自动执行，破坏性操作仍须确认'],
                          ['confirm', '逐次确认', '读取自动执行，每次写操作前询问']
                        ] as const
                      ).map(([k, label, desc]) => (
                        <button
                          key={k}
                          className="wb-pop-item"
                          onClick={() => {
                            setPerm(k)
                            localStorage.setItem('wb.perm', k)
                            setPop('')
                          }}
                        >
                          <b>
                            {perm === k ? '✓ ' : ''}
                            {label}
                          </b>
                          <span>{desc}</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <span style={{ flex: 1 }} />
              <div className="wb-pop-wrap">
                <button className={`wb-pill ${pop === 'model' ? 'on' : ''}`} title="本次任务使用的模型（不影响 Paper 问答与全局设置）" onClick={() => setPop(pop === 'model' ? '' : 'model')}>
                  <span className="wb-pill-dot">{<Icon.Dot />}</span>
                  {agentModel || models[0] || '未配置模型'}
                  <span className="wb-pill-caret">▾</span>
                    </button>
                {pop === 'model' && (
                  <>
                    <div className="wb-pop-mask" onClick={() => setPop('')} />
                    <div className="wb-pop wb-pop-up">
                      {models.length === 0 && <div className="wb-pop-item dim">请在设置里配置模型</div>}
                      {modelBindingOptions(profiles).map(option=>(
                        <button key={option.id} className="wb-pop-item" title={option.label} onClick={()=>{
                          setAgentModel(option.model);setAgentProfileId(option.profileId)
                          const profile=profiles.find(item=>item.id===option.profileId)
                          setLevels(profile?.modelCaps?.[option.model]?.reasoningLevels??presetCaps(option.model)?.reasoningLevels??[])
                          setPop('')
                        }}>
                          <b>{agentModel===option.model&&agentProfileId===option.profileId?'✓ ':''}{option.model}</b>
                          <small>{option.provider}</small>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <div className="wb-pop-wrap">
                <button className={`wb-pill ${pop === 'effort' ? 'on' : ''}`} title="本次任务的推理强度：模型的思考等级" onClick={() => setPop(pop === 'effort' ? '' : 'effort')}>
                  {<Icon.Sparkle />}
                  推理 {THINKINGS.find((x) => x.value === thinking)?.label ?? '默认'}
                  <span className="wb-pill-caret">▾</span>
                    </button>
                {pop === 'effort' && (
                  <>
                    <div className="wb-pop-mask" onClick={() => setPop('')} />
                    <div className="wb-pop wb-pop-up">
                      <button
                        className="wb-pop-item"
                        onClick={() => {
                          setThinking('default')
                          void window.api.saveSettings({ thinkingLevel: 'default' })
                          setPop('')
                        }}
                      >
                        <b>{thinking === 'default' ? '✓ ' : ''}默认</b>
                        <span>交由模型自行决定</span>
                      </button>
                      {(levels.length > 0
                        ? levels.map((lv) => ({ key: lv, label: lv, native: true }))
                        : THINKINGS.filter((t) => t.value !== 'default').map((t) => ({ key: t.value, label: t.label, native: false }))
                      ).map((opt) => (
                          <button
                            key={opt.key}
                            className="wb-pop-item"
                            onClick={() => {
                              setThinking(opt.key)
                              setPop('')
                            }}
                          >
                            <b>
                              {thinking === opt.key ? '✓ ' : ''}
                              {opt.label}
                            </b>
                            <span>{opt.native ? '模型自带推理档位' : '思考强度 ' + opt.label}</span>
                          </button>
                        ))}
                    </div>
                  </>
                )}
              </div>
                <div className="wb-compose-actions">
                  {running && (
                    <button className="wb-send stop" title="停止当前任务" aria-label="停止当前任务" onClick={() => void cancelTask()}>
                      {<Icon.Stop />}
                    </button>
                  )}
                  <button className="wb-send" disabled={!goal.trim() || busy} title={running ? '排队跟进当前任务' : '创建任务'} aria-label={running ? '排队跟进当前任务' : '创建任务'} onClick={submit}>
                    {<Icon.Up />}
                    </button>
              </div>
            </div>
            {err && <div className="wb-err" role="alert">{err}{errNeedsSettings&&onOpenSettings&&<button type="button" className="wb-mini" style={{marginLeft:8}} onClick={onOpenSettings}>去配置模型</button>}</div>}
          </div>
        </div>
      </div>
    </DockLayout>
  )
}

// ---------- 今日科研台 ----------
function TodayPane({onConversation,onOpenCalendar,onStartTask,onNewTask,onOpenProjects}:{onConversation:(id:string)=>void;onOpenCalendar:()=>void;onStartTask:(item:CalendarEvent)=>void;onNewTask:()=>void;onOpenProjects:(projectId?:number)=>void}): JSX.Element {
  const now=new Date(),today=localDayText(now),until=localDayText(new Date(now.getFullYear(),now.getMonth(),now.getDate()+30))
  const [recoveries,setRecoveries]=useState<Awaited<ReturnType<typeof window.api.recoveryItems>>>([])
  const recoveryDialog=useDialog()
  const [projectDeadlines,setProjectDeadlines]=useState<import('../../shared/projects').ResearchProject[]>([])
  const [events,setEvents]=useState<CalendarEvent[]>([])
  const [runs,setRuns]=useState<Awaited<ReturnType<typeof window.api.workRuns>>>([])
  const [loading,setLoading]=useState(true),[error,setError]=useState('')
  useEffect(()=>{
    let active=true
    const refresh=()=>void Promise.all([window.api.calendarList(today,until),window.api.workRuns(),window.api.projectsList(),window.api.recoveryItems()])
      .then(([items,states,allProjects,unresolved])=>{if(active){setRecoveries(unresolved);setProjectDeadlines(allProjects.filter(p=>p.status!=='done'&&p.dueDate&&p.dueDate<=until));setEvents(items);setRuns(states);setError('')}})
      .catch(e=>{if(active)setError(String(e))}).finally(()=>{if(active)setLoading(false)})
    refresh()
    const timer=window.setInterval(refresh,5000)
    return()=>{active=false;window.clearInterval(timer)}
  },[today,until])
  const [tasks,setTasks]=useState<ResearchTask[]>([]),[taskBusy,setTaskBusy]=useState(false)
  const refreshTasks=():void=>{void window.api.tasksList().then(rows=>setTasks(rows.filter(item=>item.status!=='done'))).catch(()=>{})}
  useEffect(()=>{refreshTasks();window.addEventListener(TASKS_CHANGED_EVENT,refreshTasks);return()=>window.removeEventListener(TASKS_CHANGED_EVENT,refreshTasks)},[today])
  const [taskDone,setTaskDone]=useState('')
  const completeTask=(item:ResearchTask):void=>{
    if(taskBusy)return
    setTaskBusy(true)
    const timer=window.setTimeout(()=>setTaskDone(''),2400)
    void window.api.tasksSave({...taskInputOf(item),status:'done'},item.id)
      .then(()=>{setTaskDone('已完成：'+item.title);notifyTasksChanged()})
      .catch(()=>{window.clearTimeout(timer);setTaskDone('任务更新失败，请到项目看板重试')})
      .finally(()=>setTaskBusy(false))
  }
  const todayItems=events.filter(item=>item.occurrenceDate===today)
  const dueTasks=tasks.filter(item=>item.dueDate&&item.dueDate<=until).sort((a,b)=>(a.dueDate??'').localeCompare(b.dueDate??''))
  const todayDueTasks=dueTasks.filter(item=>item.dueDate!<=today)
  const upcomingTasks=dueTasks.filter(item=>item.dueDate!>today).slice(0,5)
  const deadlines=events.filter(item=>item.kind==='deadline'&&item.occurrenceDate>=today).slice(0,5)
  const attention=runs.filter(r=>['awaiting_approval','partial','interrupted','failed'].includes(r.status))
  const running=runs.filter(r=>['queued','preparing','generating','executing_tools'].includes(r.status))
  const statusText:Record<string,string>={awaiting_approval:'等待确认',partial:'部分完成',failed:'失败',interrupted:'执行中断',queued:'排队中',preparing:'准备中',generating:'生成中',executing_tools:'执行中'}
  const kindLabels:Record<CalendarEvent['kind'],string>={task:'任务',deadline:'截止',meeting:'会议',milestone:'里程碑'}
  const review=attention.find(item=>item.status==='awaiting_approval')??attention[0]
  const nextTask=review?undefined:todayDueTasks[0]??tasks.find(item=>item.status==='doing')
  const activeRun=review??(nextTask?undefined:running[0])
  const recentRuns=runs.filter(run=>!attention.includes(run)&&!running.includes(run)).slice(0,5)
  const openTask=(item:ResearchTask):void=>{if(item.conversationId)onConversation(item.conversationId);else onOpenProjects(item.projectId)}
  const taskMeta=(item:ResearchTask):string=>[item.projectName,item.dueDate?(item.dueDate<today?'已逾期 · ':'')+'截止 '+item.dueDate:'进行中'].join(' · ')
  const upcoming=[
    ...projectDeadlines.map(project=>({key:'project-'+project.id,date:project.dueDate!,title:project.name,context:'项目截止',action:'打开项目',open:()=>onOpenProjects(project.id)})),
    ...upcomingTasks.map(item=>({key:'task-'+item.id,date:item.dueDate!,title:item.title,context:item.projectName,action:'打开任务',open:()=>openTask(item)})),
    ...deadlines.map(item=>({key:`event-${item.id}-${item.occurrenceDate}`,date:item.occurrenceDate,title:item.title,context:'日历截止',action:'打开日历',open:onOpenCalendar}))
  ].sort((a,b)=>a.date.localeCompare(b.date))
  const nextDeadline=activeRun||nextTask?undefined:upcoming[0]
  const laterTasks=[...todayDueTasks,...tasks.filter(item=>item.status==='doing'&&!todayDueTasks.includes(item))].filter(item=>item.id!==nextTask?.id)
  const weekday=new Intl.DateTimeFormat('zh-CN',{weekday:'long'}).format(now)
  const dateParts=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'short'}).format(now)
  const progressGroups=[{title:'待我处理',items:attention,empty:'没有等待审阅的运行'},{title:'正在运行',items:running,empty:'当前没有运行中的任务'}]
  const taskActions=(item:ResearchTask):JSX.Element=><div className="wb-today-row-actions">
    <button title={item.conversationId?'打开关联运行':'打开对应项目'} onClick={()=>openTask(item)}>打开</button>
    <button disabled={taskBusy} onClick={()=>completeTask(item)}>完成</button>
  </div>

  return <div className="wb-pane-full wb-today">
    <div className="work-day-inner">
      <header className="wb-today-head">
        <div className="work-day-heading"><h1>今日</h1><time dateTime={today}>{dateParts}{now.getDate()}日 · {weekday}</time></div>
        <div><button className="rh-btn" onClick={onOpenCalendar}><Icon.Calendar size={15}/> 打开日历</button><button className="rh-primary" onClick={onNewTask}><Icon.Plus size={15}/> 新建任务</button></div>
      </header>
    {loading?<p className="research-calendar-empty">正在汇总今天的科研数据…</p>:error?<p className="chat-message-error" role="alert">{error}</p>:<>
      <section className={'work-day-focus'+(nextTask?' wb-today-tasks':'')} aria-label="当前最需要处理">
        <span className="work-day-kicker">{review?statusText[review.status]:nextTask?nextTask.dueDate&&nextTask.dueDate<=today?'今日优先':'正在进行':activeRun?'正在进行':nextDeadline?'下一项截止':'从一个任务开始'}</span>
        {nextTask?<article key={nextTask.id}>
          <h2>{nextTask.title}</h2><p>{taskMeta(nextTask)}</p>{taskActions(nextTask)}
        </article>:activeRun?<><h2>{activeRun.title}</h2><button className="rh-primary" onClick={()=>onConversation(activeRun.id)}>查看运行 <Icon.ChevronR size={14}/></button></>:
          nextDeadline?<><h2>{nextDeadline.title}</h2><p>{nextDeadline.context} · <time dateTime={nextDeadline.date}>{nextDeadline.date}</time></p>
            <button className="rh-primary" onClick={nextDeadline.open}>{nextDeadline.action} <Icon.ChevronR size={14}/></button></>:
          <><h2>安排下一步工作</h2><p>在项目里安排任务与截止日期，或直接启动一个 Work 任务。</p>
            <div className="work-day-focus-actions"><button className="rh-primary" onClick={onNewTask}>新建任务 <Icon.ChevronR size={14}/></button>
              <button className="rh-btn" onClick={()=>onOpenProjects()}>打开项目</button></div></>}
        {taskDone&&<p className="work-day-flash" role="status">{taskDone}</p>}
      </section>
      <DockLayout group="work-today" className="wb-today-grid work-day-grid" lanes={['work-day-main','work-day-aside']}>
        <section data-panel="tasks" data-label="今日任务" className="work-day-section wb-today-tasks" aria-label="今日任务">
          <header><h2>今日任务</h2><button onClick={()=>onOpenProjects()}>项目看板 <Icon.ChevronR size={12}/></button></header>
          {laterTasks.length?laterTasks.map(item=><article key={item.id} className={item.dueDate&&item.dueDate<today?'overdue':''}>
            <div><strong>{item.title}</strong><small>{taskMeta(item)}</small></div>{taskActions(item)}
          </article>):<p className="work-day-empty">{nextTask?'没有其他到期或进行中的任务。':'没有到期或进行中的项目任务。'}</p>}
        </section>
        {!!recoveries.length&&<section data-panel="recoveries" data-label="待恢复的写入" className="work-day-section"><header><h2>待恢复的写入</h2></header>{recoveries.map(item=><article key={item.id}>
          <div><strong>{item.title}</strong><small>{item.error}</small></div><div className="wb-today-row-actions">
          {item.note&&<button onClick={()=>void window.api.recoverNote(item.id).then(result=>{recoveryDialog.toast(result);setRecoveries(items=>items.filter(row=>row.id!==item.id));window.dispatchEvent(new Event('cspaper:notes-changed'))}).catch(e=>recoveryDialog.toast(String(e),'error'))}>恢复笔记</button>}
          <button onClick={()=>void window.api.showRecoveryBackup(item.id).then(message=>{if(message)recoveryDialog.toast(message,'error')}).catch(e=>recoveryDialog.toast(String(e),'error'))}>查看备份</button>
          </div></article>)}</section>}
        <section data-panel="schedule" data-lane={1} data-label="今天安排" className="work-day-section">
          <header><h2>今天安排</h2><button onClick={onOpenCalendar}>查看日历 <Icon.ChevronR size={12}/></button></header>
          <div className="work-day-agenda">
            <time className="work-day-date" dateTime={today}><span>{weekday}</span><strong>{now.getDate()}</strong><span>{now.getMonth()+1}月</span></time>
            <div>{todayItems.length?todayItems.map(item=><article key={`${item.id}-${item.occurrenceDate}`} className={item.completed?'done':''}><div><strong>{item.title}</strong><small>{item.startTime??'全天'} · {kindLabels[item.kind]}</small></div><button onClick={()=>onStartTask(item)}>交给 Work</button></article>):<p className="work-day-empty">今天没有日程。</p>}</div>
          </div>
        </section>
        <section data-panel="deadlines" data-lane={1} data-label="临近截止" className="work-day-section work-day-deadlines">
          <header><h2>临近截止</h2><button onClick={onOpenCalendar}>看日历 <Icon.ChevronR size={12}/></button></header>
          {upcoming.length?upcoming.map(item=><article key={item.key}><time dateTime={item.date}>{item.date.slice(5).replace('-','/')}</time><div><strong>{item.title}</strong><small>{item.context}</small></div><button onClick={item.open}>{item.action}</button></article>):<p className="work-day-empty">近期没有截止日期。</p>}
        </section>
        {progressGroups.map(group=><section data-panel={group.title} data-label={group.title} className="work-day-section" key={group.title}>
          <header><h2>{group.title}</h2>{group.items.length>0&&<span>{group.items.length}</span>}</header>
          {group.items.length?group.items.filter(run=>run.id!==activeRun?.id).map(run=><article key={run.id}><div><strong>{run.title}</strong><small>{statusText[run.status]}</small></div><button onClick={()=>onConversation(run.id)}>查看运行</button></article>):<p className="work-day-empty">{group.empty}</p>}
        </section>)}
        {recentRuns.length>0&&<section data-panel="resume" data-label="继续上次任务" className="work-day-section"><header><h2>继续上次任务</h2></header>{recentRuns.map(run=><article key={run.id}><strong>{run.title}</strong><button onClick={()=>onConversation(run.id)}>继续</button></article>)}</section>}
      </DockLayout>
    </>}
    </div>
  </div>
}

// ---------- 技能面板 ----------
