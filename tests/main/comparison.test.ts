import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { z } from 'zod'
import { analysisColumns } from '../../src/shared/comparison'
import { generateStructured } from '../../src/main/chat/structured'
import { documentVersion } from '../../src/main/chat/context'
import { modelBindingForJob } from '../../src/main/chat/jobs'
import type { ModelBindingSnapshot } from '../../src/shared/models'
import { normalizeEvidence, validatedFinding, verifiedQuote } from '../../src/main/comparison-analysis'
import { readEvidencePdf, retainEvidencePdf } from '../../src/main/evidence-files'
import { cancelComparison, configureCompare, createCompare, editCompareCell, generateComparison, getCompare, listCompare,
  setComparisonPublisher } from '../../src/main/comparison-service'
import { ensureWorkspace } from '../../src/main/workspaces'
import type { Test } from './chat-events.test'

export async function testComparisons(test:Test,db:Database.Database,root:string):Promise<void> {
  await test('DeepSeek Flash Messages reserves more output for comparison and deep reading without changing explicit limits',()=>{
    const binding: ModelBindingSnapshot = { bindingId:'test:deepseek-flash', profileId:'test', provider:'deepseek-messages',
      model:'deepseek-flash', apiFormat:'anthropic-messages', capabilities:['text'], reasoning:'default' }
    assert.equal(modelBindingForJob('comparison_cells',binding).maxOutputTokens,16000)
    assert.equal(modelBindingForJob('deep_reading',binding).maxOutputTokens,16000)
    assert.equal(modelBindingForJob('metadata',binding),binding)
    const configured={...binding,maxOutputTokens:8000}
    assert.equal(modelBindingForJob('comparison_cells',configured),configured)
    const compat: ModelBindingSnapshot={...binding,apiFormat:'openai-chat'}
    assert.equal(modelBindingForJob('deep_reading',compat),compat)
  })
  await test('valid dimension maps use one request and a valid retry replaces malformed JSON',async()=>{
    const schema=z.record(z.string(),z.object({status:z.literal('found')}))
    const correct=JSON.stringify({method:{status:'found'}})
    let requests=0
    const valid=await generateStructured({prompt:[],schema,stream:async function*(){requests++;yield correct}})
    assert.equal(requests,1)
    assert.equal(valid.ok,true)
    assert.equal(valid.complete,1)
    requests=0
    const recovered=await generateStructured({prompt:[],schema,stream:async function*(){yield requests++ ? correct : 'invalid'}})
    assert.equal(requests,2)
    assert.deepEqual(recovered.value,{method:{status:'found'}})
  })
  await test('comparison evidence checks the supplied PDF page and exact multilingual quote',()=>{
    const quote='연구 결과 비교 평가 방법을 검증했다.'
    const pages=new Map([[2,`PDF\n연구 결과 비교\n평가 방법을 검증했다.\n결론`],[3,'中文正文与可复核的完整实验结果。']])
    assert.ok(verifiedQuote(quote,2,pages))
    assert.ok(!verifiedQuote(quote,2.5,pages))
    assert.ok(!verifiedQuote(quote,3,pages))
    assert.ok(!verifiedQuote('연구 결과',2,pages))
    assert.notEqual(normalizeEvidence('تحليل الأستاذ'),normalizeEvidence('نتيجة العينة'))
    assert.equal(validatedFinding({text:'结果',evidence:[{page:3,quote}]},pages,'v1'),null)
    assert.deepEqual(validatedFinding({text:'结论',evidence:[{page:2,quote}]},pages,'v1')?.evidence,[{page:2,quote,documentVersion:'v1'}])
    assert.equal(validatedFinding({text:'凭空的数值',evidence:[{page:2,quote}],metric:{name:'accuracy',value:'99.9',unit:'%',
      dataset:'',split:'',baseline:'',conditions:''}},pages,'v1'),null)
  })
  await test('navigating the same paper after replacement reads the recorded PDF bytes only in the owning workspace',async()=>{
    const a=ensureWorkspace(db,path.join(root,'evidence-a')),b=ensureWorkspace(db,path.join(root,'evidence-b'))
    await fs.mkdir(a.rootPath,{recursive:true})
    const pdf=path.join(a.rootPath,'paper.pdf')
    const oldBytes=await fs.readFile('resources/samples/2024-evidence-synthesis/paper.pdf')
    const newBytes=await fs.readFile('resources/samples/2025-web-evidence/paper.pdf')
    await fs.writeFile(pdf,oldBytes)
    const id=Number(db.prepare("INSERT INTO papers(slug,title,path,library_root) VALUES('evidence-a','PDF 原文',?,?)")
      .run(pdf,a.normalizedRoot).lastInsertRowid)
    const stamp=documentVersion(pdf)
    const original=await readEvidencePdf(db,a.id,id,stamp)
    assert.equal(original.versionChanged,false)
    assert.equal(original.fromArchive,false)
    await retainEvidencePdf(a.id,id,stamp,pdf)
    await fs.writeFile(pdf,newBytes)
    const currentStamp=documentVersion(pdf)
    assert.notEqual(currentStamp,stamp)
    const archived=await readEvidencePdf(db,a.id,id,stamp)
    assert.equal(archived.versionChanged,true)
    assert.equal(archived.currentVersion,currentStamp)
    assert.equal(archived.fromArchive,true)
    assert.deepEqual(archived.bytes,oldBytes)
    assert.deepEqual((await readEvidencePdf(db,a.id,id,currentStamp)).bytes,newBytes)
    await assert.rejects(()=>readEvidencePdf(db,b.id,id,stamp),/文献不在当前工作区/)
    await assert.rejects(()=>readEvidencePdf(db,a.id,id,'0:0'),/旧版原文未留存/)
  })
  await test('comparison updates are scoped, preserve locked cells and leave other dimensions intact',async()=>{
    const a=ensureWorkspace(db,path.join(root,'compare-a')),b=ensureWorkspace(db,path.join(root,'compare-b'))
    const insert=db.prepare("INSERT INTO papers(slug,title,path,library_root,source_kind) VALUES(?,?,?,?, 'record')")
    const paperId=Number(insert.run('comparison-local-a','本地题录',path.join(a.rootPath,'a.pdf'),a.normalizedRoot).lastInsertRowid)
    const foreign=Number(insert.run('comparison-local-b','其他库题录',path.join(b.rootPath,'b.pdf'),b.normalizedRoot).lastInsertRowid)
    const table=createCompare(a.id,'证据对比测试')
    const config={title:table.title,paperIds:[paperId],columns:analysisColumns.slice(0,2),language:'en' as const}
    assert.throws(()=>configureCompare(table.id,a.id,table.revision,{...config,paperIds:[foreign]}),/当前工作区/)
    const configured=configureCompare(table.id,a.id,table.revision,config)
    assert.equal(getCompare(table.id,b.id),null)
    assert.throws(()=>configureCompare(table.id,a.id,table.revision,config),/已更新/)
    const locked=editCompareCell(table.id,a.id,configured.revision,paperId,'problem',{text:'手工保留',locked:true})
    const modelBinding={bindingId:'test:compare', profileId:'test', provider:'test', model:'compare', capabilities:['text' as const], reasoning:'default'}
    const result=await generateComparison(table.id,{mode:'missing'},{workspaceId:a.id,modelBinding})
    assert.deepEqual(result.data.results[paperId].problem,locked.data.results[paperId].problem)
    assert.equal(result.data.results[paperId].method.status,'unavailable')
    assert.equal(result.data.language,'en')
    assert.ok(!listCompare(b.id).some(item=>item.id===table.id))
  })
  await test('stopping a comparison retains completed rows and leaves unfinished cells retryable',async()=>{
    const workspace=ensureWorkspace(db,path.join(root,'compare-resume'))
    const insert=db.prepare("INSERT INTO papers(slug,title,path,library_root,source_kind) VALUES(?,?,?,?, 'record')")
    const paperIds=['first','second'].map(name=>Number(insert.run(`comparison-resume-${name}`,name,
      path.join(workspace.rootPath,`${name}.pdf`),workspace.normalizedRoot).lastInsertRowid))
    const table=createCompare(workspace.id)
    configureCompare(table.id,workspace.id,table.revision,{title:table.title,paperIds,columns:[analysisColumns[0]],language:'zh'})
    const modelBinding={bindingId:'test:compare',profileId:'test',provider:'test',model:'compare',capabilities:['text' as const],reasoning:'default'}
    setComparisonPublisher(changed=>{
      if(changed.id===table.id&&changed.data.results[paperIds[0]]?.problem.status==='unavailable') cancelComparison(table.id,workspace.id)
    })
    try {
      const stopped=await generateComparison(table.id,{mode:'missing'},{workspaceId:workspace.id,modelBinding})
      assert.equal(stopped.data.results[paperIds[0]].problem.status,'unavailable')
      assert.equal(stopped.data.results[paperIds[1]].problem.status,'interrupted')
    }finally{setComparisonPublisher(()=>{})}
    const resumed=await generateComparison(table.id,{mode:'missing'},{workspaceId:workspace.id,modelBinding})
    assert.ok(paperIds.every(id=>resumed.data.results[id].problem.status==='unavailable'))
  })
}
