import type { PiEvent, PiRunInput, PiToolResult } from '../src/services/assistant/piProtocol'
import { contextBridge, ipcRenderer } from 'electron'

export type DesktopAPI = {
  knowledge: (request: unknown) => Promise<unknown>
  openTeamWorkspace: (address: string) => Promise<void>
  piAgentRun: (requestId: string, input: PiRunInput) => Promise<{accepted:boolean;runId?:string;token?:string}>
  piAgentCancel: (input: {runId:string;token:string}) => Promise<boolean>
  piAgentToolResult: (input: {runId:string;token:string;callId:string;result:PiToolResult}) => Promise<boolean>
  piAgentTools: () => Promise<Array<{name:string;displayName:string;version:string;author:string;enabled:boolean;config:Record<string,unknown>}>>
  piAgentConfigure: (input: {name:string;update:{enabled?:boolean;config?:Record<string,unknown>}}) => Promise<void>
  piAgentInstall: (input: {fileName:string;source:string}) => Promise<void>
  onPiAgentEvent: (callback:(input:{requestId:string;event:PiEvent})=>void) => () => void
  isDesktop: true
  getRoot: () => Promise<string>
  setRoot: (root: string) => Promise<string>
  getVersion: () => Promise<string>
  ensureProjectDir: (name: string, id: string) => Promise<string>
  listProjectDirs: () => Promise<string[]>
  readText: (filePath: string) => Promise<string>
  writeText: (filePath: string, text: string) => Promise<void>
  readBuffer: (filePath: string) => Promise<ArrayBuffer>
  writeBuffer: (filePath: string, data: ArrayBuffer) => Promise<void>
  exists: (filePath: string) => Promise<boolean>
  remove: (filePath: string) => Promise<void>
  join: (...parts: string[]) => Promise<string>
  pickFiles: (filters?: { name: string; extensions: string[] }[]) => Promise<string[]>
  importLocalFiles: (opts?: {
    kind?: 'image' | 'audio' | 'video' | 'media'
    multiple?: boolean
  }) => Promise<Array<{ name: string; mime: string; data: ArrayBuffer }>>
  requestFileAccess: () => Promise<boolean>
  openWindowsSecurity: () => Promise<void>
  saveTextFile: (opts: {
    defaultName: string
    text: string
    filters?: { name: string; extensions: string[] }[]
  }) => Promise<string | null>
  pickDirectory: () => Promise<string | null>
  openPath: (filePath: string) => Promise<string>
  autodlFetch: (opts: {
    url: string
    method?: string
    authorization?: string
    extraHeaders?: Record<string, string>
    body?: string
    bodyBase64?: string
    contentType?: string
    timeoutMs?: number
  }) => Promise<{ status: number; ok: boolean; text: string; dataBase64?: string; contentType?: string }>
  llmFetch: (opts: {
    url: string
    authorization?: string
    body?: string
    timeoutMs?: number
  }) => Promise<{ status: number; ok: boolean; text: string }>
  dashscopeFetch: (opts: {
    url: string
    method?: string
    authorization?: string
    extraHeaders?: Record<string, string>
    body?: string
    timeoutMs?: number
  }) => Promise<{ status: number; ok: boolean; text: string }>
  downloadToTemp: (url: string) => Promise<string>
  dbPath: () => Promise<string>
  kvGet: (key: string) => Promise<string | null>
  kvSet: (key: string, value: string) => Promise<void>
  minimize: () => Promise<void>
  toggleMaximize: () => Promise<boolean>
  closeWindow: () => Promise<void>
  isMaximized: () => Promise<boolean>
  onMaximized: (cb: (v: boolean) => void) => () => void
}

const api: DesktopAPI = {
  knowledge: request => ipcRenderer.invoke('desktop:knowledge', request),
  openTeamWorkspace: address => ipcRenderer.invoke('desktop:openTeamWorkspace',address),
  piAgentRun: (id,input) => ipcRenderer.invoke('pi-agent:run',id,input),
  piAgentCancel: input => ipcRenderer.invoke('pi-agent:cancel',input),
  piAgentToolResult: input => ipcRenderer.invoke('pi-agent:tool-result',input),
  piAgentTools: () => ipcRenderer.invoke('pi-agent:tools'),
  piAgentConfigure: input => ipcRenderer.invoke('pi-agent:configure',input),
  piAgentInstall: input => ipcRenderer.invoke('pi-agent:install',input),
  onPiAgentEvent: callback => {
    const listener = (_event:unknown,input:{requestId:string;event:PiEvent}) => callback(input)
    ipcRenderer.on('pi-agent:event',listener)
    return () => ipcRenderer.removeListener('pi-agent:event',listener)
  },
  isDesktop: true,
  getRoot: () => ipcRenderer.invoke('desktop:getRoot'),
  setRoot: (root) => ipcRenderer.invoke('desktop:setRoot', root),
  getVersion: () => ipcRenderer.invoke('desktop:getVersion'),
  ensureProjectDir: (name, id) => ipcRenderer.invoke('desktop:ensureProjectDir', name, id),
  listProjectDirs: () => ipcRenderer.invoke('desktop:listProjectDirs'),
  readText: (filePath) => ipcRenderer.invoke('desktop:readText', filePath),
  writeText: (filePath, text) => ipcRenderer.invoke('desktop:writeText', filePath, text),
  readBuffer: (filePath) => ipcRenderer.invoke('desktop:readBuffer', filePath),
  writeBuffer: (filePath, data) => ipcRenderer.invoke('desktop:writeBuffer', filePath, data),
  exists: (filePath) => ipcRenderer.invoke('desktop:exists', filePath),
  remove: (filePath) => ipcRenderer.invoke('desktop:remove', filePath),
  join: (...parts) => ipcRenderer.invoke('desktop:join', parts),
  pickFiles: (filters) => ipcRenderer.invoke('desktop:pickFiles', filters),
  importLocalFiles: (opts) => ipcRenderer.invoke('desktop:importLocalFiles', opts),
  requestFileAccess: () => ipcRenderer.invoke('desktop:requestFileAccess'),
  openWindowsSecurity: () => ipcRenderer.invoke('desktop:openWindowsSecurity'),
  saveTextFile: (opts) => ipcRenderer.invoke('desktop:saveTextFile', opts),
  pickDirectory: () => ipcRenderer.invoke('desktop:pickDirectory'),
  openPath: (filePath) => ipcRenderer.invoke('desktop:openPath', filePath),
  autodlFetch: (opts) => ipcRenderer.invoke('desktop:autodlFetch', opts),
  llmFetch: (opts) => ipcRenderer.invoke('desktop:llmFetch', opts),
  dashscopeFetch: (opts) => ipcRenderer.invoke('desktop:dashscopeFetch', opts),
  downloadToTemp: (url) => ipcRenderer.invoke('desktop:downloadToTemp', url),
  dbPath: () => ipcRenderer.invoke('desktop:dbPath'),
  kvGet: (key) => ipcRenderer.invoke('desktop:kvGet', key),
  kvSet: (key, value) => ipcRenderer.invoke('desktop:kvSet', key, value),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onMaximized: (cb) => {
    const handler = (_e: unknown, v: boolean) => cb(v)
    ipcRenderer.on('window:maximized', handler)
    return () => ipcRenderer.removeListener('window:maximized', handler)
  }
}

contextBridge.exposeInMainWorld('desktop', api)
