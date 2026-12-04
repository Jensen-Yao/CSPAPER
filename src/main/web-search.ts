// 联网检索（v0.23）：通用搜索（必应 / DuckDuckGo 结果页）+ 学术源（Semantic Scholar、arXiv、PubMed、Crossref、OpenAlex），
// 按 DOI 与规范化 URL 去重，失败的单源不影响其他来源。
import * as cheerio from 'cheerio'
import { fetchAcademicEndpoint, fetchText, netFetch, webEnabled } from './net'
import { searchAll } from './translators'
import { getSettings } from './db'

import type { WebHit, WebHitSource, WebSearchResult } from '../shared/web'
import { ACADEMIC_SOURCES, type AcademicHit, type AcademicSearchResult, type AcademicSource } from '../shared/web'
export type { WebHit, WebHitSource, WebSearchResult } from '../shared/web'
export interface WebSearchOptions { limit?:number;academic?:boolean;signal?:AbortSignal;general?:boolean }

export function normalizeUrl(raw:string):string {
  try {
    const url=new URL(raw)
    for(const key of [...url.searchParams.keys()])if(/^(utm_|fbclid|gclid|ref|source|ping|icmpid|mkt|form|setlang|cvid|qs|sp|pq|sk|ghsh|ghacc|ghpl)/i.test(key)||key.startsWith('utm'))url.searchParams.delete(key)
    url.hash=''
    let s=url.toString()
    if(url.pathname==='/'&&!url.search)s=s.slice(0,-1)
    return s.replace(/^https:\/\/www\./,'https://')
  } catch { return raw.trim() }
}
export function normalizeDoi(raw:string|undefined|null):string|undefined {
  if(!raw)return undefined
  const m=/10\.\d{4,9}\/[^\s"<>]+/i.exec(raw.replace(/^https?:\/\/(dx\.)?doi\.org\//i,''))
  return m?m[0].toLowerCase().replace(/[.,;)]+$/,''):undefined
}

function decodeBingUrl(href:string):string {
  try {
    const url=new URL(href,'https://www.bing.com')
    if(url.pathname==='/ck/a') {
      const u=url.searchParams.get('u')??''
      if(u.startsWith('a1'))return Buffer.from(u.slice(2),'base64').toString('utf8')
    }
    return url.toString()
  } catch { return href }
}

async function searchBing(query:string,limit:number,signal?:AbortSignal):Promise<WebHit[]> {
  const {text}=await fetchText(`https://www.bing.com/search?q=${encodeURIComponent(query)}&count=${Math.min(limit*2,30)}&setlang=zh-hans`,{signal,timeoutMs:15_000,headers:{Cookie:'SRCHHPGUSR=ADLT=OFF&NRSLT=20'}})
  const $=cheerio.load(text),hits:WebHit[]=[]
  $('li.b_algo').each((_i,el)=>{
    if(hits.length>=limit)return false
    const anchor=$(el).find('h2 a').first(),title=anchor.text().replace(/\s+/g,' ').trim()
    const url=decodeBingUrl(anchor.attr('href')??'')
    const snippet=$(el).find('.b_caption p, .b_linepar2, .b_linepar, p').first().text().replace(/\s+/g,' ').trim()
    if(title&&url)hits.push({title,url,snippet,source:'bing'})
  })
  if(!hits.length&&/captcha|unusual traffic|验证/i.test(text.slice(0,20000)))throw new Error('必应返回了人机验证页面')
  return hits
}

async function searchDuckDuckGo(query:string,limit:number,signal?:AbortSignal):Promise<WebHit[]> {
  const {text}=await fetchText(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {signal,timeoutMs:15_000})
  const $=cheerio.load(text),hits:WebHit[]=[]
  $('.result').each((_i,el)=>{
    if(hits.length>=limit)return false
    const anchor=$(el).find('a.result__a').first()
    const href=anchor.attr('href')??''
    let url=href
    try { const parsed=new URL(href,'https://duckduckgo.com');if(parsed.pathname==='/l/')url=parsed.searchParams.get('uddg')??href } catch { /* keep href */ }
    const title=anchor.text().replace(/\s+/g,' ').trim(),snippet=$(el).find('.result__snippet').first().text().replace(/\s+/g,' ').trim()
    if(title&&url.startsWith('http'))hits.push({title,url,snippet,source:'duckduckgo'})
  })
  if(!hits.length&&/anomaly|captcha|bots/i.test(text.slice(0,20000)))throw new Error('DuckDuckGo 返回了人机验证页面')
  return hits
}

async function searchSemanticScholar(query:string,limit:number,signal?:AbortSignal):Promise<WebHit[]> {
  const text=await fetchAcademicEndpoint('semanticScholar',{query,limit:String(Math.min(limit,10)),fields:'title,year,authors,venue,externalIds,abstract,openAccessPdf,citationCount'},{signal})
  const json=JSON.parse(text) as {data?:Array<{title?:string;year?:number;authors?:Array<{name?:string}>;venue?:string;externalIds?:{DOI?:string;ArXiv?:string};abstract?:string;openAccessPdf?:{url?:string};citationCount?:number;paperId?:string}>}
  return (json.data??[]).map(item=>({title:item.title??'',url:item.externalIds?.DOI?`https://doi.org/${item.externalIds.DOI}`:item.externalIds?.ArXiv?`https://arxiv.org/abs/${item.externalIds.ArXiv}`:`https://www.semanticscholar.org/paper/${item.paperId??''}`,snippet:(item.abstract??'').replace(/\s+/g,' ').slice(0,400),source:'semantic_scholar',doi:item.externalIds?.DOI,year:item.year,authors:(item.authors??[]).map(author=>author.name??'').filter(Boolean).join(', '),pdfUrl:item.openAccessPdf?.url,citations:item.citationCount}))
}

async function searchArxiv(query:string,limit:number,signal?:AbortSignal):Promise<WebHit[]> {
  const term=query.trim().split(/\s+/).slice(0,8).map(token=>'all:'+token).join(' AND ')
  const text=await fetchAcademicEndpoint('arxiv',{search_query:term,max_results:String(Math.min(limit,10)),sortBy:'relevance'},{signal,timeoutMs:20000})
  const $=cheerio.load(text,{xmlMode:true}),hits:WebHit[]=[]
  $('entry').each((_i,el)=>{
    const title=$(el).find('title').first().text().replace(/\s+/g,' ').trim(),id=$(el).find('id').first().text().trim()
    const pdf=$(el).find('link[title="pdf"]').attr('href')??undefined
    const year=Number($(el).find('published').first().text().slice(0,4))||undefined
    const arxivId=id.split('/abs/')[1]?.replace(/v\d+$/,'')
    if(title&&id)hits.push({title,url:id.replace(/v\d+$/,''),snippet:$(el).find('summary').first().text().replace(/\s+/g,' ').trim().slice(0,400),source:'arxiv',doi:arxivId?`10.48550/arxiv.${arxivId}`:undefined,year,authors:$(el).find('author name').map((_j,a)=>$(a).text()).get().join(', '),pdfUrl:pdf})
  })
  return hits
}

async function searchPubMed(query:string,limit:number,signal?:AbortSignal):Promise<WebHit[]> {
  const search=await fetchAcademicEndpoint('pubmedSearch',{db:'pubmed',term:query,retmax:String(Math.min(limit,10)),retmode:'json'},{signal})
  const ids=((JSON.parse(search) as {esearchresult?:{idlist?:string[]}}).esearchresult?.idlist??[]).filter(id=>/^\d+$/.test(id))
  if(!ids.length)return []
  const summary=await fetchAcademicEndpoint('pubmedSummary',{db:'pubmed',id:ids.join(','),retmode:'json'},{signal})
  const json=JSON.parse(summary) as {result?:{uids?:string[]}&Record<string,unknown>}
  return (json.result?.uids??[]).flatMap(uid=>{
    const item=json.result?.[uid] as {title?:string;authors?:Array<{name?:string}>;pubdate?:string;source?:string;articleids?:Array<{idtype?:string;value?:string}>;elocationid?:string}|undefined
    if(!item?.title)return []
    return [{title:item.title.replace(/<[^>]+>/g,''),url:`https://pubmed.ncbi.nlm.nih.gov/${uid}/`,snippet:`${item.source??''} ${item.pubdate??''}`.trim(),source:'pubmed',doi:item.articleids?.find(entry=>entry.idtype==='doi')?.value??normalizeDoi(item.elocationid),year:Number((item.pubdate??'').slice(0,4))||undefined,authors:(item.authors??[]).map(author=>author.name??'').join(', ')}]
  })
}

async function searchScholarlyScripts(query:string):Promise<WebHit[]> {
  const rows=await searchAll(query)
  return rows.flatMap(row=>{
    const r=row as Record<string,unknown>,url=String(r.url??''),title=String(r.title??'').replace(/<[^>]+>/g,'').trim()
    if(!/^https?:\/\//i.test(url)||!title)return []
    const source:WebHitSource=/openalex/i.test(String(r.translator))?'openalex':'crossref'
    return [{title,url,snippet:String(r.abstract??'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').slice(0,400),source,doi:normalizeDoi(String(r.doi??'')),year:Number(r.year)||undefined,authors:typeof r.authors==='string'?r.authors:undefined}]
  })
}

/** Optional search API configured in settings (Brave / Tavily / Exa / Serper); returns undefined when none is configured. */
async function searchProviderApi(query:string,limit:number,signal?:AbortSignal):Promise<WebHit[]|undefined> {
  const settings=getSettings(),key=(settings.webSearchKey??'').trim(),provider=settings.webSearchProvider
  if(!key||!provider)return undefined
  const headers:Record<string,string>={'Content-Type':'application/json'}
  let url='',body=''
  if(provider==='brave') { url=`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${Math.min(limit,20)}`;headers['X-Subscription-Token']=key }
  else if(provider==='tavily') { url='https://api.tavily.com/search';body=JSON.stringify({api_key:key,query,max_results:Math.min(limit,20)}) }
  else if(provider==='exa') { url='https://api.exa.ai/search';headers['x-api-key']=key;body=JSON.stringify({query,numResults:Math.min(limit,20),contents:{text:true}}) }
  else { url='https://google.serper.dev/search';headers['X-API-KEY']=key;body=JSON.stringify({q:query,num:Math.min(limit,20)}) }
  const response=await netFetch(url,{method:body?'POST':'GET',headers,body:body||undefined,signal,timeoutMs:15000,maxBytes:4*1024*1024})
  const json=JSON.parse(response.buffer.toString('utf8')) as Record<string,unknown>
  const pick=(value:unknown):string=>String(value??'').replace(/\s+/g,' ').trim()
  if(provider==='brave')return ((json.web as {results?:Array<{title?:string;url?:string;description?:string}>}|undefined)?.results??[]).map(item=>({title:pick(item.title),url:pick(item.url),snippet:pick(item.description),source:'brave'}))
  if(provider==='tavily')return ((json.results as Array<{title?:string;url?:string;content?:string}>|undefined)??[]).map(item=>({title:pick(item.title),url:pick(item.url),snippet:pick(item.content),source:'tavily'}))
  if(provider==='exa')return ((json.results as Array<{title?:string;url?:string;text?:string}>|undefined)??[]).map(item=>({title:pick(item.title),url:pick(item.url),snippet:pick(item.text),source:'exa'}))
  return ((json.organic as Array<{title?:string;link?:string;snippet?:string}>|undefined)??[]).map(item=>({title:pick(item.title),url:pick(item.link),snippet:pick(item.snippet),source:'serper'}))
}

async function settle<T>(source:string,run:()=>Promise<T>,errors:WebSearchResult['errors']):Promise<T|undefined> {
  try { return await run() } catch(error) { errors.push({source,message:(error instanceof Error ? error.message : String(error)).slice(0,160)});return undefined }
}

/** Unified web search. `general` adds Bing / DuckDuckGo results; academic sources are always consulted when the query looks scholarly or `academic` is true. */
export async function webSearch(query:string,options:WebSearchOptions={}):Promise<WebSearchResult> {
  const q=query.trim().slice(0,500)
  if(!q)return {hits:[],sources:[],errors:[{source:'input',message:'检索词为空'}]}
  if(!webEnabled())return {hits:[],sources:[],errors:[{source:'policy',message:'联网已在设置中关闭'}]}
  const limit=Math.max(1,Math.min(30,options.limit??10)),errors:WebSearchResult['errors']=[]
  const scholarly=options.academic??true
  // “仅学术 API”模式下不访问通用搜索引擎与第三方搜索接口
  const academicOnly=getSettings().webAcademicOnly===true
  const general=(options.general??!scholarly)&&!academicOnly
  const [api,bing,ddg,s2,arxiv,pubmed,scripts]=await Promise.all([
    general?settle('search_api',()=>searchProviderApi(q,limit,options.signal),errors):Promise.resolve(undefined),
    general?settle('bing',()=>searchBing(q,limit,options.signal),errors):Promise.resolve(undefined),
    general?settle('duckduckgo',()=>searchDuckDuckGo(q,limit,options.signal),errors):Promise.resolve(undefined),
    scholarly?settle('semantic_scholar',()=>searchSemanticScholar(q,limit,options.signal),errors):Promise.resolve(undefined),
    scholarly?settle('arxiv',()=>searchArxiv(q,limit,options.signal),errors):Promise.resolve(undefined),
    scholarly?settle('pubmed',()=>searchPubMed(q,limit,options.signal),errors):Promise.resolve(undefined),
    scholarly?settle('crossref/openalex',()=>searchScholarlyScripts(q),errors):Promise.resolve(undefined)
  ])
  // Interleave sources so each contributes its best results before any single source dominates.
  const buckets=[api,s2,arxiv,pubmed,scripts,bing,ddg].filter((bucket):bucket is WebHit[]=>Array.isArray(bucket)&&bucket.length>0)
  const seenUrl=new Set<string>(),seenDoi=new Set<string>(),hits:WebHit[]=[]
  for(let rank=0;hits.length<limit*3;rank++) {
    let added=false
    for(const bucket of buckets) {
      const hit=bucket[rank]
      if(!hit)continue
      const url=normalizeUrl(hit.url),doi=normalizeDoi(hit.doi)
      if(seenUrl.has(url)||(doi&&seenDoi.has(doi)))continue
      seenUrl.add(url);if(doi)seenDoi.add(doi)
      hits.push({...hit,url});added=true
    }
    if(!added)break
  }
  const sources=[...new Set(hits.map(hit=>hit.source))]
  return {hits:hits.slice(0,limit),sources,errors}
}

type AcademicRow = WebHit & { venue?: string }

function doiQuery(query: string): string | undefined {
  return /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?10\.\d{4,9}\/\S+$/i.test(query) ? normalizeDoi(query) : undefined
}

async function searchCrossrefDirect(query: string, limit: number): Promise<AcademicRow[]> {
  interface Entry {
    DOI?: string
    URL?: string
    title?: string[]
    author?: Array<{ name?: string; given?: string; family?: string }>
    issued?: { 'date-parts'?: number[][] }
    'container-title'?: string[]
    abstract?: string
    'is-referenced-by-count'?: number
  }
  const requestedDoi = doiQuery(query)
  const text = await fetchAcademicEndpoint('crossref', {
    ...(requestedDoi ? { filter: 'doi:' + requestedDoi } : { query }),
    rows: requestedDoi ? '1' : String(limit),
    select: 'DOI,URL,title,author,issued,container-title,abstract,is-referenced-by-count'
  })
  const entries = (JSON.parse(text) as { message?: { items?: Entry[] } }).message?.items ?? []
  return entries.flatMap(item => {
    const title = item.title?.[0]?.replace(/<[^>]+>/g, '').trim()
    const doi = normalizeDoi(item.DOI)
    const url = item.URL || (doi ? 'https://doi.org/' + doi : '')
    if (!title || !url) return []
    const authors = item.author?.map(author => author.name ?? [author.given, author.family].filter(Boolean).join(' ')).filter(Boolean).join(', ')
    return [{ title, doi, url, source: 'crossref', year: item.issued?.['date-parts']?.[0]?.[0], venue: item['container-title']?.[0], authors,
      citations: item['is-referenced-by-count'], snippet: (item.abstract ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500) }]
  })
}

async function searchOpenAlexDirect(query: string, limit: number): Promise<AcademicRow[]> {
  interface Entry {
    display_name?: string
    id?: string
    doi?: string
    publication_year?: number
    authorships?: Array<{ author?: { display_name?: string } }>
    primary_location?: { source?: { display_name?: string } }
    open_access?: { oa_url?: string }
    cited_by_count?: number
  }
  const requestedDoi = doiQuery(query)
  const text = await fetchAcademicEndpoint('openalex', {
    ...(requestedDoi ? { filter: 'doi:' + requestedDoi } : { search: query }),
    per_page: requestedDoi ? '1' : String(limit),
    select: 'id,doi,display_name,publication_year,authorships,primary_location,open_access,cited_by_count'
  })
  return ((JSON.parse(text) as { results?: Entry[] }).results ?? []).flatMap(item => {
    const title = item.display_name?.trim(), url = item.id
    if (!title || !url) return []
    return [{ title, doi: normalizeDoi(item.doi), url, source: 'openalex', year: item.publication_year,
      authors: item.authorships?.map(value => value.author?.display_name).filter(Boolean).join(', '),
      venue: item.primary_location?.source?.display_name, citations: item.cited_by_count, snippet: '' }]
  })
}

function titleFingerprint(hit: AcademicRow): string {
  const title = hit.title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const author = hit.authors?.split(/[;,，；]/)[0]?.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return title.length >= 15 && author && hit.year ? title + ':' + hit.year + ':' + author : ''
}

export function mergeAcademicHits(groups: Array<{ provider: AcademicSource; rows: AcademicRow[] }>): AcademicHit[] {
  const sorted: AcademicHit[] = []
  const dois = new Map<string, AcademicHit>()
  const urls = new Map<string, AcademicHit>()
  const fingerprints = new Map<string, AcademicHit>()
  const depth = Math.max(0, ...groups.map(group => group.rows.length))
  for (let rank = 0; rank < depth; rank++) {
    for (const { provider, rows } of groups) {
      const hit = rows[rank]
      if (!hit?.title) continue
      const doi = normalizeDoi(hit.doi)
      const url = normalizeUrl(hit.url)
      const fingerprint = titleFingerprint(hit)
      const fallback = fingerprint ? fingerprints.get(fingerprint) : undefined
      const previous = (doi ? dois.get(doi) : undefined) ?? (url ? urls.get(url) : undefined) ??
        (fallback && (!doi || !fallback.doi || fallback.doi === doi) ? fallback : undefined)
      const merged = previous ?? { ...hit, url, doi, id: doi ?? (url || provider + ':' + rank), providers: [provider] }
      if (!previous) sorted.push(merged)
      else {
        if (!merged.providers.includes(provider)) merged.providers.push(provider)
        merged.doi ??= doi
        merged.venue ||= hit.venue
        merged.authors ||= hit.authors
        merged.year ||= hit.year
        merged.pdfUrl ||= hit.pdfUrl
        if (hit.snippet.length > merged.snippet.length) merged.snippet = hit.snippet
      }
      if (doi) dois.set(doi, merged)
      if (url) urls.set(url, merged)
      if (fingerprint && !fingerprints.has(fingerprint)) fingerprints.set(fingerprint, merged)
    }
  }
  return sorted
}

export async function academicSearch(query: string, providers: AcademicSource[]): Promise<AcademicSearchResult> {
  const term = query.trim().slice(0, 500)
  const errors: AcademicSearchResult['errors'] = []
  if (!term || !webEnabled()) return { hits: [], errors: [{ source: 'policy', message: term ? '联网已在设置中关闭' : '请输入检索词' }] }
  const adapters = {
    crossref: searchCrossrefDirect,
    openalex: searchOpenAlexDirect,
    semantic_scholar: searchSemanticScholar,
    arxiv: searchArxiv,
    pubmed: searchPubMed
  }
  const active = ACADEMIC_SOURCES.filter(provider => providers.includes(provider))
  const groups = await Promise.all(active.map(async provider => ({ provider, rows: await settle(provider, () => adapters[provider](term, 12), errors) ?? [] })))
  return { hits: mergeAcademicHits(groups), errors }
}
