<script setup lang="ts">
import {ref} from 'vue'
import {queryFactHistory,type FactHistory,type FactRevision} from '@/services/knowledge/graphApi'
import type {GraphNode} from '@/services/knowledge/graphTypes'
import type {Work,SourceInfo} from '@/services/knowledge/types'

const props=defineProps<{work:Work;info:SourceInfo|null;focus:GraphNode}>()
const asOf=ref<number|''>(props.work.revision)
const page=ref<FactHistory>()
const busy=ref(false),error=ref(''),older=ref(false)
const actions={baseline:'首次观察的基线',create:'新增',update:'修改',restore:'恢复',delete:'删除'}
const title=(p:NonNullable<FactRevision['payload']>)=>'name' in p?p.name:'title' in p?p.title:p.from+' → '+p.label+' → '+p.to
const labels:Record<string,string>={id:'编号',name:'名称',title:'标题',label:'关系',description:'描述',kind:'类别',aliases:'别名',
  time:'剧情时刻',reveal:'揭示位置',end:'结束时刻',branch:'故事线',from:'起点',to:'终点',inferred:'待确认',rejected:'已停用',
  knownBy:'知情者',entityIds:'关联档案',causeIds:'前因',changes:'状态变化',boundary:'边界',source:'原文定位',edited:'已编辑'}
async function read(before?:number){
  if(busy.value)return
  page.value=undefined;error.value=''
  if(!Number.isSafeInteger(asOf.value)||!asOf.value||asOf.value<1||asOf.value>props.work.revision){
    error.value='请填入已有的作品修订号。'
    return
  }
  busy.value=true
  try{
    page.value=await queryFactHistory(props.work,props.info,props.focus.kind,props.focus.id,asOf.value,before)
    older.value=before!==undefined
  }catch(e){error.value=e instanceof Error?e.message:'修订查询失败'}
  finally{busy.value=false}
}
function toggle(e:Event){
  if((e.target as HTMLDetailsElement).open&&!page.value)void read()
}
</script>
<template>
  <details class="fact-history" @toggle="toggle">
    <summary>查看录入修订历史</summary>
    <small>按作品保存的先后查看本条记录。旧作品从首次观察开始记录，基线时间不代表创建时间。</small>
    <div class="kb-row">
      <label>截至作品修订 <input type="number" :disabled="busy" v-model.number="asOf" min="1" :max="work.revision" @keydown.enter.prevent="read()"></label>
      <button type="button" :disabled="busy" @click="read()">查看当时记录</button>
    </div>
    <small v-if="busy">查询中…</small>
    <small v-if="error" class="kb-warn">{{error}}</small>
    <template v-if="page">
      <small v-if="!page.rows.length">截至修订 {{page.asOf}} 尚无可查记录。</small>
      <div v-for="(row,i) in page.rows" :key="row.revision" class="record">
        <strong v-if="!older&&!i">修订 {{page.asOf}} 时{{row.payload?'的记录':'已删除'}}</strong>
        <small>修订 {{row.revision}} · {{actions[row.action]}} · {{new Date(row.observedAt).toLocaleString('zh-CN')}} · {{row.edition?'当时原著 V'+row.edition:'当时无原著'}}</small>
        <template v-if="row.payload">
          <span>{{title(row.payload)}} · {{row.payload.rejected?'已停用':row.payload.inferred?'待确认':'已采用'}}</span>
          <small>剧情时刻 {{row.payload.time??0}} · 揭示 {{row.payload.reveal}} <template v-if="'branch' in row.payload">· {{row.payload.branch}}</template></small>
          <details>
            <summary>展开当时的字段</summary>
            <p v-for="(v,k) in row.payload" :key="k">{{labels[k]||k}} · {{v}}</p>
          </details>
        </template>
      </div>
      <button type="button" v-if="page.next&&page.asOf===asOf" @click="read(page.next)">更早的修订</button>
    </template>
  </details>
</template>
<style scoped>
.fact-history {padding-block:10px;overflow-wrap:anywhere}
.fact-history summary {cursor:pointer;color:var(--kb-accent)}
.record {display:grid;gap:4px;margin-block:10px;padding-top:8px;border-top:1px solid var(--kb-line)}
.record p {margin:4px 0;white-space:pre-wrap;font-size:13px}
.fact-history input {max-width:100px}
</style>
