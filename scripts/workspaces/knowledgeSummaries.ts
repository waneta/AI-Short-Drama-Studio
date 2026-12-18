import path from 'node:path'
import {lstat} from 'node:fs/promises'
import {atomicJson,digest,inside,readJson} from './files'
import {audienceReport,storyReport,SummaryCache} from '../../src/services/knowledge/storyReport'
import type {AtlasSelection} from '../../src/services/knowledge/storyAtlas'
import type {SourceInfo,Work} from '../../src/services/knowledge/types'

const version=1
const maxBytes=32*1024*1024
type Scope={kind:'author';selection:AtlasSelection}|{kind:'audience';episodeId:string}

export async function persistedStoryReport(root:string,work:Work,info:SourceInfo|null,scope:Scope){
  if(!scope||!['author','audience'].includes(scope.kind))throw Error('请选择可见的报告范围。')
  if(scope.kind==='audience'&&(typeof scope.episodeId!=='string'||!work.episodes.some(e=>e.id===scope.episodeId)))
    throw Error('该分集的报告范围不可用。')
  const edition=info?.version||0
  if(scope.kind==='author'&&(!scope.selection||scope.selection.workId!==work.id||
    scope.selection.revision!==work.revision||scope.selection.version!==edition))
    throw Error('作品或原著已更新，请刷新。')
  const dir=await inside(root,'_shared','knowledge','derived-story')
  const selection=scope.kind==='author'?scope.selection:undefined
  const key=scope.kind==='audience'?['audience',scope.episodeId]:
    ['author',selection?.mode,selection?.branch,selection?.from,selection?.to,selection?.season,selection?.episodeId]
  const identity=digest([version,work.id,key])
  const file=path.join(dir,identity+'.json')
  const cache=new SummaryCache()
  try{
    const stat=await lstat(file)
    if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=maxBytes){
      const saved=await readJson<ReturnType<SummaryCache['snapshot']>&{identity:string}>(file)
      if(saved?.identity===identity)cache.restore(saved)
    }
  }catch(error:any){
    if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error
  }
  const result=scope.kind==='audience'?audienceReport(work,info,scope.episodeId,cache):
    storyReport(work,info,scope.selection,cache)
  if(!result)return null
  const saved={...cache.snapshot(),identity,workRevision:work.revision,sourceVersion:edition}
  const persistent=Buffer.byteLength(JSON.stringify(saved,null,2))<=maxBytes
  if(persistent&&result.recomputed.length)await atomicJson(file,saved)
  return {revision:work.revision,sourceVersion:edition,author:result.author,persistent,
    coverage:result.coverage,summaries:result.summaries,recomputed:result.recomputed,reused:result.reused}
}
