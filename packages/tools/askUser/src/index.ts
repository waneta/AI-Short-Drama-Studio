import { objectSchema, textResult, type ToolPlugin } from '../../../toolScaffold/runtime'
const plugin: ToolPlugin = {
  validateConfig(config) { if (Object.keys(config).length) throw Error('提问工具没有额外配置'); return {} },
  createTools(context) {
    if (!context.canAsk) return []
    return [{ name: 'askUser', label: '向用户提问', description: '提出需要用户决定的问题。单题用 options，分组决定用 fields；等待回答后再执行相关动作。',
      parameters: objectSchema({ title: { type: 'string' }, question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } }, fields: { type: 'array', maxItems: 12, items: { type: 'object', properties: { field: { type: 'string' }, title: { type: 'string' }, type: { type: 'string', enum: ['radio', 'checkbox', 'select', 'input', 'textarea', 'inputNumber', 'switch'] }, options: { type: 'array', items: { type: 'string' } } }, required: ['field', 'title', 'type'], additionalProperties: false } } }, ['question']),
      async execute(_id, args, signal) { return textResult(await context.call({ tool: 'askUser', args }, signal, 0)) },
    }]
  },
}
export default plugin
