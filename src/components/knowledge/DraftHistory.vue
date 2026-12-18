<script setup lang="ts">
import {computed,ref,type Ref} from 'vue'
const props=defineProps<{drafts:{
  history:Readonly<Ref<{time:number;id:string;stale:boolean}[]>>
  resume:(id:string)=>void; clearAll:()=>void; notice:Ref<string>; inspect:(id:string)=>string
}}>()
const rows=computed(()=>props.drafts.history.value)
const id=ref('')
const active=computed(()=>rows.value.find(x=>x.id===id.value)||rows.value[0])
function clear(){if(confirm('清除此表单的全部本机草稿？作品和当前表单会保留。'))props.drafts.clearAll()}
</script>
<template>
  <div v-if="active||drafts.notice.value" class="local-history kb-note">
    <div v-if="active" class="kb-row">
      <small class="kb-grow">草稿已存本机 · 尚未提交</small>
      <select aria-label="草稿历史版本" :value="active.id" @change="id=($event.target as HTMLSelectElement).value">
        <option v-for="(r,i) in rows" :key="r.id" :value="r.id">{{i?'':'最新 · '}}{{new Date(r.time).toLocaleString('zh-CN')}}{{r.stale?' · 旧版':''}}</option>
      </select>
      <button type="button" v-if="!active.stale" @click="drafts.resume(active.id)">恢复草稿</button>
      <button type="button" class="kb-flat" @click="clear">清除草稿</button>
    </div>
    <details v-if="active?.stale"><summary>作品或原著已更新，仅供对照复制</summary><pre>{{drafts.inspect(active.id)}}</pre></details>
    <small role="status" v-if="drafts.notice.value">{{drafts.notice.value}}</small>
  </div>
</template>
<style scoped>
.local-history select{width:auto;max-width:100%;font-size:12px}
.local-history button{font-size:13px;padding:5px 8px}
pre{white-space:pre-wrap;max-height:180px;overflow:auto;overflow-wrap:anywhere}
</style>
