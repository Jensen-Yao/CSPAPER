import type { ChatApi } from '../../shared/chat-api'
import type { EvidencePdf } from '../../shared/sources'
import type { CompareTable, ComparisonConfig, ComparisonSelection } from '../../shared/comparison'
import { BRAND_BLUE, type Theme } from '../../shared/theme'

export interface Paper {
  id: number
  slug: string
  title: string
  authors: string
  year: number | null
  venue: string
  category: string
  path: string
  status: string
  n_pages: number
  indexed: number
  source_kind: 'pdf' | 'record'
  chunk_count?: number
  added_at: string
  opened_at?: string | null
  summary?: string
  // v0.6.0 扩展
  doi?: string | null
  item_type?: string | null
  file_mtime?: number
  file_size?: number
  furthest_page?: number
  last_page?: number
  read_seconds?: number
  cited_by?: number | null
  jcr?: string | null
  tags?: string[]
}

// 阅读状态五态（W2，对标 Reading List）
export const STATUS_META: Record<string, { label: string; icon: string; color: string }> = {
  todo: { label: '稍后读', icon: '🕓', color: BRAND_BLUE },
  unread: { label: '待读', icon: '-new', color: '#98a2ab' },
  reading: { label: '在读', icon: '📖', color: '#6b7fa3' },
  read: { label: '已读', icon: '✅', color: '#7a9e7e' },
  paused: { label: '暂不读', icon: '⏸', color: '#a37f9e' }
}
import { READING_STATUSES } from '../../shared/paper'
export const STATUS_KEYS: string[] = [...READING_STATUSES]

// 多服务商配置（设置页可维护多套，对话界面切换模型时自动激活所属配置）
import type { ModelCaps, ProviderProfile } from '../../shared/settings-models'
export type { ModelCaps, ProviderProfile } from '../../shared/settings-models'

export interface Settings {
  libraryPath: string
  apiFormat?:import('../../shared/settings-models').ApiFormat
  apiBase: string
  apiKey: string
  model: string
  models?: string[]
  thinkingLevel?: string
  provider: string
  embedProvider: 'local' | 'zhipu' | 'ollama'
  ollamaUrl: string
  ollamaEmbedModel: string
  translateTarget: string
  theme: Theme
  setupDone?: boolean
  profiles?: ProviderProfile[]
  modelBindingId?: string
  agentModelBindingId?: string
  renameTemplate?: string
  closeToTray?: boolean
  disabledTranslators?: string[]
  zoteroUserId?: string
  zoteroApiKey?: string
  zoteroAutoSync?: boolean
  agentModel?: string
  agentMaxSteps?: number
  agentTimeoutMinutes?: number
  agentGoal?: string
  proxyUrl?: string
  webEnabled?: boolean
  webUseBrowserSession?: boolean
  webSearchProvider?: '' | 'brave' | 'tavily' | 'exa' | 'serper'
  webSearchKey?: string
  webAcademicOnly?: boolean
  imageModel?: string
  readingFocus?: import('../../shared/calendar').ReadingFocusSettings
}

// 标签（W1）
export interface TagRow {
  id: number
  name: string
  color: string
  count: number
}

// 抓取脚本信息（W13）
export interface ScriptInfo {
  id: string
  name: string
  type: 'web' | 'search'
  matches: string[]
  source: 'builtin' | 'user'
  disabled: boolean
  file: string
  note?: string
}

// 引文样式（W8）
export interface StyleInfo {
  id: string
  name: string
  kind: 'builtin' | 'csl'
  numeric: boolean
  note?: string
  engineRequired?: boolean
}

export interface HighlightRect {
  x: number
  y: number
  w: number
  h: number
}

export interface Highlight {
  id: number
  page: number
  rects: HighlightRect[]
  text: string
  color?: string
  comment?: string | null
  tag?: string | null
}

export interface ImportOutcome {
  file: string
  path?: string
  ok: boolean
  slug?: string
  title?: string
  category?: string
  classified?: boolean
  skipped?: boolean
  error?: string
}

// 导入预检（逐篇 AI 识别，不落盘）：弹窗队列每行的推荐分类来源
export interface ImportPreviewItem {
  file: string
  path: string
  ok: boolean
  category?: string
  title?: string
  error?: string
}

// Zotero 库条目预览（导入弹窗队列行）
export interface ZoteroPaper {
  key: string
  scope?: string
  doi?: string
  annotations?: Array<{key:string;page:number|null;text:string;comment:string}>
  itemType: string
  title: string
  authors: string
  year: number | null
  venue: string
  collections: string[]
  pdf: string
}

export interface ZoteroPreviewResult {
  dataDir: string
  items: ZoteroPaper[]
  error?: string
}

export interface ZoteroOutcome {
  key: string
  scope?: string
  title: string
  ok: boolean
  category?: string
  skipped?: boolean
  error?: string
}

export type ZoteroRepairStatus = 'repairable' | 'no_zotero_key' | 'item_missing' | 'pdf_missing_or_absent' | 'already_pdf' | 'error'

export interface ZoteroRepairCandidate {
  paperId: number
  slug: string
  title: string
  zoteroKey: string
  status: ZoteroRepairStatus
  sourcePath?: string
  reason?: string
  error?: string
}

export interface ZoteroRepairPreview {
  dataDir: string
  error?: string
  total: number
  counts: Record<ZoteroRepairStatus, number>
  candidates: ZoteroRepairCandidate[]
}

export interface ZoteroRepairApplyResult {
  dataDir: string
  total: number
  repaired: number
  failed: number
  skipped: number
  outcomes: ZoteroRepairCandidate[]
}

export type OaRepairStatus = 'available' | 'not_available' | 'no_identifier' | 'no_match' | 'download_failed' | 'invalid_pdf' | 'cancelled' | 'error'

export interface OaRepairCandidate {
  paperId: number
  slug: string
  title: string
  doi: string | null
  status: OaRepairStatus
  pdfUrl?: string
  landingUrl?: string
  sourceName?: string
  license?: string | null
  matchedBy?: 'doi' | 'title'
  reason?: string
}

export interface OaRepairPreview {
  total: number
  counts: Record<OaRepairStatus, number>
  candidates: OaRepairCandidate[]
}

export interface OaRepairOutcome extends OaRepairCandidate {
  repaired: boolean
  bytes?: number
  operationId?: string
  backupDir?: string
  error?: string
}

export interface OaRepairApplyResult {
  total: number
  repaired: number
  failed: number
  skipped: number
  cancelled?: boolean
  outcomes: OaRepairOutcome[]
}

export interface OaRepairProgress {
  phase: 'preview' | 'apply'
  done: number
  total: number
  current: string
}

// 题录文件（RIS/EndNote/CNKI 导出）解析出的条目
export interface RecordEntry {
  title: string
  authors: string
  year: number | null
  venue: string
  doi?: string
  abstract?: string
}

export interface RecordOutcome {
  title: string
  ok: boolean
  slug?: string
  error?: string
}

export interface MobilePackResult {
  papers: number
  highlights: number
  bytes: number
  omitted: number
}

export interface MobileMergeResult {
  mergedHighlights: number
  removedHighlights: number
  mergedStatus: number
  mergedSummaries: number
  mergedNotes: number
  mergedProgress: number
  readSeconds: number
  skipped: number
  conflicts: string[]
}

// 卡片详情栏（信息 / 摘要 / 笔记 / 附件）
export interface PaperExtract {
  paper_id: number
  problem: string
  method: string
  dataset: string
  metrics: string
  results: string
  limitations: string
  novelty: string
  future: string
  extracted_at: string
}
export interface PaperDetail {
  id: number
  slug: string
  title: string
  authors: string
  year: number | null
  venue: string
  category: string
  status: string
  added_at: string
  summary: string | null
  abstract: string
  source_kind: 'pdf' | 'record'
  chunk_count: number
  files: string[]
  notesCount: number
  myNotes: string
  zoteroLibrary?: 'personal'|'group'|null
  doi?: string | null
  volume?: string | null
  issue?: string | null
  pages?: string | null
  publisher?: string | null
  language?: string | null
}

// 深度搜索命中（正文 / 划词笔记）
export interface DeepHit {
  id: number
  slug: string
  title: string
  snippet: string
  page: number | null
  from: 'content' | 'note'
}

export interface SourceRef {
  paperId?:number
  n: number
  slug: string
  title: string
  page: number
  // 命中块原文（截断），引用跳转用它定位到页内真实段落
  snippet?: string
  documentVersion?: string
  currentVersion?: string
  versionChanged?: boolean
}

export interface ChatMsg {
  role: 'user' | 'assistant'
  content: string
  sources?: SourceRef[]
}

// 统计仪表盘（W7）
export interface StatsOverview {
  totalPapers: number
  totalReadSeconds: number
  readingPapers: number
  topRead: Array<{ id: number; title: string; seconds: number }>
  monthly: Array<{ ym: string; added: number; readSeconds: number }>
  categories: Array<{ name: string; count: number }>
  statuses: Array<{ status: string; count: number }>
  words: Array<{ w: string; n: number }>
}

declare global {
  interface Window {
    api: {
      getSettings: () => Promise<Settings>
      saveSettings: (patch: Partial<Settings>) => Promise<Settings>
      pickLibrary: () => Promise<string | null>
      scanLibrary: (libPath?: string) => Promise<{ added: number; updated: number; total: number; indexing: boolean }>
      appQuit: () => Promise<boolean>
      listPapers: () => Promise<Paper[]>
      listCategories: () => Promise<string[]>
      setStatus: (id: number, status: string) => Promise<void>
      readEvidencePdf: (id:number,stamp:string)=>Promise<EvidencePdf>
      readPdf: (p: string) => Promise<ArrayBuffer>
      indexStatus: () => Promise<{ papers: number; indexed: number; chunks: number; recordOnly: number; fulltext: number; running: boolean }>
      rebuildIndex: () => Promise<boolean>
      startIndex: () => void
      pathForFile: (file: File) => string
      pickImport: () => Promise<string[]>
      importPapers: (items: Array<{ path: string; category?: string }>) => Promise<{ outcomes: ImportOutcome[]; scan: { added: number; updated: number; total: number } }>
      loadSamples: (slug?:string) => Promise<{ outcomes: ImportOutcome[]; scan: { added: number; updated: number; total: number } }>
      previewImport: (paths: string[]) => Promise<ImportPreviewItem[]>
      zoteroDetect: () => Promise<{ dataDir: string | null; candidates: string[] }>
      zoteroPickDir: () => Promise<string | null>
      zoteroPreview: (dataDir?: string) => Promise<ZoteroPreviewResult>
      zoteroImport: (items: Array<{ key: string; category?: string; scope?: string }>) => Promise<ZoteroOutcome[]>
      zoteroOpenItem: (id:number) => Promise<void>
      zoteroExportRis: (ids?: number[]) => Promise<{papers:number}|null>
      zoteroRepairPreview: (dataDir?: string) => Promise<ZoteroRepairPreview>
      zoteroRepairApply: (dataDir?: string, paperIds?: number[]) => Promise<ZoteroRepairApplyResult>
      onZoteroProgress: (cb: (p: { done: number; total: number; current: string }) => void) => () => void
      oaRepairPreview: (paperIds?: number[]) => Promise<OaRepairPreview>
      oaRepairApply: (paperIds: number[]) => Promise<OaRepairApplyResult>
      oaRepairCancel: () => Promise<boolean>
      onOaRepairProgress: (cb: (p: OaRepairProgress) => void) => () => void
      onZoteroFile: (cb: (o: ZoteroOutcome) => void) => () => void
      recordsPickParse: () => Promise<{ file: string; entries: RecordEntry[] } | null>
      recordsImport: (entries: RecordEntry[], category: string) => Promise<RecordOutcome[]>
      onRecordsProgress: (cb: (p: { done: number; total: number; current: string }) => void) => () => void
      onRecordsFile: (cb: (o: RecordOutcome) => void) => () => void
      exportMobilePack: (category?: string) => Promise<MobilePackResult | null>
      mergeMobileNotes: () => Promise<MobileMergeResult | null>
      onMobileProgress: (cb: (p: { done: number; total: number; current: string }) => void) => () => void
      onAppNotice: (cb: (p: { title: string; detail: string }) => void) => () => void
      deepSearch: (q: string) => Promise<DeepHit[]>
      summarizePaper: (id: number) => Promise<string>
      compareList: () => Promise<CompareTable[]>
      compareGet: (id: number) => Promise<CompareTable | null>
      compareCreate: (title?: string,paperIds?:number[]) => Promise<CompareTable>
      compareClaim: (id: number) => Promise<CompareTable>
      compareDelete: (id: number, revision: number) => Promise<boolean>
      compareConfigure: (id: number, revision: number, data: ComparisonConfig) => Promise<CompareTable>
      compareEditCell: (id: number, revision: number, paperId: number, columnId: string, input: {text?: string;locked: boolean}) => Promise<CompareTable>
      compareGenerate: (id: number, selection: ComparisonSelection) => Promise<CompareTable>
      compareAnalyze: (id: number) => Promise<CompareTable>
      compareCancel: (id: number) => Promise<boolean>
      onCompareChanged: (handler: (table: CompareTable) => void) => () => void
      compareExport: (id: number, format: 'md' | 'csv') => Promise<{path:string} | null>
      paperDetail: (id: number) => Promise<PaperDetail | null>
      paperExtractGet: (id: number) => Promise<PaperExtract | null>
      paperExtractRun: (id: number) => Promise<{ summary: string; extract: PaperExtract | null }>
      paperExtractCancel: (id: number) => Promise<boolean>
      paperExtractField: (id: number, field: string) => Promise<PaperExtract>
      statsWeekly: () => Promise<string>
      updatePaperMeta: (id: number, patch: Partial<Record<'title' | 'authors' | 'year' | 'venue' | 'volume' | 'issue' | 'pages' | 'publisher' | 'doi' | 'language', string | number | null>>) => Promise<boolean>
      searchesList: () => Promise<Array<{ id: number; name: string; cond: Record<string, string> }>>
      searchesSave: (name: string, cond: unknown) => Promise<boolean>
      searchesRemove: (id: number) => Promise<boolean>
      papersTrash: (id: number) => Promise<boolean>
      papersRestore: (id: number) => Promise<boolean>
      papersPurge: (id: number) => Promise<boolean>
      papersTrashed: () => Promise<Array<{ id: number; title: string; deleted_at: string }>>
      collectionsList: () => Promise<Array<{ id: number; name: string; parent_id: number | null; n: number }>>
      collectionsCreate: (name: string, parentId?: number) => Promise<number>
      collectionsRemove: (id: number) => Promise<boolean>
      collectionsTogglePaper: (paperId: number, collectionId: number, on: boolean) => Promise<boolean>
      collectionsPapers: (collectionId: number) => Promise<number[]>
      collectionsForPaper: (paperId: number) => Promise<number[]>
      papersDuplicates: () => Promise<Array<Array<{ id: number; title: string; year: number | null; added_at: string; doi: string | null }>>>
      papersMerge: (keepId: number, dropIds: number[]) => Promise<boolean>
      zoteroPushHighlights: (paperId:number) => Promise<{status:'created'|'updated'|'unchanged'|'conflict'|'no_content';pushed:number;itemKey:string;noteKey?:string;message:string}>
      enrichMeta: (limit?: number) => Promise<{ updated: number; checked: number }>
      fetchModels: (apiBase: string, apiKey: string,apiFormat?:import('../../shared/settings-models').ApiFormat) => Promise<string[]>
      standaloneNotesList: () => Promise<Array<{ id: number; title: string; body_md:string; updated_at: string }>>
      standaloneNotesGet: (id: number) => Promise<{ id: number; title: string; body_md: string }>
      standaloneNotesSave: (id: number | null, title: string, body: string) => Promise<number>
      standaloneNotesRemove: (id: number) => Promise<boolean>
      relatedList: (id: number) => Promise<Array<{ id: number; title: string; kind: 'manual' | 'auto' }>>
      relatedSet: (a: number, b: number) => Promise<Array<{ id: number; title: string; kind: 'manual' | 'auto' }>>
      relatedRemove: (a: number, b: number) => Promise<Array<{ id: number; title: string; kind: 'manual' | 'auto' }>>
      relatedRefresh: (id: number) => Promise<{ auto: number; rows: Array<{ id: number; title: string; kind: 'manual' | 'auto' }> }>
      myNotesGet: (id: number) => Promise<string>
      myNotesSave: (id: number, text: string) => Promise<boolean>
      graphData: (category?: string) => Promise<{ nodes: Array<{ id: number; title: string; category: string; year: number | null; degree: number }>; edges: Array<{ a: number; b: number; w: number }>; total: number }>
      appStatus: () => Promise<{ bridge: { running: boolean; port: number; version: string }; papers: number; categories: number; version: string; dataDir: string }>
      dataOpen: () => Promise<boolean | string>
      dataChangeDir: () => Promise<string | null>
      onPreviewFile: (cb: (p: ImportPreviewItem) => void) => () => void
      onPreviewProgress: (cb: (p: { done: number; total: number; current: string }) => void) => () => void
      addHighlight: (paperId: number, page: number, rects: HighlightRect[], text: string, color?: string) => Promise<number>
      listHighlights: (paperId: number) => Promise<Highlight[]>
      deleteHighlight: (id: number) => Promise<boolean>
      updateHighlight: (id: number, patch: { color?: string; comment?: string }) => Promise<boolean>
      paperMenu: (id: number, x: number, y: number) => void
      categoryMenu: (cat: string, x: number, y: number) => void
      blankMenu: (x: number, y: number) => void
      renameCategory: (from: string, to: string) => Promise<{ renamed: string; scan: { added: number; updated: number; total: number } }>
      renamePaper: (id: number, title: string) => Promise<{ title: string }>
      movePaper: (id: number, category: string) => Promise<{ ok: boolean; category?: string; path?: string; moved?: boolean }>
      createCategory: (name: string) => Promise<{ name: string; dir: string }>
      deleteCategory: (name: string) => Promise<boolean>
      markOpened: (id: number) => void
      pickImportFolder: () => Promise<string | null>
      onCategoryRenameRequest: (cb: (cat: string) => void) => () => void
      onPapersRenameRequest: (cb: (p: { id: number; title: string }) => void) => () => void
      onCategoryCreateRequest: (cb: () => void) => () => void
      onMoveNewRequest: (cb: (p: { id: number; title: string }) => void) => () => void
      onIndexError: (cb: (err: string) => void) => () => void
      onPapersChanged: (cb: () => void) => () => void
      onImportRequest: (cb: () => void) => () => void
      onImportFile: (cb: (o: ImportOutcome) => void) => () => void
      testLLM: (over?: { apiFormat?:import('../../shared/settings-models').ApiFormat; apiBase?: string; apiKey?: string; model?: string; provider?: string }) => Promise<{ ok: boolean; model?: string; latencyMs?: number; balance?: { amount: string; currency: string } | null; quota?: string; error?: string }>
      testEmbed: () => Promise<{ ok: boolean; dim?: number; error?: string }>
      chat: ChatApi
      onIndexProgress: (cb: (p: { done: number; total: number; phase: string; current?: string }) => void) => () => void
      onImportProgress: (cb: (p: { done: number; total: number; current: string }) => void) => () => void
      openExternal: (url: string) => void
      syncTheme: (theme: string) => void
      // ---------- 标签系统（W1） ----------
      tagsList: () => Promise<TagRow[]>
      tagsCreate: (name: string, color?: string) => Promise<TagRow>
      tagsRename: (id: number, name: string) => Promise<void>
      tagsDelete: (id: number) => Promise<boolean>
      tagsSetColor: (id: number, color: string) => Promise<boolean>
      paperTagAdd: (id: number, name: string, color?: string) => Promise<TagRow>
      paperTagRemove: (id: number, tagId: number) => Promise<boolean>
      papersTagsOf: (id: number) => Promise<Array<{ id: number; name: string; color: string }>>
      // ---------- 阅读进度与时长（W2/W7） ----------
      paperLastPage: (id: number, page: number) => void
      paperReadTime: (id: number, seconds: number) => void
      // ---------- Translators（W13） ----------
      translatorsList: () => Promise<{ scripts: ScriptInfo[]; userDir: string }>
      translatorsMatch: (url: string) => Promise<{ id: string; name: string } | null>
      translatorsTranslate: (url: string) => Promise<{ ok: boolean; translator?: string; csl?: Record<string, unknown>; pdfPath?: string; error?: string }>
      translatorsSearch: (q: string) => Promise<Array<Record<string, unknown> & { translator?: string }>>
      webSearch: (input: { query: string; limit?: number; general?: boolean; academic?: boolean }) => Promise<import('../../shared/web').WebSearchResult>
      academicSearch: (input: { query: string; providers: import('../../shared/web').AcademicSource[] }) => Promise<import('../../shared/web').AcademicSearchResult>
      academicCollect: (items: import('../../shared/web').AcademicCollectRecord[]) => Promise<import('../../shared/web').AcademicCollectOutcome[]>
      webSiteSession: (input: { siteId: string; action: 'open' | 'status' | 'import' | 'verify' | 'clear' }) => Promise<import('../../shared/academic-sites').SiteSessionStatus>
      webFetch: (input: { url: string; forceRefresh?: boolean }) => Promise<import('../../shared/web').WebPageInfo>
      webImportHtml: (input: { url: string; html: string }) => Promise<{ ok: boolean; matched?: boolean; translator?: string; title?: string; error?: string }>
      webSnapshots: (input: { query?: string; limit?: number }) => Promise<import('../../shared/web').WebSnapshotInfo[]>
      onOpenPaperRequest: (cb: (p: { paperId: number }) => void) => () => void
      translatorsImport: (payload: { csl: Record<string, unknown>; pdfPath?: string; category?: string; origin?: string }) => Promise<{ ok: boolean; slug?: string; error?: string }>
      translatorsSetDisabled: (ids: string[]) => Promise<boolean>
      translatorsReload: () => Promise<number>
      translatorsOpenDir: () => Promise<boolean>
      translatorsDetectInput: (text: string) => Promise<{ kind: string; doi?: string; id?: string; url?: string; q?: string }>
      // ---------- CSL 引文（W8） ----------
      cslStyles: () => Promise<StyleInfo[]>
      cslFormat: (ids: number[], styleId: string) => Promise<{ ok: boolean; items?: string[]; error?: string; style?: string }>
      cslDownloadStyle: (id: string) => Promise<{ ok: boolean; error?: string }>
      cslRemoveStyle: (id: string) => Promise<boolean>
      cslCatalogSearch: (q: string) => Promise<string[]>
      cslEngineStatus: () => Promise<{ downloaded: boolean; size?: number }>
      cslEngineDownload: () => Promise<{ ok: boolean; error?: string }>
      cslImportStyle: () => Promise<{ ok: boolean; id?: string; error?: string } | null>
      cslOpenDir: () => Promise<boolean>
      // ---------- 参考文献 / 被引 / 统计（W4/W6/W7） ----------
      refsList: (id: number) => Promise<{ ok: boolean; refs?: Array<{ title: string; authors?: string; year?: number | null; venue?: string; doi?: string; raw?: string }>; error?: string; cached?: boolean }>
      refsImport: (paperId: number, index: number, category?: string) => Promise<{ ok: boolean; slug?: string; error?: string }>
      citedUpdate: (ids: number[]) => Promise<{ updated: number; errors: number }>
      statsOverview: () => Promise<StatsOverview>
      venuesLookup: (name: string) => Promise<{ name?: string; if_val?: number; zone?: string } | null>
      venuesImportCsv: () => Promise<{ imported: number } | null>
      exportBibtex: (ids: number[]) => Promise<{ ok: boolean; count?: number; path?: string; error?: string }>
      // ---------- 工作台 Agent（v0.9） ----------
      papersSimilar: (id: number) => Promise<Array<{ id: number; title: string; snippet: string }>>
      agentPlan: (goal: string) => Promise<{ id: string; goal: string; status: string; plan: Array<{ tool: string; args: Record<string, unknown>; purpose: string }>; events: unknown[]; answer: string }>
      agentUpdatePlan: (id: string, plan: Array<{ tool: string; args: Record<string, unknown>; purpose: string }>) => Promise<unknown>
      agentRun: (id: string) => Promise<{ ok: boolean; conversationId?: string; runId?: string }>
      agentCancel: (id: string) => Promise<boolean>
      agentTasks: () => Promise<Array<{ id: string; goal: string; status: string; createdAt: string; answer: string; conversationId?: string | null; runId?: string | null }>>
      agentTaskDelete: (id: string) => Promise<boolean>
      agentTask: (id: string) => Promise<{
        id: string
        goal: string
        status: string
        plan: Array<{ tool: string; args: Record<string, unknown>; purpose: string }>
        events: Array<{ t: number; kind: string; tool?: string; text?: string; ok?: boolean; ms?: number; artifact?: { kind: string; title: string; paperId?: number; tableId?: number; slug?: string } }>
        answer: string
      } | null>
      zoteroApiStatus: () => Promise<{ configured: boolean; lastSyncVersion: number | null; lastSyncAt: string | null }>
      zoteroApiVerify: (userId: string, apiKey: string) => Promise<{ ok: boolean; error?: string; items?: number }>
      zoteroApiSync: (mode: 'full' | 'incremental') => Promise<{ ok: boolean }>
      onZoteroSyncDone: (cb: (p: { ok: boolean; imported?: number; skipped?: number; failed?: number; fetched?: number; preserved?: number; error?: string; errors?: string[] }) => void) => () => void
      agentMcpStatus: () => Promise<{ results: Array<{ server: string; ok: boolean; tools: number; error?: string }>; tools: Array<{ fullName: string; server: string; description: string }>; configPath: string }>
      agentMcpOpenConfig: () => Promise<boolean>
      agentMcpServers: () => Promise<Array<{ name: string; def: { command: string; args?: string[]; env?: Record<string, string> } }>>
      agentMcpPresets: () => Promise<Array<{ name: string; description: string; command: string; args: string[] }>>
      agentMcpUpsert: (name: string, def: { command: string; args?: string[]; env?: Record<string, string> }) => Promise<Array<{ server: string; ok: boolean; tools: number; error?: string }>>
      agentMcpRemove: (name: string) => Promise<Array<{ server: string; ok: boolean; tools: number; error?: string }>>
      agentSkills: () => Promise<Array<{ name: string; description: string; source: 'builtin' | 'user' }>>
      agentSkillsOpenDir: () => Promise<boolean>
      agentSkillsSave: (input: { name: string; description?: string; body: string; originalName?: string }) => Promise<{ name: string; description: string; source: 'builtin' | 'user'; file: string; body: string }>
      agentSkillsGet: (name: string) => Promise<{ name: string; description: string; source: 'builtin' | 'user'; file: string; body: string } | null>
      agentSkillsDelete: (name: string) => Promise<boolean>
      agentSkillsImport: () => Promise<Array<{ file: string; ok: boolean; name?: string; error?: string }>>
      agentAutoList: () => Promise<Array<{ id: number; name: string; goal: string; interval_minutes: number; enabled: number; last_run_at: string | null; last_result: string | null }>>
      agentAutoCreate: (name: string, goal: string, minutes: number) => Promise<unknown>
      agentAutoRemove: (id: number) => Promise<boolean>
      agentAutoToggle: (id: number, enabled: boolean) => Promise<boolean>
      agentAutoUpdate: (id: number, patch: { name?: string; goal?: string; intervalMinutes?: number }) => Promise<{ id: number; name: string; goal: string; interval_minutes: number; enabled: number; last_run_at: string | null; last_result: string | null } | null>
      agentAutoRunNow: (id: number) => Promise<{ ok: boolean; outcome?: { conversationId: string; runId: string; status: string; error?: string }; error?: string }>
      agentAutoRuns: (id: number, limit?: number) => Promise<Array<{ id: number; schedule_id: number; started_at: string; finished_at: string | null; status: string; conversation_id: string | null; run_id: string | null; error: string | null }>>
      agentAutoNext: (id: number) => Promise<string | null>
      calendarList: (start: string, end: string) => Promise<import('../../shared/calendar').CalendarEvent[]>
      calendarSave: (input: import('../../shared/calendar').CalendarInput, id?: number) => Promise<import('../../shared/calendar').CalendarEvent>
      calendarRemove: (id: number) => Promise<boolean>
      focusLog: (input: import('../../shared/calendar').FocusLogInput) => Promise<import('../../shared/calendar').FocusSummary>
      focusSummary: (date: string) => Promise<import('../../shared/calendar').FocusSummary>
      projectsList: () => Promise<import('../../shared/projects').ResearchProject[]>
      projectsSave: (input: import('../../shared/projects').ProjectInput, id?: number) => Promise<import('../../shared/projects').ResearchProject>
      projectsRemove: (id: number) => Promise<boolean>
      tasksList: (projectId?: number) => Promise<import('../../shared/projects').ResearchTask[]>
      projectPapersAdd: (id:number, ids:number[]) => Promise<void>
      projectPapersList: (id:number) => Promise<number[]>
      projectArtifacts: (id:number) => Promise<import('../../shared/tools').ArtifactRef[]>
      recoveryItems:()=>Promise<Array<{id:string;title:string;kind:string;state:string;note:boolean;error:string|null}>>
      recoverNote:(id:string)=>Promise<string>
      showRecoveryBackup:(id:string)=>Promise<string>
      workRuns: () => Promise<Array<{id:string;title:string;status:string}>>
      tasksSave: (input: import('../../shared/projects').TaskInput, id?: number) => Promise<import('../../shared/projects').ResearchTask>
      tasksRemove: (id: number) => Promise<boolean>
      onAgentEvent: (cb: (p: { taskId: string; event: { t: number; kind: string; tool?: string; text?: string; ok?: boolean; ms?: number; sid?: number; stream?: boolean; artifact?: { kind: string; title: string; paperId?: number; tableId?: number; slug?: string } }; replace?: boolean }) => void) => () => void
      // ---------- 知识体系 + 统计扩展（v0.7） ----------
      graphKeywords: (category?: string) => Promise<{ nodes: Array<{ id: string; n: number; papers: number[] }>; edges: Array<{ a: string; b: string; w: number }> }>
      graphCitations: (input: { paperId: number; scan?: boolean; online?: boolean }) => Promise<import('../../shared/citation-graph').CitationGraphResult>
      graphCancel: () => Promise<void>
      graphAuthors: (category?: string) => Promise<{ nodes: Array<{ id: string; n: number }>; edges: Array<{ a: string; b: string; w: number }> }>
      graphTopics: (category?: string) => Promise<Array<{ label: string; keywords: string[]; paperIds: number[] }>>
      statsExtra: () => Promise<{
        wordsByYear: Array<{ w: string; total: number; years: Array<{ y: string; n: number }> }>
        authorsTop: Array<{ author: string; n: number }>
        heatmap: Array<{ day: string; seconds: number }>
      }>
      // ---------- 内置浏览器 + 一键安装（v0.7） ----------
      webSavePage: (url: string, category?: string) => Promise<{ ok: boolean; slug?: string; error?: string; matched?: boolean; translator?: string }>
      extOpenFolder: () => Promise<boolean>
      extInstallGuide: (browser: 'chrome' | 'edge') => Promise<{ ok: boolean; found?: boolean; error?: string }>
      wordSideload: () => Promise<{ ok: boolean; error?: string }>
      wpsOpenCite: () => Promise<boolean>
    }
  }
}
