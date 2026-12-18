import { desktop, isDesktop } from '@/services/desktop'

/** Only immutable, published library parts are cached. No uploaded search
 * image, query text, file path or original bytes are written to this index. */
const limit=1024
const memory=new Map<string,number[]>()
const storeName='vectors'
const format='jpeg448-82-gray-v1'

async function workspace() {
  if(isDesktop()){
    const root=await desktop().getRoot()
    if(!root)return
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(root))
    return 'desktop-'+Array.from(new Uint8Array(hash)).join('.')
  }
  const response=await fetch('/__juliu-workspace/info',{headers:{'X-Juliu-Workspace':'1'},cache:'no-store'})
  if(!response.ok)return
  const {id}=await response.json()
  if(typeof id==='string'&&id)return 'web-'+id
}

function open() {
  return new Promise<IDBDatabase|undefined>((resolve,reject)=>{
    const request=indexedDB.open('mesa-series-image-vectors',1)
    let blocked=false
    request.onblocked=()=>{blocked=true;resolve(undefined)}
    request.onupgradeneeded=()=>request.result.createObjectStore(storeName).createIndex('saved','saved')
    request.onsuccess=()=>{
      const db=request.result
      if(blocked){db.close();return}
      db.onversionchange=()=>db.close()
      resolve(db)
    }
    request.onerror=()=>reject(request.error)
  })
}

function read(db:IDBDatabase,key:string) {
  return new Promise<number[]|undefined>((resolve,reject)=>{
    const tx=db.transaction(storeName,'readonly')
    const req=tx.objectStore(storeName).get(key)
    tx.oncomplete=()=>resolve(req.result?.vector)
    tx.onabort=()=>reject(tx.error)
  })
}

function write(db:IDBDatabase,key:string,vector:number[]) {
  return new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(storeName,'readwrite')
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error)
    const store=tx.objectStore(storeName)
    store.put({saved:Date.now(),vector},key)
    const count=store.count()
    count.onsuccess=()=>{
      let excess=count.result-limit
      if(excess<=0)return
      const oldest=store.index('saved').openKeyCursor()
      oldest.onsuccess=()=>{
        const cursor=oldest.result
        if(!cursor)return
        store.delete(cursor.primaryKey)
        if(--excess>0)cursor.continue()
      }
    }
  })
}

function remember(key:string,vector:number[]) {
  if(memory.size>=limit)memory.delete(memory.keys().next().value!)
  memory.set(key,vector)
}

export async function imageVectors(workId:string,model:string,dimensions:number) {
  if(!model||!workId||dimensions>8192)return
  const scope=await workspace().catch(()=>undefined)
  if(!scope)return
  const db=await open().catch(()=>undefined)
  // The immutable part ID changes when its file is replaced, and is shared
  // when a new release reuses the same sheet. Model IDs include their revision.
  const keyOf=(id:string)=>JSON.stringify([scope,workId,model,dimensions,format,id])
  return {
    async get(id:string) {
      const key=keyOf(id)
      const v=memory.get(key) || (db && await read(db,key).catch(()=>undefined))
      if(!Array.isArray(v)||v.length!==dimensions||!v.every(Number.isFinite)||!v.some(n=>n!==0))return
      if(!memory.has(key))remember(key,v)
      return v
    },
    async put(id:string,vector:number[]) {
      if(vector.length!==dimensions||!vector.every(Number.isFinite)||!vector.some(n=>n!==0))return
      const key=keyOf(id)
      remember(key,vector)
      if(db)await write(db,key,vector).catch(()=>undefined)
    },
    close(){db?.close()}
  }
}
