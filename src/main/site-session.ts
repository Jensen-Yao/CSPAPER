import { dialog, session } from 'electron'
import { open } from 'node:fs/promises'
import type { AcademicSite, SiteSessionStatus } from '../shared/academic-sites'
import { academicPartition, hostInScope } from '../shared/academic-sites'

const MAX_FILE_BYTES = 1024 * 1024

function scopedSession(site: AcademicSite): Electron.Session {
  return session.fromPartition(academicPartition(site.id))
}

const SS: Record<string, Electron.CookiesSetDetails['sameSite']> = {
  unspecified: 'unspecified', no_restriction: 'no_restriction', none: 'no_restriction', lax: 'lax', strict: 'strict'
}

function details(entry: Record<string, unknown>, site: AcademicSite): Electron.CookiesSetDetails | null {
  const domain = String(entry.domain ?? '').trim().toLowerCase().replace(/^\./, '')
  const name = typeof entry.name === 'string' ? entry.name : ''
  const value = typeof entry.value === 'string' ? entry.value : undefined
  const path = typeof entry.path === 'string' ? entry.path : '/'
  if (!/^[a-z0-9.-]+$/.test(domain) || !hostInScope(domain, site.domain) || value === undefined) return null
  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name) || value.length > 4096 || /[\r\n\0]/.test(value)) return null
  if (!path.startsWith('/') || path.startsWith('//') || /[\r\n\0;?#]/.test(path)) return null
  const expirationDate = Number(entry.expirationDate ?? entry.expires ?? 0)
  if (expirationDate > 0 && expirationDate <= Date.now() / 1000) return null
  const sameSite = SS[String(entry.sameSite ?? 'unspecified').toLowerCase()] ?? 'unspecified'
  return { url: 'https://' + domain + path, name, value, path, ...(entry.hostOnly !== true && String(entry.domain).startsWith('.') ? { domain: '.' + domain } : {}),
    secure: entry.secure === true || sameSite === 'no_restriction', httpOnly: entry.httpOnly === true, sameSite,
    ...(entry.session !== true && expirationDate > 0 ? { expirationDate } : {}) }
}

function parseCookieFile(text: string): Array<Record<string, unknown>> {
  const clean = text.trim().replace(/^\uFEFF/, '')
  if (clean.startsWith('[') || clean.startsWith('{')) {
    const data: unknown = JSON.parse(clean)
    const rows = Array.isArray(data) ? data : (data as { cookies?: unknown })?.cookies
    if (!Array.isArray(rows)) throw new Error('JSON 中应包含 Cookie 数组')
    return rows.map(row => row && typeof row === 'object' ? row as Record<string, unknown> : {})
  }
  return clean.split(/\r?\n/).filter(line => line && (!line.startsWith('#') || line.startsWith('#HttpOnly_'))).map(line => {
    const httpOnly = line.startsWith('#HttpOnly_')
    const [domain, includeSubdomains, path, secure, expirationDate, name, ...value] = line.replace(/^#HttpOnly_/, '').split('\t')
    if (!domain || !path || !name || value.length < 1) return {}
    return { domain: includeSubdomains === 'TRUE' ? '.' + domain.replace(/^\./, '') : domain, hostOnly: includeSubdomains !== 'TRUE',
      path, secure: secure === 'TRUE', expirationDate, name, value: value.join('\t'), httpOnly }
  })
}

async function countSiteCookies(site: AcademicSite): Promise<number> {
  const rows = await scopedSession(site).cookies.get({})
  return rows.filter(cookie => cookie.domain && hostInScope(cookie.domain, site.domain)).length
}

export async function importSiteSession(site: AcademicSite): Promise<SiteSessionStatus> {
  const picked = await dialog.showOpenDialog({ title: '选择 ' + site.name + ' 的 Cookie 文件',
    properties: ['openFile'], filters: [{ name: 'Cookie 文件', extensions: ['json', 'txt', 'cookies'] }] })
  if (picked.canceled || !picked.filePaths[0]) return { count: await countSiteCookies(site), cancelled: true }
  const input = await open(picked.filePaths[0], 'r')
  let parsed: Array<Record<string, unknown>>
  try {
    if ((await input.stat()).size > MAX_FILE_BYTES) throw new Error('Cookie 文件超过 1 MB')
    const content = Buffer.alloc(MAX_FILE_BYTES + 1)
    const { bytesRead } = await input.read(content)
    if (bytesRead > MAX_FILE_BYTES) throw new Error('Cookie 文件超过 1 MB')
    try { parsed = parseCookieFile(content.subarray(0, bytesRead).toString('utf8')) }
    catch { throw new Error('文件格式无效，请选择 JSON 或 Netscape Cookie 文件') }
  } finally { await input.close() }

  const approved = parsed.map(entry => details(entry, site)).filter((value): value is Electron.CookiesSetDetails => value !== null)
  if (!approved.length) return { count: await countSiteCookies(site), imported: 0, skipped: parsed.length, message: '文件中没有属于当前站点的有效条目。' }
  const cookies = scopedSession(site).cookies
  let imported = 0
  for (const cookie of approved) {
    try { await cookies.set(cookie); imported++ } catch { /* Invalid browser-specific attributes are not imported. */ }
  }
  await cookies.flushStore()
  return { count: await countSiteCookies(site), imported, skipped: parsed.length - imported }
}

export async function clearSiteSession(site: AcademicSite): Promise<SiteSessionStatus> {
  await scopedSession(site).clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers'] })
  return { count: 0, message: '该站点的会话已清除' }
}

export async function verifySiteSession(site: AcademicSite, checkConnection: boolean): Promise<SiteSessionStatus> {
  const count = await countSiteCookies(site)
  if (!checkConnection || count === 0) return { count }
  try {
    const response = await scopedSession(site).fetch(site.home, { credentials: 'include', redirect: 'manual', signal: AbortSignal.timeout(10000) })
    await response.body?.cancel()
    const reachable = response.ok || (response.status >= 300 && response.status < 400)
    return { count, reachable, message: reachable ? '站点可访问，打开站点确认账户状态。' : '站点暂不可访问（HTTP ' + response.status + '）。' }
  } catch {
    return { count, reachable: false, message: '站点连接失败，请检查网络后重试。' }
  }
}
