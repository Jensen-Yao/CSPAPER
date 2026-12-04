import type { CitationEvidence, CitationGraphResult, CitationNeighbor, CitationNode, CitationRelation, LocalReference } from '../shared/citation-graph'
import { readLocalReferences, referenceDoi } from '../shared/citation-graph'
import { documentVersion } from './chat/context'
import { getDb, getSettings } from './db'
import { extractPagesCached } from './ingest'
import { fetchAcademicEndpoint, webEnabled } from './net'
import { storedPaperSourceUrl } from './paper-files'

interface CatalogRow {
  id: number
  slug: string
  title: string
  year: number | null
  doi: string | null
  csl: string | null
  path: string
  source_kind: 'pdf' | 'record'
  file_mtime: number | null
  file_size: number | null
}

interface IndexedReferences {
  version: string
  status: CitationGraphResult['seedStatus']
  refs: LocalReference[]
}

const INDEX_VERSION = 'refs-v2:'
const TITLE_GAPS = /[^\p{L}\p{N}]/gu

function titleKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(TITLE_GAPS, '')
}

function asNode(row: CatalogRow, providerId = ''): CitationNode {
  const doi = referenceDoi(row.doi)
  const url = doi ? 'https://doi.org/' + doi : providerId ? 'https://openalex.org/' + providerId : undefined
  return { key: 'paper:' + row.id, paperId: row.id, title: row.title, sourceKind: row.source_kind,
    ...(row.year ? { year: row.year } : {}), ...(doi ? { doi } : {}), ...(url ? { url } : {}) }
}

function createStore() {
  const db = getDb()
  db.exec('CREATE TABLE IF NOT EXISTS citation_local_index (paper_id INTEGER PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE, version TEXT NOT NULL, result TEXT NOT NULL)')
  return {
    rows: db.prepare('SELECT paper_id, result FROM citation_local_index WHERE paper_id IN (SELECT id FROM active_papers)'),
    update: db.prepare('INSERT INTO citation_local_index (paper_id, version, result) VALUES (?, ?, ?) ON CONFLICT(paper_id) DO UPDATE SET version=excluded.version,result=excluded.result')
  }
}

function diskVersion(row: CatalogRow): string {
  return INDEX_VERSION + documentVersion(row.path)
}

async function indexPaper(row: CatalogRow, version: string, signal?: AbortSignal): Promise<IndexedReferences> {
  if (version.endsWith(':missing')) return { refs: [], status: 'unavailable', version }
  try {
    const pages = await extractPagesCached(row.path, { timeoutMs: 15000, signal })
    signal?.throwIfAborted()
    const refs = readLocalReferences(pages)
    return { refs, status: refs.length ? 'parsed' : 'unrecognized', version }
  } catch {
    signal?.throwIfAborted()
    return { refs: [], status: 'unavailable', version }
  }
}

interface OpenAlexWork {
  id?: string
  doi?: string
  display_name?: string
  publication_year?: number
  referenced_works?: string[]
  cited_by_count?: number
}

async function openAlex<T>(params: Record<string, string>, signal?: AbortSignal): Promise<T> {
  return JSON.parse(await fetchAcademicEndpoint('openalex', params, { signal, timeoutMs: 12000 })) as T
}

function openAlexId(value: string | undefined): string {
  return value?.match(/(?:^|\/)(W\d+)$/i)?.[1].toUpperCase() ?? ''
}

function openAlexRecordId(row: CatalogRow): string {
  const source = storedPaperSourceUrl(row)
  if (!source) return ''
  try {
    const url = new URL(source)
    return url.origin === 'https://openalex.org' && /^\/W\d+\/?$/i.test(url.pathname)
      ? openAlexId(url.pathname.replace(/\/$/, '')) : ''
  } catch { return '' }
}

type LookupNode = (doi: string | undefined, providerId?: string) => CitationNode | undefined

function remoteNode(work: OpenAlexWork, lookup: LookupNode): CitationNode | undefined {
  const id = openAlexId(work.id)
  if (!id) return undefined
  const doi = referenceDoi(work.doi)
  return lookup(doi, id) ?? { key: doi ? 'doi:' + doi : 'openalex:' + id, title: work.display_name || id,
    ...(doi ? { doi } : {}), ...(work.publication_year ? { year: work.publication_year } : {}), url: 'https://openalex.org/' + id }
}

async function fetchOpenAlex(seed: CitationNode, lookup: LookupNode, signal?: AbortSignal): Promise<{ edges: CitationEvidence[]; coverage: string }> {
  if (!webEnabled()) throw new Error('联网已在设置中关闭')
  const providerId = seed.doi ? '' : openAlexId(seed.url)
  if (!seed.doi && !providerId) throw new Error('补充 DOI 后可查找外部引证')
  const filter = seed.doi ? 'doi:' + seed.doi : 'openalex_id:' + providerId
  const data = await openAlex<{ results?: OpenAlexWork[] }>({ filter, per_page: '1',
    select: 'id,referenced_works,cited_by_count' }, signal)
  const subject = data.results?.[0]
  const subjectId = openAlexId(subject?.id)
  if (!subject || !subjectId) throw new Error('OpenAlex 未匹配到该文献')

  const refs = (subject.referenced_works ?? []).map(openAlexId).filter(Boolean)
  const request = (filter: string, limit: number): Promise<{ results?: OpenAlexWork[] }> => openAlex({
    filter, per_page: String(limit), select: 'id,doi,display_name,publication_year'
  }, signal)
  const [references, citations] = await Promise.allSettled([
    refs.length ? request('openalex_id:' + refs.slice(0, 40).join('|'), 40) : Promise.resolve({ results: [] as OpenAlexWork[] }),
    subject.cited_by_count ? request('cites:' + subjectId, 40) : Promise.resolve({ results: [] as OpenAlexWork[] })
  ])
  const edges: CitationEvidence[] = []
  const url = 'https://openalex.org/' + subjectId
  for (const row of references.status === 'fulfilled' ? references.value.results ?? [] : []) {
    const node = remoteNode(row, lookup)
    if (node && node.key !== seed.key) edges.push({ source: 'OpenAlex', from: seed, to: node, url })
  }
  for (const row of citations.status === 'fulfilled' ? citations.value.results ?? [] : []) {
    const node = remoteNode(row, lookup)
    if (node && node.key !== seed.key) edges.push({ source: 'OpenAlex', from: node, to: seed, url: 'https://openalex.org/' + openAlexId(row.id) })
  }
  const referencesLabel = references.status === 'fulfilled' ? String(references.value.results?.length ?? 0) : '获取失败'
  const citationsLabel = citations.status === 'fulfilled' ? String(citations.value.results?.length ?? 0) : '获取失败'
  return { edges, coverage: 'OpenAlex 参考文献 ' + referencesLabel + ' / ' + refs.length + '，引证文献 ' + citationsLabel + ' / ' + (subject.cited_by_count ?? '未知') }
}

// One directed edge can have several independent evidence records.
export function citationNeighbors(seed: CitationNode, evidence: CitationEvidence[]): CitationNeighbor[] {
  const outgoing = new Map<string, CitationEvidence[]>()
  const incoming = new Map<string, CitationEvidence[]>()
  for (const edge of evidence) {
    if (edge.from.key === edge.to.key) continue
    const out = outgoing.get(edge.from.key)
    if (out) out.push(edge)
    else outgoing.set(edge.from.key, [edge])
    const inc = incoming.get(edge.to.key)
    if (inc) inc.push(edge)
    else incoming.set(edge.to.key, [edge])
  }
  const result = new Map<string, CitationNeighbor>()
  const add = (relation: CitationRelation, node: CitationNode, records: CitationEvidence[], witness?: CitationNode): void => {
    if (node.key === seed.key) return
    const key = relation + ':' + node.key
    const item = result.get(key) ?? { relation, node, witnesses: [], evidence: [] }
    if (witness && !item.witnesses.some(value => value.key === witness.key)) item.witnesses.push(witness)
    for (const record of records) if (!item.evidence.includes(record)) item.evidence.push(record)
    result.set(key, item)
  }
  for (const edge of outgoing.get(seed.key) ?? []) {
    add('references', edge.to, [edge])
    for (const next of outgoing.get(edge.to.key) ?? []) add('secondReferences', next.to, [edge, next], edge.to)
    for (const next of incoming.get(edge.to.key) ?? []) add('sharedReferences', next.from, [edge, next], edge.to)
  }
  for (const edge of incoming.get(seed.key) ?? []) {
    add('citedBy', edge.from, [edge])
    for (const next of incoming.get(edge.from.key) ?? []) add('secondCitedBy', next.from, [edge, next], edge.from)
    for (const next of outgoing.get(edge.from.key) ?? []) add('coCited', next.to, [edge, next], edge.from)
  }
  return [...result.values()].sort((a, b) => b.witnesses.length - a.witnesses.length || a.node.title.localeCompare(b.node.title, 'zh-Hans'))
}

export async function loadCitationGraph(paperId: number, options: { scan?: boolean; online?: boolean; signal?: AbortSignal } = {}): Promise<CitationGraphResult> {
  const settings = getSettings()
  const rows = getDb().prepare('SELECT id, slug, title, year, doi, csl, path, source_kind, file_mtime, file_size FROM active_papers').all() as CatalogRow[]
  const seedRow = rows.find(row => row.id === paperId)
  if (!seedRow) throw new Error('当前文库中找不到这篇文献')
  const seed = asNode(seedRow, openAlexRecordId(seedRow))
  const store = createStore()
  const cached = new Map<number, IndexedReferences>()
  for (const row of store.rows.all() as Array<{ paper_id: number; result: string }>) {
    try { cached.set(row.paper_id, JSON.parse(row.result) as IndexedReferences) } catch { /* index can be rebuilt */ }
  }
  const nodesByDoi = new Map<string, CitationNode>()
  const nodesByTitle = new Map<string, CitationNode | null>()
  const nodesByOpenAlexId = new Map<string, CitationNode>()
  for (const row of rows) {
    const providerId = options.online && (row.source_kind === 'record' || row.csl) ? openAlexRecordId(row) : ''
    const node = asNode(row, providerId)
    if (node.doi && (!nodesByDoi.has(node.doi) || row.id === seed.paperId)) nodesByDoi.set(node.doi, node)
    if (providerId && !nodesByOpenAlexId.has(providerId)) nodesByOpenAlexId.set(providerId, node)
    const key = titleKey(row.title)
    nodesByTitle.set(key, nodesByTitle.has(key) ? null : node)
  }
  const lookup: LookupNode = (doi, providerId) => (doi ? nodesByDoi.get(doi) : undefined)
    ?? (providerId ? nodesByOpenAlexId.get(providerId) : undefined)
  const evidence: CitationEvidence[] = []
  let scanned = 0
  let unreadable = 0
  let seedStatus: CitationGraphResult['seedStatus'] = seed.sourceKind === 'record' ? 'record' : 'unavailable'

  for (const row of rows) {
    options.signal?.throwIfAborted()
    if (row.source_kind !== 'pdf') continue
    let local = cached.get(row.id)
    const version = options.scan || row.id === paperId ? diskVersion(row) : local && row.file_mtime != null && row.file_size != null ?
      INDEX_VERSION + Math.round(row.file_mtime) + ':' + row.file_size : ''
    if ((!local || local.version !== version || local.status === 'unavailable') && (options.scan || row.id === paperId)) {
      local = await indexPaper(row, version, options.signal)
      if (getSettings().libraryPath !== settings.libraryPath) throw new Error('文库已切换，请重新打开引文图')
      store.update.run(row.id, version, JSON.stringify(local))
    }
    if (!local || local.version !== version) continue
    scanned++
    if (local.status !== 'parsed') unreadable++
    if (row.id === paperId) seedStatus = local.status
    const from = asNode(row)
    for (const entry of local.refs) {
      const key = entry.title ? titleKey(entry.title) : ''
      const to = lookup(entry.doi) ?? (key.length >= 12 ? nodesByTitle.get(key) : undefined) ?? {
        key: entry.doi ? 'doi:' + entry.doi : 'unmatched:' + row.id + ':' + entry.ordinal + ':' + entry.page,
        title: entry.title || entry.raw,
        ...(entry.doi ? { doi: entry.doi, url: 'https://doi.org/' + entry.doi } : {})
      }
      evidence.push({ source: 'PDF', from, to, raw: entry.raw, page: entry.page, version: local.version.slice(INDEX_VERSION.length) })
    }
  }
  let onlineError: string | undefined
  let onlineCoverage: string | undefined
  if (options.online) {
    try {
      const online = await fetchOpenAlex(seed, lookup, options.signal)
      for (const edge of online.edges) evidence.push(edge)
      onlineCoverage = online.coverage
    } catch (error) {
      onlineError = String(error).replace(/^Error:\s*/, '').slice(0, 150)
    }
  }
  if (getSettings().libraryPath !== settings.libraryPath) throw new Error('文库已切换，请重新打开引文图')
  return { seed, neighbors: citationNeighbors(seed, evidence), scanned, total: rows.filter(row => row.source_kind === 'pdf').length,
    unreadable, seedStatus, ...(onlineError ? { onlineError } : {}), ...(onlineCoverage ? { onlineCoverage } : {}) }
}
