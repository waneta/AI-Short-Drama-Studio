import {computed, onBeforeUnmount, onMounted, ref, shallowRef, watch} from 'vue'
import type {SourceInfo,Work} from './types'
import {workspaceInfo} from '@/services/storage/web'
import {copy} from './state'

type Scope={work:Work;info?:SourceInfo|null;key:string}
type Entry<T>={id:string;time:number;revision:number;version:number;value:T}
export const draftStoragePrefix=(id:string)=>'mesa.kb.drafts.1:'+JSON.stringify([workspaceInfo.value?.id||'local',id])+':'
export const discussionKey=(id:string)=>JSON.stringify(['mesa.author.1',workspaceInfo.value?.id||'local',id])
export function clearWorkDrafts(id:string){
  try {sessionStorage.removeItem(discussionKey(id))}catch{}
  try {for(const k of Object.keys(localStorage))if(k.startsWith(draftStoragePrefix(id)))localStorage.removeItem(k)}catch{}
}

/** Snapshots are local, never submitted on restore. A stale entry is readable
 * for manual recovery but cannot replace a more recent revision. */
export function useDraftHistory<T>(scope:()=>Scope,snapshot:()=>T|undefined,restore:(value:T)=>void){
  const key=computed(()=>draftStoragePrefix(scope().work?.id||'')+scope().key)
  const version=()=>scope().info?.version||0
  const notice=ref('')
  const entries=shallowRef<Entry<T>[]>([])
  const stale=(r:Entry<T>)=>r.revision!==scope().work?.revision||r.version!==version()
  const history=computed(()=>entries.value.map(r=>({time:r.time,id:r.id,stale:stale(r)})))
  const failure=()=>{notice.value='本机草稿无法读写。请先复制内容或保存到作品，再离开页面。'}
  let session='',start=0
  // A save acknowledges this edit only. Never clear other windows' drafts
  // or earlier versions of other entries in the same form.
  const own=new Set<string>()
  function reset(){session='';own.clear()}
  function read(){
    try{
      const rows=JSON.parse(localStorage.getItem(key.value)||'[]')
      if(!Array.isArray(rows))throw Error()
      entries.value=rows.filter(r=>r&&typeof r.id==='string'&&Number.isFinite(r.time)&&r.value!==undefined).slice(0,6)
      return true
    }catch{failure();return false}
  }
  function write(rows:Entry<T>[]){
    try{
      if(rows.length)localStorage.setItem(key.value,JSON.stringify(rows))
      else localStorage.removeItem(key.value)
      entries.value=rows
      notice.value=''
    }catch{failure()}
  }
  watch(key,()=>{entries.value=[];reset();notice.value='';read()},{immediate:true,flush:'sync'})
  const storage=(e:StorageEvent)=>{if(e.key===key.value)read()}
  onMounted(()=>window.addEventListener('storage',storage))
  onBeforeUnmount(()=>window.removeEventListener('storage',storage))
  // Vue batches mutations of one edit. Write on this tick so navigation or
  // a subsequent renderer crash cannot lose the final keystroke.
  watch(()=>JSON.stringify(snapshot()),raw=>{
    if(raw===undefined){reset();return}
    if(!read())return
    const time=Date.now()
    if(entries.value[0]&&!stale(entries.value[0])&&JSON.stringify(entries.value[0].value)===raw)return
    if(!session||time-start>30000||entries.value[0]?.id!==session||stale(entries.value[0])){
      session=crypto.randomUUID();start=time
    }
    own.add(session)
    write([{id:session,time,revision:scope().work.revision,version:version(),value:JSON.parse(raw)},
      ...entries.value.filter(x=>x.id!==session)].slice(0,6))
  })
  function resume(id:string){
    if(!read())return
    const entry=entries.value.find(r=>r.id===id)
    if(!entry||stale(entry)){notice.value='作品或原著已更新，请对照旧稿手动核对。';return}
    if(snapshot()!==undefined&&!confirm('将这版草稿填入当前表单？不会写入作品。'))return
    reset()
    own.add(entry.id)
    restore(copy(entry.value))
    notice.value='已恢复到表单，确认后再保存到作品。'
  }
  function discard(){
    if(own.size&&read())write(entries.value.filter(x=>!own.has(x.id)))
    reset()
  }
  function clearAll(){
    reset()
    if(read())write([])
  }
  function inspect(id:string){return JSON.stringify(entries.value.find(r=>r.id===id)?.value,null,2)||''}
  return {history,resume,discard,clearAll,notice,inspect}
}
