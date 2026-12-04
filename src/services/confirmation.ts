import { shallowRef } from 'vue'

export const deletionConfirmation = shallowRef<{ title: string; message: string }>()
let pending: ((accepted: boolean) => void) | undefined

export function confirmDeletion(message: string, title = '删除节点？'): Promise<boolean> {
  // Repeated delete commands must not replace an unresolved confirmation.
  if (pending) return Promise.resolve(false)
  return new Promise(resolve => {
    pending = resolve
    deletionConfirmation.value = { title, message }
  })
}

export function resolveDeletion(accepted: boolean) {
  const resolve = pending
  pending = undefined
  deletionConfirmation.value = undefined
  resolve?.(accepted)
}
