import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, chmodSync, existsSync, readFileSync, writeFileSync, renameSync, openSync, closeSync, unlinkSync, statSync } from 'node:fs'
import path from 'node:path'
export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function privateDirectory(directory: string) { mkdirSync(directory, { recursive: true, mode: 0o700 }); chmodSync(directory, 0o700); return directory }
export function atomicJson(file: string, value: unknown) {
  const temp = file + '.' + randomUUID() + '.tmp'
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  renameSync(temp, file)
}
export function readJson<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback
  try { return JSON.parse(readFileSync(file, 'utf8')) as T }
  catch { throw Error('Agent 数据文件损坏，已停止读取：' + path.basename(file)) }
}
export function acquireSession(root: string, identity: { clientId: string; projectId: string; conversationId: string }, endpoint: unknown, projectDirectory?: string) {
  const cwd = privateDirectory(projectDirectory || path.join(root, 'workspaces', hash([identity.clientId, identity.projectId])))
  const agentDir = privateDirectory(path.join(cwd, '.agent'))
  const sessions = privateDirectory(path.join(agentDir, 'sessions'))
  const bindings = privateDirectory(path.join(agentDir, 'bindings'))
  const lock = path.join(bindings, hash(identity.conversationId) + '.lock')
  const token = randomUUID()
  if (existsSync(lock)) {
    const owner = readJson<{ pid?: number }>(lock, {})
    let alive = true
    if (Number.isInteger(owner.pid) && owner.pid! > 0) {
      try { process.kill(owner.pid!, 0) } catch (error: any) { if (error.code === 'ESRCH') alive = false }
    } else alive = Date.now() - statSync(lock).mtimeMs < 30_000
    if (alive) throw Error('当前对话已有 API 任务正在执行')
    unlinkSync(lock)
  }
  let fd: number
  try { fd = openSync(lock, 'wx', 0o600) } catch (error: any) {
    if (error.code === 'EEXIST') throw Error('当前对话已有 API 任务正在执行')
    throw error
  }
  try { writeFileSync(fd, JSON.stringify({ pid: process.pid, token })) } finally { closeSync(fd) }
  const file = path.join(bindings, hash([identity.conversationId, endpoint]) + '.json')
  return { cwd, agentDir, sessions, file, release() {
    if (readJson<{ token?: string }>(lock, {}).token === token) unlinkSync(lock)
  } }
}
