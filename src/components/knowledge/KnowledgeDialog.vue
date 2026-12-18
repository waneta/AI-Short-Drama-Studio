<script setup lang="ts">
import {onMounted, ref} from 'vue'
defineProps<{title:string}>()
const emit=defineEmits<{close:[]}>()
const modal=ref<HTMLDialogElement>()
onMounted(()=>modal.value?.showModal())
</script>
<template>
  <dialog ref="modal" class="kb-modal" :aria-label="title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <div class="kb-stack">
      <div class="kb-row"><h3>{{title}}</h3>
        <button class="kb-push kb-icon" type="button" aria-label="关闭弹窗" @click="emit('close')">✕</button>
      </div>
      <slot/>
    </div>
  </dialog>
</template>
