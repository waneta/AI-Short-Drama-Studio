import { ALL_SKILLS, type Skill } from './index'
import { STORY_SKILLS } from './storyStyles'

export interface ProjectSkill {
  id: string
  overrides?: string
  skillId?: string
  version?: string
  name: string
  description: string
  body: string
}

export interface SkillOption extends Skill {
  overrides?: string
  group: 'playbook' | 'style' | 'genre' | 'project'
}

export const maxTurnSkills = 7
export const maxSkillBody = 24_000
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const familyPattern = /^custom-[a-z0-9-]+$/

export function nextProjectSkillVersion(version?: string) {
  if (!version) return '0.1.0'
  const [major, minor, patch] = version.split('.')
  return `${major}.${minor}.${Number(patch) + 1}`
}

const playbookNames: Record<string, string> = {
  workflow: 'Mesa制作流程',
  'canvas': '画布操作',
  'cinematic-director-zh': '电影镜头导演',
  'impact-frame-studio': '冲击帧工坊',
  'leos-six-department-directing-team-skill-v1': '六部门导演组',
  'manju-laoli-skill': '漫剧老李短剧导演',
  'v118workflow': 'v1.1.8 分集制作',
  'ai-short-film-screenwriter': '短剧与短电影编剧',
  'character-consistency': '角色与场景一致性',
  'film-chapter-production': '原创电影章节制作',
  'h3-prompt-writing': 'H3 视频提示词',
  'pipeline-batch': '批量制作',
  'qa-verify': '项目质检',
  'shot-image': '配图与关键帧',
  'shot-video': '图生视频',
  'storyboard-director': '分镜导演',
  'storyboard-panel': '故事看板'
}

const builtinSkills: SkillOption[] = [
  ...ALL_SKILLS.map(skill => ({
    ...skill,
    name: playbookNames[skill.id] || skill.name,
    group: 'playbook' as const
  })),
  ...STORY_SKILLS.map(skill => ({
    ...skill,
    description: skill.summary,
    triggers: []
  }))
]

export function skillOptions(projectSkills: readonly ProjectSkill[] = []): SkillOption[] {
  const project = [...projectSkills].sort((a, b) =>
    (a.skillId || a.id).localeCompare(b.skillId || b.id) ||
    (b.version || '').localeCompare(a.version || '', undefined, { numeric: true })
  ).map(skill => ({ ...skill, triggers: [], group: 'project' as const }))
  // Keep pinned project IDs available while the unqualified command follows the latest override.
  const overrides = new Map<string, SkillOption>()
  for (const item of project) {
    if (!item.overrides) continue
    const previous = overrides.get(item.overrides)
    if (!previous || (item.version || '').localeCompare(previous.version || '', undefined, {numeric:true}) >= 0) {
      overrides.set(item.overrides, {...item, id:item.overrides})
    }
  }
  const effective = builtinSkills.map(skill => overrides.get(skill.id) ?? skill)
  return [...effective, ...project]
}

/** Commands are recognized only at the start of a draft. The rest stays user text. */
export function splitSkillRequest(draft: string) {
  const commands: string[] = []
  let text = draft.trimStart()
  let consumed = draft.length - text.length
  for (let match = /^\/skill:([^\s]+)(\s+|$)/i.exec(text); match; match = /^\/skill:([^\s]+)(\s+|$)/i.exec(text)) {
    commands.push(match[1].toLowerCase())
    consumed += match[0].length
    text = text.slice(match[0].length)
  }
  return { commands, text, consumed }
}

export function resolveSkillRequest(draft: string, projectSkills?: readonly ProjectSkill[]) {
  const { commands, text } = splitSkillRequest(draft)
  const options = skillOptions(projectSkills)
  const ids = [...new Set(commands)]
  const skills = ids.flatMap(id => options.find(skill => skill.id === id) || [])
  const missing = ids.filter(id => !skills.some(skill => skill.id === id))
  const repeatedFamily = new Set(skills.map(skill => skill.skillId || skill.id)).size !== skills.length
  const error = missing.length
    ? `找不到技能：${missing.join('、')}`
    : repeatedFamily ? '同一次调用请选择同一个技能的一个版本'
    : ids.length > maxTurnSkills ? `每条消息最多使用 ${maxTurnSkills} 个技能`
    : /^\/skill:(?:\s|$)/i.test(text) ? '请填写 /skill: 后的技能名称' : ''
  return { text: text.trim(), skills, error }
}

export function validateProjectSkill(input: ProjectSkill): ProjectSkill {
  const name = input.name.trim()
  const description = input.description.trim()
  const body = input.body.trim()
  if (!name || name.length > 80) throw new Error('技能名称需为 1–80 个字符')
  if (description.length > 240) throw new Error('技能简介不能超过 240 个字符')
  if (!body || body.length > maxSkillBody) throw new Error(`手册正文需为 1–${maxSkillBody.toLocaleString()} 个字符`)
  const version = input.version?.trim()
  const skillId = input.skillId || input.id
  if (!familyPattern.test(skillId) || (version && (!versionPattern.test(version) || version.length > 32))) {
    throw new Error('版本号请使用三段数字，例如 0.1.0')
  }
  const overrides = input.overrides && builtinSkills.some(s => s.id === input.overrides) ? input.overrides : undefined
  return { ...(overrides ? {overrides} : {}), id: version ? `${skillId}@${version}` : input.id, skillId, version: version || undefined, name, description, body }
}

export function normalizeProjectSkills(skills: ProjectSkill[] | undefined): ProjectSkill[] | undefined {
  if (!Array.isArray(skills)) return undefined
  const result = new Map<string, ProjectSkill>()
  for (const skill of skills) {
    if (!skill || typeof skill.id !== 'string' || !familyPattern.test(skill.id.split('@')[0])
      || typeof skill.name !== 'string' || typeof skill.description !== 'string' || typeof skill.body !== 'string'
      || result.has(skill.id)) continue
    try {
      const normalized = validateProjectSkill(skill)
      if (normalized.id !== skill.id || (!normalized.version && !familyPattern.test(normalized.id))) continue
      result.set(normalized.id, normalized)
    } catch {
      // A malformed entry in a project import should not hide the rest of the catalog.
    }
  }
  return [...result.values()]
}

export function parseProjectSkill(raw: string, filename: string, existing: readonly ProjectSkill[]): ProjectSkill {
  const markdown = raw.replace(/^\uFEFF/, '').trim()
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)
  const field = (key: string) => frontmatter?.[1].split(/\r?\n/)
    .map(line => line.trimStart())
    .find(line => line.startsWith(`${key}:`))
    ?.slice(key.length + 1).trim().replace(/^(['"])(.*)\1$/, '$2') || ''
  const body = markdown.slice(frontmatter?.[0].length || 0).trim()
  const basename = filename.replace(/\.[^.]+$/, '')
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
  const name = field('displayName') || field('name') || heading || basename
  const slug = (field('name') || basename).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48).replace(/-$/, '')
  const baseId = `custom-${slug && slug !== 'skill' && slug !== 'readme' ? slug : 'playbook'}`
  const overrides = field('name').toLowerCase()
  const version = field('version')
  if (version) return validateProjectSkill({ id: baseId, skillId: baseId, version, overrides, name, description: field('description'), body })
  let id = baseId
  for (let suffix = 2; existing.some(skill => skill.id === id); suffix++) id = `${baseId}-${suffix}`
  return validateProjectSkill({ id, skillId: id, overrides, name, description: field('description'), body })
}

export function appendProjectSkill(existing: readonly ProjectSkill[], skill: ProjectSkill): ProjectSkill[] {
  const old = existing.find(item => item.id === skill.id)
  if (!old) return [...existing, skill]
  if (old.name === skill.name && old.description === skill.description && old.body === skill.body && old.overrides === skill.overrides) return [...existing]
  throw new Error('同一技能版本已存在且内容不同，请提高版本号后另存')
}
