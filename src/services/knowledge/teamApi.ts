export interface TeamScope {
  work:string
  ip:string
  branch:string
  edition:number
  purpose:'research'|'script'|'scene'|'release'
  title?:string
}

export async function teamRPC<T>(op:string,fields:Record<string,unknown>={}){
  const res=await fetch('/__mesa-team/rpc',{method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{'X-Mesa-Team':'1','Content-Type':'application/json'},body:JSON.stringify({op,...fields})})
  if(!res.ok){
    const result=await res.json().catch(()=>({}))
    throw Object.assign(Error(result.error||'多人工作区暂不可用。'),{status:res.status})
  }
  return res.json() as Promise<T>
}
