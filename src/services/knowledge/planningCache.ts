import type { Draft } from './planning'
import type { Job } from './planningAi'
import { copy } from './state'

// Drafts stay in this browser. Publishing to the shared workspace is always explicit.
export type Scratch = {job?:Job; draft?:Draft}
async function database() {
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('mesa-planner-drafts',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('drafts')
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
}
export async function scratch(id:string, value?:Scratch|null) {
  const entry=value?copy(value):value
  const db=await database()
  try {
    return await new Promise<Scratch|undefined>((resolve,reject)=>{
      const tx=db.transaction('drafts',entry===undefined?'readonly':'readwrite')
      const store=tx.objectStore('drafts')
      const req=entry===undefined?store.get(id):entry===null?store.delete(id):store.put(entry,id)
      tx.oncomplete=()=>resolve(entry===undefined?req.result:undefined)
      tx.onabort=()=>reject(tx.error)
      tx.onerror=()=>reject(tx.error)
    })
  } finally { db.close() }
}
