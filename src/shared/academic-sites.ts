export const ACADEMIC_SITES = [
  { id: 'cnki', name: '中国知网', domain: 'cnki.net', home: 'https://kns.cnki.net', search: 'https://kns.cnki.net/kns8s/defaultresult/index?kw={q}&korder=SU', note: '中文期刊、硕博论文', group: '中文数据库' },
  { id: 'wanfang', name: '万方数据', domain: 'wanfangdata.com.cn', home: 'https://d.wanfangdata.com.cn', search: 'https://s.wanfangdata.com.cn/paper?q={q}', note: '中文期刊、论文和会议', group: '中文数据库' },
  { id: 'vip', name: '维普', domain: 'cqvip.com', home: 'https://qikan.cqvip.com', note: '中文期刊题录', group: '中文数据库' },
  { id: 'baidu', name: '百度学术', domain: 'xueshu.baidu.com', home: 'https://xueshu.baidu.com', search: 'https://xueshu.baidu.com/s?wd={q}', note: '中文学术搜索', group: '发现与索引' },
  { id: 'scholar', name: 'Google Scholar', domain: 'scholar.google.com', home: 'https://scholar.google.com', search: 'https://scholar.google.com/scholar?q={q}', note: '跨学科检索与引用链', group: '发现与索引' },
  { id: 'semantic', name: 'Semantic Scholar', domain: 'semanticscholar.org', home: 'https://www.semanticscholar.org', search: 'https://www.semanticscholar.org/search?q={q}', note: '跨学科索引', group: '发现与索引' },
  { id: 'dblp', name: 'DBLP', domain: 'dblp.org', home: 'https://dblp.org', search: 'https://dblp.org/search?q={q}', note: '计算机科学书目', group: '发现与索引' },
  { id: 'arxiv', name: 'arXiv', domain: 'arxiv.org', home: 'https://arxiv.org', search: 'https://arxiv.org/search/?query={q}&searchtype=all', note: '开放预印本', group: '发现与索引' },
  { id: 'pubmed', name: 'PubMed', domain: 'pubmed.ncbi.nlm.nih.gov', home: 'https://pubmed.ncbi.nlm.nih.gov', search: 'https://pubmed.ncbi.nlm.nih.gov/?term={q}', note: '生物医学索引', group: '发现与索引' },
  { id: 'xmol', name: 'X-MOL', domain: 'x-mol.com', home: 'https://www.x-mol.com', search: 'https://www.x-mol.com/search/q?option={q}', note: '化学与材料检索', group: '发现与索引' },
  { id: 'ieee', name: 'IEEE Xplore', domain: 'ieee.org', home: 'https://ieeexplore.ieee.org', search: 'https://ieeexplore.ieee.org/search/searchresult.jsp?queryText={q}', note: '工程、电子、计算机', group: '出版平台' },
  { id: 'acm', name: 'ACM Digital Library', domain: 'acm.org', home: 'https://dl.acm.org', search: 'https://dl.acm.org/action/doSearch?AllField={q}', note: '计算机学会数字图书馆', group: '出版平台' },
  { id: 'sciencedirect', name: 'ScienceDirect', domain: 'sciencedirect.com', home: 'https://www.sciencedirect.com', search: 'https://www.sciencedirect.com/search?qs={q}', note: 'Elsevier 期刊与图书', group: '出版平台' },
  { id: 'springer', name: 'Springer Nature Link', domain: 'springer.com', home: 'https://link.springer.com', search: 'https://link.springer.com/search?query={q}', note: '期刊、图书和会议录', group: '出版平台' },
  { id: 'nature', name: 'Nature Portfolio', domain: 'nature.com', home: 'https://www.nature.com', search: 'https://www.nature.com/search?q={q}', note: '自然科学期刊', group: '出版平台' }
] as const

export type AcademicSite = typeof ACADEMIC_SITES[number]
export type AcademicSiteId = AcademicSite['id']

export function academicSite(id: string): AcademicSite | undefined {
  return ACADEMIC_SITES.find(site => site.id === id)
}

export function academicSiteForUrl(value: string): AcademicSite | undefined {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? ACADEMIC_SITES.find(site => hostInScope(url.hostname, site.domain)) : undefined
  } catch { return undefined }
}

export function hostInScope(host: string, domain: string): boolean {
  const normalized = host.toLowerCase().replace(/^\./, '')
  return normalized === domain || normalized.endsWith('.' + domain)
}

export function academicPartition(id: AcademicSiteId): string {
  return 'persist:cspaper-academic-' + id
}

export interface SiteSessionStatus {
  count: number
  imported?: number
  skipped?: number
  cancelled?: boolean
  reachable?: boolean
  message?: string
}
