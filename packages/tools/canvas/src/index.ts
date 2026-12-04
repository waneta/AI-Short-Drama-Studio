import { objectSchema, textResult, type ToolPlugin } from '../../../toolScaffold/runtime'

const ids = { type: 'array', items: { type: 'string' } }
const reads: Record<string, Record<string, unknown>> = {
  getCanvas: {}, getCanvasNodes: { nodeIds: ids }, getNodeTools: { nodeIds: ids },
  getCanvasEdges: { nodeIds: ids, offset: { type: 'integer', minimum: 0 } },
  findCanvasNodes: { query: { type: 'string' }, type: { type: 'string' }, selectedOnly: { type: 'boolean' }, offset: { type: 'integer', minimum: 0 } },
}
const plugin: ToolPlugin = {
  validateConfig(config) { if (Object.keys(config).length) throw Error('画布工具没有额外配置'); return {} },
  createTools(context) {
    const tools = Object.entries(reads).map(([name, properties]) => ({
      name, label: name, description: '查询当前项目画布：' + name + '。节点操作先查询 getNodeTools，使用返回的实际 ID 和参数。',
      parameters: objectSchema(properties),
      async execute(_id: string, args: any, signal?: AbortSignal) {
        return textResult(await context.call({ tool: 'canvas_query', operation: name, args }, signal))
      },
    }))
    if (!context.discussion) tools.push(...[
      { name: 'canvas_edit', label: '编辑画布', description: '修改当前画布。先读取实际节点。operation 和 args 按画布技能手册填写；修改配置本身不生成素材。',
        parameters: objectSchema({ operation: { type: 'string' }, args: { type: 'object', additionalProperties: true } }, ['operation', 'args']),
        async execute(_id: string, args: any, signal?: AbortSignal) { return textResult(await context.call({ ...args, tool: 'canvas_edit' }, signal)) } },
      { name: 'nodeTools', label: '节点操作', description: '在真实节点上调用 getNodeTools 返回的操作。不能猜测节点 ID 或操作名称。',
        parameters: objectSchema({ nodeId: { type: 'string' }, operation: { type: 'string' }, args: { type: 'object', additionalProperties: true } }, ['nodeId', 'operation', 'args']),
        async execute(_id: string, args: any, signal?: AbortSignal) { return textResult(await context.call({ ...args, tool: 'nodeTools' }, signal, 30 * 60_000)) } },
    ])
    return tools
  },
}
export default plugin
