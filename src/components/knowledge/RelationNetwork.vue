<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref, watch} from 'vue'
import type {Entity,Relation,SourceRef} from '@/services/knowledge/types'
import {components,networkIndex,trace} from '@/services/knowledge/network'
const props=defineProps<{entities:Entity[];relations:Relation[];chosen:string}>()
const emit=defineEmits<{choose:[id:string];source:[source:SourceRef]}>()
const nearby=ref(false),page=ref(0),query=ref(''),target=ref('')
const entities=computed(()=>new Map(props.entities.map(x=>[x.id,x])))
const links=computed(()=>networkIndex(props.entities,props.relations))
const all=computed(()=>components(links.value))
const peers=computed(()=>[...new Set(links.value.get(props.chosen)?.map(x=>x.id))])
const candidates=computed(()=>nearby.value?peers.value:all.value)
const map=ref<HTMLElement>(),compact=ref(false)
let observer:ResizeObserver|undefined
onMounted(()=>{
  observer=new ResizeObserver(([entry])=>{compact.value=entry.contentRect.width<560})
  observer.observe(map.value!)
})
onBeforeUnmount(()=>observer?.disconnect())
const perPage=computed(()=>compact.value?4:8)
const pages=computed(()=>Math.max(1,Math.ceil(candidates.value.length/perPage.value)))
const path=computed(()=>trace(links.value,props.chosen,target.value))
const destinations=computed(()=>props.entities.filter(x=>x.id!==props.chosen&&
  [x.name,...x.aliases].some(s=>s.includes(query.value.trim()))).slice(0,40))
const name=(id:string)=>entities.value.get(id)?.name||'未命名'
const short=(s:string,n:number)=>Array.from(s).length>n?Array.from(s).slice(0,n).join('')+'…':s
function home(){
  page.value=nearby.value?0:Math.max(0,Math.floor(all.value.indexOf(props.chosen)/perPage.value))
}
watch(perPage,(size,old)=>{
  const first=page.value*old, index=candidates.value.indexOf(props.chosen)
  const anchor=index>=first && index<first+old ? index : first
  page.value=Math.min(pages.value-1,Math.floor(anchor/size))
})
watch([nearby,all,()=>props.chosen],()=>{home();target.value='';query.value=''}, {immediate:true})
const frame=computed(()=>compact.value?{w:336,h:nearby.value?300:220}:{w:720,h:356})
const nodes=computed(()=>{
  const ids=candidates.value.slice(page.value*perPage.value,(page.value+1)*perPage.value)
  const {w,h}=frame.value
  const ring=[[110,54],[360,54],[610,54],[610,178],[610,302],[360,302],[110,302],[110,178]]
  const coords=nearby.value?[3,7,1,5,0,4,2,6]:[7,3,1,5,0,4,2,6]
  const points=ids.map((id,i)=>{
    const [x,y]=ids.length===1&&!nearby.value ? [w/2,h/2] :
      compact.value ? [i%2 ? w-84 : 84,i<2 ? 44 : h-44] : ring[coords[i]]
    return {id,x,y}
  })
  if(nearby.value&&entities.value.has(props.chosen))points.unshift({id:props.chosen,x:w/2,y:h/2})
  return points
})
const lines=computed(()=>{
  const byId=new Map(nodes.value.map(n=>[n.id,n]))
  const grouped=new Map<string,Relation[]>()
  for(const r of props.relations){
    if(!byId.has(r.from)||!byId.has(r.to)||r.from===r.to)continue
    const key=JSON.stringify([r.from,r.to].sort())
    const list=grouped.get(key)||[]
    list.push(r);grouped.set(key,list)
  }
  return [...grouped.values()].map(edges=>{
    const r=edges[0],a=byId.get(r.from)!,b=byId.get(r.to)!
    const dx=b.x-a.x,dy=b.y-a.y
    const pad=Math.min(72/Math.abs(dx),30/Math.abs(dy))
    const selected=a.id===props.chosen||b.id===props.chosen
    return {id:r.id,selected,x1:a.x+dx*pad,y1:a.y+dy*pad,x2:b.x-dx*pad,y2:b.y-dy*pad,
      reverse:edges.some(x=>x.from===b.id),label:edges.length>1?edges.length+' 条关系':short(r.label,7),
      text:edges.map(x=>name(x.from)+' · '+x.label+' → '+name(x.to)).join('\n')}
  }).sort((a,b)=>Number(a.selected)-Number(b.selected))
})
const tones:Record<Entity['kind'],string>={'角色':'#86e5d1','地点':'#a6c9ff','道具':'#f0cf89','招式':'#e9acc2','势力':'#b5b4ff','规则':'#d3d6df'}
</script>
<template>
  <section class="kb-stack network">
    <div class="kb-row">
      <button :aria-pressed="!nearby" @click="nearby=false;home()">全部档案</button>
      <button :aria-pressed="nearby" @click="nearby=true;home()">以{{short(name(chosen),7)}}为中心 · {{peers.length}}</button>
      <div v-if="pages>1" class="kb-row kb-push">
        <button :disabled="!page" @click="page--">上一组</button>
        <small>{{page+1}} / {{pages}}</small>
        <button :disabled="page+1>=pages" @click="page++">下一组</button>
      </div>
    </div>
    <div class="map" ref="map" :class="{compact}">
      <svg :viewBox="'0 0 '+frame.w+' '+frame.h" role="group" aria-label="关系网络图">
        <defs>
          <marker id="network-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10Z" fill="#81b5ae"/>
          </marker>
        </defs>
        <g v-for="e in lines" :key="e.id" :class="{selected:e.selected}" class="network-link">
          <title>{{e.text}}</title>
          <line :x1="e.x1" :y1="e.y1" :x2="e.x2" :y2="e.y2" marker-end="url(#network-arrow)" :marker-start="e.reverse?'url(#network-arrow)':undefined"/>
          <text v-if="e.selected&&lines.length<=8&&!compact" :x="(e.x1+e.x2)/2" :y="(e.y1+e.y2)/2-5">{{e.label}}</text>
        </g>
        <g v-for="n in nodes" :key="n.id" class="network-node" :class="{selected:n.id===chosen}"
          role="button" :aria-label="'定位档案 '+name(n.id)" tabindex="0" :aria-pressed="n.id===chosen"
          :transform="'translate('+n.x+' '+n.y+')'" @click="emit('choose',n.id)" @keydown.enter.prevent="emit('choose',n.id)" @keydown.space.prevent="emit('choose',n.id)">
          <title>{{name(n.id)}}</title>
          <rect x="-71" y="-29" width="142" height="58" rx="12"/>
          <text y="-6" class="type" :fill="tones[entities.get(n.id)!.kind]">{{entities.get(n.id)?.kind}}</text>
          <text y="15" fill="#e8eff0">{{short(name(n.id),7)}}</text>
        </g>
      </svg>
    </div>
    <small>点选档案查看下方资料。图中只画出本组内的关系，可切换到中心视图查看直接关联。</small>
    <details>
      <summary>从「{{name(chosen)}}」追踪间接关系</summary>
      <div class="kb-form">
        <label>查找另一份档案<input v-model="query" @input="target=''" placeholder="输入名称或别名" type="search"></label>
        <label>从前 40 项匹配中选择<select v-model="target"><option value="">选择目标档案</option>
          <option v-for="x in destinations" :key="x.id" :value="x.id">{{x.kind}} · {{x.name}}</option>
        </select></label>
      </div>
      <div class="kb-scroll" v-if="target">
        <p v-if="!path.length">当前可见资料里没有找到连接。</p>
        <article v-for="(r,i) in path" :key="r.id" class="kb-row">
          <small>{{i+1}}</small><button @click="emit('choose',r.from)">{{name(r.from)}}</button>
          <span>— {{r.label}} →</span><button @click="emit('choose',r.to)">{{name(r.to)}}</button>
          <small>{{r.branch}} · 时刻 {{r.time}}</small>
          <button v-if="r.source" @click="emit('source',r.source)">查看出处</button>
        </article>
      </div>
    </details>
  </section>
</template>
<style scoped>
.network .kb-row button{padding:6px 9px}
.network details[open] summary{margin-bottom:12px}
.map{overflow:auto;border:1px solid var(--kb-line);background:radial-gradient(#718f961e 1.2px,transparent 1.4px) 0 0/20px 20px,#14171c;border-radius:12px}
.map svg{display:block;margin:auto;max-width:850px;width:100%;font-size:16px;text-anchor:middle}
.map.compact svg{max-width:410px}
.network-link line{stroke:#63807e;stroke-width:1.8}
.network-link.selected line{stroke:var(--kb-accent);stroke-width:2.1}
.network-link text{font-size:14px;paint-order:stroke;stroke:#14171c;stroke-width:6px;fill:#cce9df}
.network-node{cursor:pointer;outline:none}
.network-node rect{fill:#212b33;stroke:#435360;stroke-width:1.6}
.network-node.selected rect,.network-node:hover rect,.network-node:focus-visible rect{fill:#163e3e;stroke:var(--kb-accent)}
.network-node .type{font-size:13px}
.network-node text{pointer-events:none}
</style>
