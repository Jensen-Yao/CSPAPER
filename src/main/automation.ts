import { normalizePath } from './paper-files'
// 自动化（v0.10，对标 ZCode automations / ARIS 夜间循环）：
// 定时无头执行 agent 任务。调度器每 60s 检查到期条目，到点自动「计划 → 免确认执行」，结果进任务列表并通知。
import { getDb, getSettings } from './db'
import { ChatRepository } from './chat/repository'
import type { ChatRuntime } from './chat/runtime'
import { buildContextSnapshot } from './chat/context'
import { getChatServices } from './ipc/chat'
import { snapshotModelBinding } from './model-config'

export interface AgentSchedule {
  id: number
  name: string
  goal: string
  interval_minutes: number
  enabled: number
  last_run_at: string | null
  library_root?:string
  last_result: string | null
}

function ensureTable(): void {
  getDb().exec(`CREATE TABLE IF NOT EXISTS agent_schedules(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    goal TEXT,
    interval_minutes INTEGER DEFAULT 1440,
    enabled INTEGER DEFAULT 1,
    last_run_at TEXT,
    last_result TEXT
  );`)
}

export function listSchedules(): AgentSchedule[] {
  ensureTable()
  return getDb().prepare('SELECT * FROM agent_schedules WHERE library_root=? ORDER BY id DESC').all(normalizePath(getSettings().libraryPath)) as AgentSchedule[]
}

export function createSchedule(name: string, goal: string, intervalMinutes: number): AgentSchedule {
  ensureTable()
  const r = getDb()
    .prepare('INSERT INTO agent_schedules(library_root,name,goal,interval_minutes) VALUES(?,?,?,?)')
    .run(normalizePath(getSettings().libraryPath),name.trim().slice(0,80)||'定时任务',goal.trim().slice(0,2000)||'整理文献库中的科研进展',Math.max(30,Math.min(525600,Math.floor(Number.isFinite(intervalMinutes)?intervalMinutes:1440))))
  const id = Number(r.lastInsertRowid)
  return getDb().prepare('SELECT * FROM agent_schedules WHERE id=?').get(id) as AgentSchedule
}

export function removeSchedule(id: number): void {
  ensureTable()
  getDb().prepare('DELETE FROM agent_schedules WHERE id=? AND library_root=?').run(id,normalizePath(getSettings().libraryPath))
}

export interface ScheduleRun { id:number;schedule_id:number;started_at:string;finished_at:string|null;status:string;conversation_id:string|null;run_id:string|null;error:string|null }

/** Next due time from the last run and the interval (now when never run or overdue). */
export function nextRunAt(schedule:AgentSchedule):Date {
  if(!schedule.enabled)return new Date(NaN)
  if(!schedule.last_run_at)return new Date()
  const last=new Date(schedule.last_run_at.includes('T') ? schedule.last_run_at : schedule.last_run_at.replace(' ','T')+'Z')
  if(Number.isNaN(last.getTime()))return new Date()
  return new Date(Math.max(Date.now(),last.getTime()+schedule.interval_minutes*60_000))
}

export function updateSchedule(id:number,patch:{name?:string;goal?:string;intervalMinutes?:number}):AgentSchedule|null {
  ensureTable()
  const current=listSchedules().find(item=>item.id===id)
  if(!current)return null
  const name=patch.name?.trim().slice(0,80)||current.name,goal=patch.goal?.trim().slice(0,2000)||current.goal
  const interval=Math.max(30,Math.min(525600,Math.floor(Number.isFinite(patch.intervalMinutes)?patch.intervalMinutes!:current.interval_minutes)))
  getDb().prepare('UPDATE agent_schedules SET name=?, goal=?, interval_minutes=? WHERE id=?').run(name,goal,interval,id)
  return listSchedules().find(item=>item.id===id)??null
}

export function listScheduleRuns(scheduleId:number,limit=8):ScheduleRun[] {
  if (!listSchedules().some(s=>s.id===scheduleId)) return []
  return getDb().prepare('SELECT * FROM agent_schedule_runs WHERE schedule_id=? ORDER BY started_at DESC LIMIT ?').all(scheduleId,Math.max(1,Math.min(50,limit))) as ScheduleRun[]
}

function recordRunStart(scheduleId:number):number {
  return Number(getDb().prepare("INSERT INTO agent_schedule_runs(schedule_id,started_at) VALUES(?,?)").run(scheduleId,new Date().toISOString()).lastInsertRowid)
}
function recordRunEnd(runId:number,status:string,conversationId?:string,run?:string,error?:string):void {
  getDb().prepare('UPDATE agent_schedule_runs SET finished_at=?, status=?, conversation_id=coalesce(?,conversation_id), run_id=coalesce(?,run_id), error=? WHERE id=?').run(new Date().toISOString(),status,conversationId??null,run??null,error?String(error).slice(0,500):null,runId)
}

/** Run a schedule immediately (manual trigger); the outcome is recorded like a scheduled run. */
export async function runScheduleNow(id:number):Promise<{ok:boolean;outcome?:UnifiedScheduleOutcome;error?:string}> {
  const schedule=listSchedules().find(item=>item.id===id)
  if(!schedule)throw new Error('自动化任务不存在')
  const services=getChatServices()
  if(!services)throw new Error('统一对话运行时尚未初始化')
  const outcome=await runHeadlessWithRuntime(schedule,services.runtime,services.repository)
  return {ok:outcome.status==='completed'||outcome.status==='partial',outcome,error:outcome.status==='failed'?outcome.error:undefined}
}

export function toggleSchedule(id: number, enabled: boolean): void {
  ensureTable()
  getDb().prepare('UPDATE agent_schedules SET enabled=? WHERE id=? AND library_root=?').run(enabled ? 1 : 0, id,normalizePath(getSettings().libraryPath))
}

function isDue(s: AgentSchedule): boolean {
  if (!s.enabled) return false
  if (!s.last_run_at) return true
  const last = new Date(s.last_run_at.includes('T') ? s.last_run_at : s.last_run_at.replace(' ', 'T')+'Z').getTime()
  if (Number.isNaN(last)) return true
  return Date.now() - last >= s.interval_minutes * 60_000
}

export interface UnifiedScheduleOutcome { conversationId:string;runId:string;status:'completed'|'partial'|'failed'|'cancelled'|'interrupted';error?:string }

const pendingRuns=new Map<number,Promise<UnifiedScheduleOutcome>>()

export async function runHeadlessWithRuntime(schedule:AgentSchedule,runtime:ChatRuntime,repository:ChatRepository):Promise<UnifiedScheduleOutcome> {
  const existing=pendingRuns.get(schedule.id)
  if(existing)return existing
  const promise=recordSchedule(schedule,runtime,repository).finally(()=>pendingRuns.delete(schedule.id))
  pendingRuns.set(schedule.id,promise)
  return promise
}

async function recordSchedule(schedule:AgentSchedule,runtime:ChatRuntime,repository:ChatRepository):Promise<UnifiedScheduleOutcome> {
  const history=recordRunStart(schedule.id)
  try {
    const outcome=await runHeadlessInner(schedule,runtime,repository)
    recordRunEnd(history,outcome.status,outcome.conversationId,outcome.runId,outcome.error)
    return outcome
  } catch(error) {
    const message=String(error).slice(0,500)
    recordRunEnd(history,'failed',undefined,undefined,message)
    throw error
  }
}

async function runHeadlessInner(schedule:AgentSchedule,runtime:ChatRuntime,repository:ChatRepository):Promise<UnifiedScheduleOutcome> {
  const db=getDb()
  db.prepare('UPDATE agent_schedules SET last_run_at=? WHERE id=?').run(new Date().toISOString(),schedule.id)
  const workspace=repository.ensureWorkspace(schedule.library_root??getSettings().libraryPath)
  const conversation=repository.createConversation({workspaceId:workspace.id,title:`定时：${schedule.name}`,mode:'act',entry:'work'})
  const model=getSettings().agentModel||getSettings().model||''
  const context=buildContextSnapshot({conversationId:conversation.id,runId:'pending',workspaceId:workspace.id,refs:[],permission:'auto'})
  const submitted=runtime.submitTurn({
    conversationId:conversation.id,clientMessageId:`schedule-${schedule.id}-${Date.now()}`,text:schedule.goal,
    context,modelBinding:snapshotModelBinding(getSettings(),getSettings().agentModelBindingId??getSettings().modelBindingId!,getSettings().thinkingLevel,'act'),mode:'act'
  })
  db.prepare('UPDATE agent_schedule_runs SET conversation_id=?, run_id=? WHERE schedule_id=? AND finished_at IS NULL').run(conversation.id,submitted.run.id,schedule.id)
  for(let i=0;i<720;i++) {
    const run=repository.getRun(submitted.run.id)
    if(run&&['completed','partial','failed','cancelled','interrupted'].includes(run.status)) {
      const outcome:UnifiedScheduleOutcome={conversationId:conversation.id,runId:run.id,status:run.status as UnifiedScheduleOutcome['status'],error:run.error?.message}
      const mark=run.status==='completed'?'完成':run.status==='partial'?'部分完成':`失败：${run.error?.message??run.status}`
      db.prepare('UPDATE agent_schedules SET last_result=? WHERE id=?').run(`${mark}（会话 ${conversation.id} / 运行 ${run.id}）`,schedule.id)
      return outcome
    }
    await new Promise(resolve=>setTimeout(resolve,1000))
  }
  runtime.cancelRun(submitted.run.id,'定时运行超过时限')
  throw new Error('统一自动任务超时')
}

// 无头执行一条：直接提交统一 act runtime；状态只来自持久 run。
const inFlight = new Set<number>()
async function runHeadless(schedule: AgentSchedule): Promise<void> {
  if (inFlight.has(schedule.id)) return
  inFlight.add(schedule.id)
  try {
    const services=getChatServices()
    if(!services)throw new Error('统一对话运行时尚未初始化')
    const result=await runHeadlessWithRuntime(schedule,services.runtime,services.repository)
    if(result.status!=='completed'&&result.status!=='partial')throw new Error(result.error??result.status)
  } catch(error) {
    getDb().prepare('UPDATE agent_schedules SET last_result=? WHERE id=?').run(String(error).slice(0,500),schedule.id)
    throw error
  } finally {
    inFlight.delete(schedule.id)
  }
}

let ticking = false
let timer:ReturnType<typeof setInterval>|null=null
export async function runDueSchedules(notify:(title:string,detail:string)=>void):Promise<void> {
  if(ticking) return
  ticking=true
  try {
    for(const schedule of listSchedules()) {
      if(!isDue(schedule)||inFlight.has(schedule.id)) continue
      notify('自动任务开始',schedule.name)
      try {await runHeadless(schedule);notify('自动任务完成',`${schedule.name} 已完成，结果见工作台任务列表`)}
      catch(error) {notify('自动任务未完成',`${schedule.name}：${String(error).slice(0,150)}`)}
    }
  } finally {ticking=false}
}
export function startScheduler(notify:(title:string,detail:string)=>void):void {
  if(timer) return
  ensureTable()
  timer=setInterval(()=>{void runDueSchedules(notify)},30_000)
  timer.unref?.()
}
export function stopScheduler():void {
  if(timer) clearInterval(timer)
  timer=null
}
