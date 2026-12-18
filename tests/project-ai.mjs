import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({entryPoints:['src/services/settings/projectAi.ts'],bundle:true,write:false,platform:'node',format:'esm'})
const {inferProjectAi,aiSelection}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'))
const defaults={assistantEngine:'codex',activeLlmId:'b',llm:{model:'shared'},codexModel:'codex-default',codexEffort:'high',llms:[
 {id:'a',model:'shared',models:['shared'],baseUrl:'http://original.invalid/v1/',provider:'custom',apiKey:'fixture-never-copy'},
 {id:'b',model:'shared',models:['shared'],baseUrl:'http://new.invalid/v1',provider:'custom',apiKey:'fixture-never-copy'}
]}
const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['custom','http://original.invalid/v1','shared'])))
const endpoint=[...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('')
let selection=await inferProjectAi({agentState:{messages:[{role:'assistant',model:'shared',createdAt:1,chatEndpoint:endpoint}]}},defaults)
assert.equal(selection.assistantEngine,'api');assert.equal(selection.llmProfileId,'a','historical endpoint hash disambiguates identical model names')
selection=await inferProjectAi({agentState:{messages:[{engine:'api',model:'shared',createdAt:1}],workflows:[{engine:'codex',model:'codex-original',startedAt:2}]}},defaults)
assert.equal(selection.assistantEngine,'codex');assert.equal(selection.codexModel,'codex-original')
assert.equal((await inferProjectAi({},defaults)).assistantEngine,'api','legacy projects without evidence retain old API default')
assert.equal(aiSelection(defaults).assistantEngine,'codex','new projects inherit Home default instead')
assert(!JSON.stringify(selection).includes('never-copy'));assert(!JSON.stringify(selection).includes('http'))
console.log('PASS legacy API/Codex inference, endpoint fingerprint matching, Home inheritance and no connection secrets in project configuration')
