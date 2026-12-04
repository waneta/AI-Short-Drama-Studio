import type { IpcMain, WebContents } from 'electron'
import type { PiRunInput } from '../../src/services/assistant/piProtocol'
import { PiAgentRuntime } from './runtime'
export function registerPiAgentIpc(ipc: IpcMain, runtime: PiAgentRuntime) {
  const owners = new Map<string, { owner: WebContents; token: string }>()
  const watching = new Set<number>()
  const owns = (sender: WebContents, input: any) => {
    const item = owners.get(input?.runId)
    if (!item || item.owner !== sender || item.token !== input.token) throw Error('Agent 任务不属于当前窗口')
  }
  ipc.handle('pi-agent:run', (event, requestId: string, input: PiRunInput) => {
    if (typeof requestId !== 'string' || requestId.length > 100) throw Error('Agent 请求标识无效')
    const owner = event.sender
    if (!watching.has(owner.id)) {
      watching.add(owner.id)
      owner.once('destroyed', () => {
        watching.delete(owner.id)
        for (const [id, item] of owners) if (item.owner === owner) { runtime.cancel(id, item.token); owners.delete(id) }
      })
    }
    let id: string | undefined, token: string | undefined
    void runtime.run(input, value => {
      if (value.type === 'started') { id = value.runId; token = value.token; owners.set(id, { owner, token: value.token }) }
      if (!owner.isDestroyed()) owner.send('pi-agent:event', { requestId, event: value })
    }).catch(error => {
      if (!owner.isDestroyed()) owner.send('pi-agent:event', { requestId, event: { type: 'error', message: error.message } })
    }).finally(() => { if (id) owners.delete(id) })
    return { accepted: true, runId:id, token }
  })
  ipc.handle('pi-agent:tool-result', (event, input) => {
    owns(event.sender, input)
    return runtime.toolResult(input.runId, input.token, input.callId, input.result)
  })
  ipc.handle('pi-agent:cancel', (event, input) => { owns(event.sender, input); return runtime.cancel(input.runId, input.token) })
  ipc.handle('pi-agent:tools', () => runtime.tools.list())
  ipc.handle('pi-agent:configure', (_event, input) => runtime.tools.configure(input.name, input.update))
  ipc.handle('pi-agent:install', (_event, input) => runtime.tools.install(input.fileName, input.source))
}
