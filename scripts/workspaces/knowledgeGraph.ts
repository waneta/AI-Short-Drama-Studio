import {labMemoryAvailable} from '../../src/services/knowledge/lab'
import type {DatabaseSync} from 'node:sqlite'
import type {Episode,SourceInfo,SourceRef,Work} from '../../src/services/knowledge/types'
import {GRAPH_PAGE,graphKey,graphKinds,type GraphKind,type GraphNode,type GraphQuery,type GraphPage} from '../../src/services/knowledge/graphTypes'
import {memoryKinds} from '../../src/services/knowledge/memoryTypes'
import {latestMemories} from '../../src/services/knowledge/workMemories'
import {needsReview,planNeedsReview} from '../../src/services/knowledge/revisions'
import {resolveState,visibleTo} from '../../src/services/knowledge/state'
import {causalIndex} from '../../src/services/knowledge/traceImpact'
import {beliefContext} from '../../src/services/knowledge/beliefs'

// Only a derived read model. Keep two slots per work (author, last limited
// view), never a copy per episode/character. The caller owns the transaction.
export const graphSchema=`
  CREATE TABLE IF NOT EXISTS graphVersions(
    work TEXT, slot INTEGER, signature TEXT NOT NULL, PRIMARY KEY(work,slot)
  );
  CREATE TABLE IF NOT EXISTS graphNodes(
    work TEXT, slot INTEGER, k TEXT, kind TEXT, data TEXT, words TEXT, ord INTEGER,
    PRIMARY KEY(work,slot,k)
  );
  CREATE INDEX IF NOT EXISTS graphByKind ON graphNodes(work,slot,kind,ord);
  CREATE INDEX IF NOT EXISTS graphByOrder ON graphNodes(work,slot,ord);
  CREATE TABLE IF NOT EXISTS graphLinks(
    work TEXT, slot INTEGER, src TEXT, dst TEXT, label TEXT, follow INTEGER,
    PRIMARY KEY(work,slot,src,dst,label)
  );
  CREATE INDEX IF NOT EXISTS graphIncoming ON graphLinks(work,slot,dst,src);
`
export function clearGraph(db:DatabaseSync,workId:string,slot?:number){
  const args=slot===undefined?[workId]:[workId,slot]
  for(const name of ['graphVersions','graphNodes','graphLinks'])
    db.prepare('DELETE FROM '+name+' WHERE work=?'+(slot===undefined?'':' AND slot=?')).run(...args)
}
const words=(value:string)=>value.normalize('NFKC').trim().toLowerCase()
const detail=(...fields:(string|undefined)[])=>fields.filter(Boolean).join(' · ')
const period=(p:{branch:string;start:number;end?:number;reveal:number})=>
  detail(p.branch,'时刻 '+p.start+(p.end==null?' 起':' 至 '+p.end+' 前'),'揭示 '+p.reveal)
const person=(id:string)=>graphKey('entity',id)
const event=(id:string)=>graphKey('event',id)
const episode=(id:string)=>graphKey('episode',id)
const asset=(id:string)=>graphKey('asset',id)

function validate(q:GraphQuery) {
  if(!q||typeof q!=='object'||Array.isArray(q))throw Error('图谱查询无效。')
  for(const value of [q.offset,q.neighborOffset])if(value!==undefined&&
    (!Number.isSafeInteger(value)||value<0))throw Error('图谱分页位置无效。')
  for(const value of [q.episodeId,q.viewerId,q.focus,q.query,q.kind])if(value!==undefined&&
    (typeof value!=='string'||value.length>4096||value.includes('\0')))throw Error('图谱查询参数无效。')
  if(q.related&&(q.related!==true||!q.query?.trim()||q.episodeId||q.viewerId||q.focus||q.kind||q.offset||q.neighborOffset))
    throw Error('扩展查找仅适用于作者的关键词查询。')
  if(q.viewerId&&!q.episodeId)throw Error('请先选择分集，再选择角色。')
  if(q.kind&&!Object.hasOwn(graphKinds,q.kind))throw Error('未知的图谱类型。')
  if(q.query&&q.query.length>300)throw Error('请输入不超过 300 字的图谱关键词。')
}

function project(w:Work,info:SourceInfo|null,ep?:Episode,viewer?:string){
  const valid=(e:{source?:SourceRef;inferred?:boolean;rejected?:boolean})=>
    !e.inferred&&!e.rejected&&(!e.source||!!info&&!needsReview(e.source,info))
  const entities=w.entities.filter(valid)
  const ids=new Set(entities.map(x=>x.id))
  const relations=w.relations.filter(r=>valid(r)&&ids.has(r.from)&&ids.has(r.to))
  const events=w.events.filter(e=>valid(e)&&e.entityIds.every(id=>ids.has(id)))
  if(!ep)return {entities,relations,events}
  if(!ep.branch?.trim()||!Number.isFinite(ep.time)||!Number.isFinite(ep.reveal)||
    !Number.isSafeInteger(ep.chapter)||ep.chapter<0||!Array.isArray(ep.eventIds))
    throw Error('分集范围无效，请先核对分集。')
  const confirmed=new Set(events.map(e=>e.id))
  if(planNeedsReview(ep,info)||ep.eventIds.some(id=>!confirmed.has(id)))throw Error('分集资料需要复核，请先核对分集与原文。')
  const scoped=resolveState({...w,entities,relations,events},ep,viewer,true,info?.version)
  if(viewer&&!scoped.entities.some(p=>p.id===viewer&&p.kind==='角色'))throw Error('当前分集没有可用的该角色视角。')
  const beliefs=beliefContext(w,info,ep,viewer)
  if(beliefs.guarded){
    const holder=scoped.entities.find(e=>e.id===viewer)!
    return {entities:[{...holder,aliases:[],description:beliefs.rows.map(r=>r.title+' · '+r.text).join('\n')||
      '此时没有可用的角色认知。'}],events:[],relations:[]}
  }
  return scoped
}

// Do not let an alias, public event description or relation caption echo
// concealed names/values. Filter before indexing, including the search column.
function safeText(work:Work,visible:ReturnType<typeof project>,viewer?:string){
  const ids=new Set(visible.entities.map(e=>e.id))
  const names=new Set(visible.entities.map(e=>words(e.name)))
  const events=new Set(visible.events.map(e=>e.id))
  const terms=new Map<string,Set<string>>()
  function hide(t:string){
    const s=words(t||'')
    if(!s||names.has(s))return
    if(!terms.has(s[0]))terms.set(s[0],new Set())
    terms.get(s[0])!.add(s)
  }
  for(const e of work.entities)if(!ids.has(e.id))for(const name of [e.name,...e.aliases||[]])hide(name)
  for(const e of work.events){
    if(!events.has(e.id))hide(e.title)
    for(const c of e.changes)if(!events.has(e.id)||!ids.has(c.entityId)||!visibleTo(c.knownBy,viewer))hide(c.value)
  }
  return (value:string)=>{
    const s=words(value||'')
    for(let i=0;i<s.length;i++){
      const bucket=terms.get(s[i])
      if(bucket)for(const term of bucket)if(s.startsWith(term,i))return ''
    }
    return value
  }
}

function rebuild(db:DatabaseSync,w:Work,info:SourceInfo|null,slot:number,signature:string,ep?:Episode,viewer?:string){
  const view=project(w,info,ep,viewer)
  const clean=ep?safeText(w,view,viewer):(s:string)=>s
  const who=new Map(view.entities.map(e=>[e.id,clean(e.name)||'档案']))
  const ids=new Set<string>()
  const args=[w.id,slot]
  clearGraph(db,w.id,slot)
  const insert=db.prepare('INSERT INTO graphNodes(work,slot,k,kind,data,words,ord) VALUES(?,?,?,?,?,?,?)')
  const connect=db.prepare('INSERT OR IGNORE INTO graphLinks(work,slot,src,dst,label,follow) VALUES(?,?,?,?,?,?)')
  function add(kind:GraphKind,id:string,title:string,description:string,source?:SourceRef,episodeId?:string,relation?:GraphNode['relation']){
    const key=graphKey(kind,id)
    if(!ids.has(key)){
      const node:GraphNode={key,id,kind,title,detail:description,source:ep?undefined:source,episodeId,relation}
      insert.run(...args,key,kind,JSON.stringify(node),words(title+' '+description),ids.size)
      ids.add(key)
    }
    return key
  }
  // Reverse browsing is always allowed within the projection. For impact
  // traversal use only explicit dependency directions, never arbitrary co-occurrence.
  function link(from:string,to:string,label:string,follow=true){
    if(from!==to&&ids.has(from)&&ids.has(to))connect.run(...args,from,to,label,follow?1:0)
  }
  for(const e of view.entities){
    const aliases=(e.aliases||[]).map(clean).filter(Boolean).join('、')
    add('entity',e.id,who.get(e.id)!,detail(e.kind,aliases&&'别名 '+aliases,clean(e.description)),e.source)
  }
  for(const e of view.events){
    const changes=e.changes.filter(c=>who.has(c.entityId))
    const state=changes.map(c=>clean(who.get(c.entityId)+' · '+c.key+'＝'+c.value)).filter(Boolean)
    const key=add('event',e.id,clean(e.title)||'事件',detail(e.branch,'时刻 '+e.time,'揭示 '+e.reveal,
      !ep&&(e.knownBy?.length||changes.some(c=>c.knownBy?.length))?'含限知信息':'',
      clean(e.description),...state),e.source)
    for(const id of e.entityIds)link(person(id),key,'参与')
    for(const c of changes)link(person(c.entityId),key,'在事件中变化')
  }
  for(const [id,effects] of causalIndex(view.events).after)
    for(const effect of effects)link(event(id),event(effect.id),'导致')
  for(const r of view.relations){
    const relation={from:who.get(r.from)!,label:clean(r.label)||'关系',to:who.get(r.to)!}
    const key=add('relation',r.id,detail(relation.from,relation.label,relation.to),
      period({...r,start:r.time}),r.source,undefined,relation)
    link(key,person(r.from),'关系起点')
    link(key,person(r.to),'关系终点')
  }
  if(!ep){
    const byProject=new Map<string,Episode>()
    const episodes=[...w.episodes].sort((a,b)=>a.order-b.order)
    for(const e of episodes){
      const key=add('episode',e.id,'第 '+e.order+' 集 · '+e.title,
        detail(e.plan?.season,e.branch,planNeedsReview(e,info)?'原文已变更，需复核':e.brief),undefined,e.id)
      for(const id of e.eventIds||[])link(event(id),key,'编入')
      if(!e.projectId)continue
      byProject.set(e.projectId,e)
      for(const [node,b] of Object.entries(w.bindings?.[e.projectId]||{})){
        const k=add('canvas',JSON.stringify([e.projectId,node]),node==='script'?'剧本节点':node,
          detail('第 '+e.order+' 集',e.title,b.shotId&&'分镜 '+b.shotId,b.note),undefined,e.id)
        link(k,key,'绑定分集')
        for(const id of b.entityIds||[])link(person(id),k,'节点引用')
        if(b.viewerId)link(person(b.viewerId),k,'节点视角')
      }
    }
    for(const a of w.assets)if(!a.entityId||who.has(a.entityId)){
      const key=add('asset',a.id,a.name+' V'+a.version,detail(a.description,a.parts.length+' 份素材'))
      if(a.entityId)link(key,person(a.entityId),'所属档案')
      const from=a.sourceProjectId&&byProject.get(a.sourceProjectId)
      if(from)link(key,episode(from.id),'发布自')
    }
    for(const a of w.assets)if(a.parentId)link(asset(a.id),asset(a.parentId),'派生自',false)
    for(const d of w.decisions||[])if(!d.entityId||who.has(d.entityId)){
      const key=add('decision',d.id,detail(d.field,d.text),detail(period(d),d.reason))
      if(d.entityId)link(key,person(d.entityId),'针对')
    }
    for(const m of latestMemories(w))if(labMemoryAvailable(w,m.id)&&m.status==='confirmed'&&(!m.entityId||who.has(m.entityId))){
      const key=add('memory',m.id,m.text,detail(memoryKinds[m.kind]+' V'+m.version,period(m),m.evidence))
      if(m.entityId)link(key,person(m.entityId),'关联档案')
    }
    for(const l of w.designs?.looks||[])if(who.has(l.entityId)){
      const key=add('look',l.id,detail(l.stage,l.title),detail(period(l),l.identity,l.style,l.hair,l.clothes,l.accessories,l.voice))
      link(key,person(l.entityId),'角色造型')
      if(l.release)link(asset(l.release),key,'造型定稿')
    }
    for(const l of w.designs?.looks||[])if(l.parentId)
      link(graphKey('look',l.id),graphKey('look',l.parentId),'派生自',false)
    for(const s of w.designs?.skills||[])if(who.has(s.owner)&&who.has(s.skill)&&(!s.eventId||ids.has(event(s.eventId)))){
      const key=add('skill',s.id,s.rank+' 阶 · '+s.name,detail(period(s),s.motion,s.effect,s.sound))
      link(key,person(s.owner),'习得者')
      link(key,person(s.skill),'招式')
      if(s.eventId)link(event(s.eventId),key,'习得',false)
      if(s.actionAsset)link(asset(s.actionAsset),key,'动作定稿')
      if(s.effectAsset)link(asset(s.effectAsset),key,'特效定稿')
      if(s.audioAsset)link(asset(s.audioAsset),key,'声音定稿')
    }
    const byId=new Map(episodes.map(e=>[e.id,e]))
    for(const c of w.designs?.casts||[]){
      const first=byId.get(c.from),last=byId.get(c.to)
      if(!first||!last||first.branch!==last.branch)continue
      for(const e of episodes)if(e.branch===first.branch&&e.order>=first.order&&e.order<=last.order)
        link(graphKey('skill',c.levelId),episode(e.id),'施展于')
    }
    for(const p of w.stages?.places||[])if(who.has(p.entityId))
      add('stage',p.entityId,who.get(p.entityId)!,detail(p.layout,...p.states.map(s=>detail(s.name,period(s),s.weather,s.changes))))
    for(const p of w.stages?.places||[]){
      const key=graphKey('stage',p.entityId)
      link(key,person(p.entityId),'对应地点')
      if(p.parentId)link(key,person(p.parentId),'所属地点',false)
      for(const l of p.links)link(key,person(l.to),detail('相连',l.via),false)
      for(const s of p.states)if(s.assetId)link(asset(s.assetId),key,'场景定稿')
      for(const id of p.episodeIds)link(key,episode(id),'出现于')
    }
  }
  db.prepare('INSERT INTO graphVersions(work,slot,signature) VALUES(?,?,?)').run(...args,signature)
}

// A source edition can change without a work save. Bump this format when
// changing any projected data, link semantics or visibility rules.
const format=3
export function queryGraph(db:DatabaseSync,w:Work,info:SourceInfo|null,q:GraphQuery):GraphPage{
  validate(q)
  const ep=q.episodeId?w.episodes.find(e=>e.id===q.episodeId):undefined
  if(q.episodeId&&!ep)throw Error('分集已变更，请重新选择。')
  const slot=ep?1:0
  const args=[w.id,slot]
  const signature=JSON.stringify([format,w.revision,info?.version||0,ep?.id||'',q.viewerId||''])
  const cached=db.prepare('SELECT signature FROM graphVersions WHERE work=? AND slot=?').get(...args)
  if(cached?.signature!==signature)rebuild(db,w,info,slot,signature,ep,q.viewerId||undefined)
  const search=words(q.query||'')
  const filter=' FROM graphNodes WHERE work=? AND slot=?'+(search?' AND instr(words,?)>0':'')
  const params=search?[...args,search]:[...args]
  const counts:GraphPage['counts']={}
  let total=0
  for(const row of db.prepare('SELECT kind,COUNT(*) AS n'+filter+' GROUP BY kind').all(...params)){
    counts[row.kind as GraphKind]=row.n
    if(!q.kind||q.kind===row.kind)total+=row.n
  }
  const select='SELECT data'+filter+(q.kind?' AND kind=?':'')+' ORDER BY ord LIMIT ? OFFSET ?'
  if(q.kind)params.push(q.kind)
  const items:GraphNode[]=db.prepare(select).all(...params,GRAPH_PAGE,q.offset||0).map(r=>JSON.parse(r.data))
  const requested=q.focus&&db.prepare('SELECT data FROM graphNodes WHERE work=? AND slot=? AND k=?').get(...args,q.focus)
  const focus:GraphNode|undefined=q.focus?(requested?JSON.parse(requested.data):undefined):items[0]
  const page:GraphPage={counts,total,items,focus,neighbors:[],neighborTotal:0,episodes:[]}
  if(q.related)expandAuthor(db,w.id,page)
  if(!focus)return page
  // Two index seeks. SQLite can otherwise scan all edges in the work for
  // (src=? OR dst=?). Self-links are never inserted, so the sets are disjoint.
  const edges=`SELECT src,dst,label,dst AS other FROM graphLinks WHERE work=? AND slot=? AND src=?
    UNION ALL SELECT src,dst,label,src AS other FROM graphLinks WHERE work=? AND slot=? AND dst=?`
  const pair=[...args,focus.key,...args,focus.key]
  page.neighborTotal=Number(db.prepare('SELECT COUNT(*) AS n FROM ('+edges+')').get(...pair)?.n||0)
  // Alternate kinds in story order so a large number of appearances cannot
  // crowd every relationship out of the map. Keep secondary links available
  // after participation links. Fetch node bodies only for the selected page.
  const rows=db.prepare(`WITH ranked AS (
    SELECT a.src,a.dst,a.label,b.rowid AS id,b.kind,
      ROW_NUMBER() OVER (PARTITION BY b.kind ORDER BY a.label='在事件中变化',b.ord,a.src,a.dst,a.label) AS pos
    FROM (${edges}) a JOIN graphNodes b ON b.work=? AND b.slot=? AND b.k=a.other
  ), slice AS (
    SELECT * FROM ranked ORDER BY pos,kind!='relation',kind LIMIT ? OFFSET ?
  ) SELECT s.src,s.dst,s.label,n.data FROM slice s JOIN graphNodes n ON n.rowid=s.id
    ORDER BY s.pos,s.kind!='relation',s.kind`).all(...pair,...args,GRAPH_PAGE,q.neighborOffset||0)
  page.neighbors=rows.map(r=>({node:JSON.parse(r.data),link:{from:r.src,to:r.dst,label:r.label}}))
  // UNION prevents duplicate expansion at a given depth. Keep the preview
  // bounded even for a cyclic legacy graph. This is not proof of asset use.
  if(!ep)page.episodes=db.prepare(`WITH RECURSIVE reach(k,depth) AS (
      SELECT ?,0 UNION SELECT l.dst,r.depth+1 FROM reach r JOIN graphLinks l
      ON l.work=? AND l.slot=? AND l.src=r.k AND l.follow=1 WHERE r.depth<6
    ) SELECT n.data FROM graphNodes n JOIN reach r ON r.k=n.k
    WHERE n.work=? AND n.slot=? AND n.kind='episode'
    GROUP BY n.k ORDER BY n.ord LIMIT ?`).all(focus.key,...args,...args,GRAPH_PAGE).map(r=>JSON.parse(r.data))
  return page
}

// Bounded two-hop paths. Resolve all text and links from the current author
// projection. External ranks can never introduce nodes from another scope.
export function expandAuthor(db:DatabaseSync,id:string,page:GraphPage,vector:string[]=[],remote:string[]=[]){
  const lookup=db.prepare('SELECT data FROM graphNodes WHERE work=? AND slot=0 AND k=?')
  const load=(key:string):GraphNode|undefined=>{
    const row=lookup.get(id,key)
    return row?JSON.parse(row.data):undefined
  }
  const direct=new Set(page.items.map(r=>r.key))
  const scores=new Map<string,{node:GraphNode;why:string;score:number}>()
  const link=db.prepare(`SELECT * FROM (SELECT src AS k,label FROM graphLinks WHERE work=? AND slot=0
      AND dst=? AND src>='relation:' AND src<'relation;' LIMIT 6)
    UNION ALL SELECT * FROM (SELECT dst AS k,label FROM graphLinks WHERE work=? AND slot=0 AND src=? LIMIT 12)
    UNION ALL SELECT * FROM (SELECT src AS k,label FROM graphLinks WHERE work=? AND slot=0 AND dst=? LIMIT 12)`)
  const add=(k:string,pos:number,reason:string)=>{
    if(direct.has(k))return
    const node=load(k)
    if(!node)return
    const row=scores.get(k)||{node,score:0,why:reason}
    row.score+=1/(60+pos+1)
    scores.set(k,row)
  }
  let frontier=page.items.slice(0,4).map(node=>({key:node.key,path:node.title}))
  const seen=new Set(frontier.map(r=>r.key))
  let pos=0
  for(let level=0;level<2;level++){
    const next:typeof frontier=[]
    for(const source of frontier)for(const edge of link.all(id,source.key,id,source.key,id,source.key)){
      if(seen.has(edge.k))continue
      seen.add(edge.k)
      const end=load(edge.k)
      if(!end)continue
      const path=source.path+' · '+edge.label+' · '+end.title
      add(edge.k,pos++,'关联路径 '+path)
      if(next.length<16)next.push({key:edge.k,path})
    }
    frontier=next
  }
  remote.forEach((k,i)=>add(k,i,'作者索引中的两跳内关联'))
  vector.forEach((k,i)=>add(k,i,'语义相近，需核对原文'))
  // Preserve space for a two-hop character or setting when one character has many events.
  const counts=new Map<string,number>()
  const sorted=[...scores.values()].sort((a,b)=>b.score-a.score).map(r=>{
    const n=counts.get(r.node.kind)||0
    counts.set(r.node.kind,n+1)
    return {...r,rank:n}
  })
  page.related=sorted.sort((a,b)=>a.rank-b.rank||b.score-a.score).slice(0,12).map(({node,why})=>({node,why}))
}
