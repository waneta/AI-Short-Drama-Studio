import {randomBytes,createHash} from 'node:crypto'
import {pipeline} from 'node:stream/promises'
import {TeamCanvasDownload} from './teamCanvas'
import {WorkspaceStore} from './store'
import type {IncomingMessage,ServerResponse} from 'node:http'
import type {Plugin} from 'vite'
import path from 'node:path'
import {pgConfig,type DbConfig} from './knowledgePg'
import {auditTeamDenial,teamKnowledge} from './teamKnowledge'

const endpoint='/__mesa-team/rpc',mediaEndpoint='/__mesa-team/asset'
const cookie='mesa_team_session'
const local=(req:IncomingMessage,requireHeader=true)=>{
  if((requireHeader&&req.headers['x-mesa-team']!=='1')||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||''))return false
  try{
    const origin=new URL('http://'+req.headers.host)
    return ['127.0.0.1','[::1]','localhost'].includes(origin.hostname)&&
      (!req.headers.origin||new URL(req.headers.origin).origin===origin.origin)
  }catch{return false}
}
function session(req:IncomingMessage){
  const values=req.headers.cookie?.split(';').map(row=>row.trim()).filter(row=>row.startsWith(cookie+'='))||[]
  return values.length===1?values[0].slice(cookie.length+1):''
}
async function payload(req:IncomingMessage){
  const chunks:Buffer[]=[]
  let size=0
  for await(const chunk of req){
    size+=chunk.length
    if(size>128*1024)throw Object.assign(Error('请求超过大小限制。'),{status:413})
    chunks.push(chunk)
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}
  catch{throw Object.assign(Error('请求格式无效。'),{status:400})}
}

export function teamMiddleware(root:string){
  // Bounded login budget for the loopback listener. Cookie tokens and passwords
  // stay out of error text, Vite logs, and the audit table.
  let loginWindow=Date.now(),attempts=0
  let store:WorkspaceStore|undefined
  const tickets=new Map<string,{owner:string;input:Record<string,unknown>;expires:number}>()
  const sessionId=(req:IncomingMessage)=>createHash('sha256').update(session(req)).digest('hex')

  return async(req:IncomingMessage,res:ServerResponse,next:()=>void)=>{
    const json=(status:number,value:unknown)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
      res.end(JSON.stringify(value))
    }
    if(/^\/(?:__juliu-|comfy-|autodl-|token-plan|volc-tts|openai-image-api|ark-chat-api|ark-image-api)/.test(req.url||''))
      return json(403,{error:'访问范围不可用。'})
    if(!req.url?.startsWith('/__mesa-team/'))return next()
    const url=new URL(req.url,'http://127.0.0.1')
    const downloadTicket=req.method==='GET'&&url.pathname===mediaEndpoint
    if(downloadTicket){
      if(!local(req,false)||req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')
        return json(403,{error:'访问范围不可用。'})
    }else if(![endpoint,mediaEndpoint].includes(req.url)||req.method!=='POST'||!local(req)){
      return json(403,{error:'访问范围不可用。'})
    }
    let config:DbConfig|undefined,input:any
    try{
      if(downloadTicket){
        const ticket=url.searchParams.get('ticket')||'',entry=tickets.get(ticket)
        if(!entry||entry.expires<=Date.now()||entry.owner!==sessionId(req))
          return json(403,{error:'下载凭据无效或已失效。'})
        tickets.delete(ticket)
        input=entry.input
      }else{
        input=await payload(req)
        if((req.url===mediaEndpoint)!==(input?.op==='canvasAsset'))return json(403,{error:'访问范围不可用。'})
      }
      const issueTicket=input?.op==='canvasAssetTicket'
      if(issueTicket)input={...input,op:'canvasAsset'}
      if(input?.op==='login'){
        if(Date.now()-loginWindow>=60_000){attempts=0;loginWindow=Date.now()}
        if(++attempts>30)return json(429,{error:'登录请求过多，请稍后重试。'})
      }
      config=await pgConfig(path.join(root,'_shared','knowledge'))
      if(!config?.team)return json(503,{error:'多人工作区尚未配置。'})
      if(input?.op==='desktopAvailability')return json(200,{mode:'team'})
      const useStore=typeof input?.op==='string'&&input.op.startsWith('canvas')
      const result=await teamKnowledge(config,input,session(req),useStore?(store??=new WorkspaceStore(root)):undefined)
      if(result instanceof TeamCanvasDownload){
        if(issueTicket){
          const now=Date.now()
          for(const [id,entry] of tickets)if(entry.expires<=now)tickets.delete(id)
          if(tickets.size>=512)return json(429,{error:'正在准备多个下载，请稍后重试。'})
          const ticket=randomBytes(24).toString('base64url')
          tickets.set(ticket,{owner:sessionId(req),input,expires:now+60_000})
          return json(200,{url:mediaEndpoint+'?ticket='+ticket})
        }
        const handle=await result.open()
        try{
          const latest=await teamKnowledge(config,input,session(req),store,true)
          if(!(latest instanceof TeamCanvasDownload)||latest.asset.sha256!==result.asset.sha256)
            return json(403,{error:'访问范围不可用。'})
          const name=encodeURIComponent(result.asset.name).replace(/['()*]/g,ch=>'%'+ch.charCodeAt(0).toString(16).toUpperCase())
          res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':result.asset.bytes,
            'Content-Disposition':"attachment; filename*=UTF-8''"+name,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
          await pipeline(handle.createReadStream({start:0,autoClose:false}),res)
        }finally{await handle.close()}
        return
      }
      const attributes='; Path=/__mesa-team/; HttpOnly; SameSite=Strict'
      if(input.op==='login'){
        const {token,expiresAt}=result as {token:string;expiresAt:number}
        res.setHeader('Set-Cookie',cookie+'='+token+attributes+'; Max-Age=28800')
        return json(200,{expiresAt})
      }
      if(input.op==='logout')res.setHeader('Set-Cookie',cookie+'='+attributes+'; Max-Age=0')
      return json(200,result)
    }catch(error){
      if(res.headersSent){res.destroy();return}
      const issue=error as Error & {status?:number}
      const status=issue.status||503
      if(status===403&&config?.team)await auditTeamDenial(config,session(req),input?.op)
      return json(status,{error:status===503?'多人工作区暂不可用。':issue.message})
    }
  }
}

export function teamBridge():Plugin{
  const setup=(server:any)=>{
    server.middlewares.use(teamMiddleware(path.resolve(process.env.JULIU_WORKSPACE_DIR||'data/workspaces')))
  }
  return {name:'mesa-team-knowledge',configureServer:setup,configurePreviewServer:setup}
}
