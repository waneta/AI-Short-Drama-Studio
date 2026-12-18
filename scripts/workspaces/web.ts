import type { IncomingMessage, ServerResponse } from 'node:http'
import { constants, createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { Plugin } from 'vite'
import path from 'node:path'
import { open } from 'node:fs/promises'
import { previsFile } from './previs'
import { WorkspaceStore } from './store'
import { WorkspaceImport } from './import'
import { knowledgeRequest } from './knowledge'
import { pgMarker } from './knowledgePg'
const prefix='/__juliu-workspace'
let instance:WorkspaceStore|undefined
export function getWebWorkspaceStore(){return instance??=new WorkspaceStore(path.resolve(process.env.JULIU_WORKSPACE_DIR||'data/workspaces'))}
function local(req:IncomingMessage){
  if(req.headers['x-juliu-workspace']!=='1'||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||''))return false
  try{const host=new URL('http://'+req.headers.host);return ['127.0.0.1','localhost','[::1]'].includes(host.hostname)&&(!req.headers.origin||new URL(req.headers.origin).origin===host.origin)}catch{return false}
}
const json=(res:ServerResponse,status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value))}
async function body(req:IncomingMessage,maxMiB=32){const chunks:Buffer[]=[];let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>maxMiB*1024**2)throw Object.assign(Error('工作区记录超过 '+maxMiB+' MB'),{status:413});chunks.push(Buffer.from(chunk))}return JSON.parse(Buffer.concat(chunks).toString('utf8'))}
export function workspaceMiddleware(store:WorkspaceStore){
  const imports=new WorkspaceImport(store,path.resolve(process.env.JULIU_AGENT_DATA_DIR||'data/juliu-agent-private'))
  return async(req:IncomingMessage,res:ServerResponse,next:()=>void)=>{
    if(!req.url?.startsWith(prefix+'/'))return next()
    if(!local(req))return json(res,403,{error:'仅允许本机Mesa页面访问工作区'})
    try{
      if((await pgMarker(path.join(store.root,'_shared','knowledge')))?.team)
        return json(res,403,{error:'请登录多人工作台访问此工作区。'})
      const url=new URL(req.url,'http://localhost'),route=url.pathname.slice(prefix.length),param=(name:string)=>url.searchParams.get(name)||'',get=req.method==='GET',post=req.method==='POST',put=req.method==='PUT'
      if(post&&route==='/knowledge')return json(res,200,await knowledgeRequest(store.root,await body(req,160)))
      if(route==='/previs') return await previsFile(store,req,res,url,()=>body(req))
      if(get&&route==='/info')return json(res,200,await store.info())
      if(get&&route==='/project-folders')return json(res,200,await store.projectFolders())
      if(post&&route==='/project/create-in-folder'){const input=await body(req);return json(res,200,await store.createInFolder(input.folderName,input.createFolder,input.project))}
      if(get&&route==='/projects')return json(res,200,await store.projects())
      if(get&&route==='/project')return json(res,200,(await store.project(param('id')))||null)
      if(post&&route==='/project')return json(res,200,await store.saveProject(await body(req)))
      if(post&&route==='/project/delete'){await store.deleteProject((await body(req)).id);return json(res,200,{ok:true})}
      if(get&&route==='/assets')return json(res,200,await store.assets(url.searchParams.has('library')?param('library')==='1':undefined,param('projectId')||undefined))
      if(get&&route==='/asset/meta')return json(res,200,(await store.asset(param('id')))||null)
      if(post&&route==='/asset/meta'){const input=await body(req);return json(res,200,await store.updateAsset(input.id,input.patch))}
      if(post&&route==='/asset/upload'){const input=await body(req);return json(res,200,await store.beginUpload(input.meta,input.bytes,input.thumbBytes))}
      if(put&&route==='/upload')return json(res,200,await store.upload(param('id'),param('thumb')==='1',req))
      if(post&&route==='/upload/commit')return json(res,200,await store.commitUpload((await body(req)).id))
      if(post&&route==='/asset/delete'){await store.deleteAsset((await body(req)).id);return json(res,200,{ok:true})}
      if(put&&route==='/thumb')return json(res,200,await store.saveThumb(param('id'),req,Number(req.headers['content-length'])))
      if(get&&(route==='/asset'||route==='/thumb')){
        const file=await store.assetFile(param('id'),route==='/thumb');if(!file)return json(res,404,{error:'素材文件不存在'})
        let start=0,end=file.size-1,status=200
        if(req.headers.range){
          const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
          if(!match||!match[1]&&!match[2]){res.writeHead(416,{'Content-Range':`bytes */${file.size}`});return res.end()}
          if(match[1]){start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),end):end}else start=Math.max(0,file.size-Number(match[2]))
          if(start> end||start>=file.size){res.writeHead(416,{'Content-Range':`bytes */${file.size}`});return res.end()};status=206
        }
        const mime=/^(image|video|audio)\/[a-z0-9.+-]+$/i.test(file.mime)?file.mime:'application/octet-stream'
        const handle=await open(file.file,constants.O_RDONLY|constants.O_NOFOLLOW)
        res.writeHead(status,{'Content-Type':mime,'Content-Length':file.size?end-start+1:0,'Accept-Ranges':'bytes','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",...(status===206?{'Content-Range':`bytes ${start}-${end}/${file.size}`}:{})})
        if(!file.size){await handle.close();return res.end()}
        await pipeline(handle.createReadStream({start,end}),res);return
      }
      if(get&&route==='/folders')return json(res,200,await store.folders())
      if(post&&route==='/folders'){await store.saveFolders(await body(req));return json(res,200,{ok:true})}
      if(get&&route==='/scripts')return json(res,200,await store.scripts())
      if(get&&route==='/script')return json(res,200,(await store.script(param('id')))||null)
      if(post&&route==='/script'){const input=await body(req);return json(res,200,await store.saveScript(input.meta,input.markdown))}
      if(post&&route==='/script/delete'){await store.deleteScript((await body(req)).id);return json(res,200,{ok:true})}
      if(get&&route==='/memory')return json(res,200,{value:await store.memory(param('key'))})
      if(post&&route==='/memory'){const input=await body(req);await store.saveMemory(input.key,input.value);return json(res,200,{ok:true})}
      if(get&&route==='/import/status'){const plan=await imports.get(param('clientId'));if(!plan)return json(res,200,null);const {snapshot,folders,...publicPlan}=plan;return json(res,200,publicPlan)}
      if(post&&route==='/import/begin'){const input=await body(req),{snapshot,folders,...plan}=await imports.begin(input.clientId,input.snapshot);return json(res,200,plan)}
      if(put&&route==='/import/asset')return json(res,200,await imports.upload(param('clientId'),param('id'),param('thumb')==='1',req))
      if(post&&route==='/import/finish'){const {snapshot,folders,...plan}=await imports.finish((await body(req)).clientId);return json(res,200,plan)}
      return json(res,404,{error:'未知工作区接口'})
    }catch(error:any){if(!res.headersSent)return json(res,error.status||400,{error:error.message||String(error)});if(!res.destroyed)res.destroy()}
  }
}
export function workspaceBridge():Plugin{
  const setup=(server:any)=>{server.middlewares.use(workspaceMiddleware(getWebWorkspaceStore()))}
  return {name:'juliu-disk-workspaces',configResolved(config){
    const root=path.resolve(process.env.JULIU_WORKSPACE_DIR||'data/workspaces')
    for(const staticDir of [config.publicDir,path.resolve(config.root,config.build.outDir)]){
      if(!staticDir)continue
      const relative=path.relative(staticDir,root)
      if(relative===''||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative))throw Error('JULIU_WORKSPACE_DIR 不能放在 public 或构建输出目录内')
    }
  },configureServer:setup,configurePreviewServer:setup}
}
