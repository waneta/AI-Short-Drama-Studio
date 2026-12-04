<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { deletionConfirmation, resolveDeletion } from '@/services/confirmation'

const route = useRoute()
const dialog = ref<HTMLDialogElement>()
const cancelButton = ref<HTMLButtonElement>()
function keydown(event: KeyboardEvent) {
  event.stopPropagation()
  if (event.key !== 'Tab') return
  const buttons = Array.from(dialog.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  if (index < 0 || (!event.shiftKey && index === buttons.length - 1) || (event.shiftKey && index === 0)) {
    event.preventDefault()
    ;(event.shiftKey ? buttons.at(-1) : buttons[0])?.focus()
  }
}
watch(deletionConfirmation, request => {
  if (request) {
    dialog.value?.showModal()
    cancelButton.value?.focus({ preventScroll: true })
  } else {
    dialog.value?.close()
  }
}, { flush: 'post' })
watch(() => route.fullPath, () => resolveDeletion(false))
onBeforeUnmount(() => resolveDeletion(false))
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="deletion-dialog nodrag nopan nokey" role="alertdialog"
      aria-modal="true" aria-labelledby="deletion-title" aria-describedby="deletion-message"
      @cancel.prevent="resolveDeletion(false)" @keydown="keydown" @pointerdown.stop @contextmenu.prevent>
      <header>
        <h2 id="deletion-title">{{ deletionConfirmation?.title }}</h2>
        <button type="button" class="close" aria-label="关闭删除确认" @click="resolveDeletion(false)">×</button>
      </header>
      <p id="deletion-message">{{ deletionConfirmation?.message }}</p>
      <footer>
        <button ref="cancelButton" type="button" autofocus @click="resolveDeletion(false)">取消</button>
        <button type="button" class="danger" @click="resolveDeletion(true)">确认删除</button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.deletion-dialog {
  box-sizing: border-box;
  position: fixed;
  inset: 0;
  width: min(440px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  margin: auto;
  padding: 22px;
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-bg-1);
  color: var(--color-text-1);
  box-shadow: 0 20px 70px #0006;
}
.deletion-dialog::backdrop { background: #0008; }
header { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
h2 { margin: 0; font-size: 16px; font-weight: 600; }
p { margin: 14px 0 22px; color: var(--color-text-2); font-size: 13px; line-height: 1.75; overflow-wrap: anywhere; white-space: pre-wrap; }
footer { display: flex; justify-content: flex-end; gap: 10px; }
button { padding: 8px 16px; border: 1px solid var(--color-border); border-radius: 7px; background: var(--color-bg-2); color: var(--color-text-1); font: inherit; font-size: 13px; cursor: pointer; }
button:hover { background: var(--color-fill); }
button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 3px; }
.close { padding: 0; width: 28px; height: 28px; border: 0; background: transparent; color: var(--color-text-3); font-size: 23px; }
.danger { background: var(--color-error, #ef4444); border-color: transparent; color: #fff; }
.danger:hover { filter: brightness(1.1); background: var(--color-error, #ef4444); }
</style>
