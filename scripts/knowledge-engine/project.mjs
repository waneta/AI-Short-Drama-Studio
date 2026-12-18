#!/usr/bin/env node
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

const help=`创作知识库 · 本机作者索引
node scripts/knowledge-engine/project.mjs --check  <知识库目录>
node scripts/knowledge-engine/project.mjs --once   <知识库目录>
node scripts/knowledge-engine/project.mjs --watch  <知识库目录>
node scripts/knowledge-engine/project.mjs --rebuild <知识库目录>
node scripts/knowledge-engine/project.mjs --search <知识库目录> <作品ID> <关键词>
目录指工作区下含 postgres.json 的 _shared/knowledge。未指定模式时不运行。
请从环境注入本机服务配置，详见 scripts/knowledge-engine/README.md。`
const [mode,folder,work,query,...rest]=process.argv.slice(2)
const env=process.env
const here=fileURLToPath(new URL('.',import.meta.url))
let step='检查命令参数'
function local(raw,kind){
  const u=new URL(raw)
  const pg=kind==='pg'
  if(!(pg?['postgres:','postgresql:']:['http:','https:']).includes(u.protocol)||
    !['127.0.0.1','[::1]','localhost'].includes(u.hostname)||u.search||u.hash||
    (pg?!/^\/[a-zA-Z0-9_.-]+$/.test(u.pathname):u.username||u.password||kind==='root'&&u.pathname!=='/'))
    throw Error()
  if(u.hostname==='localhost')u.hostname='127.0.0.1'
  return pg?u.href:kind==='root'?u.origin:u.href
}
async function load(){
  // Share the application's TypeScript adapter and projection contracts.
  // Bundle in memory so this standalone tool never writes to the app build.
  const {build}=await import('esbuild')
  const bundle=await build({stdin:{resolveDir:here,contents:[
    "export {pgConfig,pgTransaction} from '../workspaces/knowledgePg'",
    "export {projectRevision,authorCandidates,enqueueProjectionRebuild} from '../workspaces/knowledgeProjection'",
    "export {embeddingKey,embedTexts} from '../workspaces/knowledgeModels'",
    "export {validId} from '../workspaces/files'"
  ].join('\n')},bundle:true,platform:'node',format:'esm',target:'node22',write:false,logLevel:'silent'})
  return import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
}
async function main(){
  if(!mode||mode==='--help'||mode==='-h'){console.log(help);return}
  if(!['--once','--watch','--check','--search','--rebuild'].includes(mode)||!folder||rest.length||
    (mode==='--search'?(!work||!query?.trim()||query.length>600):work!==undefined))throw Error()
  step='加载源码与 esbuild'
  const {pgConfig,pgTransaction,embeddingKey,embedTexts,validId,projectRevision,authorCandidates,enqueueProjectionRebuild}=await load()
  if(mode==='--search'){step='校验作品编号';validId(work)}
  step='核对本机地址和代理设置'
  if(env.NODE_USE_ENV_PROXY==='1'||process.execArgv.includes('--use-env-proxy')||env.NODE_OPTIONS?.includes('--use-env-proxy'))throw Error()
  step='核对知识库标识和 PostgreSQL 本机地址'
  const config=await pgConfig(resolve(folder))
  if(!config||config.team)throw Error()
  config.url=local(config.url,'pg')
  step='检查 pg 驱动'
  env.MESA_KB_PG_DRIVER_DIR=resolve(env.MESA_KB_PG_DRIVER_DIR||here)
  createRequire(resolve(env.MESA_KB_PG_DRIVER_DIR,'package.json')).resolve('pg')
  if(mode==='--rebuild'){
    step='按当前作品和原著版本登记索引重建'
    const count=await pgTransaction(config,db=>enqueueProjectionRebuild(db,config.space))
    console.log(JSON.stringify({queued:count}))
    return
  }
  const graphUrl=local(env.MESA_KB_NEO4J_URL,'root'),vectorUrl=local(env.MESA_KB_QDRANT_URL,'root')
  env.MESA_KB_EMBED_URL=local(env.MESA_KB_EMBED_URL,'embed')
  const graphAuth=env.MESA_KB_NEO4J_AUTH||'',vectorKey=env.MESA_KB_QDRANT_KEY
  if(/[\r\n]/.test(graphAuth+(vectorKey||'')))throw Error()
  step='核对本机嵌入模型'
  const model=embeddingKey()
  if(!model)throw Error()
  const options={graphUrl,graphAuth,vectorUrl,vectorKey,model,
    embed:async texts=>(await embedTexts(texts,mode==='--search')).map(v=>Array.from(v))}
  if(mode==='--check'){
    console.log('配置格式和依赖检查通过，未连接数据库或索引服务。')
    return
  }
  if(mode==='--search'){
    step='查找作者候选，请核对数据库和向量服务'
    const ids=await pgTransaction(config,db=>authorCandidates(db,config.space,work,query,options))
    console.log(JSON.stringify(ids))
    return
  }
  step='处理作者索引，请核对 PostgreSQL、Neo4j、Qdrant 和本机嵌入模型'
  const once=()=>pgTransaction(config,db=>projectRevision(db,config.space,options))
  if(mode==='--once'){
    console.log(await once()?'已处理一次索引任务。':'当前没有可领取的任务。')
    return
  }
  let stopping=false
  const stop=()=>{stopping=true}
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  console.log('已启动本机作者索引。按 Ctrl+C 完成当前事务后退出。')
  while(!stopping){
    try{
      if(await once())console.log('已处理一次索引任务。')
      else if(!stopping)await wait(3000)
    }catch{
      console.error('索引事务失败，请检查本机服务。10 秒后重试。')
      if(!stopping)await wait(10000)
    }
  }
}
main().catch(()=>{
  // Driver exceptions can contain credentials, server responses or source data.
  console.error('未完成 · '+step+'。详情见 scripts/knowledge-engine/README.md。')
  process.exitCode=1
})
