export type CitationRelation = 'references' | 'citedBy' | 'secondReferences' | 'secondCitedBy' | 'sharedReferences' | 'coCited'

export interface CitationNode {
  key: string
  paperId?: number
  title: string
  doi?: string
  year?: number
  url?: string
  sourceKind?: 'pdf' | 'record'
}

export interface CitationEvidence {
  source: 'PDF' | 'OpenAlex' | 'Crossref'
  from: CitationNode
  to: CitationNode
  raw?: string
  page?: number
  version?: string
  url?: string
}

export interface CitationNeighbor {
  node: CitationNode
  relation: CitationRelation
  witnesses: CitationNode[]
  evidence: CitationEvidence[]
}

export interface CitationGraphResult {
  seed: CitationNode
  neighbors: CitationNeighbor[]
  scanned: number
  total: number
  unreadable: number
  seedStatus: 'parsed' | 'unavailable' | 'unrecognized' | 'record'
  onlineError?: string
  onlineCoverage?: string
}

export interface LocalReference {
  ordinal: number
  page: number
  raw: string
  doi?: string
  title?: string
}

export function referenceDoi(value: string | null | undefined): string | undefined {
  let doi = value?.match(/10\.\d{4,9}\/[^\s<>"，。；]+/i)?.[0].replace(/[.,;\]}>]+$/g, '').toLowerCase()
  if (doi?.endsWith(')') && (doi.match(/\)/g)?.length ?? 0) > (doi.match(/\(/g)?.length ?? 0)) doi = doi.slice(0, -1)
  return doi
}

export function readLocalReferences(pages: string[]): LocalReference[] {
  const heading = /^\s*(references|bibliography|works cited|参考文献)\s*[:：]?\s*$/i
  const sectionEnd = /^\s*(appendix(?:\s+[a-z\d]{1,3})?|acknowledg[me]+nts?|附录|致谢|补充材料)\s*[:：]?\s*$/i
  const item = /^\s*(?:[\[［(（](\d{1,3})[\]］)）]|(\d{1,3})[.．、])\s*/
  const authorYear = /^\s*[\p{L}][^.!?]{2,100}?\(?\b(?:18|19|20)\d{2}[a-z]?\b[).,，。\s]/u
  let firstPage = -1
  let firstLine = -1
  const lines = pages.map(page => page.split(/\r?\n/))
  for (let page = 0; page < lines.length; page++) {
    const start = lines[page].findIndex(line => heading.test(line))
    if (start >= 0) {
      firstPage = page
      firstLine = start + 1
    }
  }
  if (firstPage < 0) return []

  const refs: LocalReference[] = []
  const numbered = lines.slice(firstPage).some((page, index) => page.slice(index ? 0 : firstLine).some(line => item.test(line)))
  let current: LocalReference | undefined
  const finish = (): void => {
    if (!current) return
    const raw = current.raw.trim()
    if (raw.length >= 12) {
      const doi = referenceDoi(raw)
      const title = raw.match(/["“]([^"”]{5,250})["”]/)?.[1]
      refs.push({ ...current, raw, ...(doi ? { doi } : {}), ...(title ? { title } : {}) })
    }
    current = undefined
  }
  for (let page = firstPage; page < lines.length && refs.length < 300; page++) {
    for (const line of lines[page].slice(page === firstPage ? firstLine : 0)) {
      if (sectionEnd.test(line)) {
        finish()
        return refs
      }
      const start = item.exec(line)
      if (start) {
        finish()
        if (refs.length >= 300) return refs
        current = { ordinal: Number(start[1] ?? start[2]), page: page + 1, raw: line.slice(start[0].length) }
      } else if (!numbered && authorYear.test(line)) {
        finish()
        if (refs.length >= 300) return refs
        current = { ordinal: refs.length + 1, page: page + 1, raw: line.trim() }
      } else if (current && line.trim()) {
        current.raw += ' ' + line.trim()
      }
    }
  }
  finish()
  return refs
}
