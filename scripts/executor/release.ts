import { constants } from 'node:fs'
import { build as bundle } from 'esbuild'
import { build as webBuild } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createHash,randomUUID } from 'node:crypto'
import { readFile,readdir,mkdir,writeFile,rename,symlink,cp,stat } from 'node:fs/promises'
import path from 'node:path'

export async function sourceFingerprint(root:string) {
 const hash=createHash('sha256')
 async function walk(dir:string){for(const item of (await readdir(path.join(root,dir),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const name=path.join(dir,item.name);if(item.isDirectory())await walk(name);else if(item.isFile()){hash.update(name);hash.update(await readFile(path.join(root,name)))}}}
 for(const folder of ['src','scripts','packages'])await walk(folder)
 for(const file of ['package.json','package-lock.json'])hash.update(await readFile(path.join(root,file)))
 return hash.digest('hex').slice(0,24)
}
export async function buildRelease(root:string,storage:string) {
 const sourceVersion=await sourceFingerprint(root)
 const builtins=(await readdir(path.join(root,'packages/tools'))).sort()
 const privateTools=path.resolve(process.env.JULIU_AGENT_DATA_DIR||path.join(root,'data/juliu-agent-private'))
 const customTools:Array<{name:string;source:Buffer}>=[]
 for(const name of (await readdir(path.join(privateTools,'tools')).catch(()=>[])).sort())if(/^[a-z][a-zA-Z0-9]*\.tool\.js$/.test(name)&&!builtins.includes(name.slice(0,-8)))customTools.push({name,source:await readFile(path.join(privateTools,'tools',name))})
 const toolSettings=await readFile(path.join(privateTools,'tools.json')).catch(error=>{if(error.code==='ENOENT')return Buffer.from('{}');throw error})
 const hash=createHash('sha256').update(sourceVersion).update(toolSettings)
 for(const tool of customTools)hash.update(tool.name).update(tool.source)
 const version=hash.digest('hex').slice(0,24),folder=path.join(storage,'releases',version)
 try {const manifest=JSON.parse(await readFile(path.join(folder,'manifest.json'),'utf8'));if(manifest.protocol===1)return {id:version,folder}}catch{}
 const temp=folder+'.'+randomUUID()+'.building';await mkdir(temp,{recursive:true,mode:0o700})
 // A build reads a fixed source tree. Subsequent editor saves cannot mix old and new modules.
 const source=path.join(temp,'source');await mkdir(source,{recursive:true,mode:0o700})
 for(const dir of ['src','scripts','packages'])await cp(path.join(root,dir),path.join(source,dir),{recursive:true})
 for(const file of ['package.json','package-lock.json'])await cp(path.join(root,file),path.join(source,file))
 if(await sourceFingerprint(source)!==sourceVersion)throw Error('构建期间源文件发生变化，请重试提交；已有任务继续执行')
 const lockHash=createHash('sha256').update(await readFile(path.join(source,'package-lock.json'))).digest('hex').slice(0,24),deps=path.join(process.env.JULIU_EXECUTOR_DEPENDENCIES||path.join(storage,'dependencies'),lockHash,'node_modules')
 try{await stat(path.join(deps,'.complete'))}catch{const pending=deps+'.'+randomUUID()+'.copy';await mkdir(path.dirname(deps),{recursive:true,mode:0o700});await cp(path.join(root,'node_modules'),pending,{recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE});await writeFile(path.join(pending,'.complete'),'locked');try{await rename(pending,deps)}catch(error:any){if(!['EEXIST','ENOTEMPTY'].includes(error.code))throw error}}
 await symlink(deps,path.join(source,'node_modules'),process.platform==='win32'?'junction':'dir')
 await writeFile(path.join(source,'worker.html'),'<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/src/services/executor/workerEntry.ts"></script></body></html>')
 const browser=path.join(temp,'browser')
 await webBuild({configFile:false,root:source,envDir:path.join(source,'scripts/pack-env'),base:'./',logLevel:'error',publicDir:false,plugins:[vue()],
  resolve:{alias:{'@':path.join(source,'src')}},define:{'import.meta.env.VITE_TASK_EXECUTOR':JSON.stringify('false'),
   'import.meta.env.VITE_TOKEN_PLAN_WEB_PROXY':JSON.stringify('true'),'import.meta.env.VITE_AUTODL_WEB_PROXY':JSON.stringify('true'),'import.meta.env.VITE_VOLC_TTS_WEB_PROXY':JSON.stringify('true'),
   'import.meta.env.VITE_COMFY_PROXY_TARGET':JSON.stringify(process.env.COMFYUI_URL||'http://127.0.0.1:8188'),
   'import.meta.env.VITE_COMFY_IMAGE_PROXY_TARGET':JSON.stringify(process.env.COMFYUI_IMAGE_URL||''),'import.meta.env.VITE_COMFY_REMOTE_IMAGE_PROXY_TARGET':JSON.stringify(process.env.COMFYUI_REMOTE_IMAGE_URL||'')},
  optimizeDeps:{exclude:['@ffmpeg/ffmpeg','@ffmpeg/util','@ffmpeg/core']},assetsInclude:['**/*.wasm'],
  build:{outDir:browser,emptyOutDir:true,sourcemap:false,rollupOptions:{input:path.join(source,'worker.html')}}})
 await bundle({entryPoints:[path.join(source,'scripts/executor/backend.ts')],absWorkingDir:source,bundle:true,platform:'node',format:'esm',target:'node22',packages:'external',outfile:path.join(temp,'backend.mjs')})
 // Compile core tools from this release's source, never from a possibly stale shared build.
 const tools=path.join(temp,'tools');await mkdir(tools,{recursive:true,mode:0o700})
 await writeFile(path.join(tools,'package.json'),'{"type":"module"}')
 for(const name of builtins){
  const metadata=JSON.parse(await readFile(path.join(source,'packages/tools',name,'plugin.json'),'utf8'))
  await bundle({entryPoints:[path.join(source,'packages/tools',name,'src/index.ts')],absWorkingDir:source,bundle:true,platform:'node',format:'esm',target:'node22',minify:true,outfile:path.join(tools,name+'.tool.js'),banner:{js:'/*! juliuTool:'+JSON.stringify(metadata)+' */'}})
 }
 for(const tool of customTools)await writeFile(path.join(tools,tool.name),tool.source,{mode:0o600})
 await writeFile(path.join(temp,'tool-settings.json'),toolSettings,{mode:0o600})
 await symlink(deps,path.join(temp,'node_modules'),process.platform==='win32'?'junction':'dir')
 await writeFile(path.join(temp,'manifest.json'),JSON.stringify({protocol:1,id:version,createdAt:Date.now()}),{mode:0o600})
 await mkdir(path.dirname(folder),{recursive:true,mode:0o700});await rename(temp,folder)
 return {id:version,folder}
}
