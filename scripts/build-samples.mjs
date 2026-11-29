// 生成首次使用可一键载入的示例文献（最小合法 PDF，文本可被抽取），输出到 resources/samples/
import fs from 'node:fs'
import path from 'node:path'

const samples = [
  { slug: '2024-evidence-synthesis', title: 'Evidence organization and synthesis: a reproducible workflow for literature review', authors: 'Ada Lovelace, Alan Turing', year: 2024, venue: 'Journal of Reproducible Research', doi: '10.0000/sample.evidence', pages: [
    ['Abstract and motivation. This sample paper shows how CSPAPER reads a full paper page by page.', 'Evidence organization matters when a review must stay traceable. We describe a workflow that links every claim to a page and a source.'],
    ['Methods. We structure the review as a table of claims, sources and page numbers, then synthesize across papers.', 'Each extracted claim keeps its locator so a reader can jump back to the original paragraph and verify the context.'],
    ['Results and limitations. Page-level sources made verification faster in our sample runs; long papers still need section-aware selection.', 'We conclude that whole-paper context with page citations is a practical default for question answering over PDFs.']
  ]},
  { slug: '2023-reading-focus', title: 'Focused reading in research workflows: attention, note taking and spaced retrieval', authors: 'Grace Hopper, Mary Jackson', year: 2023, venue: 'Journal of Research Practice', doi: '10.0000/sample.focus', pages: [
    ['Abstract. Reading sessions benefit from short focus blocks, breaks and immediate capture of notes.', 'We report a study of researchers who used a timer and highlight tools while reading academic PDFs.'],
    ['Study design. Twenty participants read three papers under a 25 minute focus block with a five minute break.', 'Notes written during reading were twice as likely to be reused in later writing compared with notes written after the session.'],
    ['Discussion. Tool design should reduce distraction while keeping the text, notes and questions in one place.', 'We suggest combining focus sessions with quick capture and later synthesis into a review.']
  ]},
  { slug: '2025-web-evidence', title: 'Reading the web as evidence: fetch, extract and cite online sources in research assistants', authors: 'Linus Torvalds, Margaret Hamilton', year: 2025, venue: 'Workshop on Research Tooling', doi: '10.0000/sample.web', pages: [
    ['Abstract. Research assistants increasingly need to read web pages and PDFs, not only library metadata.', 'We describe a pipeline that fetches a public page, extracts the main content to Markdown and keeps a snapshot with a content hash.'],
    ['Extraction. A readability step removes navigation and ads, and a conversion step keeps headings, lists, tables and links.', 'Snapshots let a citation be reviewed offline, and a hash comparison tells the reader when the source has changed.'],
    ['Safety and limits. Requests follow the system proxy, reject private addresses and cap time and size.', 'We conclude that web reading should be a first-class, recorded tool in a research workspace.']
  ]}
]

function pdf(textPages) {
  const pageStream = (lines, pageNumber) => {
    const content = [`BT /F1 16 Tf 54 740 Td (CSPAPER sample paper) Tj`, `/F1 11 Tf 0 -26 Td (Page ${pageNumber} of ${textPages.length}) Tj`]
    lines.forEach((paragraph, index) => {
      content.push(`/F1 11 Tf 0 -30 Td (${paragraph.replace(/[\\()]/g, ' ').slice(0, 420)}) Tj`)
      for (let i = 0; i < 6; i++) content.push(`0 -16 Td (Supporting detail ${index + 1}.${i + 1}: this sentence stands in for the full paragraph of the sample paper so the page has enough text to extract.) Tj`)
    })
    content.push('ET')
    const stream = content.join('\n')
    return { stream, length: Buffer.byteLength(stream) }
  }
  const streams = textPages.map((lines, index) => pageStream(lines, index + 1))
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${streams.map((_s, index) => `${3 + index * 3} 0 R`).join(' ')}] /Count ${streams.length} >>`]
  streams.forEach((item, index) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${4 + index * 3} 0 R >> >> /Contents ${5 + index * 3} 0 R >>`)
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    objects.push(`<< /Length ${item.length} >>\nstream\n${item.stream}\nendstream`)
  })
  let content = '%PDF-1.4\n'
  const offsets = [0]
  for (let i = 0; i < objects.length; i++) { offsets.push(Buffer.byteLength(content)); content += `${i + 1} 0 obj\n${objects[i]}\nendobj\n` }
  const xref = Buffer.byteLength(content)
  content += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n ').join('\n')}\ntrailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(content, 'latin1')
}

const out = path.join(process.cwd(), 'resources', 'samples')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, 'samples.json'), JSON.stringify(samples.map(({ slug, title, authors, year, venue, doi }) => ({ slug, title, authors, year, venue, doi })), null, 2))
for (const sample of samples) {
  const dir = path.join(out, sample.slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'paper.pdf'), pdf(sample.pages))
}
console.log('samples written:', samples.length)
