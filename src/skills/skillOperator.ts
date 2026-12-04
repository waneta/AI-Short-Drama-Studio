import { useProjectStore } from '@/stores'
import { validateProjectSkill, nextProjectSkillVersion } from './projectSkills'
import { skillOptions, type ProjectSkill } from './projectSkills'
import type { Skill } from './index'

const resources = import.meta.glob<string>(['./*/references/**/*.md','./*/references/**/*.txt'], {query:'?raw', import:'default'})

export const skillOperatorHint = '普通咨询直接答。显式指定的手册已展开。自然语言制作任务先用 skillOperator.list 核实目录，再 read 适用正文，按该手册返回的 references 精确路径读当前阶段资料。创意、资产、视频、续作、返修默认 workflow；纯画布节点与连线用 canvas；点名分集、六部门、电影摄影、漫剧或冲击帧时直达匹配手册。同名默认项目版本；需要原版时用 scope=builtin。选择一套主规则，按需调用专业方法。项目事实、用户约束和当前节点能力优先。'

export async function operateSkill(args:Record<string,unknown>, projectSkills:ProjectSkill[] | undefined, loaded:Map<string,Skill>) {
  if (args.action === 'create' || args.action === 'update') {
    if (args.scope !== undefined && args.scope !== 'project') throw Error('只允许维护当前项目技能，内置技能只读')
    if (args.path !== undefined && args.path !== 'SKILL.md') throw Error('项目技能当前仅支持维护 SKILL.md 正文')
    if (typeof args.name !== 'string' || typeof args.content !== 'string' || !args.content.trim()) throw Error('需要技能 name 和完整 content')
    const store = useProjectStore(), project = store.current
    if (!project) throw Error('请先打开项目')
    const current = project.agentState?.skills || []
    const old = current.find(item=>item.id === args.name)
    if (args.action === 'create' && old) throw Error('技能已存在，请读取后修改')
    if (args.action === 'update' && !old) throw Error('找不到项目技能，请先 list/read')
    const skill = validateProjectSkill({id:args.name,skillId:old?.skillId || args.name,
      ...(old?.version ? {version:nextProjectSkillVersion(old.version)} : {}),overrides:old?.overrides,
      name:typeof args.title === 'string' ? args.title : old?.name || args.name,
      description:typeof args.description === 'string' ? args.description : old?.description || '',body:args.content})
    if (current.some(item=>item.id===skill.id && item.id!==old?.id)) throw Error('目标技能版本已存在，请先读取最新版本')
    store.setAgentState({...project.agentState!,skills:[...current.filter(item=>item.id!==skill.id),skill]})
    await store.save()
    loaded.set(skill.id,{...skill,triggers:[]})
    return {name:skill.id,scope:'project',path:'SKILL.md',saved:true}
  }
  const scope = args.scope
  if (scope !== undefined && !['project','builtin','global'].includes(String(scope))) throw Error('无效的技能范围')
  const catalog = scope === 'builtin' || scope === 'global' ? skillOptions()
    : skillOptions(projectSkills).filter(skill => scope !== 'project' || skill.group === 'project')
  if (args.action === 'list') return {skills:catalog.map(s => ({name:s.id, title:s.name, description:s.description, scope:s.group==='project'?'project':'builtin'}))}
  if (args.action !== 'read' || typeof args.name !== 'string') throw Error('请先 list，再按目录中的 name 读取手册')
  const skill = catalog.find(s => s.id === args.name)
  if (!skill) throw Error('技能不存在，请重新读取当前项目的技能目录')
  const prefix = './' + skill.id + '/'
  const references = skill.group === 'project' ? [] : Object.keys(resources).filter(p=>p.startsWith(prefix)).map(p=>p.slice(prefix.length))
  const path = args.path ?? 'SKILL.md'
  if (path === 'SKILL.md') {
    if (skill.group === 'project') {
      for (const key of loaded.keys()) if (key.startsWith(skill.id + '/')) loaded.delete(key)
    }
    loaded.set(skill.id,skill)
    return {name:skill.id,path,content:skill.body,references}
  }
  if (typeof path !== 'string' || !references.includes(path)) throw Error('资料不存在，请使用该手册返回的 references 路径')
  const content = await resources[prefix + path]()
  const id = skill.id + '/' + path
  loaded.set(id, {id, name:skill.name + ' / ' + path, description:skill.description, triggers:[], body:content})
  return {name:skill.id,path,content}
}
