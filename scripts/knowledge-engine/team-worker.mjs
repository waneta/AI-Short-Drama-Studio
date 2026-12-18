import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

const [mode,folder,...extra]=process.argv.slice(2)
try{
  if(!['--once','--watch'].includes(mode)||!folder||extra.length)throw Error()
  const {outputFiles}=await build({stdin:{resolveDir:fileURLToPath(new URL('.',import.meta.url)),contents:[
    "export {pgConfig} from '../workspaces/knowledgePg'",
    "export {runNextTeamModelTask} from '../workspaces/teamQueue'",
  ].join('\n')},bundle:true,platform:'node',format:'esm',target:'node22',write:false,logLevel:'silent'})
  const {pgConfig,runNextTeamModelTask}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
  const config=await pgConfig(resolve(folder))
  if(!config?.team)throw Error()
  let stopped=false
  process.once('SIGINT',()=>{stopped=true})
  process.once('SIGTERM',()=>{stopped=true})
  do{
    const result=await runNextTeamModelTask(config)
    if(result||mode==='--once')console.log(JSON.stringify(result||{state:'empty'}))
    if(mode==='--watch'&&!result&&!stopped)await wait(2500)
  }while(mode==='--watch'&&!stopped)
}catch{
  console.error('团队上下文任务处理失败，请核对团队工作区和 PostgreSQL 配置。')
  process.exitCode=1
}
