import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WorkspaceStore } from './store'
import { atomicJson, digest, inside, readJson, receive, validId } from './files'

// Files are addressed by project/node and a fixed record name or a generated GLB id.
export async function previsFile(store: WorkspaceStore, req: IncomingMessage, res: ServerResponse, url: URL, body: () => Promise<unknown>) {
  const project = url.searchParams.get('project') || '', node = url.searchParams.get('node') || ''
  validId(project); validId(node)
  const record = url.searchParams.get('file') || ''
  const model = /^[a-f\d-]{36}\.glb$/i.test(record)
  if (!model && !['scene.json', 'chat.json'].includes(record)) throw Error('无效的片场文件')
  const saved = await store.project(project)
  if (!saved?.canvas?.nodes.some(item => item.id === node && item.type === 'trumanMap')) throw Error('项目中找不到此白模节点')
  const dir = await inside(await store.projectDir(project), 'previs', node)
  const file = path.join(dir, record)
  res.setHeader('Cache-Control','no-store'); res.setHeader('X-Content-Type-Options','nosniff')
  if (req.method === 'GET') {
    if (!model) {
      const value = await readJson(file, null)
      res.setHeader('ETag', '"'+digest(value)+'"'); res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(value)); return
    }
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    try { res.setHeader('Content-Type','application/octet-stream'); res.end(await handle.readFile()) } finally { await handle.close() }
    return
  }
  if (req.method !== 'PUT') { res.writeHead(405); res.end(); return }
  if (model) {
    const bytes = Number(req.headers['content-length']); if (!bytes || bytes > 50 * 1024**2) throw Error('模型必须在 50 MB 以内')
    await receive(file, req, bytes)
  } else {
    const next = await body()
    if (!next || typeof next !== 'object') throw Error('片场记录无效')
    await store.serial.run(async () => {
      const previous = await readJson(file, null)
      if (req.headers['if-match'] !== '"'+digest(previous)+'"') throw Object.assign(Error('片场已在其他窗口中修改，请重新打开'),{status:409})
      await atomicJson(file,next); res.setHeader('ETag','"'+digest(next)+'"')
    })
  }
  res.end()
}
