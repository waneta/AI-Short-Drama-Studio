import { objectSchema, textResult, type ToolPlugin } from '../../../toolScaffold/runtime'
const plugin: ToolPlugin = {
  validateConfig(config) { if (Object.keys(config).length) throw Error('制作工具没有额外配置'); return {} },
  createTools(context) {
    if (context.discussion) return []
    const names = context.toolNames.filter(name => !['canvas_query', 'canvas_edit', 'skillOperator', 'askUser', 'remember', 'forget'].includes(name))
    if (!names.length) return []
    return [{ name: 'project_action', label: '项目制作', description: '执行一个剧流制作工具。按本轮工具手册填写 tool 和 parameters；先检查依赖及已有产物，仅在工具成功后报告完成。',
      parameters: objectSchema({ tool: { type: 'string', enum: names }, parameters: { type: 'object', additionalProperties: true } }, ['tool', 'parameters']),
      async execute(_id, args, signal) {
        if (!names.includes(args.tool)) throw Error('制作工具不在本轮注册表内')
        return textResult(await context.call({ ...args.parameters, tool: args.tool }, signal, 30 * 60_000))
      },
    }]
  },
}
export default plugin
