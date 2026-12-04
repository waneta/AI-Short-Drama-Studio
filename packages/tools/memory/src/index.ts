import { objectSchema, textResult, type ToolPlugin } from '../../../toolScaffold/runtime'
const plugin: ToolPlugin = {
  validateConfig(config) { if (Object.keys(config).length) throw Error('记忆工具没有额外配置'); return {} },
  createTools(context) {
    return [{ name: 'memory', label: '项目与全局记忆', description: 'read 读取已保存记忆；remember 保存用户明确要求记住的事实或偏好；forget 删除用户要求忘记的记忆。',
      parameters: objectSchema({ action: { type: 'string', enum: ['read', 'remember', 'forget'] }, text: { type: 'string' }, scope: { type: 'string', enum: ['project', 'global'] } }, ['action']),
      async execute(_id, args, signal) { return textResult(await context.call({ tool: 'memory', args }, signal)) },
    }]
  },
}
export default plugin
