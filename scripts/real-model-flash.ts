import { streamModel } from '../src/main/models/provider'
import type { ModelBindingSnapshot } from '../src/shared/models'

const binding:ModelBindingSnapshot = {
  bindingId:'smoke:deepseek-flash',profileId:'smoke',provider:'deepseek-messages',
  apiBase:'https://api.deepseek.com/anthropic',model:'deepseek-flash',
  capabilities:['text','streaming'],reasoning:'default',maxOutputTokens:128
}
const started=Date.now()
let answer=''
try {
  for await(const part of streamModel([{role:'user',content:'Return only the JSON object {"ok":true}.'}],binding,{
    apiKey:process.env.CSPAPER_DEEPSEEK_TEST_KEY ?? '',signal:AbortSignal.timeout(60000)
  })) answer+=part
  if (JSON.parse(answer.trim().replace(/^\u0060\u0060\u0060(?:json)?\s*|\s*\u0060\u0060\u0060$/g,'')).ok!==true) throw new Error('响应未通过 JSON 断言')
  console.log(JSON.stringify({model:binding.model,protocol:'messages',ok:true,latencyMs:Date.now()-started}))
} catch(error) {
  console.error(JSON.stringify({model:binding.model,ok:false,error:error instanceof Error?error.message:'验证失败'}))
  process.exitCode=1
}
