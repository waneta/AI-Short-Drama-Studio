<script setup lang="ts">
import { ref } from 'vue'
import { validateAnswer, type AssistantQuestion, type AssistantAnswer, type DecisionValue } from '@/services/assistant/decision'

const props = defineProps<{ question:AssistantQuestion }>()
const emit = defineEmits<{ answer:[AssistantAnswer]; stop:[] }>()
const choice = ref(''), supplement = ref(''), error = ref('')
function submit(event: Event) {
  const data = new FormData(event.currentTarget as HTMLFormElement)
  const values: Record<string,DecisionValue> = {}
  for (const f of props.question.fields || []) {
    const key = 'field-' + f.field, value = data.get(key)
    if (value === null || value === '') continue
    values[f.field] = f.type === 'checkbox' ? data.getAll(key).map(String) : f.type === 'inputNumber' ? Number(value)
      : f.type === 'switch' ? value === 'yes' : String(value)
  }
  try { emit('answer', validateAnswer(props.question,{choice:choice.value || undefined, supplement:supplement.value, values})) }
  catch (e) { error.value = (e as Error).message }
}
</script>
<template>
  <form class="assistant-question" aria-label="助手提问" @submit.prevent="submit" @input="error=''">
    <header><strong>{{ question.title || '助手提问' }}</strong><small>等待回答</small></header>
    <p>{{ question.question }}</p>
    <fieldset v-if="question.options.length"><legend>可选方案</legend>
      <label v-for="option in question.options" :key="option"><input v-model="choice" type="radio" name="decision-choice" :value="option" />{{ option }}</label>
      <label><input v-model="choice" type="radio" name="decision-choice" value="" />自行填写</label>
    </fieldset>
    <fieldset v-for="f in question.fields" :key="f.field">
      <legend>{{ f.title }}</legend>
      <template v-if="f.type==='radio' || f.type==='checkbox'">
        <label v-for="option in f.options" :key="option"><input :type="f.type" :name="'field-'+f.field" :value="option" />{{ option }}</label>
        <label v-if="f.type==='radio'"><input type="radio" :name="'field-'+f.field" value="" />暂不选择</label>
      </template>
      <select v-else-if="f.type==='select' || f.type==='switch'" :name="'field-'+f.field" :aria-label="f.title">
        <option value="">请选择</option>
        <template v-if="f.type==='switch'"><option value="yes">是</option><option value="no">否</option></template>
        <option v-else v-for="option in f.options" :key="option" :value="option">{{ option }}</option>
      </select>
      <textarea v-else-if="f.type==='textarea'" :name="'field-'+f.field" rows="2" :aria-label="f.title" maxlength="4000" :placeholder="f.placeholder" />
      <input v-else :name="'field-'+f.field" :type="f.type==='inputNumber' ? 'number' : 'text'" step="any" :aria-label="f.title" maxlength="4000" :placeholder="f.placeholder" />
    </fieldset>
    <textarea v-model="supplement" aria-label="补充回答" maxlength="4000" rows="2" placeholder="可以只答部分问题，也可以直接在这里写自己的想法" />
    <p v-if="error" role="alert">{{ error }}</p>
    <footer><button type="submit">提交回答</button><button type="button" @click="emit('answer',{skipped:true})">跳过</button><button type="button" @click="emit('stop')">停止本轮</button></footer>
  </form>
</template>
<style scoped>
.assistant-question {padding:12px 14px; max-height:65%; min-height:0; overflow:auto; border-top:1px solid var(--color-border); font-size:13px}
header,footer {display:flex; align-items:center; gap:8px} header small {margin-left:auto; color:var(--color-text-3)}
p,legend,label {white-space:pre-wrap; overflow-wrap:anywhere}
fieldset {border:0; min-width:0; padding:0; margin:12px 0} legend {font-weight:600; margin-bottom:4px}
label {display:inline-flex; align-items:baseline; gap:5px; padding:4px 10px 4px 0}
textarea,select,input[type=text],input[type=number] {width:100%; box-sizing:border-box; padding:6px; font:inherit; color:inherit; background:var(--color-bg-2); border:1px solid var(--color-border); border-radius:6px}
footer {margin-top:8px} button {padding:5px 10px; cursor:pointer} [role=alert] {color:var(--color-danger)}
</style>
