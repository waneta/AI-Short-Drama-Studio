/** Three-way merge. A concurrent scalar edit wins; generated candidates/history remain available. */
const equal = (a:any,b:any) => JSON.stringify(a) === JSON.stringify(b)
const record = (v:any) => v !== null && typeof v==='object' && !Array.isArray(v)
const keyed = (v:any[]) => v.every(x => record(x) && typeof x.id==='string') && new Set(v.map(x=>x.id)).size===v.length
export function mergeProjectChanges(base:any,incoming:any,current:any,conflicts:string[] = [],path=''):any {
  if (equal(incoming,base)) return current
  if (equal(current,base) || equal(current,incoming)) return incoming
  // Messages are the active conversation's projection. Merge each conversation first,
  // then restore the current selection so a late reply cannot land in another chat.
  if(path==='agentState' && record(base) && record(incoming) && record(current)) {
    const normalize=(state:any)=>{const {messages,apiHistoryRevision,...rest}=state;const id=state.activeConversationId||'legacy';return {...rest,conversations:[...(state.conversations||[]).filter((c:any)=>c.id!==id),{...((state.conversations||[]).find((c:any)=>c.id===id)||{id,title:'对话',createdAt:messages?.[0]?.createdAt||0}),messages:messages||[],apiHistoryRevision:apiHistoryRevision||0}]}}
    const normalized=(state:any)=>({...normalize(state),workflows:state.workflows||[],productionDecisions:state.productionDecisions||[]})
    const merged=mergeProjectChanges(normalized(base),normalized(incoming),normalized(current),conflicts,'conversationState')
    const selected=merged.conversations.find((c:any)=>c.id===(merged.activeConversationId||'legacy'))
    return {...merged,messages:selected?.messages||[],apiHistoryRevision:selected?.apiHistoryRevision||0}
  }
  // A creative decision and its source form one record; never combine an older value with a newer quote.
  if (/productionDecisions\[[^\]]+\]$/.test(path) && record(incoming) && record(current)) return incoming.updatedAt > current.updatedAt ? incoming : current
  if (Array.isArray(base) && Array.isArray(incoming) && Array.isArray(current) && keyed(base) && keyed(incoming) && keyed(current)) {
    const b=new Map(base.map(v=>[v.id,v])), n=new Map(incoming.map(v=>[v.id,v])), c=new Map(current.map(v=>[v.id,v]))
    const ids=[...current.map(v=>v.id),...incoming.map(v=>v.id).filter(id=>!c.has(id))]
    return ids.flatMap(id=>{
      if (!n.has(id)) { if(!b.has(id)||!equal(c.get(id),b.get(id)))return[c.get(id)];return[] }
      if (!c.has(id)) { if(b.has(id))return[];return[n.get(id)] }
      return [mergeProjectChanges(b.get(id),n.get(id),c.get(id),conflicts,path+'['+id+']')]
    })
  }
  if ((record(base)||base===undefined) && record(incoming) && record(current)) {
    const out:any={},b=base||{}
    for(const key of new Set([...Object.keys(b),...Object.keys(incoming),...Object.keys(current)])) {
      if(['__proto__','prototype','constructor'].includes(key))continue
      if(key==='storageRevision'||key==='folderPath') { out[key]=current[key];continue }
      if(key==='updatedAt') { out[key]=Math.max(Number(incoming[key])||0,Number(current[key])||0);continue }
      const value=mergeProjectChanges(b[key],incoming[key],current[key],conflicts,path?path+'.'+key:key)
      if(value!==undefined)out[key]=value
    }
    return out
  }
  conflicts.push(path || 'project');return current
}
