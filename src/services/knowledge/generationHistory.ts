import type {Asset,Project} from '@/types'
import type {Episode} from './types'

const norm=(s:string)=>s.normalize('NFKC').trim().toLowerCase()

/** Search prior attempts as well as the adopted version. Web metadata may
 * span every project, so enforce the episode allowlist before indexing text. */
export function historicalImages(episodes:Episode[],projects:Project[],assets:Asset[]){
  const links=new Map(episodes.filter(e=>e.projectId).map(e=>[e.projectId,e]))
  const owners=new Map(projects.filter(p=>links.has(p.id)).map(p=>[p.id,p]))
  const shots=new Map([...owners.values()].map(p=>[p.id,new Map(p.shots.map(s=>[s.id,s]))]))
  return assets.flatMap(a=>{
    if(!a.projectId||a.library||a.seriesArchive||a.kind!=='image'||a.source!=='ai-generated')return []
    const ep=links.get(a.projectId),project=owners.get(a.projectId)
    if(!ep||!project)return []
    const shot=a.shotId&&shots.get(project.id)?.get(a.shotId)
    const label='第 '+ep.order+' 集 · '+ep.title+(shot?' · 第 '+(shot.index+1)+' 镜 '+shot.title:'')
    const generation=a.generation
    const prompt=generation?.prompt?.trim()?generation.prompt:a.prompt||generation?.userPrompt||''
    const model=generation?.model||'未记录模型'
    const key=norm([label,project.name,model,generation?.profileName,prompt,generation?.userPrompt,
      a.prompt,a.filename,...a.tags||[]].filter(Boolean).join(' '))
    return [{asset:a,folder:project.folderPath,label,model,prompt,key}]
  }).sort((a,b)=>b.asset.createdAt-a.asset.createdAt)
}

export function findImages(rows:ReturnType<typeof historicalImages>,query:string,projectId:string,model:string){
  const terms=norm(query).split(/\s+/).filter(Boolean)
  return rows.filter(r=>(!projectId||r.asset.projectId===projectId)&&(!model||r.model===model)&&terms.every(t=>r.key.includes(t)))
}
