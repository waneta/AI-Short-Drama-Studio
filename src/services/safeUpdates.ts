import { shallowRef, watch } from 'vue'
import { isDesktop } from '@/services/desktop'
import { activeOperations, updateDraining } from './taskActivity'

interface UpdateState { version: string; pending: boolean; draining: boolean; applying: boolean;
  error: string; busyPages: number; disconnected: number; backendBusy: number }
export const safeUpdateState = shallowRef<UpdateState>()
export const safeUpdateError = shallowRef('')
let client = '', previous = '', version = '', ready = false, syncing = false, again = false, installed = false
let saveBeforeUpdate: () => Promise<void>
const headers = { 'Content-Type':'application/json', 'X-Juliu-Maintenance':'1' }
async function request(action: string) {
  const response = await fetch('/__juliu-maintenance/' + action, { method:'POST', headers,
    body:JSON.stringify({id:client, replaces:previous, busy:activeOperations.value.length, ready}), signal:AbortSignal.timeout(5000) })
  if (!response.ok) throw Error('无法连接更新服务，请确认服务仍在运行')
  return await response.json() as UpdateState
}
async function sync() {
  if (syncing) { again = true; return }
  syncing = true
  try {
    const state = await request('heartbeat')
    if (version && state.version !== version) {
      safeUpdateState.value = { ...state, pending:true, error:'服务版本已变化，等待当前操作结束并保存后重新载入。' }
      if (!activeOperations.value.length && !safeUpdateError.value) {
        updateDraining.value = true
        try { await saveBeforeUpdate(); location.reload() }
        catch (error) { updateDraining.value = false; safeUpdateError.value = '重新载入前保存失败：' + (error instanceof Error ? error.message : String(error)) }
      }
      return
    }
    version ||= state.version
    safeUpdateState.value = state; updateDraining.value = state.draining
    if (state.draining && !state.applying && !activeOperations.value.length && !ready && !safeUpdateError.value) {
      try { await saveBeforeUpdate(); ready = true }
      catch (error) { safeUpdateError.value = '更新前保存失败：' + (error instanceof Error ? error.message : String(error)) }
      again = true
    }
    if (!state.draining) ready = false
  } catch { /* Preserve the current page during transient reconnects and a safe restart. */ }
  finally { syncing = false; if (again) { again = false; void sync() } }
}
export async function applySafeUpdate() {
  safeUpdateError.value = ''; ready = false
  try { safeUpdateState.value = await request('apply'); updateDraining.value = !!safeUpdateState.value.draining; await sync() }
  catch (error) { safeUpdateError.value = error instanceof Error ? error.message : String(error) }
}
export async function postponeSafeUpdate() {
  try { safeUpdateState.value = await request('cancel'); updateDraining.value = !!safeUpdateState.value.draining; safeUpdateError.value = ''; ready = false }
  catch (error) { safeUpdateError.value = error instanceof Error ? error.message : String(error) }
}
export function installSafeUpdates(save: () => Promise<void>) {
  if (installed || isDesktop()) return
  installed = true; saveBeforeUpdate = save
  // Each document has its own lock, including tabs opened by duplicating an existing tab.
  const key = 'juliu:update-tab'
  previous = sessionStorage.getItem(key) || ''
  client = crypto.randomUUID(); sessionStorage.setItem(key,client)
  watch(activeOperations, () => { ready = false; void sync() }, {flush:'sync'})
  window.addEventListener('beforeunload', event => {
    if (activeOperations.value.length) { event.preventDefault(); event.returnValue = '' }
  })
  window.addEventListener('pagehide', () => {
    void fetch('/__juliu-maintenance/leave', {method:'POST',headers,body:JSON.stringify({id:client}),keepalive:true}).catch(()=>{})
  })
  // Background tabs can throttle timers for a minute. Wake them as soon as saving is requested.
  import.meta.hot?.on('juliu:sync-update', () => void sync())
  void sync(); setInterval(() => void sync(), 1000)
}
