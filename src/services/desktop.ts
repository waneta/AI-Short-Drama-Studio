import type { PiEvent, PiRunInput, PiToolResult } from './assistant/piProtocol'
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

declare global {
  interface Window {
    desktop?: DesktopAPI
  }
}

export function isDesktop(): boolean {
  return Boolean(window.desktop?.isDesktop)
}

export function desktop(): DesktopAPI {
  if (!window.desktop) throw new Error('当前不是桌面端')
  return window.desktop
}

export function assetFileUrl(absPath: string): string {
  return `aicuts://local/?path=${encodeURIComponent(absPath)}`
}

export async function blobFromPath(absPath: string): Promise<Blob> {
  if (isDesktop()) {
    const buf = await desktop().readBuffer(absPath)
    const ext = absPath.split('.').pop()?.toLowerCase()
    const mime =
      ext === 'png'
        ? 'image/png'
        : ext === 'jpg' || ext === 'jpeg'
          ? 'image/jpeg'
          : ext === 'webp'
            ? 'image/webp'
            : ext === 'mp4'
              ? 'video/mp4'
              : ext === 'webm'
                ? 'video/webm'
                : ext === 'mp3'
                  ? 'audio/mpeg'
                  : ext === 'wav'
                    ? 'audio/wav'
                    : 'application/octet-stream'
    return new Blob([buf], { type: mime })
  }
  const res = await fetch(assetFileUrl(absPath))
  return res.blob()
}

export async function bufferFromBlob(blob: Blob): Promise<ArrayBuffer> {
  return blob.arrayBuffer()
}
