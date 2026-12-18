<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,shallowRef} from 'vue'
import {teamRPC,type TeamScope} from '@/services/knowledge/teamApi'
import type {TeamCanvas,TeamCanvasAsset,TeamCanvasNode,TeamCanvasSource,TeamCanvasSummary} from '@/services/knowledge/teamCanvasTypes'

const props=defineProps<{scope:TeamScope;epoch:string;permissions:string[]}>()
const boards=shallowRef<TeamCanvasSummary[]>([]),board=shallowRef<TeamCanvas>()
const sources=shallowRef<TeamCanvasSummary[]>(),source=shallowRef<TeamCanvasSource>()
const nodes=ref<string[]>([]),assets=ref<string[]>([])
const edit=ref<TeamCanvasNode>(),message=ref(''),busy=ref(false),loaded=ref(false)
let timer:number|undefined,closed=false
const canPublish=computed(()=>props.permissions.includes('publish'))
const canEdit=computed(()=>props.permissions.includes('edit'))
const canDownload=computed(()=>props.permissions.includes('download'))

async function call<T>(op:string,fields:Record<string,unknown>={}){
  return teamRPC<T>(op,{scope:props.scope,epoch:props.epoch,...fields})
}
async function refresh(){
  const rows=await call<TeamCanvasSummary[]>('canvasList')
  if(closed)return
  boards.value=rows
  if(board.value&&!rows.some(row=>row.project===board.value?.project)){
    board.value=undefined
    edit.value=undefined
  }
  loaded.value=true
}
async function run(action:()=>Promise<void>){
  if(busy.value||closed)return
  busy.value=true
  message.value=''
  try{await action()}
  catch(error){
    if((error as {status?:number}).status===403){
      board.value=undefined
      source.value=undefined
      edit.value=undefined
      boards.value=[]
      sources.value=undefined
    }
    message.value=(error as Error).message
  }finally{busy.value=false}
}
onMounted(()=>{
  void run(refresh)
  timer=window.setInterval(()=>{
    if(!busy.value)void refresh().catch(()=>{
      boards.value=[];board.value=undefined;edit.value=undefined
      sources.value=undefined;source.value=undefined
    })
  },8000)
})
onBeforeUnmount(()=>{closed=true;if(timer!==undefined)window.clearInterval(timer)})

async function show(project:string){
  const next=await call<TeamCanvas>('canvasRead',{project})
  if(!closed){board.value=next;edit.value=undefined}
}
function open(project:string){void run(()=>show(project))}
function choose(project:string){
  void run(async()=>{
    source.value=await call<TeamCanvasSource>('canvasSource',{project})
    nodes.value=[]
    assets.value=[]
  })
}
function startShare(){
  void run(async()=>{sources.value=await call<TeamCanvasSummary[]>('canvasSources')})
}
function share(){
  const preview=source.value
  if(!preview)return
  void run(async()=>{
    await call('canvasShare',{project:preview.project,revision:preview.revision,sourceTag:preview.sourceTag,
      nodes:nodes.value,assets:assets.value})
    source.value=undefined
    sources.value=undefined
    await refresh()
    await show(preview.project)
    message.value='画布与选中的素材已共享。'
  })
}
function saveNode(){
  const current=board.value,node=edit.value
  if(!current||!node)return
  void run(async()=>{
    await call('canvasEdit',{project:current.project,revision:current.revision,node:node.id,label:node.label,x:node.x,y:node.y})
    await show(current.project)
    await refresh()
    message.value='共享节点已更新。'
  })
}
function withdraw(){
  const current=board.value
  if(!current)return
  void run(async()=>{
    await call('canvasWithdraw',{project:current.project,revision:current.revision})
    await refresh()
    message.value='共享画布已撤回。'
  })
}
function download(asset:TeamCanvasAsset){
  const current=board.value
  if(!current)return
  void run(async()=>{
    const {url}=await call<{url:string}>('canvasAssetTicket',{project:current.project,revision:current.revision,asset:asset.id})
    if(closed||board.value?.project!==current.project)return
    const link=document.createElement('a')
    link.href=url
    link.download=asset.name
    link.click()
  })
}
const diagram=computed(()=>{
  const rows=board.value?.nodes||[]
  const xs=rows.map(row=>row.x),ys=rows.map(row=>row.y)
  const minX=Math.min(0,...xs),minY=Math.min(0,...ys)
  const rangeX=Math.max(1,...xs)-minX,rangeY=Math.max(1,...ys)-minY
  const dots=rows.map(row=>({...row,left:66+(row.x-minX)*488/rangeX,top:42+(row.y-minY)*212/rangeY}))
  const byId=new Map(dots.map(row=>[row.id,row]))
  const lines=(board.value?.edges||[]).flatMap(({source,target})=>{
    const a=byId.get(source),b=byId.get(target)
    return a&&b?[{left:a.left,top:a.top,width:Math.hypot(b.left-a.left,b.top-a.top),
      angle:Math.atan2(b.top-a.top,b.left-a.left)}]:[]
  })
  return {dots,lines}
})
const kinds={image:'图片',video:'视频',audio:'音频'}
</script>

<template>
  <section class="team-canvas" aria-label="团队画布">
    <h3>团队画布</h3>
    <p v-if="loaded&&!boards.length">当前制作范围内没有已共享的画布。</p>
    <p v-if="message" role="status">{{message}}</p>
    <div class="toolbar">
      <button v-for="row in boards" :key="row.project" type="button" @click="open(row.project)" :disabled="busy">
        打开{{row.title}}
      </button>
      <button v-if="canPublish" type="button" @click="startShare" :disabled="busy">选择共享内容</button>
    </div>

    <template v-if="sources">
      <h4>选择分集</h4>
      <p v-if="!sources.length">当前范围内没有已关联的分集项目。</p>
      <button v-for="row in sources" :key="row.project" type="button" @click="choose(row.project)" :disabled="busy">
        预览{{row.title}}
      </button>
    </template>
    <form v-if="source" @submit.prevent="share">
      <fieldset>
        <legend>要共享的节点</legend>
        <label v-for="row in source.nodes" :key="row.id">
          <input v-model="nodes" type="checkbox" :value="row.id"> {{row.label}}
        </label>
      </fieldset>
      <fieldset>
        <legend>要共享的素材</legend>
        <label v-for="row in source.assets" :key="row.id">
          <input v-model="assets" type="checkbox" :value="row.id"> {{row.name}}
        </label>
      </fieldset>
      <div class="toolbar">
        <button :disabled="busy||(!nodes.length&&!assets.length)">共享选中内容</button>
        <button type="button" :disabled="busy" @click="source=undefined;sources=undefined">取消</button>
      </div>
    </form>

    <template v-if="board">
      <h4>{{board.title}} · 共享修订 {{board.revision}}</h4>
      <div v-if="diagram.dots.length" class="diagram">
        <div class="plane">
          <span v-for="(line,i) in diagram.lines" :key="i" class="edge" aria-hidden="true"
            :style="{left:line.left+'px',top:line.top+'px',width:line.width+'px',transform:'rotate('+line.angle+'rad)'}"/>
          <component :is="canEdit?'button':'div'" v-for="row in diagram.dots" :key="row.id"
            :type="canEdit?'button':undefined" class="node" :style="{left:row.left+'px',top:row.top+'px'}"
            :title="row.label" @click="canEdit&&!busy&&(edit={...row})">{{row.label}}</component>
        </div>
      </div>
      <form v-if="edit" @submit.prevent="saveNode">
        <label>节点名称 <input v-model="edit.label" required maxlength="300"></label>
        <div class="toolbar">
          <label>横向位置 <input v-model.number="edit.x" type="number" step="any" required></label>
          <label>纵向位置 <input v-model.number="edit.y" type="number" step="any" required></label>
        </div>
        <button :disabled="busy">保存共享节点</button>
      </form>
      <h4>共享素材</h4>
      <p v-if="!board.assets.length">此画布没有共享素材。</p>
      <ul v-else>
        <li v-for="asset in board.assets" :key="asset.id">
          {{asset.name}} · {{kinds[asset.kind]}}
          <button v-if="canDownload" type="button" :disabled="busy" @click="download(asset)">下载 {{asset.name}}</button>
        </li>
      </ul>
      <button v-if="canPublish" type="button" :disabled="busy" @click="withdraw">撤回此共享画布</button>
    </template>
  </section>
</template>

<style scoped>
.team-canvas{margin-top:20px;border-top:1px solid #dae0ec;padding-top:16px}
h3,h4{margin:.65rem 0}
.toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:end}
form,fieldset{display:grid;gap:8px;margin:10px 0}fieldset{border:1px solid #dae0ec;border-radius:6px}
label{display:block}
button,input:not([type=checkbox]){font:inherit;border:1px solid #aeb8cf;border-radius:6px;padding:6px 9px;color:inherit;background:white}
button{cursor:pointer}button:disabled{opacity:.55;cursor:default}
.diagram{overflow:auto;border:1px solid #d8deeb;border-radius:8px;background:#f4f6fb}
.plane{position:relative;width:620px;height:300px}
.node,.edge{position:absolute}
.node{transform:translate(-50%,-50%);max-width:125px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  padding:7px 9px;border:1px solid #aeb8cf;border-radius:6px;background:#fff}
.edge{height:2px;background:#8d9cbc;transform-origin:0 0}
li+li{margin-top:7px}
</style>
