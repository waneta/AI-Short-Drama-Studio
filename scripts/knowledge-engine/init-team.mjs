import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'
import path from 'node:path'

const [folder,organization,account,...extra]=process.argv.slice(2)
try{
  if(!folder||!organization||!account||extra.length||process.stdin.isTTY)throw Error()
  process.stdin.setEncoding('utf8')
  let input=''
  for await(const chunk of process.stdin){
    input+=chunk
    if(input.length>2048)throw Error()
  }
  const password=input.replace(/\r?\n$/,'')
  const {outputFiles}=await build({stdin:{resolveDir:fileURLToPath(new URL('.',import.meta.url)),contents:[
    "export {pgConfig} from '../workspaces/knowledgePg'",
    "export {bootstrapTeam} from '../workspaces/teamKnowledge'",
  ].join('\n')},bundle:true,platform:'node',format:'esm',target:'node22',write:false,logLevel:'silent'})
  const {pgConfig,bootstrapTeam}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
  const config=await pgConfig(path.resolve(folder))
  if(!config?.team)throw Error()
  await bootstrapTeam(config,organization,account,password)
  console.log('多人工作区与首个管理员账号已建立。')
}catch{
  console.error('初始化失败，请核对工作区标识、数据库及账号，密码请经标准输入提供。')
  process.exitCode=1
}
