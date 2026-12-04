import fs from 'node:fs/promises'
import { BrowserWindow, dialog } from 'electron'
import { analysisColumns, comparisonConfigSchema, comparisonLanguages, comparisonResultLabels,
  defaultComparisonColumns, metadataColumns, storedComparison, type AnalysisColumn, type ComparisonColumn,
  type ComparisonConfig, type ComparisonData, type ComparisonFinding, type ComparisonLanguage, type ComparisonResult,
  type ComparisonSelection, type CompareTable } from '../shared/comparison'
import type { ModelBindingSnapshot } from '../shared/models'
import { analyzeComparisonDifferences, analyzeComparisonPaper, type ComparisonPaper } from './comparison-analysis'
import { documentVersion } from './chat/context'
import { jobModelBinding, modelBindingForJob } from './chat/jobs'
import { getDb, getSettings } from './db'
import { ensureWorkspace, getWorkspace } from './workspaces'

interface Row { id: number; title: string; workspace_id: string | null; revision: number; created_at: string; data: string }
interface PaperRow extends ComparisonPaper { authors: string; venue: string; year: number | null; category: string; doi: string | null }
interface Job { controller: AbortController; workspaceId: string }
interface RunOptions { workspaceId: string; signal?: AbortSignal; modelBinding?: ModelBindingSnapshot }
type Publisher = (table: CompareTable) => void

const jobs = new Map<number, Job>()
let publish: Publisher = () => {}
export function setComparisonPublisher(listener: Publisher): void { publish = listener }
export function currentComparisonWorkspace(): string { return ensureWorkspace(getDb(), getSettings().libraryPath).id }

function newData(): ComparisonData {
  return { version: 2, paperIds: [], columns: defaultComparisonColumns, language: 'zh', results: {}, differences: [] }
}

function legacyData(raw: string): ComparisonData {
  let value: unknown
  try { value = JSON.parse(raw || '{}') } catch { return newData() }
  const parsed = storedComparison(value)
  if (parsed.success) return parsed.data
  if (!value || typeof value !== 'object') return newData()
  const legacy = value as { paperIds?: unknown; dimensions?: unknown; fields?: unknown; cells?: Record<string, unknown> }
  const paperIds = Array.isArray(legacy.paperIds) ? [...new Set(legacy.paperIds.filter((id): id is number => Number.isInteger(id) && id > 0))] : []
  const fields = Array.isArray(legacy.fields) ? legacy.fields : ['作者','期刊名称']
  const dimensions = Array.isArray(legacy.dimensions) && legacy.dimensions.length ? legacy.dimensions : ['研究问题','研究成果']
  const keptDimensions = dimensions.filter((label): label is string => typeof label === 'string' && !!label.trim())
  const columns: ComparisonColumn[] = [
    ...metadataColumns.filter(column => fields.includes(column.label)),
    ...keptDimensions.map((label,index): AnalysisColumn => ({ id: `legacy-${index + 1}`, kind: 'analysis', label,
      criteria: analysisColumns.find(column => column.label === label)?.criteria ?? '', valueKind: 'text' }))
  ]
  const results: ComparisonData['results'] = {}
  for (const paperId of paperIds) {
    const row = legacy.cells?.[paperId]
    if (!row || typeof row !== 'object') continue
    for (const column of columns) {
      if (column.kind !== 'analysis') continue
      const cells = Object.hasOwn(row, column.label) ? (row as Record<string, unknown>)[column.label] : undefined
      if (!Array.isArray(cells) || !cells.length) continue
      const findings: ComparisonFinding[] = cells.flatMap(item => typeof item?.t === 'string' && item.t.trim()
        ? [{ text: item.t.trim().slice(0,2500), evidence: [], ...(Number.isInteger(item.p) && item.p > 0 ? { historicalPage: item.p } : {}) }] : []).slice(0,12)
      if (findings.length) (results[paperId] ??= {})[column.id] = { status: 'legacy', findings }
    }
  }
  return { version: 2, paperIds, columns, language: 'zh', results, differences: [] }
}

function paperFor(id: number, workspaceId: string): PaperRow | undefined {
  const workspace = getWorkspace(getDb(), workspaceId)
  if (!workspace) return undefined
  return getDb().prepare(`SELECT id,title,path,source_kind,authors,venue,year,category,doi FROM papers
    WHERE id=? AND library_root=? AND deleted_at IS NULL AND missing_at IS NULL`).get(id, workspace.normalizedRoot) as PaperRow | undefined
}

function rowFor(id: number): Row | undefined {
  return getDb().prepare('SELECT id,title,workspace_id,revision,created_at,data FROM compare_tables WHERE id=?').get(id) as Row | undefined
}

function own(id: number, workspaceId: string): Row {
  const row = rowFor(id)
  if (!row || row.workspace_id !== workspaceId) throw new Error('此对比表不属于当前工作区')
  return row
}

function knownRoots(data: ComparisonData): Set<string> {
  const read = getDb().prepare('SELECT library_root FROM papers WHERE id=?')
  return new Set(data.paperIds.flatMap(id => {
    const value = (read.get(id) as {library_root?: string} | undefined)?.library_root
    return value ? [value] : []
  }))
}

function resolveLegacyOwner(row: Row): Row {
  if (row.workspace_id) return row
  const data = legacyData(row.data), roots = knownRoots(data)
  if (roots.size !== 1) return row
  const workspaceId = ensureWorkspace(getDb(), [...roots][0]).id
  getDb().prepare('UPDATE compare_tables SET workspace_id=?,data=? WHERE id=? AND workspace_id IS NULL').run(workspaceId, JSON.stringify(data), row.id)
  return { ...row, workspace_id: workspaceId, data: JSON.stringify(data) }
}

function show(row: Row, state = legacyData(row.data)): CompareTable {
  let stale = false
  for (const [paperId, record] of Object.entries(state.results)) {
    const paper = row.workspace_id && paperFor(Number(paperId),row.workspace_id)
    const version = paper ? documentVersion(paper.path) : 'missing'
    for (const result of Object.values(record)) {
      if (result.status === 'running' && !jobs.has(row.id)) { result.status = 'interrupted'; stale = true }
      else if (result.status === 'stale' || (result.status !== 'running' && result.documentVersion && result.documentVersion !== version)) {
        result.status = 'stale'; stale = true
      }
    }
  }
  const columns = state.columns.filter((column): column is AnalysisColumn => column.kind === 'analysis')
  const cells = Object.fromEntries(Object.entries(state.results).map(([paperId, record]) => [paperId, Object.fromEntries(columns.map(column => [
    column.label, (record[column.id]?.findings ?? []).map(finding => ({ t: finding.text, p: finding.evidence[0]?.page ?? finding.historicalPage ?? null }))
  ]))]))
  return { id: row.id, title: row.title, workspaceId: row.workspace_id, revision: row.revision, created_at: row.created_at,
    data: { ...state, differences: stale ? [] : state.differences, fields: state.columns.filter(column => column.kind === 'metadata').map(column => column.label),
      dimensions: columns.map(column => column.label), cells } }
}

export function listCompare(workspaceId: string): CompareTable[] {
  const rows = getDb().prepare('SELECT * FROM compare_tables WHERE workspace_id=? OR workspace_id IS NULL ORDER BY id DESC').all(workspaceId) as Row[]
  return rows.map(resolveLegacyOwner).filter(row => !row.workspace_id || row.workspace_id === workspaceId).map(row => show(row))
}

export function getCompare(id: number, workspaceId: string): CompareTable | null {
  const raw = rowFor(id)
  if (!raw) return null
  const row = resolveLegacyOwner(raw)
  return !row.workspace_id || row.workspace_id === workspaceId ? show(row) : null
}

function put(row: Row, data: ComparisonData, title = row.title): CompareTable {
  const changes = getDb().prepare('UPDATE compare_tables SET title=?, data=?, revision=revision+1 WHERE id=? AND revision=? AND workspace_id=?')
    .run(title, JSON.stringify(data), row.id, row.revision, row.workspace_id).changes
  if (!changes) throw new Error('对比表已在其他窗口更新，请重新打开后重试')
  const table = show(rowFor(row.id)!)
  publish(table)
  return table
}

export function createCompare(workspaceId: string, title?: string, paperIds:number[] = []): CompareTable {
  if (!getWorkspace(getDb(), workspaceId)) throw new Error('工作区不存在')
  const data=newData()
  const selected=[...new Set(paperIds)]
  if(selected.some(id=>!Number.isSafeInteger(id)||!paperFor(id,workspaceId)))throw new Error('所选文献不在当前工作区')
  data.paperIds=selected
  const next = (getDb().prepare('SELECT COALESCE(MAX(id),0)+1 n FROM compare_tables').get() as { n: number }).n
  const result = getDb().prepare('INSERT INTO compare_tables(title,data,workspace_id) VALUES(?,?,?)')
    .run(title?.trim().slice(0,180) || `对比表 ${next}`, JSON.stringify(data), workspaceId)
  const table = show(rowFor(Number(result.lastInsertRowid))!)
  publish(table)
  return table
}

export function claimCompare(id: number, workspaceId: string): CompareTable {
  const row = rowFor(id)
  if (!row || row.workspace_id) throw new Error('旧表已被认领或不存在')
  const workspace = getWorkspace(getDb(), workspaceId), data = legacyData(row.data)
  if (!workspace || [...knownRoots(data)].some(root => root !== workspace.normalizedRoot)) throw new Error('旧表包含其他工作区的文献，无法移动到当前库')
  getDb().prepare('UPDATE compare_tables SET workspace_id=?,data=?,revision=revision+1 WHERE id=? AND workspace_id IS NULL')
    .run(workspaceId, JSON.stringify(data), id)
  const table = show(rowFor(id)!)
  publish(table)
  return table
}

function idleTable(id: number): void {
  if (jobs.has(id)) throw new Error('此表有正在运行的分析，请先等待或停止任务')
}

export function deleteCompare(id: number, workspaceId: string, revision?: number): boolean {
  idleTable(id)
  return getDb().prepare('DELETE FROM compare_tables WHERE id=? AND workspace_id=? AND (? IS NULL OR revision=?)')
    .run(id,workspaceId,revision ?? null,revision ?? null).changes > 0
}

export function configureCompare(id: number, workspaceId: string, revision: number, config: ComparisonConfig): CompareTable {
  idleTable(id)
  const row = own(id, workspaceId), data = legacyData(row.data)
  if (revision !== row.revision) throw new Error('对比表已更新，请重新打开后编辑')
  const { title, paperIds, columns, language } = comparisonConfigSchema.parse(config)
  if (paperIds.some(paperId => !data.paperIds.includes(paperId) && !paperFor(paperId, workspaceId))) throw new Error('所选文献不在当前工作区')
  const oldColumns = new Map(data.columns.map(column => [column.id, column]))
  const results: ComparisonData['results'] = {}
  let changed = paperIds.length !== data.paperIds.length || paperIds.some(paperId => !data.paperIds.includes(paperId)) ||
    columns.length !== data.columns.length || language !== data.language || columns.some(column => !oldColumns.has(column.id))
  for (const paperId of paperIds) for (const column of columns) {
    const existing = data.results[paperId]?.[column.id], old = oldColumns.get(column.id)
    if (!existing || column.kind !== 'analysis' || old?.kind !== 'analysis') continue
    const stale = column.criteria !== old.criteria || column.valueKind !== old.valueKind || language !== data.language
    if (stale) changed = true
    ;(results[paperId] ??= {})[column.id] = stale ? { ...existing,status: 'stale' } : existing
  }
  return put(row, { ...data, paperIds, columns, language, results, differences: changed ? [] : data.differences }, title)
}

export function editCompareCell(id: number, workspaceId: string, revision: number, paperId: number, columnId: string,
  input: { text?: string; locked: boolean }): CompareTable {
  idleTable(id)
  const row = own(id, workspaceId), data = legacyData(row.data)
  if (row.revision !== revision) throw new Error('对比表已更新，请重新打开后编辑')
  if (!data.paperIds.includes(paperId) || !data.columns.some(column => column.kind === 'analysis' && column.id === columnId)) throw new Error('单元格不存在')
  const previous = data.results[paperId]?.[columnId]
  if (input.text !== undefined) {
    const text = input.text.trim()
    if (!text) throw new Error('请输入单元格内容')
    if (text.length > 2500) throw new Error('单元格内容最多 2500 字符')
    const findings = [{ text, evidence: [],manual:true },...(previous?.findings??[]).filter(finding=>!finding.manual).slice(0,11)]
    ;(data.results[paperId] ??= {})[columnId] = { status: 'manual', findings, locked: input.locked, documentVersion:previous?.documentVersion }
    data.differences = []
  } else if (previous) previous.locked = input.locked
  return put(row, data)
}

function jobOptions(id: number, options: RunOptions) {
  idleTable(id)
  const controller = new AbortController()
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal
  signal.throwIfAborted()
  const modelBinding = modelBindingForJob('comparison_cells', options.modelBinding ?? jobModelBinding())
  jobs.set(id, { controller, workspaceId: options.workspaceId })
  return { workspaceId: options.workspaceId, signal, modelBinding }
}

export function cancelComparison(id: number, workspaceId: string): boolean {
  const job = jobs.get(id)
  if (!job || job.workspaceId !== workspaceId) return false
  job.controller.abort(new DOMException('已停止对比分析', 'AbortError'))
  return true
}

export async function generateComparison(id: number, selection: ComparisonSelection, options: RunOptions): Promise<CompareTable> {
  const row = own(id, options.workspaceId), initial = show(row).data
  const targetKeys = new Set((selection.targets ?? []).map(target => `${target.paperId}:${target.columnId}`))
  const columns = initial.columns.filter((column): column is AnalysisColumn => column.kind === 'analysis')
  const pending = new Map<number, AnalysisColumn[]>()
  for (const paperId of initial.paperIds) for (const column of columns) {
    const previous = initial.results[paperId]?.[column.id]
    if (previous?.locked) continue
    if (selection.mode === 'selected' ? !targetKeys.has(`${paperId}:${column.id}`) :
      previous && ['ready','not_mentioned','unavailable','manual'].includes(previous.status)) continue
    const list = pending.get(paperId) ?? []
    list.push(column); pending.set(paperId,list)
  }
  if (!pending.size) return show(row)
  const ready = jobOptions(id, options), data = legacyData(row.data)
  try {
    for (const [paperId,targets] of pending) for (const column of targets) {
      const result = (data.results[paperId] ??= {})
      result[column.id] = { ...result[column.id], findings: result[column.id]?.findings ?? [], status: 'running', error: undefined }
    }
    data.differences = []
    put(row, data)
    for (const [paperId, targets] of pending) {
      ready.signal.throwIfAborted()
      const paper = paperFor(paperId, options.workspaceId)
      let generated: Record<string, ComparisonResult> = {}
      let error = '原文不在当前文献库'
      if (paper) try { generated = await analyzeComparisonPaper(paper, targets, initial.language, ready) }
      catch (failure) {
        ready.signal.throwIfAborted()
        error = (failure instanceof Error ? failure.message : String(failure)).slice(0,250)
      }
      ready.signal.throwIfAborted()
      const latest = own(id,options.workspaceId), next = legacyData(latest.data)
      for (const column of targets) {
        const previous = next.results[paperId][column.id]
        const result = generated[column.id] ?? { status: paper ? 'failed' as const : 'unavailable' as const, error, findings: [] }
        next.results[paperId][column.id] = result.status === 'ready' || result.status === 'not_mentioned'
          ? result : { ...previous, ...result, findings: previous.findings }
      }
      put(latest,next)
    }
  } catch (error) {
    const latest = own(id,options.workspaceId), next = legacyData(latest.data)
    for (const results of Object.values(next.results)) for (const result of Object.values(results)) if (result.status === 'running') {
      result.status = ready.signal.aborted ? 'interrupted' : 'failed'
      result.error = ready.signal.aborted ? '任务已停止，可继续补齐未完成单元格' : String(error).slice(0,250)
    }
    put(latest,next)
    if (!ready.signal.aborted) throw error
  } finally { jobs.delete(id) }
  return show(own(id,options.workspaceId))
}

export async function synthesizeComparison(id: number, options: RunOptions): Promise<CompareTable> {
  const row = own(id,options.workspaceId), data = show(row).data
  const input = data.columns.filter((column): column is AnalysisColumn => column.kind === 'analysis').flatMap(column => {
    const papers = data.paperIds.flatMap(paperId => {
      const cell = data.results[paperId]?.[column.id]
      const paper = paperFor(paperId, options.workspaceId)
      const findings = cell && ['ready','manual'].includes(cell.status) ? cell.findings.flatMap((finding,index) => finding.evidence.length ? [{
        index, text: finding.text, metric: finding.metric
      }] : []) : []
      return paper && findings.length ? [{paperId,title:paper.title,findings:findings.slice(0,3)}] : []
    })
    return papers.length < 2 ? [] : [{ columnId: column.id, label: column.label, criteria: column.criteria, papers }]
  })
  if (!input.length) throw new Error('至少一个维度需要两篇有核验引文的文献')
  const ready = jobOptions(id, options)
  try {
    const context = ready.modelBinding.contextWindowTokens ?? 32000
    const batches: typeof input[] = []
    const capacity = Math.min(45000, Math.max(2600, context - (ready.modelBinding.maxOutputTokens ?? 4000) - 2200))
    for (const column of input) {
      if (JSON.stringify(column).length > capacity) throw new Error(`维度“${column.label}”超出当前模型上下文，请缩小文献范围或切换模型`)
      const current = batches.at(-1)
      if (current && JSON.stringify([...current,column]).length <= capacity) current.push(column)
      else batches.push([column])
    }
    const differences: ComparisonData['differences'] = []
    for (const batch of batches) differences.push(...await analyzeComparisonDifferences(batch, data.language, ready))
    ready.signal.throwIfAborted()
    const current = show(own(id,options.workspaceId)).data
    if (input.some(column => column.papers.some(paper => !['ready','manual'].includes(current.results[paper.paperId]?.[column.columnId]?.status??'')))) {
      throw new Error('分析期间部分文献已更新，请先重新生成对应单元格')
    }
    return put(row,{...legacyData(row.data),differences})
  } finally { jobs.delete(id) }
}

function workConfig(paperIds: number[], dimensions: string[], previous: CompareTable, language?: ComparisonLanguage): ComparisonConfig {
  if (new Set(paperIds).size < 2) throw new Error('请选择至少两篇不同的文献')
  const labels = [...new Set(dimensions.map(value => value.trim()).filter(Boolean))]
  if (!labels.length) throw new Error('请选择至少一项分析维度')
  const metadata = previous.data.columns.filter(column => column.kind === 'metadata')
  const analysis = labels.map((label,index): AnalysisColumn => {
    const existing = previous.data.columns.find((column): column is AnalysisColumn => column.kind === 'analysis' && column.label === label)
    return existing ?? analysisColumns.find(column => column.label === label) ?? {
      id: `work-${previous.revision}-${index}`, kind: 'analysis', label, criteria: label, valueKind: 'text'
    }
  })
  return { title: previous.title, paperIds: [...new Set(paperIds)], columns: [...metadata,...analysis], language: language ?? previous.data.language }
}

export async function createComparison(paperIds: number[], dimensions: string[], options: RunOptions, language?: ComparisonLanguage) {
  const draft = { title: '对比表', revision: 0, data: newData() } as CompareTable
  const config = comparisonConfigSchema.parse(workConfig(paperIds,dimensions,draft,language))
  if (config.paperIds.some(paperId => !paperFor(paperId, options.workspaceId))) throw new Error('所选文献不在当前工作区')
  const table = createCompare(options.workspaceId)
  configureCompare(table.id,options.workspaceId,table.revision,{...config,title:table.title})
  return generateComparison(table.id,{mode:'missing'},options)
}

export async function updateComparison(id: number, paperIds: number[], dimensions: string[], options: RunOptions, language?: ComparisonLanguage) {
  const table = show(own(id,options.workspaceId))
  const updated = configureCompare(id,options.workspaceId,table.revision,workConfig(paperIds, dimensions, table, language))
  const targets = updated.data.paperIds.flatMap(paperId => updated.data.columns.flatMap(column => column.kind === 'analysis' ? [{paperId,columnId:column.id}] : []))
  return generateComparison(id,{mode:'selected',targets},options)
}

export function restoreComparison(id: number, workspaceId: string, afterRevision: number, title: string, data: unknown): boolean {
  idleTable(id)
  const row = own(id, workspaceId), parsed = storedComparison(data)
  if (!parsed.success || row.revision !== afterRevision) return false
  put(row,parsed.data,title)
  return true
}

export async function exportCompare(id: number, workspaceId: string, format: 'md' | 'csv', win: BrowserWindow | null): Promise<{ path: string } | null> {
  const table = getCompare(id,workspaceId)
  if (!table || !win) throw new Error('对比表不存在或窗口不可用')
  const { columns, paperIds, results, differences } = table.data
  const headers = ['标题', ...columns.map(column => column.label)]
  const rows = paperIds.map(paperId => {
    const paper = table.workspaceId && paperFor(paperId, table.workspaceId)
    return [paper ? paper.title : `#${paperId}（文献不可用）`, ...columns.map(column => {
      if (column.kind === 'metadata') return paper ? String(paper[column.field] ?? '') : ''
      const cell = results[paperId]?.[column.id]
      if (!cell) return '未生成'
      const details = cell.findings.map(finding => {
        const citations = finding.evidence.map(item => `[PDF ${item.page} 页 · #${paperId} · ${item.documentVersion}] ${item.quote}`)
        const historical = finding.historicalPage ? [`[历史页码 ${finding.historicalPage} · 待核验]`] : []
        return [finding.text,finding.translation,...citations,...historical].filter(Boolean).join('\n')
      })
      return [cell.status === 'ready' ? '' : comparisonResultLabels[cell.status],...details].filter(Boolean).join('\n')
    })]
  })
  const md = (value: string) => value.replace(/\|/g,'\\|').replace(/\r?\n/g,'<br>')
  const csv = (value: string) => `"${(/^[\s]*[=+@-]/.test(value) ? "'" + value : value).replace(/"/g,'""')}"`
  const lines = [headers,...rows]
  if (differences.length) {
    lines.push(['差异分析', ...columns.map(() => '')])
    for (const difference of differences) lines.push([difference.text + (difference.translation ? ` / ${difference.translation}` : ''), ...columns.map(column => column.id === difference.columnId
      ? difference.references.map(ref => {
        const evidence = results[ref.paperId]?.[column.id]?.findings[ref.findingIndex]?.evidence[0]
        return evidence ? `#${ref.paperId} PDF ${evidence.page} 页` : `#${ref.paperId}`
      }).join('；') : '')])
  }
  const content = format === 'csv' ? '\ufeff' + lines.map(line => line.map(csv).join(',')).join('\r\n') :
    [`# ${table.title}`,`输出语言 · ${comparisonLanguages[table.data.language]}`,'',
      ...lines.flatMap((line,index) => [`| ${line.map(md).join(' | ')} |`,...(index === 0 ? [`| ${line.map(() => '---').join(' | ')} |`] : [])])].join('\n')
  const selection = await dialog.showSaveDialog(win,{title:'导出对比表',defaultPath:`${table.title.replace(/[<>:"/\\|?*]/g,'-')}.${format}`,
    filters:[{name:format==='md'?'Markdown':'CSV',extensions:[format]}]})
  if (selection.canceled || !selection.filePath) return null
  await fs.writeFile(selection.filePath,content,'utf8')
  return { path: selection.filePath }
}
