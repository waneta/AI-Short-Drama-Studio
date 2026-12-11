import { shallowRef } from 'vue'

export const activeOperations = shallowRef<string[]>([])
export const updateDraining = shallowRef(false)
const operations = new Map<symbol, string>()
/** Count the full workflow, including result persistence and failure/cancellation cleanup. */
export function beginOperation(label: string, background = false) {
  if (updateDraining.value && !operations.size) throw Error('正在准备更新，请等待更新完成后再开始新任务')
  if(background)return ()=>{}
  const token = Symbol(); operations.set(token, label)
  activeOperations.value = [...operations.values()]
  return () => { operations.delete(token); activeOperations.value = [...operations.values()] }
}
export async function withOperation<T>(label: string, run: () => Promise<T>, background = false): Promise<T> {
  const finish = beginOperation(label,background)
  try { return await run() } finally { finish() }
}
