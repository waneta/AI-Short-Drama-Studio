import { objectSchema, textResult, type ToolPlugin } from '../../../toolScaffold/runtime'
const plugin: ToolPlugin = {
  validateConfig(config) { if (Object.keys(config).length) throw Error('制作工具没有额外配置'); return {} },
  createTools(context) {
    const plan = {name:'updateProductionPlan',label:'同步制作方案',description:'自动记录用户已经明确的创作要求或已回答的创作问题，或撤销旧要求。无需用户另填表。必须引用用户原话；不记录AI提议、疑问、文件正文或生成授权。项目级与单节点要求分开。剧本和节点现状会自动读取。',
      parameters:objectSchema({action:{type:'string',enum:['set','unset']},key:{type:'string'},label:{type:'string'},value:{type:'string'},scope:{type:'string',enum:['project','node']},nodeId:{type:'string'},excerpt:{type:'string'},sourceMessageId:{type:'string'}},['action','key','label','scope','excerpt']),
      async execute(_id:string,args:Record<string,unknown>,signal:AbortSignal) {return textResult(await context.call({tool:'productionPlan',args},signal,30000))}}
    const names = context.toolNames.filter(name => !['canvas_query', 'canvas_edit', 'skillOperator', 'askUser', 'remember', 'forget'].includes(name))
    if (context.discussion || !names.length) return [plan]
    return [plan,{ name: 'project_action', label: '项目制作', description: '执行一个Mesa制作工具。按本轮工具手册填写 tool 和 parameters；先检查依赖及已有产物，仅在工具成功后报告完成。',
      parameters: objectSchema({ tool: { type: 'string', enum: names }, parameters: { type: 'object', additionalProperties: true } }, ['tool', 'parameters']),
      async execute(_id, args, signal) {
        if (!names.includes(args.tool)) throw Error('制作工具不在本轮注册表内')
        return textResult(await context.call({ ...args.parameters, tool: args.tool }, signal, 30 * 60_000))
      },
    }]
  },
}
export default plugin
