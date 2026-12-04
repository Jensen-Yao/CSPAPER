import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { zoteroSelection } from '../../src/shared/zotero-link'
import Database from 'better-sqlite3'
import { getDb, getSettings, saveSettings } from '../../src/main/db'
import { exportZoteroRis, importFromZotero, previewZoteroForUi } from '../../src/main/zotero'
import { pushHighlightsToZotero, syncZotero } from '../../src/main/zotero-api'
import { parseRecords } from '../../src/main/record-parse'
import { parseFrontmatter, readPaperMarkdown, replaceMarkdownNotes } from '../../src/main/paper-files'

type Test = (name:string,body:()=>unknown)=>Promise<void>

export async function testZoteroExchange(test:Test,root:string):Promise<void>{
  await test('Zotero desktop links keep the library and item identity',()=>{
    assert.equal(zoteroSelection({zotero:'ABCD1234','zotero-scope':'group:575'},'paper')?.uri,'zotero://select/groups/575/items/ABCD1234')
    assert.equal(zoteroSelection({zotero:'abcd1234','zotero-scope':'user:312'},'paper')?.uri,'zotero://select/library/items/ABCD1234')
    assert.equal(zoteroSelection({'zotero-version':2},'2024-abcd1234')?.personal,true)
    assert.equal(zoteroSelection({zotero:'ABCD1234','zotero-scope':'group:../x'},'paper'),null)
    assert.equal(zoteroSelection({},'2024-abcd1234'),null)
  })
  await test('Zotero read-only SQLite, managed notes and RIS round-trip without overwriting edits',async()=>{
    const fixture=path.join(root,'zotero-interop-profile'),workspace=path.join(root,'zotero-interop-library')
    fs.mkdirSync(path.join(fixture,'storage','FILE0001'),{recursive:true})
    const pdf=path.join(fixture,'storage','FILE0001','original.pdf')
    fs.writeFileSync(pdf,'%PDF-1.4\n% Test attachment')
    const dbFile=path.join(fixture,'zotero.sqlite')
    const zot=new Database(dbFile)
    zot.pragma('journal_mode=WAL')
    zot.pragma('wal_autocheckpoint=0')
    zot.exec(`
      CREATE TABLE settings(setting TEXT,key TEXT,value TEXT);
      CREATE TABLE groups(libraryID INTEGER,groupID INTEGER);
      CREATE TABLE items(itemID INTEGER, itemTypeID INTEGER, libraryID INTEGER, key TEXT);
      CREATE TABLE itemTypes(itemTypeID INTEGER,typeName TEXT);
      CREATE TABLE deletedItems(itemID INTEGER);
      CREATE TABLE itemData(itemID INTEGER, fieldID INTEGER, valueID INTEGER);
      CREATE TABLE fields(fieldID INTEGER,fieldName TEXT);
      CREATE TABLE itemDataValues(valueID INTEGER,value TEXT);
      CREATE TABLE itemCreators(itemID INTEGER,creatorID INTEGER,orderIndex INTEGER);
      CREATE TABLE creators(creatorID INTEGER,firstName TEXT,lastName TEXT);
      CREATE TABLE itemAttachments(itemID INTEGER,parentItemID INTEGER,linkMode INTEGER,path TEXT,contentType TEXT);
      CREATE TABLE collections(collectionID INTEGER,collectionName TEXT);
      CREATE TABLE collectionItems(itemID INTEGER,collectionID INTEGER);
      CREATE TABLE itemTags(itemID INTEGER,tagID INTEGER);
      CREATE TABLE tags(tagID INTEGER,name TEXT);
      CREATE TABLE itemNotes(itemID INTEGER,parentItemID INTEGER,note TEXT);
      CREATE TABLE itemAnnotations(itemID INTEGER,parentItemID INTEGER,text TEXT,comment TEXT,position TEXT,sortIndex TEXT);
      INSERT INTO settings VALUES('account','userID','123');
      INSERT INTO groups VALUES(9,42);
      INSERT INTO itemTypes VALUES(1,'journalArticle'),(2,'attachment'),(3,'note'),(4,'annotation');
      INSERT INTO items VALUES(1,1,1,'SAMPLE01'),(2,2,1,'FILE0001'),(3,3,1,'NOTE0001'),(4,4,1,'MARK0001'),(5,1,9,'SAMPLE01');
      INSERT INTO fields VALUES(1,'title'),(2,'DOI'),(3,'date'),(4,'publicationTitle');
      INSERT INTO itemData VALUES(1,1,1),(1,2,2),(1,3,3),(1,4,4),(5,1,5),(5,3,3);
      INSERT INTO itemDataValues VALUES(1,'Zotero fixture paper'),(2,'10.1234/example'),(3,'2025'),(4,'Fixture journal'),(5,'Group record sharing the item key');
      INSERT INTO creators VALUES(1,'Ada','Researcher');
      INSERT INTO itemCreators VALUES(1,1,0);
      INSERT INTO itemAttachments VALUES(2,1,0,'storage:original.pdf','application/pdf');
      INSERT INTO collections VALUES(1,'Zotero import');
      INSERT INTO collectionItems VALUES(1,1);
      INSERT INTO tags VALUES(1,'source tag');
      INSERT INTO itemTags VALUES(1,1);
      INSERT INTO itemNotes VALUES(3,1,'<p>Imported Zotero note</p>');
      INSERT INTO itemAnnotations VALUES(4,2,'Imported original annotation','Imported annotation comment','{"pageIndex":1,"rects":[[12,92,78,102]]}','00001');
    `)
    const original=getSettings()
    const originalFetch=globalThis.fetch
    const originalRead=fs.readFileSync
    const before=fs.readFileSync(dbFile)
    const walBefore=fs.readFileSync(dbFile+'-wal')
    try{
      saveSettings({libraryPath:workspace,zoteroUserId:'123',zoteroApiKey:'test-only-zotero-fixture'})
      const unrelated=path.join(workspace,'papers','01-Finished','unrelated','unrelated.md')
      fs.mkdirSync(path.dirname(unrelated),{recursive:true})
      fs.writeFileSync(unrelated,'# Unrelated local notes\n')
      let unrelatedReads=0
      fs.readFileSync=((...args:unknown[])=>{
        if(args[0]===unrelated)unrelatedReads++
        return Reflect.apply(originalRead,fs,args)
      }) as typeof fs.readFileSync
      const preview=previewZoteroForUi(fixture)
      assert.equal(preview.error,undefined)
      assert.equal(preview.items.length,2)
      const item=preview.items.find(row=>row.scope==='user:123')!
      assert.equal(item.scope,'user:123')
      assert.equal(item.pdf,pdf)
      assert.deepEqual(item.notes,['Imported Zotero note'])
      assert.equal(item.annotations?.[0]?.page,2)
      const batch=await importFromZotero([
        {key:item.key,scope:item.scope,category:'Zotero import'},
        {key:item.key,scope:item.scope,category:'Other category'},
        {key:item.key,scope:'group:42',category:'Zotero import'}
      ],()=>{})
      assert.equal(batch[0].ok,true)
      assert.equal(batch[1].skipped,true,'the workspace index sees a binding added earlier in the batch')
      assert.equal(batch[2].ok,true)
      assert.equal(batch[2].skipped,undefined)
      assert.equal(unrelatedReads,1,'a local import batch scans an unrelated Markdown sidecar once')
      const repeated=await importFromZotero([{key:item.key,scope:item.scope,category:'Other category'}],()=>{})
      assert.equal(repeated[0].skipped,true)
      const db=getDb()
      const groupPaper=db.prepare("SELECT id FROM active_papers WHERE title='Group record sharing the item key'").get() as {id:number}
      await assert.rejects(()=>pushHighlightsToZotero(groupPaper.id),/群组库/)
      const paper=db.prepare("SELECT id,path,slug,doi,title FROM active_papers WHERE title='Zotero fixture paper'").get() as {id:number;path:string;slug:string;doi:string;title:string}
      assert.equal(paper.doi,'10.1234/example')
      const doc=readPaperMarkdown(paper.path,paper.slug)
      assert.match(doc.raw,/第 2 页/)
      assert.match(doc.raw,/Imported original annotation/)
      assert.equal(parseRecords(exportZoteroRis([{...paper,status:'unread',category:'Zotero import',authors:'Ada Researcher',year:2025,venue:'Fixture journal',n_pages:1,indexed:0,source_kind:'pdf',added_at:''}]))[0]?.doi,'10.1234/example')
      const writeLocal=(text:string)=>fs.writeFileSync(doc.path,replaceMarkdownNotes(fs.readFileSync(doc.path,'utf8'),text))
      writeLocal('My CSPAPER note <literal>')
      db.prepare('INSERT INTO highlights(paper_id,page,text,comment,tag,rects) VALUES(?,?,?,?,?,?)').run(paper.id,2,'Captured page evidence','Local context','method','[]')
      let remoteNote:{key:string;version:number;data:{itemType:string;note:string;tags:Array<{tag:string}>}}|undefined
      let title='Zotero fixture paper'
      let version=8
      let newAnnotationOnly=false
      let duplicateParent=false
      let editDuringSync=false
      let posts=0,patches=0
      let retryStarted=0,retryElapsed=0
      const attachment={key:'FILE0001',data:{itemType:'attachment',contentType:'application/pdf',linkMode:'imported_file'}}
      const remotePaper=()=>({key:'SAMPLE01',version,data:{itemType:'journalArticle',title,DOI:'10.1234/example',date:'2025',creators:[{creatorType:'author',firstName:'Ada',lastName:'Researcher'}]}})
      const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Last-Modified-Version':String(version)}})
      globalThis.fetch=(async(input:RequestInfo|URL,options?:RequestInit)=>{
        const url=new URL(String(input));assert.equal(url.hostname,'api.zotero.org')
        assert.match(url.pathname,/^\/users\/123\//)
        const method=options?.method??'GET'
        if(method==='POST'){
          assert.equal(url.pathname,'/users/123/items')
          assert.equal(new Headers(options?.headers).get('Zotero-API-Key'),'test-only-zotero-fixture')
          assert.match(new Headers(options?.headers).get('Zotero-Write-Token')??'',/^[0-9a-f]{32}$/)
          const [data]=JSON.parse(String(options?.body))
          assert.equal(data.itemType,'note')
          assert.equal(data.parentItem,'SAMPLE01')
          assert.match(data.note,/&lt;literal&gt;/)
          assert.match(data.note,/FILE0001\?page=2/)
          assert.match(data.note,/Captured page evidence/)
          assert.match(data.note,/Local context/)
          remoteNote={key:'CSPR0001',version:9,data}
          posts++
          return response({successful:{'0':remoteNote}},201)
        }
        if(method==='PATCH'){
          assert.equal(url.pathname,'/users/123/items/CSPR0001')
          assert.equal(new Headers(options?.headers).get('If-Unmodified-Since-Version'),String(remoteNote?.version))
          if(!remoteNote)throw new Error('remote note missing')
          remoteNote.data.note=JSON.parse(String(options?.body)).note
          remoteNote.version++
          patches++
          return new Response(null,{status:204})
        }
        if(url.pathname.endsWith('/items/SAMPLE01'))return response(remotePaper())
        if(url.pathname.endsWith('/SAMPLE01/children')){
          if(editDuringSync){
            fs.appendFileSync(doc.path,'\n## My custom section\n\nDo not replace this.\n')
            editDuringSync=false
          }
          return response([attachment,...(remoteNote?[remoteNote]:[])])
        }
        const annotation={key:'MARK0001',data:{itemType:'annotation',parentItem:'FILE0001',annotationType:'highlight',annotationText:newAnnotationOnly?'Incremental child annotation':'Updated Zotero annotation',annotationPosition:'{"pageIndex":1}'}}
        if(url.pathname.endsWith('/FILE0001/children'))return response([annotation])
        if(url.pathname.endsWith('/collections')){
          if(!retryStarted){
            retryStarted=Date.now()
            return new Response(null,{status:429,headers:{'Retry-After':'1'}})
          }
          if(!retryElapsed)retryElapsed=Date.now()-retryStarted
          return response([])
        }
        if(url.pathname.endsWith('/items')){
          if(!newAnnotationOnly)return response(duplicateParent?[remotePaper(),remotePaper()]:[remotePaper()])
          if(url.searchParams.get('itemKey')==='FILE0001')return response([{...attachment,data:{...attachment.data,parentItem:'SAMPLE01'}}])
          if(url.searchParams.get('itemKey')==='SAMPLE01')return response([remotePaper(),{...remotePaper(),key:'OTHER001'}])
          assert.equal(url.searchParams.get('since'),'12')
          return response(url.searchParams.get('itemType')==='attachment'?[]:[annotation])
        }
        throw new Error('Unexpected fixture request: '+url.pathname)
      }) as typeof fetch
      assert.equal((await pushHighlightsToZotero(paper.id)).status,'created')
      assert.equal((await pushHighlightsToZotero(paper.id)).status,'unchanged')
      assert.equal(posts,1)
      writeLocal('Changed local note')
      assert.equal((await pushHighlightsToZotero(paper.id)).status,'updated')
      assert.equal(patches,1)
      if(!remoteNote)throw new Error('remote note not created')
      const manual=remoteNote as {version:number;data:{note:string}}
      manual.data.note+='<p>Human edit in Zotero</p>'
      manual.version++
      writeLocal('Newer local note')
      assert.equal((await pushHighlightsToZotero(paper.id)).status,'conflict')
      assert.equal(patches,1)
      assert.equal((db.prepare('SELECT tag FROM highlights WHERE paper_id=?').get(paper.id) as {tag:string}).tag,'method')
      editDuringSync=true
      duplicateParent=true
      unrelatedReads=0
      title='Changed remote title'
      version=12
      const sync=await syncZotero({mode:'full',downloadPdf:false})
      assert.equal(sync.ok,true)
      assert.equal(unrelatedReads,1,'a cloud sync batch scans an unrelated Markdown sidecar once')
      duplicateParent=false
      assert.ok(retryElapsed>=900,'Zotero Retry-After uses seconds')
      assert.ok(sync.preserved&&sync.preserved>0)
      let synced=fs.readFileSync(doc.path,'utf8')
      assert.match(synced,/Updated Zotero annotation/)
      assert.match(synced,/Human edit in Zotero/)
      assert.match(synced,/Do not replace this\./)
      assert.match(synced,/Newer local note/)
      assert.equal(parseFrontmatter(synced).title,paper.title)
      newAnnotationOnly=true
      version=13
      const incremental=await syncZotero({mode:'incremental',downloadPdf:false})
      assert.equal(incremental.ok,true)
      assert.equal(incremental.fetched,1)
      synced=fs.readFileSync(doc.path,'utf8')
      assert.match(synced,/Incremental child annotation/)
      fs.writeFileSync(doc.path,synced.replace('Incremental child annotation','My hand-edited imported annotation'))
      newAnnotationOnly=false
      version=14
      const preserved=await syncZotero({mode:'full',downloadPdf:false})
      assert.ok(preserved.preserved&&preserved.preserved>0)
      synced=fs.readFileSync(doc.path,'utf8')
      assert.match(synced,/My hand-edited imported annotation/)
      assert.ok(fs.readFileSync(dbFile).equals(before))
      assert.ok(fs.readFileSync(dbFile+'-wal').equals(walBefore))
    }finally{
      globalThis.fetch=originalFetch
      fs.readFileSync=originalRead
      saveSettings({libraryPath:original.libraryPath,zoteroUserId:original.zoteroUserId,zoteroApiKey:original.zoteroApiKey})
      zot.close()
    }
  })
}
