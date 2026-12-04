import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { getDb, getSettings, saveSettings, scanLibrary, setStatus } from '../../src/main/db'
import { exportMobilePack, mergeMobileNotes, previewMobileNotes } from '../../src/main/mobilepack'
import { notesFromMarkdown, parseFrontmatter } from '../../src/main/paper-files'
import { ensureWorkspace } from '../../src/main/workspaces'

type Test = (name: string, run: () => unknown) => Promise<void>

export async function testMobileTransfer(test: Test, root: string): Promise<void> {
  await test('mobile transfer preserves workspace identity, merges notes/status atomically and stays idempotent', () => {
    const original = getSettings().libraryPath
    const directory = path.join(root,'mobile-test-lib')
    const other = path.join(root,'mobile-other-lib')
    const pdf = path.join(directory,'A fixture.pdf')
    const md = path.join(directory,'A fixture.md')
    const transfer = path.join(root,'mobile.csnotes.json')
    const archive = path.join(root,'sample-mobile.cspack')
    const db = getDb()
    fs.mkdirSync(directory,{recursive:true})
    fs.mkdirSync(other,{recursive:true})
    fs.writeFileSync(pdf,'%PDF-1.4\n% mobile test')
    fs.writeFileSync(md,'---\nstatus: unread\n---\n# A fixture\n')
    const read = () => fs.readFileSync(md,'utf8')
    try {
      saveSettings({libraryPath:directory})
      scanLibrary(directory)
      const paper = db.prepare('SELECT id,slug FROM active_papers WHERE path=?').get(pdf) as { id: number; slug: string }
      const workspace = ensureWorkspace(db,directory)
      assert.equal(exportMobilePack(archive,()=>{}).papers,1)
      assert.ok(fs.readFileSync(archive).includes(workspace.id))
      const entry = { slug:paper.slug,paperId:String(paper.id) }
      const rect = {x:.1,y:.2,w:.3,h:.02}
      const highlights = [
        {...entry,id:'mobile-first',page:1,text:'same text',rects:[rect],color:'yellow'},
        {...entry,id:'mobile-second',page:1,text:'same text',rects:[{...rect,y:.4}],color:'yellow'}
      ]
      const initial = {
        app:'CSPAPER-Mobile',format:2,workspaceId:workspace.id,deviceId:'device-fixture',sequence:1,
        highlights,
        notes:[{...entry,text:'My mobile note',base:''}],
        statuses:[{...entry,status:'reading',base:'unread'}],
        summaries:[{...entry,summary:'Mobile summary',base:''}],
        progress:[{...entry,page:3,base:0}],
        readSeconds:[{...entry,seconds:75}]
      }
      const write = (value: unknown) => fs.writeFileSync(transfer,JSON.stringify(value))
      write(initial)
      saveSettings({libraryPath:other})
      assert.throws(()=>previewMobileNotes(transfer),/其他工作区/)
      saveSettings({libraryPath:directory})
      const preview = previewMobileNotes(transfer)
      assert.equal(preview.result.conflicts.length,0)
      assert.equal(preview.result.mergedNotes,1)
      assert.equal(preview.result.mergedHighlights,2)
      const result = mergeMobileNotes(preview)
      assert.equal(result.mergedStatus,1)
      assert.equal(result.mergedProgress,1)
      assert.equal(result.readSeconds,75)
      assert.equal(result.mergedSummaries,1)
      assert.equal(notesFromMarkdown(read()),'My mobile note')
      assert.equal(parseFrontmatter(read()).status,'reading')
      assert.deepEqual(db.prepare('SELECT last_page,read_seconds,summary FROM papers WHERE id=?').get(paper.id),{last_page:3,read_seconds:75,summary:'Mobile summary'})
      const repeated = previewMobileNotes(transfer)
      assert.equal(repeated.result.mergedHighlights+repeated.result.mergedNotes+repeated.result.readSeconds,0)
      mergeMobileNotes(repeated)
      const deleted={...entry,id:'mobile-first',base:{page:1,text:'same text',rects:[rect],color:'yellow'}}
      write({...initial,sequence:2,removedHighlights:[deleted],notes:[{...entry,text:'Second note',base:''}],readSeconds:[{...entry,seconds:115}]})
      const second=mergeMobileNotes(previewMobileNotes(transfer))
      assert.equal(second.removedHighlights,1)
      assert.equal(second.readSeconds,40)
      assert.equal(notesFromMarkdown(read()),'Second note')
      write(initial)
      assert.equal(mergeMobileNotes(previewMobileNotes(transfer)).mergedNotes,0)
      assert.equal(notesFromMarkdown(read()),'Second note')
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM highlights WHERE paper_id=?').get(paper.id) as { n: number }).n,1)
      write({...initial,sequence:3,statuses:[{...entry,status:'read',base:'unread'}]})
      const confirmed=previewMobileNotes(transfer)
      setStatus(paper.id,'paused')
      assert.throws(()=>mergeMobileNotes(confirmed),/预览后已变化/)
      const conflict=previewMobileNotes(transfer)
      assert.ok(conflict.result.conflicts.some(item=>item.includes('状态')))
      mergeMobileNotes(conflict)
      assert.equal(parseFrontmatter(read()).status,'paused')
      write({app:'CSPAPER-Mobile',statuses:[{slug:paper.slug,status:'read'}]})
      const legacy=mergeMobileNotes(previewMobileNotes(transfer))
      assert.equal(legacy.mergedStatus,0)
      assert.equal(parseFrontmatter(read()).status,'paused')
    } finally { saveSettings({libraryPath:original}) }
  })
}
