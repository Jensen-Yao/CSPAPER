// 扩展域 IPC：参考文献抓取/导入、OpenAlex 被引更新、统计概览、期刊影响因子查询/CSV 导入
import { ipcMain } from 'electron'
import { listRefs, importRef } from '../refs'
import { updateCitations, venueLookup, importVenuesCsv, enrichMeta } from '../openalex'
import { statsOverview, weeklyReport } from '../stats'

export function registerExtraIpc(ctx: { send: (ev: string, p: unknown) => void }): void {
  // ctx.send 预留：当前 handlers 都是 invoke 即返回，暂无主动推送事件
  void ctx

  ipcMain.handle('refs:list', (_e, paperId: number) => listRefs(Number(paperId)))
  ipcMain.handle('refs:import', (_e, paperId: number, index: number, category?: string) =>
    importRef(Number(paperId), Number(index), category ? String(category) : undefined)
  )
  ipcMain.handle('cited:update', (_e, ids: number[]) => updateCitations(Array.isArray(ids) ? ids.map(Number).filter(Number.isFinite) : []))
  ipcMain.handle('stats:overview', () => statsOverview())
  ipcMain.handle('venues:lookup', (_e, name: string) => venueLookup(String(name)))
  ipcMain.handle('venues:import-csv', () => importVenuesCsv())
}

// ---------- v0.7 知识体系 + 统计扩展 ----------
import { keywordGraph, authorGraph, topicClusters } from '../insight'
import { wordsByYear, authorsTop, readHeatmap } from '../stats'
import { fetchModelList } from '../llm'
import { loadCitationGraph } from '../citation-network'

export function registerKnowledgeIpc(): void {
  const graphRequests = new Map<number, AbortController>()
  ipcMain.handle('graph:citations', async (event, input?: { paperId?: number; scan?: boolean; online?: boolean }) => {
    const senderId = event.sender.id
    graphRequests.get(senderId)?.abort(new Error('已停止之前的图谱请求'))
    const request = new AbortController()
    graphRequests.set(senderId, request)
    try {
      return await loadCitationGraph(Number(input?.paperId), { scan: input?.scan === true, online: input?.online === true, signal: request.signal })
    } finally {
      if (graphRequests.get(senderId) === request) graphRequests.delete(senderId)
    }
  })
  ipcMain.handle('graph:cancel', event => graphRequests.get(event.sender.id)?.abort(new Error('已停止扫描，保留已读取的条目')))
  ipcMain.handle('graph:keywords', (_e, category?: string) => keywordGraph(category || undefined))
  ipcMain.handle('graph:authors', (_e, category?: string) => authorGraph(category || undefined))
  ipcMain.handle('graph:topics', (_e, category?: string) => topicClusters(category || undefined))
  ipcMain.handle('stats:extra', () => ({ wordsByYear: wordsByYear(10), authorsTop: authorsTop(15), heatmap: readHeatmap() }))
  ipcMain.handle('stats:weekly', () => weeklyReport())
  ipcMain.handle('papers:enrich-meta', (_e, limit?: number) => enrichMeta(limit ?? 50))
  ipcMain.handle('models:fetch', (_e, apiBase: string, apiKey: string,apiFormat?:import('../../shared/settings-models').ApiFormat) => fetchModelList(apiBase, apiKey,apiFormat))
}
