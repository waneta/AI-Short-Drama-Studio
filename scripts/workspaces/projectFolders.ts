import { readdir, lstat, mkdir } from 'node:fs/promises'
import path from 'node:path'
import type { DiskProject, WorkspaceProjectFolder } from '../../src/services/storage/workspaceProtocol'
import { projectFolderNameError } from '../../src/services/storage/projectFolderName'
import { directory, inside, readJson, validId, atomicJson } from './files'

export function validateProjectRecord(project: DiskProject) {
  validId(project?.id)
  if (typeof project.name !== 'string' || !Array.isArray(project.shots) || !project.canvas || !Array.isArray(project.canvas.nodes)) throw Error('项目数据不完整')
}
export function validateFolderName(name: unknown): asserts name is string {
  if (typeof name !== 'string') throw Error('项目文件夹名称无效')
  const error = projectFolderNameError(name)
  if (error) throw Error(error)
}
export async function readFolderProject(root: string, name: string): Promise<DiskProject | undefined> {
  const dir = path.join(root, name)
  const info = await lstat(dir).catch(error => { if (error.code === 'ENOENT') return undefined; throw error })
  if (!info) return
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('项目目录不能是符号链接或普通文件')
  const saved = await readJson<DiskProject | null>(path.join(dir, 'project.json'), null)
  if (!saved) return
  validateProjectRecord(saved)
  return { ...saved, folderPath: dir }
}
export async function scanProjectFolders(root: string) {
  const folders: WorkspaceProjectFolder[] = [], projects: DiskProject[] = []
  const seen = new Set<string>()
  for (const entry of await readdir(await directory(root), { withFileTypes: true })) {
    if (/^[._]/.test(entry.name)) continue
    if (entry.isSymbolicLink()) throw Error('项目目录不能是符号链接')
    if (!entry.isDirectory()) continue
    const folder: WorkspaceProjectFolder = { name: entry.name, path: path.join(root, entry.name), empty: false }
    let saved: DiskProject | undefined
    try { saved = await readFolderProject(root, entry.name) }
    catch { folder.unavailableReason = '项目文件无法读取'; folders.push(folder); continue }
    if (saved) {
      if (seen.has(saved.id)) throw Error('工作区中存在重复项目 ID，请检查项目文件夹副本')
      seen.add(saved.id)
      folder.projectId = saved.id; folder.projectName = saved.name; projects.push(saved)
    } else {
      folder.empty = (await readdir(folder.path)).length === 0
      if (!folder.empty) folder.unavailableReason = '此目录包含其他文件，无法作为新项目'
    }
    folders.push(folder)
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  return { folders, projects }
}
/** Called under the store's serial lock; never overwrite an existing project. */
export async function initializeProjectFolder(root: string, name: string, createFolder: boolean, project: DiskProject, knownProjects: DiskProject[]) {
  validateFolderName(name); validateProjectRecord(project)
  if (knownProjects.some(saved => saved.id === project.id)) throw Error('项目标识已存在，请重新创建')
  const parent = await directory(root), dir = path.join(parent, name)
  if (createFolder) {
    try { await mkdir(dir, { mode: 0o700 }) }
    catch (error: any) { if (error.code === 'EEXIST') throw Error('文件夹已存在，请从列表选择或更换名称'); throw error }
  } else {
    const info = await lstat(dir)
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error('项目目录无效')
  }
  await inside(root, name)
  if ((await readdir(dir)).length) throw Error('所选目录已包含文件，请刷新后选择项目或使用空文件夹')
  // Exclusive creation also protects against another process choosing the same empty folder.
  const { open, unlink } = await import('node:fs/promises')
  const lock = path.join(dir, '.creating-project')
  let handle
  try { handle = await open(lock, 'wx', 0o600) }
  catch (error: any) { if (error.code === 'EEXIST') throw Error('此目录正在创建项目，请稍后刷新'); throw error }
  try {
    if ((await readdir(dir)).some(entry => entry !== '.creating-project')) throw Error('目录内容已变化，请刷新后重试')
    const stored = { ...project, folderPath: dir, storageRevision: 1 }
    await atomicJson(path.join(dir, 'project.json'), stored)
    return stored
  } finally { await handle.close(); await unlink(lock) }
}
