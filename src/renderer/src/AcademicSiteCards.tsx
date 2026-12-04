import { useEffect, useState } from 'react'
import { ACADEMIC_SITES, type AcademicSite, type SiteSessionStatus } from '../../shared/academic-sites'

interface Props {
  query: string
  onOpen: (url: string) => void
}

type SiteAction = 'import' | 'verify' | 'clear'

export default function AcademicSiteCards({ query, onOpen }: Props): JSX.Element {
  const [platformQuery, setPlatformQuery] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [site, setSite] = useState<AcademicSite | null>(null)
  const [status, setStatus] = useState<SiteSessionStatus | null>(null)
  const [busy, setBusy] = useState<SiteAction | null>(null)
  const [message, setMessage] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  useEffect(() => {
    if (!site) return
    let live = true
    setStatus(null)
    setConfirmClear(false)
    setMessage('')
    void window.api.webSiteSession({ siteId: site.id, action: 'status' }).then(result => {
      if (live) setStatus(result)
    }).catch(() => { if (live) setMessage('无法读取会话状态') })
    return () => { live = false }
  }, [site])

  const run = async (action: SiteAction): Promise<void> => {
    if (!site || busy) return
    setBusy(action)
    setMessage('')
    try {
      const result = await window.api.webSiteSession({ siteId: site.id, action })
      setStatus(result)
      if (!result.cancelled) setMessage(result.message ?? (action === 'import' ? '已载入 ' + (result.imported ?? 0) + ' 条，跳过 ' + (result.skipped ?? 0) + ' 条。' :
        result.count === 0 ? '当前站点没有会话条目。' : '已读取当前站点的会话条目。'))
    } catch (error) {
      setMessage(String(error).replace(/^Error:\s*/, ''))
    } finally {
      setBusy(null)
      setConfirmClear(false)
    }
  }
  const term = platformQuery.trim().toLowerCase()
  const matches = ACADEMIC_SITES.filter(item => !term || [item.name, item.domain, item.group, item.note].some(value => value.toLowerCase().includes(term)))
  return <section className="ws-platforms" aria-label="学术站点">
    <div className="ws-platform-head"><h2>学术站点</h2><input aria-label="筛选学术站点" placeholder="搜索站点" value={platformQuery} onChange={event => setPlatformQuery(event.target.value)} /></div>
    {site && <div className="ws-session" aria-label={site.name + '会话'}>
      <div className="ws-platform-head">
        <strong>{site.name}会话</strong>
        <button className="ws-chip" type="button" disabled={busy !== null} onClick={() => setSite(null)}>关闭</button>
      </div>
      <p>仅载入 {site.domain} 的有效条目。支持手动选择 JSON 或 Netscape Cookie 文件，或直接进入站点登录。</p>
      <p>{status ? '当前会话条目 ' + status.count + ' 条' : '正在读取会话状态…'}</p>
      <div className="ws-platform-actions">
        <button className="ws-chip" type="button" disabled={busy !== null} onClick={() => onOpen(site.home)}>打开站点</button>
        <button className="ws-chip" type="button" disabled={busy !== null} onClick={() => void run('import')}>{busy === 'import' ? '载入中…' : '导入 Cookie 文件'}</button>
        <button className="ws-chip" type="button" disabled={busy !== null || !status?.count} onClick={() => void run('verify')}>{busy === 'verify' ? '验证中…' : '验证会话'}</button>
        <button className="ws-chip" type="button" disabled={busy !== null} onClick={() => setConfirmClear(value => !value)}>清除会话</button>
      </div>
      {confirmClear && <div className="ws-platform-actions">
        <span>清除此站点的登录和本地站点数据？</span>
        <button className="ws-chip" type="button" disabled={busy !== null} onClick={() => void run('clear')}>确认清除</button>
        <button className="ws-chip" type="button" disabled={busy !== null} onClick={() => setConfirmClear(false)}>取消</button>
      </div>}
      {message && <p role="status">{message}</p>}
    </div>}
    <div className="ws-platform-grid">
      {(term || expanded ? matches : matches.slice(0, 6)).map(item => <article className="ws-platform" key={item.id}>
        <div><strong>{item.name}</strong><small>{item.note}</small></div>
        <div className="ws-platform-actions">
          <button type="button" className="ws-chip" onClick={() => onOpen(query.trim() && 'search' in item ? item.search.replace('{q}', encodeURIComponent(query.trim())) : item.home)}>
            {query.trim() && 'search' in item ? '在站点检索' : '打开站点'}
          </button>
          <button type="button" className="ws-chip" disabled={busy !== null} aria-label={'管理 ' + item.name + ' 会话'} aria-expanded={site?.id === item.id} onClick={() => setSite(site?.id === item.id ? null : item)}>会话</button>
        </div>
      </article>)}
      {!matches.length && <p className="ws-searching">没有匹配的站点</p>}
    </div>
    {!term && matches.length > 6 && <button type="button" className="ws-chip ws-more-platforms" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {expanded ? '收起站点' : '查看全部 ' + matches.length + ' 个站点'}
    </button>}

  </section>
}
