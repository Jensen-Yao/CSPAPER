import { z } from 'zod'
import type { AcademicCollectOutcome } from '../shared/web'
import { getDb, getSettings } from './db'
import { importTranslated } from './translators'
import { normalizeDoi, normalizeUrl } from './web-search'
import { storedPaperSourceUrl } from './paper-files'

const recordSchema = z.object({
  id: z.string().min(1).max(2048),
  title: z.string().trim().min(1).max(1500),
  url: z.string().max(4096).optional(),
  doi: z.string().max(1024).optional(),
  authors: z.string().max(4096).optional(),
  venue: z.string().max(1000).optional(),
  snippet: z.string().max(4000).optional(),
  year: z.number().int().min(1).max(9999).optional()
})

type AcademicRecord = z.infer<typeof recordSchema>
type StoredRecord = { id: number; slug: string; path: string; title: string; authors: string; year: number | null; doi: string | null; csl: string | null; source_kind: 'pdf' | 'record' }

function qualifiedUrl(value: string | undefined): string {
  if (!value) return ''
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? normalizeUrl(value) : ''
  } catch { return '' }
}

function matchRecord(records: StoredRecord[], input: AcademicRecord, doi: string | undefined, url: string): StoredRecord | undefined {
  const byDoi = doi ? records.find(row => normalizeDoi(row.doi) === doi) : undefined
  if (byDoi) return byDoi
  const normalize = (value: string): string => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const title = normalize(input.title)
  const author = input.authors?.split(/[;,，；]/)[0]
  let candidate: StoredRecord | undefined
  for (const row of records) {
    if (doi && row.doi && normalizeDoi(row.doi) !== doi) continue
    if (url && (row.csl || row.source_kind === 'record') && qualifiedUrl(storedPaperSourceUrl(row)) === url) return row
    if (title.length >= 15 && input.year && author && row.year === input.year && normalize(row.title) === title &&
      normalize(row.authors.split(/[;,，；]/)[0]) === normalize(author)) {
      if (candidate) return undefined
      candidate = row
    }
  }
  return candidate
}

let collectionQueue: Promise<unknown> = Promise.resolve()

export function collectAcademicRecords(items: unknown, send: (event: string, payload: unknown) => void): Promise<AcademicCollectOutcome[]> {
  const parsed = z.array(recordSchema).min(1).max(100).parse(items)
  const workspace = getSettings().libraryPath
  const run = collectionQueue.then(async () => {
    const db = getDb()
    const stored = db.prepare('SELECT id, slug, path, title, authors, year, doi, csl, source_kind FROM active_papers')
    const bySlug = db.prepare('SELECT id FROM active_papers WHERE slug=? ORDER BY id DESC LIMIT 1')
    const outcomes: AcademicCollectOutcome[] = []
    for (const input of parsed) {
      if (getSettings().libraryPath !== workspace) {
        outcomes.push({ id: input.id, error: '文库已切换，请重新选择收藏目标' })
        continue
      }
      const doi = normalizeDoi(input.doi)
      const url = qualifiedUrl(input.url)
      const exists = matchRecord(stored.all() as StoredRecord[], input, doi, url)
      if (exists) {
        outcomes.push({ id: input.id, paperId: exists.id, existing: true })
        continue
      }
      const result = await importTranslated({
        csl: { type: 'article-journal', title: input.title, ...(doi ? { DOI: doi } : {}), ...(url ? { URL: url } : {}),
          ...(input.authors ? { author: input.authors.split(/[;,，；]/).map(literal => ({ literal: literal.trim() })).filter(author => author.literal) } : {}),
          ...(input.year ? { issued: { 'date-parts': [[input.year]] } } : {}), ...(input.venue ? { 'container-title': input.venue } : {}),
          ...(input.snippet ? { abstract: input.snippet } : {}) },
        category: 'inbox', origin: url || undefined
      }, send)
      const found = result.slug ? bySlug.get(result.slug) as { id: number } | undefined : undefined
      outcomes.push(found ? { id: input.id, paperId: found.id } : { id: input.id, error: result.error ?? '入库后未找到题录' })
    }
    if (outcomes.some(item => item.paperId)) send('papers:changed', { ids: outcomes.flatMap(item => item.paperId ? [item.paperId] : []) })
    return outcomes
  })
  collectionQueue = run.catch(() => {})
  return run
}
