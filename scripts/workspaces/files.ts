import { constants, createReadStream } from 'node:fs'
import { mkdir, lstat, realpath, open, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
export function validId(value: unknown): asserts value is string {
  if(typeof value!=='string'||! /^[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,199}$/.test(value)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value)) throw Error('项目或素材标识无效')
}
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export async function directory(value: string) {
  await mkdir(value,{recursive:true,mode:0o700})
  const info=await lstat(value)
  if(!info.isDirectory()||info.isSymbolicLink())throw Error('工作区目录不能是符号链接')
  return realpath(value)
}
export async function inside(root: string, ...parts: string[]) {
  let current=await directory(root)
  for(const part of parts){if(!part||part==='.'||part==='..'||/[\\/]/.test(part))throw Error('工作区路径无效');current=await directory(path.join(current,part))}
  return current
}
export async function readJson<T>(file: string, fallback?: T): Promise<T> {
  let handle
  try {handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW)}catch(error:any){if(error.code==='ENOENT'&&fallback!==undefined)return fallback;throw error}
  try{return JSON.parse(await handle.readFile('utf8')) as T}finally{await handle.close()}
}
export async function atomicJson(file: string, value: unknown) {
  const temp=file+'.'+randomUUID()+'.tmp',handle=await open(temp,'wx',0o600)
  try{await handle.writeFile(JSON.stringify(value,null,2)+'\n');await handle.sync()}finally{await handle.close()}
  try{await rename(temp,file)}finally{await unlink(temp).catch(()=>undefined)}
}
export async function receive(file: string, source: AsyncIterable<Uint8Array>, expected: number) {
  if(!Number.isSafeInteger(expected)||expected<0||expected>16*1024**3)throw Error('素材大小无效（最大 16 GB）')
  const temp=file+'.'+randomUUID()+'.tmp',handle=await open(temp,'wx',0o600),hash=createHash('sha256');let bytes=0
  try{
    for await(const chunk of source){bytes+=chunk.byteLength;if(bytes>expected)throw Error('上传素材超过声明大小');hash.update(chunk);await handle.writeFile(chunk)}
    if(bytes!==expected)throw Error('上传素材不完整，请重新上传')
    await handle.sync();await handle.close();await rename(temp,file)
    return {bytes,sha256:hash.digest('hex')}
  }catch(error){await handle.close().catch(()=>undefined);throw error}finally{await unlink(temp).catch(()=>undefined)}
}
export async function verifyFile(file: string, expected: {bytes:number;sha256:string}) {
  const hash=createHash('sha256');let bytes=0
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW)
  for await(const chunk of handle.createReadStream()){bytes+=chunk.length;hash.update(chunk)}
  if(bytes!==expected.bytes||hash.digest('hex')!==expected.sha256)throw Error('磁盘素材校验失败，请重试迁移')
}
export class Serial {
  private pending:Promise<unknown>=Promise.resolve()
  run<T>(action:()=>Promise<T>):Promise<T>{const next=this.pending.then(action,action);this.pending=next.catch(()=>undefined);return next}
}
