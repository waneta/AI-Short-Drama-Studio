/** Built Web + preview middleware; requires vite build --mode web first. */
import assert from 'node:assert/strict'
import {preview} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-preview-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
let server,browser
try{
 server=await preview({mode:'web',envDir:path.resolve('scripts/pack-env'),preview:{port:5199,strictPort:true}})
 const origin='http://127.0.0.1:5199',headers={'X-Juliu-Workspace':'1','Content-Type':'application/json'}
 const api=async(route,body)=>{const res=await fetch(origin+'/__juliu-workspace'+route,{headers,method:body===undefined?'GET':'POST',...(body===undefined?{}:{body:JSON.stringify(body)})});assert.equal(res.status,200);return res.json()}
 const info=await api('/info');assert.equal(info.root,process.env.JULIU_WORKSPACE_DIR)
 await api('/project',{id:'preview-project',name:'构建预览磁盘项目',script:null,subjects:[],scenes:[],timeline:[],shots:[],canvas:{nodes:[],edges:[]},settings:{aspectRatio:'16:9'},createdAt:1,updatedAt:1})
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
 await page.route(/^https:\/\//,route=>route.fulfill({status:200,body:'fixture-test',headers:{'Access-Control-Allow-Origin':'*','Cross-Origin-Resource-Policy':'cross-origin'}}))
 await page.goto(origin);await page.getByText('构建预览磁盘项目',{exact:true}).first().waitFor({timeout:30000})
 await page.goto(origin+'/#/settings/system');await page.getByText(info.root,{exact:true}).waitFor();await page.waitForLoadState('networkidle')
 await page.reload();await page.getByText(info.root,{exact:true}).waitFor();await page.waitForLoadState('networkidle')
 assert.equal(JSON.parse(await fs.readFile(path.join(info.root,'preview-project','project.json'),'utf8')).name,'构建预览磁盘项目')
 assert.equal((await fetch(origin+'/__juliu-agent/tools',{headers:{'X-Juliu-Agent':'1'}})).status,200)
 assert.deepEqual(errors,[])
 console.log('PASS 构建后的 Web preview 连接本机工作区、显示磁盘项目及设置路径，刷新恢复，Agent 桥接可用')
}finally{await browser?.close();if(server)await new Promise(resolve=>server.httpServer.close(resolve))}
