import { z } from 'zod'

export const comparisonLanguageSchema = z.enum(['zh', 'en', 'original', 'bilingual'])
export type ComparisonLanguage = z.infer<typeof comparisonLanguageSchema>
export const comparisonLanguages: Record<ComparisonLanguage, string> = {
  zh: '中文', en: 'English', original: '原文语言', bilingual: '中英双语'
}

export const comparisonFieldSchema = z.enum(['authors', 'venue', 'year', 'category', 'doi'])
export type ComparisonField = z.infer<typeof comparisonFieldSchema>
export const comparisonFieldLabels: Record<ComparisonField, string> = {
  authors: '作者', venue: '期刊名称', year: '发表年份', category: '分类', doi: 'DOI'
}

const columnId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/)
export const comparisonColumnSchema = z.discriminatedUnion('kind', [
  z.object({ id: columnId, kind: z.literal('metadata'), field: comparisonFieldSchema, label: z.string().trim().min(1).max(100) }),
  z.object({ id: columnId, kind: z.literal('analysis'), label: z.string().trim().min(1).max(100),
    criteria: z.string().trim().max(1500), valueKind: z.enum(['text', 'metric']) })
])
export type ComparisonColumn = z.infer<typeof comparisonColumnSchema>
export type AnalysisColumn = Extract<ComparisonColumn, { kind: 'analysis' }>

export const metadataColumns: ComparisonColumn[] = Object.entries(comparisonFieldLabels).map(([field, label]) => ({
  id: `meta-${field}`, kind: 'metadata', field: field as ComparisonField, label
}))

export const analysisColumns: AnalysisColumn[] = [
  { id: 'problem', kind: 'analysis', label: '研究问题', criteria: '作者研究的问题、被比较的对象和目标。', valueKind: 'text' },
  { id: 'method', kind: 'analysis', label: '研究方法', criteria: '研究设计、技术路线、方法或模型及对照。', valueKind: 'text' },
  { id: 'dataset', kind: 'analysis', label: '数据与实验', criteria: '数据集或样本、规模、划分以及评测协议。', valueKind: 'text' },
  { id: 'metrics', kind: 'analysis', label: '评价指标', criteria: '指标名称、明确数值、单位、条件和对照基线。', valueKind: 'metric' },
  { id: 'results', kind: 'analysis', label: '核心结论', criteria: '作者报告的核心结论和对应实验条件。', valueKind: 'text' },
  { id: 'limitations', kind: 'analysis', label: '局限性', criteria: '原文明确报告的限制或适用范围。', valueKind: 'text' }
]

export const defaultComparisonColumns = [metadataColumns[0], metadataColumns[1], analysisColumns[0], analysisColumns[4]]

export const comparisonConfigSchema = z.object({
  title: z.string().trim().min(1).max(180),
  paperIds: z.array(z.number().int().positive()).max(50),
  columns: z.array(comparisonColumnSchema).max(17),
  language: comparisonLanguageSchema
}).superRefine(({ paperIds, columns }, ctx) => {
  if (new Set(paperIds).size !== paperIds.length) ctx.addIssue({ code: 'custom', message: '同一篇文献只能添加一次' })
  if (new Set(columns.map(column => column.id)).size !== columns.length) ctx.addIssue({ code: 'custom', message: '列 ID 必须唯一' })
  if (columns.filter(column => column.kind === 'analysis').length > 12) ctx.addIssue({ code: 'custom', message: '每张表最多设置 12 个分析维度' })
})
export type ComparisonConfig = z.infer<typeof comparisonConfigSchema>

export const comparisonEvidenceSchema = z.object({
  page: z.number().int().positive(), quote: z.string().min(1).max(800), documentVersion: z.string().min(1)
})
export type ComparisonEvidence = z.infer<typeof comparisonEvidenceSchema>

export const comparisonFindingSchema = z.object({
  text: z.string().trim().min(1).max(2500), translation: z.string().trim().max(2500).optional(),
  evidence: z.array(comparisonEvidenceSchema).max(4), historicalPage: z.number().int().positive().optional(), manual: z.boolean().optional(),
  metric: z.object({ name: z.string(), value: z.string(), unit: z.string(), dataset: z.string(), split: z.string(),
    baseline: z.string(), conditions: z.string() }).optional()
})
export type ComparisonFinding = z.infer<typeof comparisonFindingSchema>

export const comparisonResultSchema = z.object({
  status: z.enum(['ready', 'not_mentioned', 'unavailable', 'insufficient', 'failed', 'interrupted', 'stale', 'legacy', 'manual', 'running']),
  findings: z.array(comparisonFindingSchema).max(12), locked: z.boolean().optional(),
  documentVersion: z.string().optional(), error: z.string().optional()
})
export type ComparisonResult = z.infer<typeof comparisonResultSchema>

export const comparisonResultLabels: Record<ComparisonResult['status'], string> = {
  ready: '引用已定位', not_mentioned: '原文未提及', unavailable: '无可读正文', insufficient: '证据不足',
  failed: '生成失败', interrupted: '任务已中断', stale: '待更新', legacy: '历史结果 · 待核验', manual: '含手工补充', running: '正在生成'
}

export const comparisonDifferenceSchema = z.object({
  columnId: z.string(), text: z.string().trim().min(1).max(2000), translation: z.string().trim().max(2000).optional(),
  references: z.array(z.object({ paperId: z.number().int().positive(), findingIndex: z.number().int().nonnegative() })).min(2).max(12)
})
export type ComparisonDifference = z.infer<typeof comparisonDifferenceSchema>

const comparisonDataSchema = z.object({
  version: z.literal(2), paperIds: z.array(z.number().int().positive()), columns: z.array(comparisonColumnSchema),
  language: comparisonLanguageSchema, results: z.record(z.string(), z.record(z.string(), comparisonResultSchema)),
  differences: z.array(comparisonDifferenceSchema).default([])
})
export type ComparisonData = z.infer<typeof comparisonDataSchema>

export interface CompareTable {
  id: number
  title: string
  workspaceId: string | null
  revision: number
  created_at: string
  data: ComparisonData & {
    /** Compatibility projection for existing Work and export consumers. */
    dimensions: string[]
    fields: string[]
    cells: Record<string, Record<string, { t: string; p: number | null }[]>>
  }
}

export const comparisonTargetSchema = z.object({ paperId: z.number().int().positive(), columnId: z.string().min(1) })
export type ComparisonTarget = z.infer<typeof comparisonTargetSchema>
export const comparisonSelectionSchema = z.object({
  mode: z.enum(['missing', 'selected']), targets: z.array(comparisonTargetSchema).max(600).optional()
})
export type ComparisonSelection = z.infer<typeof comparisonSelectionSchema>

export function storedComparison(value: unknown) {
  return comparisonDataSchema.safeParse(value)
}
