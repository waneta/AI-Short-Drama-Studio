<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {workspaceInfo} from '@/services/storage/web'
import {knowledgeRPC} from '@/services/knowledge/api'
import {draftStoragePrefix} from '@/services/knowledge/drafts'
import {settingsDraftAge,type Settings,type SettingsChoices,type SettingsDraft,type SettingsPreview} from '@/services/knowledge/offlineSettings'
import type {Work} from '@/services/knowledge/types'

const props=defineProps<{work:Work;sourceVersion:number;edited:Settings;disabled:boolean}>()
const emit=defineEmits<{applied:[work:Work];busy:[value:boolean]}>()
const prefix=computed(()=>workspaceInfo.value?.id?draftStoragePrefix(props.work.id)+'offline-settings:':'')
const base={revision:props.work.revision,sourceVersion:props.sourceVersion,
  values:{title:props.work.title,style:props.work.style},workId:props.work.id}
const records=ref<SettingsDraft[]>([])
const selected=ref('')
const preview=ref<SettingsPreview>()
const choices=ref<SettingsChoices>({})
const busy=ref(false),notice=ref('')
const draft=computed(()=>records.value.find(row=>row.id===selected.value))
const fields={title:'作品名称',style:'美术与制作要求'}

function read(){
  records.value=[]
  if(!prefix.value)return
  try{
    for(const key of Object.keys(localStorage)){
      if(!key.startsWith(prefix.value))continue
      const entry:SettingsDraft=JSON.parse(localStorage.getItem(key)||'null')
      if(entry?.workId!==props.work.id||!entry.base||!entry.edited)continue
      if(Date.now()-entry.createdAt>=settingsDraftAge){localStorage.removeItem(key);continue}
      records.value.push(entry)
    }
    records.value.sort((a,b)=>b.createdAt-a.createdAt)
    if(!draft.value)selected.value=records.value[0]?.id||''
  }catch{notice.value='无法读取本机离线草稿。'}
}
watch(prefix,read,{immediate:true})
watch(selected,()=>{preview.value=undefined;choices.value={}})

function keep(){
  if(!prefix.value||base.workId!==props.work.id)return
  try{
    const entry:SettingsDraft={id:crypto.randomUUID(),workId:base.workId,createdAt:Date.now(),
      revision:base.revision,sourceVersion:base.sourceVersion,base:base.values,edited:{...props.edited}}
    localStorage.setItem(prefix.value+entry.id,JSON.stringify(entry))
    selected.value=entry.id
    read()
    notice.value='草稿已保存在本机，七天后过期。重连后可手动对照。'
  }catch{notice.value='无法保存离线草稿，请复制当前内容。'}
}
function discard(){
  if(!draft.value||!prefix.value)return
  try{
    localStorage.removeItem(prefix.value+draft.value.id)
    read()
    preview.value=undefined
  }catch{notice.value='无法清除本机草稿。'}
}
async function run(apply:boolean){
  const row=draft.value,token=preview.value?.token,key=prefix.value
  if(!row||props.disabled||busy.value||(apply&&!token))return
  busy.value=true
  emit('busy',true)
  notice.value=''
  try{
    if(apply){
      const {work}=await knowledgeRPC<{work:Work}>({op:'offlineSettingsApply',workId:row.workId,draft:row,token,choices:choices.value})
      localStorage.removeItem(key+row.id)
      read()
      if(prefix.value===key)emit('applied',work)
    }else{
      choices.value={}
      preview.value=undefined
      const plan=await knowledgeRPC<SettingsPreview>({op:'offlineSettingsPreview',workId:row.workId,draft:row})
      if(prefix.value===key&&draft.value?.id===row.id)preview.value=plan
    }
  }catch(e){notice.value=(e as Error).message}
  finally{busy.value=false;emit('busy',false)}
}
</script>

<template>
  <section v-if="prefix" class="kb-stack" aria-label="离线草稿">
    <button type="button" :disabled="disabled||busy||!edited.title.trim()||
      (edited.title===base.values.title&&edited.style===base.values.style)" @click="keep">保留离线草稿</button>
    <template v-if="draft">
      <label>本机草稿
        <select v-model="selected" :disabled="busy">
          <option v-for="row in records" :key="row.id" :value="row.id">{{new Date(row.createdAt).toLocaleString()}} · 修订 {{row.revision}}</option>
        </select>
      </label>
      <div class="kb-row">
        <button type="button" :disabled="disabled||busy" @click="run(false)">对照当前设定</button>
        <button type="button" :disabled="busy" @click="discard">移除本机草稿</button>
      </div>
      <details>
        <summary>查看草稿</summary>
        <p>{{draft.edited.title}}</p>
        <p style="white-space:pre-wrap">{{draft.edited.style}}</p>
      </details>
      <template v-if="preview">
        <p v-if="preview.appliedRevision">此草稿已提交至修订 {{preview.appliedRevision}}。</p>
        <p v-else-if="!preview.conflicts.length">当前设定与草稿无冲突。</p>
        <fieldset v-for="row in preview.appliedRevision?[]:preview.conflicts" :key="row.field">
          <legend>{{fields[row.field]}}同时发生修改</legend>
          <p>修改前　{{row.base}}</p>
          <label><input v-model="choices[row.field]" type="radio" :name="row.field" value="current"> 当前　{{row.current}}</label>
          <label><input v-model="choices[row.field]" type="radio" :name="row.field" value="edited"> 草稿　{{row.edited}}</label>
        </fieldset>
        <button v-if="!preview.appliedRevision" type="button" :disabled="disabled||busy||
          preview.conflicts.some(row=>!choices[row.field])" @click="run(true)">提交离线草稿</button>
      </template>
    </template>
    <p v-if="notice" role="status">{{notice}}</p>
  </section>
</template>
