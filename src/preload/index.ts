import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { CompareTable, ComparisonConfig, ComparisonSelection } from '../shared/comparison'

const notifyCollectionsChanged=():void=>{window.dispatchEvent(new CustomEvent('cspaper:collections-changed'))}
const api = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch: unknown) => ipcRenderer.invoke('settings:save', patch),
  pickLibrary: () => ipcRenderer.invoke('library:pick'),
  scanLibrary: (libPath?: string) => ipcRenderer.invoke('library:scan', libPath),
  appQuit: () => ipcRenderer.invoke('app:quit'),
  listPapers: () => ipcRenderer.invoke('papers:list'),
  listCategories: () => ipcRenderer.invoke('categories:list'),
  setStatus: (id: number, status: string) => ipcRenderer.invoke('papers:status', id, status),
  readEvidencePdf: (id:number,stamp:string)=>ipcRenderer.invoke('pdf:read-evidence',id,stamp),
  readPdf: (p: string) => ipcRenderer.invoke('pdf:read', p),
  indexStatus: () => ipcRenderer.invoke('index:status'),
  rebuildIndex: () => ipcRenderer.invoke('index:rebuild'),
  startIndex: () => ipcRenderer.send('index:start'),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  pickImport: () => ipcRenderer.invoke('papers:pick-import'),
  importPapers: (items: Array<{ path: string; category?: string }>) => ipcRenderer.invoke('papers:import', items),
  loadSamples: (slug?:string) => ipcRenderer.invoke('library:load-samples',slug),
  previewImport: (paths: string[]) => ipcRenderer.invoke('papers:preview-import', paths),
  // Zotero 文献库导入
  zoteroDetect: () => ipcRenderer.invoke('zotero:detect'),
  zoteroPickDir: () => ipcRenderer.invoke('zotero:pick-dir'),
  zoteroPreview: (dataDir?: string) => ipcRenderer.invoke('zotero:preview', dataDir),
  zoteroImport: (items: Array<{ key: string; category?: string; scope?: string }>) => ipcRenderer.invoke('zotero:import', items),
  zoteroOpenItem: (id:number) => ipcRenderer.invoke('zotero:open-item',id),
  zoteroExportRis: (ids?: number[]) => ipcRenderer.invoke('zotero:export-ris', ids),
  zoteroRepairPreview: (dataDir?: string) => ipcRenderer.invoke('zotero:repair-preview', dataDir),
  zoteroRepairApply: (dataDir?: string, paperIds?: number[]) => ipcRenderer.invoke('zotero:repair-apply', dataDir, paperIds),
  onZoteroProgress: (cb: (p: { done: number; total: number; current: string }) => void) => {
    const h = (_e: unknown, p: { done: number; total: number; current: string }) => cb(p)
    ipcRenderer.on('zotero:progress', h)
    return () => ipcRenderer.removeListener('zotero:progress', h)
  },
  onZoteroFile: (cb: (o: unknown) => void) => {
    const h = (_e: unknown, o: unknown) => cb(o)
    ipcRenderer.on('zotero:file', h)
    return () => ipcRenderer.removeListener('zotero:file', h)
  },
  // 开放获取原文修复（OpenAlex OA PDF）
  oaRepairPreview: (paperIds?: number[]) => ipcRenderer.invoke('oa:repair-preview', paperIds),
  oaRepairApply: (paperIds: number[]) => ipcRenderer.invoke('oa:repair-apply', paperIds),
  oaRepairCancel: () => ipcRenderer.invoke('oa:repair-cancel'),
  onOaRepairProgress: (cb: (p: { phase: 'preview' | 'apply'; done: number; total: number; current: string }) => void) => {
    const h = (_e: unknown, p: { phase: 'preview' | 'apply'; done: number; total: number; current: string }) => cb(p)
    ipcRenderer.on('oa-repair:progress', h)
    return () => ipcRenderer.removeListener('oa-repair:progress', h)
  },
  // 题录文件导入（RIS / EndNote / CNKI 导出）
  recordsPickParse: () => ipcRenderer.invoke('records:pick-parse'),
  recordsImport: (entries: unknown[], category: string) => ipcRenderer.invoke('records:import', entries, category),
  onRecordsProgress: (cb: (p: { done: number; total: number; current: string }) => void) => {
    const h = (_e: unknown, p: { done: number; total: number; current: string }) => cb(p)
    ipcRenderer.on('records:progress', h)
    return () => ipcRenderer.removeListener('records:progress', h)
  },
  onRecordsFile: (cb: (o: unknown) => void) => {
    const h = (_e: unknown, o: unknown) => cb(o)
    ipcRenderer.on('records:file', h)
    return () => ipcRenderer.removeListener('records:file', h)
  },
  // 移动端数据互导
  exportMobilePack: (category?: string) => ipcRenderer.invoke('mobile:export-pack', category),
  mergeMobileNotes: () => ipcRenderer.invoke('mobile:merge-notes'),
  onMobileProgress: (cb: (p: { done: number; total: number; current: string }) => void) => {
    const h = (_e: unknown, p: { done: number; total: number; current: string }) => cb(p)
    ipcRenderer.on('mobile:progress', h)
    return () => ipcRenderer.removeListener('mobile:progress', h)
  },
  onAppNotice: (cb: (p: { title: string; detail: string }) => void) => {
    const h = (_e: unknown, p: { title: string; detail: string }) => cb(p)
    ipcRenderer.on('app:notice', h)
    return () => ipcRenderer.removeListener('app:notice', h)
  },
  // 深度搜索（正文 + 笔记）
  deepSearch: (q: string) => ipcRenderer.invoke('search:deep', q),
  // AI 文献卡片小结 / AI 对比表格
  summarizePaper: (id: number) => ipcRenderer.invoke('papers:summarize', id),
  compareList: () => ipcRenderer.invoke('compare:list'),
  compareGet: (id: number) => ipcRenderer.invoke('compare:get', id),
  compareCreate: (title?: string,paperIds?:number[]) => ipcRenderer.invoke('compare:create', title,paperIds),
  compareClaim: (id: number) => ipcRenderer.invoke('compare:claim', id),
  compareDelete: (id: number, revision: number) => ipcRenderer.invoke('compare:delete', id, revision),
  compareConfigure: (id: number, revision: number, data: ComparisonConfig) => ipcRenderer.invoke('compare:configure', id, revision, data),
  compareEditCell: (id: number, revision: number, paperId: number, columnId: string, input: { text?: string; locked: boolean }) =>
    ipcRenderer.invoke('compare:edit-cell', id, revision, paperId, columnId, input),
  compareGenerate: (id: number, selection: ComparisonSelection) => ipcRenderer.invoke('compare:generate', id, selection),
  compareAnalyze: (id: number) => ipcRenderer.invoke('compare:analyze', id),
  compareCancel: (id: number) => ipcRenderer.invoke('compare:cancel', id),
  onCompareChanged: (handler: (table: CompareTable) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, table: CompareTable) => handler(table)
    ipcRenderer.on('compare:changed', listener)
    return () => ipcRenderer.removeListener('compare:changed', listener)
  },
  compareExport: (id: number, format: 'md' | 'csv') => ipcRenderer.invoke('compare:export', id, format),
  paperDetail: (id: number) => ipcRenderer.invoke('papers:detail', id),
  paperExtractGet: (id: number) => ipcRenderer.invoke('papers:extract-get', id),
  paperExtractRun: (id: number) => ipcRenderer.invoke('papers:extract-run', id),
  paperExtractCancel: (id: number) => ipcRenderer.invoke('papers:extract-cancel', id),
  paperExtractField: (id: number, field: string) => ipcRenderer.invoke('papers:extract-field', id, field),
  statsWeekly: () => ipcRenderer.invoke('stats:weekly'),
  updatePaperMeta: (id: number, patch: Record<string, string | number | null>) => ipcRenderer.invoke('papers:update-meta', id, patch),
  searchesList: () => ipcRenderer.invoke('searches:list'),
  searchesSave: (name: string, cond: unknown) => ipcRenderer.invoke('searches:save', name, cond),
  searchesRemove: (id: number) => ipcRenderer.invoke('searches:remove', id),
  papersTrash: (id: number) => ipcRenderer.invoke('papers:trash', id),
  papersRestore: (id: number) => ipcRenderer.invoke('papers:restore', id),
  papersPurge: (id: number) => ipcRenderer.invoke('papers:purge', id),
  papersTrashed: () => ipcRenderer.invoke('papers:trashed'),
  collectionsList: () => ipcRenderer.invoke('collections:list'),
  collectionsCreate: async (name: string, parentId?: number) => {
    const id=await ipcRenderer.invoke('collections:create', name, parentId) as number
    notifyCollectionsChanged()
    return id
  },
  collectionsRemove: async (id: number) => {
    const ok=await ipcRenderer.invoke('collections:remove', id) as boolean
    notifyCollectionsChanged()
    return ok
  },
  collectionsTogglePaper: async (paperId: number, collectionId: number, on: boolean) => {
    const ok=await ipcRenderer.invoke('collections:toggle-paper', paperId, collectionId, on) as boolean
    notifyCollectionsChanged()
    return ok
  },
  collectionsPapers: (collectionId: number) => ipcRenderer.invoke('collections:papers', collectionId),
  collectionsForPaper: (paperId: number) => ipcRenderer.invoke('collections:for-paper', paperId),
  papersDuplicates: () => ipcRenderer.invoke('papers:duplicates'),
  papersMerge: (keepId: number, dropIds: number[]) => ipcRenderer.invoke('papers:merge', keepId, dropIds),
  zoteroPushHighlights: (paperId: number) => ipcRenderer.invoke('zotero:push-highlights', paperId),
  enrichMeta: (limit?: number) => ipcRenderer.invoke('papers:enrich-meta', limit),
  fetchModels: (apiBase: string, apiKey: string,apiFormat?:import('../shared/settings-models').ApiFormat) => ipcRenderer.invoke('models:fetch', apiBase, apiKey,apiFormat),
  standaloneNotesList: () => ipcRenderer.invoke('notes:standalone-list'),
  standaloneNotesGet: (id: number) => ipcRenderer.invoke('notes:standalone-get', id),
  standaloneNotesSave: (id: number | null, title: string, body: string) => ipcRenderer.invoke('notes:standalone-save', id, title, body),
  standaloneNotesRemove: (id: number) => ipcRenderer.invoke('notes:standalone-remove', id),
  relatedList: (id: number) => ipcRenderer.invoke('papers:related-list', id),
  relatedSet: (a: number, b: number) => ipcRenderer.invoke('papers:related-set', a, b),
  relatedRemove: (a: number, b: number) => ipcRenderer.invoke('papers:related-remove', a, b),
  relatedRefresh: (id: number) => ipcRenderer.invoke('papers:related-refresh', id),
  myNotesGet: (id: number) => ipcRenderer.invoke('notes:mine-get', id),
  myNotesSave: (id: number, text: string) => ipcRenderer.invoke('notes:mine-save', id, text),
  graphData: (category?: string) => ipcRenderer.invoke('graph:data', category),
  appStatus: () => ipcRenderer.invoke('app:status'),
  dataOpen: () => ipcRenderer.invoke('data:open'),
  dataChangeDir: () => ipcRenderer.invoke('data:change-dir'),
  onPreviewFile: (cb: (p: unknown) => void) => {
    const h = (_e: unknown, p: unknown) => cb(p)
    ipcRenderer.on('preview:file', h)
    return () => ipcRenderer.removeListener('preview:file', h)
  },
  onPreviewProgress: (cb: (p: { done: number; total: number; current: string }) => void) => {
    const h = (_e: unknown, p: { done: number; total: number; current: string }) => cb(p)
    ipcRenderer.on('preview:progress', h)
    return () => ipcRenderer.removeListener('preview:progress', h)
  },
  addHighlight: (paperId: number, page: number, rects: Array<{ x: number; y: number; w: number; h: number }>, text: string, color?: string) =>
    ipcRenderer.invoke('highlights:add', paperId, page, rects, text, color),
  listHighlights: (paperId: number) => ipcRenderer.invoke('highlights:list', paperId),
  deleteHighlight: (id: number) => ipcRenderer.invoke('highlights:delete', id),
  updateHighlight: (id: number, patch: { color?: string; comment?: string }) => ipcRenderer.invoke('highlights:update', id, patch),
  paperMenu: (id: number, x: number, y: number) => ipcRenderer.send('papers:menu', id, x, y),
  categoryMenu: (cat: string, x: number, y: number) => ipcRenderer.send('category:menu', cat, x, y),
  blankMenu: (x: number, y: number) => ipcRenderer.send('library:blank-menu', x, y),
  renameCategory: (from: string, to: string) => ipcRenderer.invoke('category:rename', from, to),
  renamePaper: (id: number, title: string) => ipcRenderer.invoke('papers:rename', id, title),
  movePaper: (id: number, category: string) => ipcRenderer.invoke('papers:move', id, category),
  createCategory: (name: string) => ipcRenderer.invoke('category:create', name),
  deleteCategory: (name: string) => ipcRenderer.invoke('category:delete', name),
  markOpened: (id: number) => ipcRenderer.send('papers:opened', id),
  pickImportFolder: () => ipcRenderer.invoke('papers:pick-import-folder'),
  onCategoryRenameRequest: (cb: (cat: string) => void) => {
    const h = (_e: unknown, cat: string) => cb(cat)
    ipcRenderer.on('category:rename-request', h)
    return () => ipcRenderer.removeListener('category:rename-request', h)
  },
  onPapersRenameRequest: (cb: (p: { id: number; title: string }) => void) => {
    const h = (_e: unknown, p: { id: number; title: string }) => cb(p)
    ipcRenderer.on('papers:rename-request', h)
    return () => ipcRenderer.removeListener('papers:rename-request', h)
  },
  onCategoryCreateRequest: (cb: () => void) => {
    const h = (): void => cb()
    ipcRenderer.on('category:create-request', h)
    return () => ipcRenderer.removeListener('category:create-request', h)
  },
  onMoveNewRequest: (cb: (p: { id: number; title: string }) => void) => {
    const h = (_e: unknown, p: { id: number; title: string }) => cb(p)
    ipcRenderer.on('papers:move-new-request', h)
    return () => ipcRenderer.removeListener('papers:move-new-request', h)
  },
  onIndexError: (cb: (err: string) => void) => {
    const l = (_e: unknown, err: string): void => cb(err)
    ipcRenderer.on('index:error', l)
    return () => ipcRenderer.removeListener('index:error', l)
  },
  onPapersChanged: (cb: () => void) => {
    const h = (): void => cb()
    ipcRenderer.on('papers:changed', h)
    return () => ipcRenderer.removeListener('papers:changed', h)
  },
  onImportRequest: (cb: () => void) => {
    const h = (): void => cb()
    ipcRenderer.on('app:import-request', h)
    return () => ipcRenderer.removeListener('app:import-request', h)
  },
  onImportFile: (cb: (o: unknown) => void) => {
    const h = (_e: unknown, o: unknown) => cb(o)
    ipcRenderer.on('import:file', h)
    return () => ipcRenderer.removeListener('import:file', h)
  },
  testLLM: (over?: { apiFormat?:import('../shared/settings-models').ApiFormat; apiBase?: string; apiKey?: string; model?: string; provider?: string }) => ipcRenderer.invoke('llm:test', over),
  testEmbed: () => ipcRenderer.invoke('embed:test'),

  chat: {
    workspace: () => ipcRenderer.invoke('chat:workspace'),
    createConversation: (input: Record<string, unknown>) => ipcRenderer.invoke('chat:conversations-create', input),
    listConversations: (input: Record<string, unknown>) => ipcRenderer.invoke('chat:conversations-list', input),
    getConversation: (id: string) => ipcRenderer.invoke('chat:conversation-get', id),
    renameConversation: (id: string, title: string) => ipcRenderer.invoke('chat:conversation-rename', id, title),
    archiveConversation: (id: string, archived: boolean) => ipcRenderer.invoke('chat:conversation-archive', id, archived),
    deleteConversation: (id: string) => ipcRenderer.invoke('chat:conversation-delete', id),
    loadMessages: (input: Record<string, unknown>) => ipcRenderer.invoke('chat:messages', input),
    snapshot: (input: Record<string, unknown>) => ipcRenderer.invoke('chat:snapshot', input),
    submitTurn: (input: Record<string, unknown>) => ipcRenderer.invoke('chat:submit', input),
    cancelRun: (runId: string, reason?: string) => ipcRenderer.invoke('chat:cancel', { runId, reason }),
    resumeRun: (runId: string) => ipcRenderer.invoke('chat:resume', { runId }),
    approveTool: (toolCallId: string, approved: boolean, allowForRun?: boolean) => ipcRenderer.invoke('chat:approve-tool', { toolCallId, approved, allowForRun }),
    undoTool: (toolCallId: string) => ipcRenderer.invoke('chat:undo-tool', { toolCallId }),
    retryTurn: (runId: string, reuseContext = true) => ipcRenderer.invoke('chat:retry', { runId, reuseContext }),
    editAndResubmit: (input: Record<string, unknown>) => ipcRenderer.invoke('chat:edit-and-resubmit', input),
    getRun: (runId: string) => ipcRenderer.invoke('chat:run', runId),
    onEvent: (cb: (event: unknown) => void) => {
      const handler = (_e: unknown, event: unknown) => cb(event)
      ipcRenderer.on('chat:event', handler)
      void ipcRenderer.invoke('chat:event-subscribe')
      return () => {
        ipcRenderer.removeListener('chat:event', handler)
        void ipcRenderer.invoke('chat:event-unsubscribe')
      }
    },
    subscribe: async (input: { conversationId: string; afterSeq?: number }, cb: (event: unknown) => void) => {
      const seen = new Set<string>()
      const buffered: any[] = []
      let replaying = true
      const deliver = (item: any) => {
        const key = `${item.runId}:${item.seq}`
        if (item.conversationId !== input.conversationId || seen.has(key)) return
        seen.add(key); cb(item)
      }
      const handler = (_e: unknown, event: unknown) => {
        const item = event as any
        if(replaying)buffered.push(item)
        else deliver(item)
      }
      ipcRenderer.on('chat:event', handler)
      try {
        await ipcRenderer.invoke('chat:event-subscribe')
        const replay = await ipcRenderer.invoke('chat:events', input)
        for(const event of replay ?? [])deliver(event)
        replaying=false
        buffered.sort((a,b)=>(a.cursor??0)-(b.cursor??0)).forEach(deliver)
        return () => {
          ipcRenderer.removeListener('chat:event', handler)
          void ipcRenderer.invoke('chat:event-unsubscribe')
        }
      } catch(error) {
        ipcRenderer.removeListener('chat:event', handler)
        void ipcRenderer.invoke('chat:event-unsubscribe')
        throw error
      }
    }
  },

  onIndexProgress: (cb: (p: unknown) => void) => {
    const h = (_e: unknown, p: unknown) => cb(p)
    ipcRenderer.on('index:progress', h)
    return () => ipcRenderer.removeListener('index:progress', h)
  },
  onImportProgress: (cb: (p: unknown) => void) => {
    const h = (_e: unknown, p: unknown) => cb(p)
    ipcRenderer.on('import:progress', h)
    return () => ipcRenderer.removeListener('import:progress', h)
  },
  openExternal: (url: string) => ipcRenderer.send('open-external', url),
  syncTheme: (theme: string) => ipcRenderer.send('ui:theme', theme),

  // ---------- 标签系统（W1） ----------
  tagsList: () => ipcRenderer.invoke('tags:list'),
  tagsCreate: (name: string, color?: string) => ipcRenderer.invoke('tags:create', name, color),
  tagsRename: (id: number, name: string) => ipcRenderer.invoke('tags:rename', id, name),
  tagsDelete: (id: number) => ipcRenderer.invoke('tags:delete', id),
  tagsSetColor: (id: number, color: string) => ipcRenderer.invoke('tags:set-color', id, color),
  paperTagAdd: (id: number, name: string, color?: string) => ipcRenderer.invoke('papers:tag-add', id, name, color),
  paperTagRemove: (id: number, tagId: number) => ipcRenderer.invoke('papers:tag-remove', id, tagId),
  papersTagsOf: (id: number) => ipcRenderer.invoke('papers:tags-of', id),

  // ---------- 阅读进度与时长（W2/W7） ----------
  paperLastPage: (id: number, page: number) => ipcRenderer.send('papers:lastpage', id, page),
  paperReadTime: (id: number, seconds: number) => ipcRenderer.send('papers:readtime', id, seconds),

  // ---------- Translators 抓取脚本（W13） ----------
  translatorsList: () => ipcRenderer.invoke('translators:list'),
  translatorsMatch: (url: string) => ipcRenderer.invoke('translators:match', url),
  translatorsTranslate: (url: string) => ipcRenderer.invoke('translators:translate', url),
  translatorsSearch: (q: string) => ipcRenderer.invoke('translators:search', q),
  webSearch: (input: { query: string; limit?: number; general?: boolean; academic?: boolean }) => ipcRenderer.invoke('web:search', input),
  academicSearch: (input: { query: string; providers: import('../shared/web').AcademicSource[] }) => ipcRenderer.invoke('web:academic-search', input),
  academicCollect: (items: import('../shared/web').AcademicCollectRecord[]) => ipcRenderer.invoke('web:academic-collect', items),
  webSiteSession: (input: { siteId: string; action: 'open' | 'status' | 'import' | 'verify' | 'clear' }) => ipcRenderer.invoke('web:session', input),
  webFetch: (input: { url: string; forceRefresh?: boolean }) => ipcRenderer.invoke('web:fetch', input),
  webImportHtml: (input: { url: string; html: string }) => ipcRenderer.invoke('web:import-html', input),
  webSnapshots: (input: { query?: string; limit?: number }) => ipcRenderer.invoke('web:snapshots', input),
  onOpenPaperRequest: (cb: (p: { paperId: number }) => void) => {
    const h = (_e: unknown, p: { paperId: number }) => cb(p)
    ipcRenderer.on('workspace:open-paper', h)
    return () => ipcRenderer.removeListener('workspace:open-paper', h)
  },
  translatorsImport: (payload: unknown) => ipcRenderer.invoke('translators:import', payload),
  translatorsSetDisabled: (ids: string[]) => ipcRenderer.invoke('translators:set-disabled', ids),
  translatorsReload: () => ipcRenderer.invoke('translators:reload'),
  translatorsOpenDir: () => ipcRenderer.invoke('translators:open-dir'),
  translatorsDetectInput: (text: string) => ipcRenderer.invoke('translators:detect-input', text),

  // ---------- CSL 引文（W8） ----------
  cslStyles: () => ipcRenderer.invoke('csl:styles'),
  cslFormat: (ids: number[], styleId: string) => ipcRenderer.invoke('csl:format', ids, styleId),
  cslDownloadStyle: (id: string) => ipcRenderer.invoke('csl:download-style', id),
  cslRemoveStyle: (id: string) => ipcRenderer.invoke('csl:remove-style', id),
  cslCatalogSearch: (q: string) => ipcRenderer.invoke('csl:catalog-search', q),
  cslEngineStatus: () => ipcRenderer.invoke('csl:engine-status'),
  cslEngineDownload: () => ipcRenderer.invoke('csl:engine-download'),
  cslImportStyle: () => ipcRenderer.invoke('csl:import-style'),
  cslOpenDir: () => ipcRenderer.invoke('csl:open-dir'),

  // ---------- 参考文献 / 被引 / 统计（W4/W6/W7） ----------
  refsList: (id: number) => ipcRenderer.invoke('refs:list', id),
  refsImport: (paperId: number, index: number, category?: string) => ipcRenderer.invoke('refs:import', paperId, index, category),
  citedUpdate: (ids: number[]) => ipcRenderer.invoke('cited:update', ids),
  statsOverview: () => ipcRenderer.invoke('stats:overview'),
  venuesLookup: (name: string) => ipcRenderer.invoke('venues:lookup', name),
  venuesImportCsv: () => ipcRenderer.invoke('venues:import-csv'),

  // ---------- 知识体系 + 统计扩展（v0.7） ----------
  graphKeywords: (category?: string) => ipcRenderer.invoke('graph:keywords', category),
  graphCitations: (input: { paperId: number; scan?: boolean; online?: boolean }) => ipcRenderer.invoke('graph:citations', input),
  graphCancel: () => ipcRenderer.invoke('graph:cancel'),
  graphAuthors: (category?: string) => ipcRenderer.invoke('graph:authors', category),
  graphTopics: (category?: string) => ipcRenderer.invoke('graph:topics', category),
  statsExtra: () => ipcRenderer.invoke('stats:extra'),

  // ---------- 工作台 Agent（v0.9） ----------
  papersSimilar: (id: number) => ipcRenderer.invoke('papers:similar', id),
  agentPlan: (goal: string) => ipcRenderer.invoke('agent:plan', goal),
  agentUpdatePlan: (id: string, plan: unknown) => ipcRenderer.invoke('agent:update-plan', id, plan),
  agentRun: (id: string) => ipcRenderer.invoke('agent:run', id),
  agentCancel: (id: string) => ipcRenderer.invoke('agent:cancel', id),
  agentTasks: () => ipcRenderer.invoke('agent:tasks'),
  agentTask: (id: string) => ipcRenderer.invoke('agent:task', id),
  agentTaskDelete: (id: string) => ipcRenderer.invoke('agent:task-delete', id),
  onAgentEvent: (cb: (p: { taskId: string; event: { t: number; kind: string; tool?: string; text?: string; ok?: boolean; ms?: number; sid?: number; stream?: boolean; artifact?: { kind: string; title: string; paperId?: number; tableId?: number; slug?: string } }; replace?: boolean }) => void) => {
    const h = (_e: unknown, p: unknown) => cb(p as never)
    ipcRenderer.on('agent:event', h)
    return () => ipcRenderer.removeListener('agent:event', h)
  },

  // ---------- Zotero Web API 同步（v0.9） ----------
  zoteroApiStatus: () => ipcRenderer.invoke('zotero:api-status'),
  zoteroApiVerify: (userId: string, apiKey: string) => ipcRenderer.invoke('zotero:api-verify', userId, apiKey),
  zoteroApiSync: (mode: 'full' | 'incremental') => ipcRenderer.invoke('zotero:api-sync', mode),
  onZoteroSyncDone: (cb: (p: { ok: boolean; imported?: number; skipped?: number; failed?: number; fetched?: number; preserved?: number; error?: string; errors?: string[] }) => void) => {
    const h = (_e: unknown, p: unknown) => cb(p as never)
    ipcRenderer.on('zotero:sync-done', h)
    return () => ipcRenderer.removeListener('zotero:sync-done', h)
  },

  // ---------- Paper 补强（v0.9） ----------
  exportBibtex: (ids: number[]) => ipcRenderer.invoke('export:bibtex', ids),

  // ---------- 技能 / 自动化 / MCP（v0.10） ----------
  agentMcpStatus: () => ipcRenderer.invoke('agent:mcp-status'),
  agentMcpOpenConfig: () => ipcRenderer.invoke('agent:mcp-open-config'),
  agentMcpServers: () => ipcRenderer.invoke('agent:mcp-servers'),
  agentMcpPresets: () => ipcRenderer.invoke('agent:mcp-presets'),
  agentMcpUpsert: (name: string, def: { command: string; args?: string[]; env?: Record<string, string> }) => ipcRenderer.invoke('agent:mcp-upsert', name, def),
  agentMcpRemove: (name: string) => ipcRenderer.invoke('agent:mcp-remove', name),
  agentSkills: () => ipcRenderer.invoke('agent:skills'),
  agentSkillsOpenDir: () => ipcRenderer.invoke('agent:skills-open-dir'),
  agentSkillsSave: (input: { name: string; description?: string; body: string; originalName?: string }) => ipcRenderer.invoke('agent:skills-save', input),
  agentSkillsGet: (name: string) => ipcRenderer.invoke('agent:skills-get', name),
  agentSkillsDelete: (name: string) => ipcRenderer.invoke('agent:skills-delete', name),
  agentSkillsImport: () => ipcRenderer.invoke('agent:skills-import'),
  agentAutoList: () => ipcRenderer.invoke('agent:auto-list'),
  agentAutoCreate: (name: string, goal: string, minutes: number) => ipcRenderer.invoke('agent:auto-create', name, goal, minutes),
  agentAutoRemove: (id: number) => ipcRenderer.invoke('agent:auto-remove', id),
  agentAutoToggle: (id: number, enabled: boolean) => ipcRenderer.invoke('agent:auto-toggle', id, enabled),
  agentAutoUpdate: (id: number, patch: { name?: string; goal?: string; intervalMinutes?: number }) => ipcRenderer.invoke('agent:auto-update', id, patch),
  agentAutoRunNow: (id: number) => ipcRenderer.invoke('agent:auto-run-now', id),
  agentAutoRuns: (id: number, limit?: number) => ipcRenderer.invoke('agent:auto-runs', id, limit),
  agentAutoNext: (id: number) => ipcRenderer.invoke('agent:auto-next', id),
  calendarList: (start: string, end: string) => ipcRenderer.invoke('calendar:list', start, end),
  calendarSave: (input: unknown, id?: number) => ipcRenderer.invoke('calendar:save', input, id),
  calendarRemove: (id: number) => ipcRenderer.invoke('calendar:remove', id),
    focusLog: (input: import('../shared/calendar').FocusLogInput) => ipcRenderer.invoke('focus:log', input),
    focusSummary: (date: string) => ipcRenderer.invoke('focus:summary', date),
    projectsList: () => ipcRenderer.invoke('projects:list'),
    projectsSave: (input: import('../shared/projects').ProjectInput, id?: number) => ipcRenderer.invoke('projects:save', input, id),
    projectsRemove: (id: number) => ipcRenderer.invoke('projects:remove', id),
    tasksList: (projectId?: number) => ipcRenderer.invoke('tasks:list', projectId),
    projectPapersAdd: (id:number, ids:number[]) => ipcRenderer.invoke('projects:papers-add',id,ids),
    projectPapersList: (id:number) => ipcRenderer.invoke('projects:papers',id),
    projectArtifacts: (id:number) => ipcRenderer.invoke('projects:artifacts',id),
    recoveryItems:()=>ipcRenderer.invoke('work:recoveries'),
    recoverNote:(id:string)=>ipcRenderer.invoke('work:recover-note',id),
    showRecoveryBackup:(id:string)=>ipcRenderer.invoke('work:show-backup',id),
    workRuns: () => ipcRenderer.invoke('work:runs'),
    tasksSave: (input: import('../shared/projects').TaskInput, id?: number) => ipcRenderer.invoke('tasks:save', input, id),
    tasksRemove: (id: number) => ipcRenderer.invoke('tasks:remove', id),

  // ---------- 内置浏览器 + 一键安装（v0.7） ----------
  webSavePage: (url: string, category?: string) => ipcRenderer.invoke('web:save-page', url, category),
  extOpenFolder: () => ipcRenderer.invoke('ext:open-folder'),
  extInstallGuide: (browser: 'chrome' | 'edge') => ipcRenderer.invoke('ext:install-guide', browser),
  wordSideload: () => ipcRenderer.invoke('word:sideload'),
  wpsOpenCite: () => ipcRenderer.invoke('wps:open-cite')
}

contextBridge.exposeInMainWorld('api', api)
if (process.env.CSPAPER_E2E_BACKGROUND==='1' && process.env.CSPAPER_DATA_DIR) {
  contextBridge.exposeInMainWorld('cspaperTest', {
    closeWindow:()=>ipcRenderer.send('test:close-window'),
    setContentSize: (width:number,height:number) => ipcRenderer.invoke('test:set-content-size',width,height),
    captureWindow: () => ipcRenderer.invoke('test:capture-window')
  })
}

export type Api = typeof api
