import path from 'node:path'
import { readdir, lstat, readFile, rename, writeFile } from 'node:fs/promises'
import { digest, inside, readJson, atomicJson } from './files'
const notFound=(error:any)=>error.code==='ENOENT'
/** Copy old browser-scoped Pi sessions once; never delete the original history. */
export async function adoptLegacyAgent(projectDir:string,legacyRoot:string,clientId:string,projectId:string,activate=true){
  const source=path.join(legacyRoot,'workspaces',digest([clientId,projectId]),'.agent')
  const sourceInfo=await lstat(source).catch(error=>notFound(error)?undefined:Promise.reject(error))
  if(!sourceInfo)return
  if(!sourceInfo.isDirectory()||sourceInfo.isSymbolicLink())throw Error('旧会话目录不能是符号链接')
  const agent=await inside(projectDir,'.agent'),key=digest([clientId,projectId]),markers=await inside(agent,'migrations'),marker=path.join(markers,key+'.json')
  let state=await readJson<{completed:boolean;active:boolean}|null>(marker,null)
  if(state?.completed)return
  if(!state){
    const existing=await readdir(path.join(agent,'bindings')).catch(error=>notFound(error)?[]:Promise.reject(error))
    state={completed:false,active:activate&&!existing.some(name=>name.endsWith('.json'))};await atomicJson(marker,state)
  }
  const destination=state.active?agent:await inside(agent,'legacy',key)
  for(const kind of ['sessions','bindings']){
    const kindInfo=await lstat(path.join(source,kind)).catch(error=>notFound(error)?undefined:Promise.reject(error))
    if(kindInfo?.isSymbolicLink())throw Error('旧会话目录不能是符号链接')
    const files=await readdir(path.join(source,kind),{withFileTypes:true}).catch(error=>notFound(error)?[]:Promise.reject(error))
    for(const file of files){
      if(file.isSymbolicLink())throw Error('旧会话中存在符号链接，已停止迁移')
      if(!file.isFile()||!(kind==='sessions'?/^[\w.-]+\.jsonl$/:/^[a-f0-9]+\.json$/).test(file.name))continue
      const target=path.join(await inside(destination,kind),file.name)
      let data=await readFile(path.join(source,kind,file.name),'utf8')
      if(kind==='sessions'){
        data=data.split('\n').filter(Boolean).map(line=>{
          const entry=JSON.parse(line)
          if(entry.type==='session'){
            entry.cwd=projectDir
            if(entry.parentSession)entry.parentSession=path.join(destination,'sessions',path.basename(entry.parentSession))
          }
          return JSON.stringify(entry)
        }).join('\n')+'\n'
      }else{
        const binding=JSON.parse(data);binding.inProgress=Boolean(binding.inProgress);data=JSON.stringify(binding)
      }
      const temp=target+'.migration.tmp';await writeFile(temp,data,{mode:0o600});await rename(temp,target)
    }
  }
  state.completed=true;await atomicJson(marker,state)
}
