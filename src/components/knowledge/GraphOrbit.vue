<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue'
import {graphKinds,type GraphKind,type GraphNode,type GraphPage} from '@/services/knowledge/graphTypes'

type Neighbor=GraphPage['neighbors'][number]
const props=defineProps<{focus:GraphNode;neighbors:Neighbor[];pending:boolean;canGoBack:boolean}>()
const emit=defineEmits<{select:[key:string];back:[];compact:[value:boolean]}>()
const area=ref<HTMLElement>(),width=ref(900),height=ref(490)
const compact=computed(()=>width.value<560)
const cardWidth=computed(()=>Math.min(compact.value?148:206,Math.floor(width.value*(compact.value ? .42 : .258))))
const size=computed(()=>compact.value?96:118)
const zoom=ref(1),x=ref(0),y=ref(0),hot=ref(-1),dragging=ref(false)
const plane=computed(()=>({transform:'translate('+x.value+'px,'+y.value+'px) scale('+zoom.value+')'}))
function reset(){zoom.value=1;x.value=y.value=0;dragging.value=false;hot.value=-1}
function move(dx:number,dy:number){
  x.value=Math.max(-width.value*.47,Math.min(width.value*.47,x.value+dx))
  y.value=Math.max(-height.value*.47,Math.min(height.value*.47,y.value+dy))
}
function magnify(amount:number,px=0,py=0){
  const old=zoom.value
  zoom.value=Math.max(.65,Math.min(2,Math.round((old+amount)*100)/100))
  move((px-x.value)*(1-zoom.value/old),(py-y.value)*(1-zoom.value/old))
}
function wheel(e:WheelEvent){
  if(!(e.ctrlKey||e.metaKey)||!area.value)return
  e.preventDefault()
  const r=area.value.getBoundingClientRect()
  magnify(e.deltaY<0 ? .1 : -.1,e.clientX-r.left-r.width/2,e.clientY-r.top-r.height/2)
}
let lastX=0,lastY=0
function start(e:PointerEvent){
  if(!e.isPrimary||e.button!==0||(e.target as Element).closest('button'))return
  area.value?.setPointerCapture(e.pointerId)
  lastX=e.clientX;lastY=e.clientY;dragging.value=true
}
function drag(e:PointerEvent){
  if(!dragging.value||!area.value?.hasPointerCapture(e.pointerId))return
  move(e.clientX-lastX,e.clientY-lastY)
  lastX=e.clientX;lastY=e.clientY
}
function keyboard(e:KeyboardEvent){
  if(e.ctrlKey||e.metaKey||e.altKey)return
  const keys:Record<string,()=>void>={ArrowRight:()=>move(36,0),ArrowLeft:()=>move(-36,0),ArrowDown:()=>move(0,36),
    ArrowUp:()=>move(0,-36),Home:reset,'+':()=>magnify(.15),'=':()=>magnify(.15),'-':()=>magnify(-.15)}
  if(Object.hasOwn(keys,e.key)){e.preventDefault();keys[e.key]()}
}
let observer:ResizeObserver
onMounted(()=>{
  observer=new ResizeObserver(([entry])=>{
    width.value=entry.contentRect.width;height.value=entry.contentRect.height
    emit('compact',compact.value)
    reset()
  })
  observer.observe(area.value!)
})
onBeforeUnmount(()=>observer.disconnect())
watch(()=>[props.focus,props.neighbors],reset)
const colors:Record<GraphKind,string>={
  entity:'#80dfce',event:'#ffc579',relation:'#c4afff',episode:'#8cbfff',memory:'#f6a9bc',
  decision:'#ffd49e',canvas:'#9cc7ff',asset:'#a3dfb3',look:'#ffc1ae',skill:'#c4afff',stage:'#9ad9f4'
}
const icons:Partial<Record<GraphKind,string>>={
  entity:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM5 21v-2c0-3 3-5 7-5s7 2 7 5v2',
  event:'M13 2 4 14h7l-1 8 10-13h-8Z',
  relation:'M9 15l6-6M14 6l2-2a3 3 0 1 1 4 4l-4 4M10 18l-2 2a3 3 0 1 1-4-4l4-4',
  memory:'M12 6C9 4 5 4 3 5v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-2-1-6-1-9 1v14',
  episode:'M3 5h18v14H3ZM10 9l5 3-5 3Z'
}
const glyph=(kind:GraphKind)=>icons[kind]||'M12 3 21 8v9l-9 5-9-5V8ZM3 8l9 5 9-5M12 13v9'
const positions:Record<number,number[][]>={
  1:[[.82,.39]],2:[[.19,.34],[.81,.66]],3:[[.5,.19],[.8,.68],[.2,.68]],
  4:[[.23,.25],[.77,.25],[.77,.75],[.23,.75]],5:[[.5,.18],[.82,.31],[.77,.75],[.23,.75],[.18,.31]]
}
const narrow:Record<number,number[][]>={
  1:[[.5,.2]],2:[[.5,.2],[.5,.8]],3:[[.5,.2],[.74,.8],[.26,.8]],
  4:[[.26,.2],[.74,.2],[.74,.8],[.26,.8]]
}
// Shorten each radial line at the actual circle and card borders. Place the
// arrow at the receiving end, including incoming links to the central node.
const links=computed(()=>{
  const w=width.value,h=height.value,cx=w/2,cy=h/2
  const slots=(compact.value?narrow:positions)[props.neighbors.length]||positions[props.neighbors.length]
  return props.neighbors.map((r,i)=>{
    const [px,py]=slots[i],dx=w*px-cx,dy=h*py-cy,dist=Math.hypot(dx,dy)
    const ux=dx/dist,uy=dy/dist
    const gap=Math.min(cardWidth.value/2/Math.abs(ux),34/Math.abs(uy))
    const from=size.value/2+6,to=dist-gap-4,mid=(from+to)/2
    // A relation is itself a selectable record. On an entity's map, show
    // the two participants and the actual verb in the story's direction.
    const rel=props.focus.kind==='entity'?r.node.relation:undefined
    const incoming=rel?r.link.label==='关系终点':r.link.to===props.focus.key
    const title=rel?(incoming?rel.from:rel.to):r.node.title
    const label=rel?.label||r.link.label
    const point=(d:number)=>[cx+ux*d,cy+uy*d]
    const a=point(from),b=point(to),target=incoming?a:b
    const bend=Math.min(26,(to-from)*.25)*(i%2?1:-1)
    const [mx,my]=point(mid)
    const description=(incoming?[title,label,props.focus.title]:[props.focus.title,label,title]).join(' → ')
    return {r,a,b,title,label,cx:mx-uy*bend,cy:my+ux*bend,tx:mx-uy*bend/2,ty:my+ux*bend/2,
      arrow:'translate('+target.join(' ')+') rotate('+(Math.atan2(dy,dx)*180/Math.PI+(incoming?180:0))+')',
      description,x:px*w,y:py*h,color:colors[r.node.kind]}
  })
})
const at=(left:number,top:number)=>({left:left+'px',top:top+'px'})
</script>
<template>
  <div class="graph-stage">
    <div class="graph-map" ref="area" tabindex="0" role="group" aria-label="直接关联图"
      aria-description="点选节点切换中心，拖动或按方向键平移。加减键缩放，Home 复位。"
      :class="{dragging,compact}" @keydown="keyboard" @wheel="wheel" @pointerdown="start" @pointermove="drag"
      @lostpointercapture="dragging=false" @pointercancel="dragging=false">
      <div class="plane" :style="plane">
        <div class="rings" aria-hidden="true"></div>
        <svg class="paths" aria-hidden="true">
          <g v-for="(link,i) in links" :key="i" :style="{color:link.color}" :class="{active:hot===i}">
            <path :d="'M'+link.a.join(' ')+' Q'+link.cx+' '+link.cy+' '+link.b.join(' ')"/>
            <path class="arrow" d="M0 0 -10 4.4 -8 0 -10 -4.4Z" :transform="link.arrow"/>
          </g>
        </svg>
        <div class="anchor" :style="{'--tone':colors[focus.kind],width:size+'px',height:size+'px'}" :title="focus.title">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="glyph(focus.kind)"/></svg>
          <strong>{{focus.title}}</strong>
          <small>{{graphKinds[focus.kind]}}</small>
        </div>
        <template v-for="(link,i) in links" :key="link.r.node.key+':'+i">
          <span class="direction" aria-hidden="true" :title="link.label" :style="{...at(link.tx,link.ty),'--tone':link.color}">{{link.label}}</span>
          <button :style="{...at(link.x,link.y),width:cardWidth+'px','--tone':link.color}" :disabled="pending"
            :title="link.description" :aria-label="link.description" @mouseenter="hot=i" @mouseleave="hot=-1"
            @focus="hot=i" @blur="hot=-1" @click="emit('select',link.r.node.key)">
            <span><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="glyph(link.r.node.kind)"/></svg>{{graphKinds[link.r.node.kind]}}</span>
            <strong>{{link.title}}</strong>
          </button>
        </template>
      </div>
    </div>
    <button class="return" v-if="canGoBack" aria-label="返回上一项" :disabled="pending" @click="emit('back')">← 返回</button>
    <small class="hint">{{links.length?'点选关联项继续探索':'这项资料暂无直接关联'}}</small>
    <div class="tools" role="group" aria-label="图谱缩放">
      <button aria-label="缩小图谱" title="缩小" :disabled="zoom<=.65" @click="magnify(-.15)">−</button>
      <button aria-label="复位图谱" title="复位图谱" @click="reset">{{Math.round(zoom*100)}}%</button>
      <button aria-label="放大图谱" title="放大" :disabled="zoom>=2" @click="magnify(.15)">+</button>
    </div>
  </div>
</template>
<style scoped>
.graph-stage{position:relative;container-type:inline-size;background:#141820;overflow:hidden}
.graph-map{position:relative;overflow:hidden;cursor:grab;touch-action:none;user-select:none;height:clamp(445px,53vh,555px);
  background:radial-gradient(circle at center,#20444152,transparent 51%),radial-gradient(#8aa8bf21 .9px,transparent 1px) center / 21px 21px}
.graph-map:focus-visible{outline:2px solid var(--kb-accent);outline-offset:-2px}
.graph-map.dragging{cursor:grabbing}
.plane,.paths{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.rings,.anchor,.plane button,.direction{position:absolute;transform:translate(-50%,-50%)}
.rings,.anchor{left:50%;top:50%;border-radius:50%}
.rings{width:260px;height:260px;border:1px dashed #80dfce20;box-shadow:0 0 0 42px #80dfce03}
.rings:before,.rings:after{content:"";position:absolute;border-radius:50%;inset:34px;border:1px solid #80dfce16}
.rings:after{inset:-105px;border-style:dashed;opacity:.65}
.paths path{fill:none;stroke:currentColor;stroke-width:1.55;opacity:.67}
.paths .arrow{fill:currentColor;stroke:none;opacity:1}
.paths .active path{opacity:1;stroke-width:2.4}
.anchor,.plane button{box-sizing:border-box;color:#eef5fc;border:1px solid color-mix(in srgb,var(--tone) 44%,#223040);
  background:linear-gradient(120deg,color-mix(in srgb,var(--tone) 10%,#19202b),#1b222e);box-shadow:0 7px 23px #05091145}
.anchor{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:3px;
  border-color:var(--tone);background:radial-gradient(ellipse at top,color-mix(in srgb,var(--tone) 25%,#17232f),#18222d);
  box-shadow:0 0 0 6px color-mix(in srgb,var(--tone) 11%,transparent),0 0 53px color-mix(in srgb,var(--tone) 16%,transparent)}
.anchor svg,.plane button svg{width:21px;height:21px;fill:none;stroke:var(--tone);stroke-width:1.7;stroke-linejoin:round;stroke-linecap:round}
.anchor small,.plane button span{color:var(--tone);font-size:12px}
.anchor strong,.plane button strong,.direction{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.anchor strong{max-width:83%;font-size:18px}
.plane button{pointer-events:auto;height:68px;text-align:left;padding:7px 14px;border-radius:13px;transition:box-shadow .16s,border-color .16s}
.graph-map .plane button:hover:not(:disabled),.plane button:focus-visible{color:#fff;border-color:var(--tone);
  background:color-mix(in srgb,var(--tone) 15%,#19202b);box-shadow:0 0 0 3px color-mix(in srgb,var(--tone) 12%,transparent),0 6px 29px #080c1644}
.plane button span{display:flex;gap:5px;align-items:center}
.plane button svg{width:15px;height:15px}
.plane button strong{font-size:15px;line-height:1.65;font-weight:550}
.direction{font-size:12px;background:#161d27;border:1px solid #364252;border-radius:20px;padding:2px 8px;
  color:var(--tone);max-width:100px;text-align:center}
.tools,.return,.hint{position:absolute}
.tools,.return{background:#1c2531e8;border:1px solid #384456;border-radius:10px;display:flex;align-items:center}
.return{left:14px;top:14px;padding:5px 11px}
.tools{right:14px;bottom:12px}
.tools button{background:transparent;border:0;font-size:17px;min-width:34px;padding:3px 8px}
.tools button:nth-child(2){font-size:12px;color:#c4d1df;font-variant-numeric:tabular-nums}
.hint{left:18px;bottom:17px;pointer-events:none}
@container(max-width:559px){
  .graph-map{height:455px}
  .plane button{padding-inline:9px}
  .plane button strong{font-size:14px}
  .anchor strong{font-size:15px}
  .direction{max-width:69px;padding-inline:5px}
  .hint{font-size:11px;left:9px}
  .tools{right:8px}
  .return{top:6px;left:9px}
}
@container(max-width:300px){.hint{display:none}}
</style>
