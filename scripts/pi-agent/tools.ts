import { readFile, readdir, copyFile, writeFile, access, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import type { AgentToolDefinition, ToolContext, ToolPlugin } from '../../packages/toolScaffold/runtime'
import { atomicJson, privateDirectory, readJson } from './storage'

interface Metadata { name: string; displayName: string; version: string; author: string; description: string; config?: Record<string, unknown> }
interface ToolSettings { [name: string]: { enabled?: boolean; config?: Record<string, unknown> } }
const namePattern = /^[a-z][a-zA-Z0-9]{0,63}$/
function metadataOf(source: string, name: string): Metadata {
  const header = source.match(/^\/\*! juliuTool:([^\r\n]+) \*\//)?.[1]
  const metadata = header && JSON.parse(header)
  if (!metadata || metadata.name !== name || !namePattern.test(name) || typeof metadata.version !== 'string' || typeof metadata.displayName !== 'string') throw Error('工具元数据无效：' + name)
  return metadata
}
export class ToolManager {
  directory: string
  private settingsFile: string
  constructor(readonly root: string, readonly bundledTools: string, readonly pinned?: { directory: string; settingsFile: string }) {
    this.directory = pinned?.directory || privateDirectory(path.join(root, 'tools'))
    this.settingsFile = pinned?.settingsFile || path.join(root, 'tools.json')
  }
  async initialize() {
    if (this.pinned) return
    await writeFile(path.join(this.directory, 'package.json'), '{"type":"module"}\n', { mode: 0o600 })
    const names = await readdir(this.bundledTools).catch(() => [])
    for (const name of names.filter(name => /^[a-z][a-zA-Z0-9]*\.tool\.js$/.test(name))) {
      const target = path.join(this.directory, name)
      if (await access(target).then(() => false, () => true)) await copyFile(path.join(this.bundledTools, name), target)
    }
  }
  async list() {
    await this.initialize()
    const settings = readJson<ToolSettings>(this.settingsFile, {})
    const result: Array<Metadata & { enabled: boolean; config: Record<string, unknown> }> = []
    for (const file of (await readdir(this.directory)).filter(name => /^[a-z][a-zA-Z0-9]*\.tool\.js$/.test(name)).sort()) {
      const name = file.slice(0, -8)
      const metadata = metadataOf(await readFile(path.join(this.directory, file), 'utf8'), name)
      result.push({ ...metadata, enabled: settings[name]?.enabled !== false, config: { ...metadata.config, ...settings[name]?.config } })
    }
    return result
  }
  async configure(name: string, update: { enabled?: boolean; config?: Record<string, unknown> }) {
    if (this.pinned) throw Error('后台任务的工具版本已固定，请在主页面修改后提交新任务')
    if (!namePattern.test(name) || !update || (update.enabled !== undefined && typeof update.enabled !== 'boolean') ||
      (update.config !== undefined && (!update.config || Array.isArray(update.config) || typeof update.config !== 'object'))) throw Error('工具配置无效')
    const item = (await this.list()).find(item => item.name === name)
    if (!item) throw Error('工具未安装')
    if (update.config) {
      const { plugin } = await this.load(name)
      plugin.validateConfig({ ...item.config, ...update.config })
    }
    const settings = readJson<ToolSettings>(this.settingsFile, {})
    settings[name] = { ...settings[name], ...update, ...(update.config ? {config:{...settings[name]?.config,...update.config}} : {}) }
    atomicJson(this.settingsFile, settings)
  }
  async install(fileName: string, source: string) {
    if (this.pinned) throw Error('后台任务的工具版本已固定，请在主页面安装后提交新任务')
    if (!/^[a-z][a-zA-Z0-9]*\.tool\.js$/.test(fileName) || typeof source !== 'string' || Buffer.byteLength(source) > 2 * 1024 * 1024) throw Error('请选择不超过 2 MB 的 .tool.js 插件')
    const metadata = metadataOf(source, fileName.slice(0, -8))
    const temp = path.join(this.directory, '.' + randomUUID() + '.mjs')
    try {
      await writeFile(temp, source, {mode:0o600,flag:'wx'})
      const plugin = (await import(pathToFileURL(temp).href)).default as ToolPlugin
      if (!plugin || typeof plugin.validateConfig !== 'function' || typeof plugin.createTools !== 'function') throw Error('插件需要导出 validateConfig 和 createTools')
      const settings = readJson<ToolSettings>(this.settingsFile,{})
      plugin.validateConfig({...metadata.config,...settings[metadata.name]?.config})
      await rename(temp,path.join(this.directory,fileName))
    } finally { await unlink(temp).catch(()=>undefined) }
  }
  private async load(name: string) {
    const file = path.join(this.directory, name + '.tool.js')
    const source = await readFile(file, 'utf8')
    const metadata = metadataOf(source, name)
    const revision = createHash('sha256').update(source).digest('hex')
    const module = await import(pathToFileURL(file).href + '?revision=' + revision)
    const plugin = module.default as ToolPlugin
    if (!plugin || typeof plugin.validateConfig !== 'function' || typeof plugin.createTools !== 'function') throw Error('工具需要导出 validateConfig 和 createTools：' + name)
    return { plugin, metadata }
  }
  async createTools(context: ToolContext): Promise<AgentToolDefinition[]> {
    const tools: AgentToolDefinition[] = [], names = new Set<string>()
    for (const item of await this.list()) {
      if (!item.enabled) continue
      const { plugin } = await this.load(item.name)
      for (const tool of await plugin.createTools({ ...context, config: plugin.validateConfig(item.config) })) {
        if (!/^[a-z][a-zA-Z0-9_]{0,63}$/.test(tool.name) || names.has(tool.name) || !tool.parameters || typeof tool.execute !== 'function') throw Error('工具定义无效或重名：' + tool.name)
        names.add(tool.name); tools.push(tool)
      }
    }
    return tools
  }
}
