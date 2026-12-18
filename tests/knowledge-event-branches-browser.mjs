import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await mkdtemp(path.join(tmpdir(),'mesa-event-branch-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(temp,'workspace'),
  JULIU_AGENT_DATA_DIR:path.join(temp,'agent')})
let server,browser
try{
  server=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui']},
    server:{host:'127.0.0.1',port:5847,strictPort:false,watch:{ignored:['**/*']}}})
  await server.listen()
  const base=server.resolvedUrls.local[0]
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',
    args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage({viewport:{width:1280,height:900}})
  await page.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort())
  await page.goto(base,{waitUntil:'networkidle'})
  await server.waitForRequestsIdle()
  await page.reload({waitUntil:'networkidle'})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const id=await page.evaluate(async ()=>{
    const api=await import('/src/services/knowledge/api.ts')
    const {appendBelief}=await import('/src/services/knowledge/beliefs.ts')
    const w=await api.createWork('分叉工作台验收')
    const actor={id:'actor',name:'阿禾',kind:'角色',aliases:[],description:'',reveal:0,time:0}
    const row={id:'v1',title:'旧版灯塔',description:'',branch:'主线',time:1,reveal:1,entityIds:['actor'],changes:[]}
    const saved=await api.saveWork({...w,entities:[actor,{...actor,id:'friend',name:'阿星'}],events:[row]},0)
    await api.saveWork(appendBelief(saved,null,{holderId:'actor',entityId:'friend',branch:'主线',field:'去向',
      kind:'belief',value:'在客船',evidence:'离港时看见',start:1,reveal:1}),0)
    return w.id
  })
  await page.goto(base+'#/knowledge?work='+id+'&tab=branches')
  const panel=page.getByRole('region',{name:'剧情分支'})
  await panel.getByLabel('子线名称').fill('隔离支线')
  await panel.getByRole('button',{name:'从事件分叉'}).click()
  await panel.getByText('已创建剧情分支',{exact:false}).waitFor()
  await page.evaluate(async id=>{
    const api=await import('/src/services/knowledge/api.ts')
    const {appendBelief,latestBeliefs}=await import('/src/services/knowledge/beliefs.ts')
    let work=await api.getWork(id)
    for(const [branch,value] of [['主线','在北港'],['隔离支线','在南港']]){
      const row=latestBeliefs(work).find(row=>row.branch===branch)
      if(!row)throw Error('Missing inherited belief for '+branch)
      work=await api.saveWork(appendBelief(work,null,{holderId:row.holderId,entityId:row.entityId,
        branch,field:row.field,kind:'belief',value,evidence:'码头来信',start:2,reveal:2,previousId:row.id}),0)
    }
    await api.saveWork({...work,events:work.events.map(e=>e.branch==='主线'?{...e,title:'父线灯塔'}:{...e,title:'子线灯塔'})},0)
  },id)
  await page.goto('about:blank')
  await page.goto(base+'#/knowledge?work='+id+'&tab=branches',{waitUntil:'networkidle'})
  await panel.getByRole('button',{name:'预览父线变更'}).click()
  const conflict=panel.locator('details').filter({hasText:'标题 · 冲突'})
  await conflict.locator('summary').click()
  await conflict.getByLabel('处理方式').selectOption('manual')
  await conflict.getByLabel('改写值').fill('合并后的灯塔')
  const belief=panel.locator('details').filter({hasText:'认知时序 · 冲突'})
  await belief.locator('summary').click()
  await belief.getByLabel('处理方式').selectOption('manual')
  const editor=belief.getByLabel('改写值')
  const timeline=JSON.parse(await editor.inputValue())
  assert.equal(timeline.at(-1).value,'在南港')
  timeline.at(-1).value='在西港'
  await editor.fill(JSON.stringify(timeline))
  await panel.getByRole('button',{name:'保存选中变更'}).click()
  await panel.getByText('已保存为新修订。').waitFor()
  const get=()=>page.evaluate(async id=>{
    const work=await (await import('/src/services/knowledge/api.ts')).getWork(id)
    const {latestBeliefs}=await import('/src/services/knowledge/beliefs.ts')
    return {events:work.events.map(e=>e.title),belief:latestBeliefs(work).find(row=>row.branch==='隔离支线')?.value}
  },id)
  assert.deepEqual(await get(),{events:['父线灯塔','合并后的灯塔'],belief:'在西港'})
  await panel.getByRole('button',{name:'撤销上次合并'}).click()
  await panel.getByText('已保存为新修订。').waitFor()
  assert.deepEqual(await get(),{events:['父线灯塔','子线灯塔'],belief:'在南港'})
  assert.deepEqual(errors,[])
  console.log('PASS isolated browser: fork, reload, event and belief conflicts, manual adoption and undo')
}finally{await browser?.close();await server?.close();await rm(temp,{recursive:true,force:true})}
